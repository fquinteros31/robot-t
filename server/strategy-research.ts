import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Bar } from '../shared/market-snapshot';
import type { BotConfig, SymbolInfo } from '../shared/types';
import { strategyRequest } from '../shared/strategies/config';
import type { StrategySimulation } from '../shared/strategies/simulation';
import type { SignalDecision } from '../shared/strategies/types';
import { configMarketErrors } from '../shared/market-limits';
import { experimentExit } from '../shared/strategies/parameters';
import { candidateId, REPLAY_VERSION, RESEARCH_UNIT_MS, researchPlan, strategyCandidates, type ResearchBlock, type ResearchInputs } from '../shared/strategies/research-plan';
import type { StrategyId } from '../shared/strategies/types';
import { BacktestHistoryCache, completeHistory, type HistorySession } from './backtest-history-cache';
import type { BacktestWorkQueue } from './backtest-work';
import type { Candle } from './backtest';
import { downloadKlinePages } from './snapshot-source';
import { marketVetoes } from '../shared/strategies/guards';
import type { OpportunityMarket } from './opportunity-market';
import { StrategyReplay, type CandidateReplay, type ReplayCandidate } from './strategy-replay';
import { researchSignature, type EvidenceRecord, type StrategyEvidence } from './strategy-evidence';
import { opportunityWork, type WorkNotice } from './opportunity-work';
import { diagnostics } from './diagnostics';

interface ResearchCandle extends Candle {
  baseVolume?: string;
  quoteVolumeText?: string;
  takerBuyBase?: string;
  takerBuyQuoteText?: string;
}

function toCandle(bar: Bar): ResearchCandle {
  return {time: bar.t, closeTime: bar.t + 999, open: Number(bar.o), high: Number(bar.h), low: Number(bar.l), close: Number(bar.c),
    baseVolume: bar.baseVolume, quoteVolumeText: bar.quoteVolume, takerBuyBase: bar.takerBuyBase, takerBuyQuoteText: bar.takerBuyQuote, trades: bar.trades};
}
function toBar(row: ResearchCandle): Bar {
  if (row.baseVolume === undefined || row.quoteVolumeText === undefined || row.takerBuyBase === undefined ||
      row.takerBuyQuoteText === undefined || row.trades === undefined) throw new Error('La caché de investigación no contiene el volumen requerido.');
  return {t: row.time, o: String(row.open), h: String(row.high), l: String(row.low), c: String(row.close),
    baseVolume: row.baseVolume, quoteVolume: row.quoteVolumeText, takerBuyBase: row.takerBuyBase, takerBuyQuote: row.takerBuyQuoteText, trades: row.trades};
}

export function filterSignature(info: SymbolInfo) {
  return researchSignature({...info, orderTypes: [...info.orderTypes].sort(),
    filters: [...info.filters].sort((a, b) => String(a.filterType).localeCompare(String(b.filterType)))});
}

export function stressMean(result: CandidateReplay) {
  const means = [result.scenarios.cost.conservative.netMean, result.scenarios.delay.conservative.netMean];
  return means.some(mean => mean === null) ? null : Math.min(...means as number[]);
}
function acceptable(row: CandidateReplay, minimum: number) {
  const base = row.scenarios.base.conservative;
  return base.independent >= minimum && (base.netMean ?? 0) > 0;
}

export function selectCandidate(training: CandidateReplay[], selection: CandidateReplay[]) {
  const trained = new Set(training.filter(row => acceptable(row, 20)).map(row => row.candidate.id));
  return selection.filter(row => trained.has(row.candidate.id) && acceptable(row, 10) && stressMean(row) !== null)
    .sort((a, b) => stressMean(b)! - stressMean(a)! ||
      a.scenarios.base.conservative.maxDrawdown - b.scenarios.base.conservative.maxDrawdown ||
      b.scenarios.base.conservative.independent - a.scenarios.base.conservative.independent ||
      a.candidate.id.localeCompare(b.candidate.id))[0];
}

export interface ResearchProgress {block: ResearchBlock['id'] | 'warmup'; seconds: number; pages: number}

export class StrategyResearch {
  private readonly cache: BacktestHistoryCache;
  constructor(root: string, private readonly market: OpportunityMarket, private readonly evidence: StrategyEvidence,
    private readonly queue: BacktestWorkQueue) {
    this.cache = new BacktestHistoryCache(join(root, 'second-history-v1'));
  }

  private async seconds(session: HistorySession, symbol: string, start: number, end: number, signal: AbortSignal, pages: (count: number) => void) {
    const query = {symbol, interval: '1s' as const, start, end};
    const rows = await session.read(query, async cancellation => {
      const candles: ResearchCandle[] = [];
      for await (const page of downloadKlinePages({symbol, interval: '1s', from: start, toExclusive: end,
        signal: cancellation, request: this.market.request, now: this.market.now, waitForBackground: this.market.gate.wait})) {
        pages(1);
        candles.push(...page.bars.map(toCandle));
      }
      return candles;
    }, signal);
    if (!completeHistory(query, rows, this.market.now())) throw new Error('Historial incompleto de 1 s entre ' +
      new Date(start).toISOString() + ' y ' + new Date(end).toISOString() + '.');
    return rows.map(toBar);
  }

  async simulate(config:BotConfig, from:number, end:number, costPerSidePct:number, delaySeconds:number,
    signal:AbortSignal, fixed?:SignalDecision, shadow=false):Promise<StrategySimulation> {
    const started=this.market.now();
    const request=strategyRequest(config);
    if(!request||!config.stopProtection)throw new Error('Indica la familia y un perfil de protección para la simulación.');
    if(!config.marketStrategy)throw new Error('Falta la estrategia.');
    const start=Math.floor((fixed?.decidedAt??from)/300_000)*300_000;
    if(fixed&&end<=fixed.decidedAt+1000)return {status:'pending',signalAt:fixed.decidedAt};
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>this.market.now()||start<Date.UTC(2017,1,1)||
      end%1000||end>Math.floor(this.market.now()/1000)*1000||end<=start||end-start>86_400_000)
      throw new Error('Selecciona una ventana histórica de hasta 24 horas.');
    const work=<T>(action:(active:AbortSignal)=>Promise<T>)=>opportunityWork(this.queue,this.market,signal,()=>{},action);
    const info=await work(active=>this.market.filters(config.symbol,active));
    const errors=configMarketErrors(config,info);
    if(errors.length)throw new Error(errors.join(' · '));
    const warmup=await work(active=>this.market.warmup(config.symbol,start,active));
    const block:ResearchBlock={id:'verification',from:start,end,stopEntriesAt:end};
    const candidates=[{id:candidateId(request),request,repeat:!!config.loop}];
    const replay=new StrategyReplay(block,info,{costPerSidePct,delaySeconds,capitalUsdt:config.capital},candidates,warmup,
      {config,fixed,shadow,costPerSidePct});
    const session=await this.cache.session('research-s','v1');
    let pages=0;
    for(let cursor=start;cursor<end;cursor+=RESEARCH_UNIT_MS){
      await work(async active=>{
        const rows=await this.seconds(session,config.symbol,cursor,Math.min(end,cursor+RESEARCH_UNIT_MS),active,count=>{pages+=count;});
        await replay.append(rows,active,this.market.gate.wait);
      });
    }
    const period={from:start,end,expectedSeconds:(end-start)/1000};
    diagnostics.log('info','MARKET_STRATEGY_SIMULATED',{family:request.id,strategyVersion:request.revision,
      mode:shadow?'shadow':fixed?'signal':'historical',durationMs:this.market.now()-started,pages,seconds:period.expectedSeconds});
    if(shadow)return {status:'shadow',...period,decisions:replay.observations};
    return {status:'simulated',...period,sample:replay.summarize()[0]};
  }

  async run(info: SymbolInfo, families: readonly StrategyId[], profile: ResearchInputs, cutAt: number,
    signal: AbortSignal, progress: (state: ResearchProgress) => void, notify: WorkNotice): Promise<EvidenceRecord[]> {
    const plan = researchPlan(profile, cutAt, families);
    const filters = filterSignature(info);
    const previous = await this.evidence.list(info.symbol);
    const signature = researchSignature({symbol: info.symbol, filters, profile: plan.profile, from: plan.from,
      end: plan.end, families: [...families].sort(), versions: [1, REPLAY_VERSION], protection: experimentExit({exitPercent: 1}).stopProtection});
    const reused = families.map(family => previous.find(item => item.family === family && item.signature === signature));
    if (reused.every((row): row is EvidenceRecord => !!row)) return reused;

    let downloaded = 0, seconds = 0;
    let phase: ResearchProgress['block'] = 'warmup';
    const publish = () => progress({block: phase, seconds, pages: downloaded});
    const countPages = (count: number) => { downloaded += count; publish(); };
    const session = await this.cache.session('research-s', 'v1');
    let warmup = await opportunityWork(this.queue, this.market, signal, notify,
      active => this.market.warmup(info.symbol, plan.from, active, countPages));
    const hash = createHash('sha256').update(researchSignature(warmup));
    const candidates = families.flatMap(id => strategyCandidates(id).filter(request =>
      !marketVetoes({symbol: info.symbol, at: plan.from, closed: warmup, costFloorPct: 0, marketInfo: info}, request.params, plan.from).length)
      .map(request => ({id: candidateId(request), request})));
    const single = candidates.find(row => row.request.id === 'range');
    const reference = single ? { ...single, id: single.id + '-reference-repeat', repeat: true } : undefined;

    async function replay(research: StrategyResearch, block: ResearchBlock, variants: ReplayCandidate[]) {
      phase = block.id;
      publish();
      const simulator = new StrategyReplay(block, info, plan.profile, variants, warmup);
      for (let start = block.from; start < block.end; start += RESEARCH_UNIT_MS) {
        const end = Math.min(block.end, start + RESEARCH_UNIT_MS);
        // Release the shared queue between units, including at UTC midnight.
        await opportunityWork(research.queue, research.market, signal, notify, async active => {
          const rows = await research.seconds(session, info.symbol, start, end, active, countPages);
          hash.update(researchSignature(rows));
          await simulator.append(rows, active, research.market.gate.wait);
          seconds += rows.length;
          publish();
        });
      }
      warmup = simulator.contextAtEnd();
      return simulator.summarize();
    }

    const training = await replay(this, plan.blocks[0], reference ? [...candidates, reference] : candidates);
    const passed = candidates.filter(candidate => training.some(row => row.candidate.id === candidate.id && acceptable(row, 20)));
    const selection = await replay(this, plan.blocks[1], reference ? [...passed, reference] : passed);
    const chosen = families.map(family => selectCandidate(training.filter(row => row.candidate.request.id === family),
      selection.filter(row => row.candidate.request.id === family && row.candidate.id !== reference?.id)));
    // Verification sees only the already frozen winners and the declared benchmark.
    const finalists = chosen.flatMap(row => row ? [row.candidate] : []);
    const verification = await replay(this, plan.blocks[2], reference ? [...finalists, reference] : finalists);
    const dataHash = hash.digest('hex');
    const records = families.map((family, index): EvidenceRecord => {
      const finalist = chosen[index];
      const chosenId = finalist?.candidate.id ?? null;
      const request = finalist?.candidate.request ?? null;
      return {id: randomUUID(), signature, symbol: info.symbol, family, createdAt: this.market.now(),
        period: {from: plan.from, end: plan.end, blocks: plan.blocks}, profile: plan.profile,
        parameterVersion: 1, simulatorVersion: REPLAY_VERSION, filterSignature: filters,
        protection: experimentExit({exitPercent: 1}).stopProtection,
        candidate: request, candidateId: chosenId, configurationSignature: request ? researchSignature(experimentExit(request.params)) + ':' + researchSignature(request) : null,
        coverage: {expectedSeconds: (plan.end - plan.from) / 1000, observedSeconds: seconds, dataHash, source: 'binance-spot-public'},
        training: training.find(row => row.candidate.id === chosenId) ?? null,
        selection: finalist ?? null, verification: verification.find(row => row.candidate.id === chosenId) ?? null,
        reference: family === 'range' ? [...training, ...selection, ...verification].filter(row => row.candidate.id === reference?.id) : [],
        compared: previous.filter(row => row.family === family).slice(0, 8).map(row =>
          ({id: row.id, from: row.period.from, end: row.period.end, overlaps: row.period.from < plan.end && row.period.end > plan.from})),
        notes: request ? ['Dos recorridos intravela por escenario. Patrimonio inicial simulado de dos montos de referencia.'] :
          ['Ninguna configuración pasó los mínimos de ajuste y selección con los filtros y costos vigentes.']};
    });
    for (const row of records) { signal.throwIfAborted(); await this.evidence.save(row); }
    return records;
  }
}
