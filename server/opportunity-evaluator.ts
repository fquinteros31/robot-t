import { randomUUID } from 'node:crypto';
import type { Bar, Scale, SnapshotV2 } from '../shared/market-snapshot';
import { costFloorPct, trend24h } from '../shared/market-features';
import { groupOpportunityStatus, type Assessment, type OpportunityResult } from '../shared/opportunities';
import { requiredContext } from '../shared/strategies/guards';
import { advanceStrategyHistory, evaluateStrategy } from '../shared/strategies/registry';
import { REPLAY_VERSION, strategyCandidates, UTC_DAY } from '../shared/strategies/research-plan';
import { scoreV1, verificationDecision } from '../shared/strategies/score';
import type { ReadContext, Signal, StrategyId } from '../shared/strategies/types';
import { isResearchOnlyStrategy } from '../shared/strategies/types';
import { BREAKOUT_REQUIRED_BARS } from '../shared/strategies/breakout';
import { SUPPORT_REQUIRED_BARS } from '../shared/strategies/support-reclaim';
import { filterSignature, stressMean } from './strategy-research';
import type { EvidenceRecord, StrategyEvidence } from './strategy-evidence';

const order: Record<Signal, number> = {ready: 3, watch: 2, insufficient: 1, reject: 0};

export interface OpportunityContext extends ReadContext {
  clockSource: SnapshotV2['clockSource'];
  catalogStale?: boolean;
  entryBlocked?: string;
}

export function preselectContext(input: OpportunityContext, family: StrategyId): Assessment | undefined {
  const required = family === 'flash-rebound' ? {day: 48} as const :
    family === 'range' ? {day: 288, short: 255} as const : {day: 288, short: family==='trend-pullback'?65:60} as const;
  const windows=family==='breakout'?{short:BREAKOUT_REQUIRED_BARS}:family==='support-reclaim'?{short:SUPPORT_REQUIRED_BARS}:required;
  const at = Math.floor(input.at / (family === 'flash-rebound' ? 15_000 : 60_000)) * (family === 'flash-rebound' ? 15_000 : 60_000);
  const context = requiredContext(input, at, windows);
  if (context.reasons.length) {
    return {strategyId: family, status: 'insufficient', fit: null, score: null, reasons: context.reasons.map(row => row.label)};
  }
  if (family === 'flash-rebound'||family==='breakout'||family==='support-reclaim') return;
  const trend = trend24h(context.windows.day!)!;
  const bearish = trend.lowerLows >= 4 && trend.returnPct < 0;
  const bullish = trend.higherHighs >= 4 && trend.returnPct > 0;
  if (family === 'range' && (bearish || bullish)) return {strategyId: family, status: 'reject', fit: null,
    score: null, reasons: ['La tendencia de las últimas 24 h veta la estrategia de rango.']};
  if (family === 'downtrend-rebound' && !bearish) return {strategyId: family, status: 'reject', fit: null,
    score: null, reasons: ['No se confirmó una secuencia descendente de mínimos con retorno negativo en 24 h.']};
}

export function contextFromCapture(capture: SnapshotV2): OpportunityContext {
  const closed = {} as Record<Scale, readonly Bar[]>;
  for (const key of Object.keys(capture.series) as Scale[]) closed[key] = capture.series[key].bars;
  return {symbol: capture.symbol, at: capture.asOf, clockSource: capture.clockSource,
    catalogStale: capture.asOf - capture.catalogAt > 15 * 60_000, costFloorPct: 0, closed};
}

export function makeOpportunity(input: OpportunityContext, assessments: Assessment[], detailed: boolean, note?: string): OpportunityResult {
  return {id: randomUUID(), symbol: input.symbol, asOf: input.at, status: groupOpportunityStatus(assessments), assessments, detailed, note,
    coverage: {micro: input.closed.micro.length, short: input.closed.short.length, day: input.closed.day.length}};
}

function evidenceFor(family: StrategyId, input: OpportunityContext, records: EvidenceRecord[]) {
  return records.find(row => row.family === family && row.period.end <= input.at);
}

export class OpportunityEvaluator {
  constructor(private readonly evidence: StrategyEvidence, private readonly now: () => number = Date.now) {}

  async evaluate(input: OpportunityContext, families: StrategyId[], skipped: Assessment[] = [], studied?: EvidenceRecord[]) {
    if (!/^[A-Z0-9]{1,36}USDT$/.test(input.symbol)) {
      return makeOpportunity(input, families.map(strategyId => ({strategyId, status: 'reject', fit: null, score: null,
        reasons: ['Este par está disponible solo para análisis; los robots actuales usan Spot USDT.']})), false);
    }
    const records = studied ?? await this.evidence.list(input.symbol);
    const history = advanceStrategyHistory(input);
    const filterHash = input.marketInfo ? filterSignature(input.marketInfo) : undefined;
    const assessed = families.map(strategyId => {
      const skip = skipped.find(row => row.strategyId === strategyId);
      const evidence = evidenceFor(strategyId, input, records);
      if (skip && !studied) return skip;
      const cost = evidence?.profile.costPerSidePct ?? 0.10;
      const context = {...input, costFloorPct: costFloorPct(cost, cost)};
      const recognized = evidence?.parameterVersion === 1 && evidence.simulatorVersion === REPLAY_VERSION;
      const configurations = recognized && evidence.candidate ? [evidence.candidate] : strategyCandidates(strategyId);
      const ranked = configurations.map(configuration => ({configuration, decision: evaluateStrategy(context, configuration, {drop: history})}))
        .sort((a, b) => order[b.decision.signal] - order[a.decision.signal] || b.decision.setupFit - a.decision.setupFit);
      const {decision, configuration} = ranked[0];
      const reasons = decision.reasons.filter(row => !row.code.startsWith('FIT_')).map(row => row.label);
      const blockers: string[] = [];
      const historyElapsed = evidence ? input.at >= evidence.period.end + 2 * UTC_DAY : false;
      if (!evidence) blockers.push('Falta evidencia histórica para esta estrategia.');
      else {
        if (!recognized) blockers.push('La evidencia pertenece a otra versión del simulador o la estrategia.');
        if (historyElapsed) blockers.push('La evidencia anterior superó su vigencia.');
        if (filterHash && evidence.filterSignature !== filterHash) blockers.push('Los filtros del par cambiaron desde la investigación.');
        if (!evidence.candidate) blockers.push(...evidence.notes);
      }
      if (!input.marketInfo) blockers.push('Faltan los filtros actuales de ejecución.');
      if (input.clockSource !== 'exchange') blockers.push('La captura usa un reloj local estimado.');
      if (input.catalogStale) blockers.push('El catálogo del par está desactualizado.');
      const staleSignal = decision.signal === 'ready' && decision.validUntil <= this.now();
      if (staleSignal) reasons.push('La señal venció. Actualiza el símbolo para revisarla.');

      const verification = evidence?.verification;
      const metrics = verification?.scenarios.base.conservative;
      const stress = verification ? stressMean(verification) : null;
      const maxDrawdown = verification ? Math.max(...Object.values(verification.scenarios).flatMap(row =>
        Object.values(row.paths).map(path => path.maxDrawdown))) : 0;
      const verified = metrics ? verificationDecision(metrics, stress, maxDrawdown) : undefined;
      if (verified?.insufficient) reasons.push('Se necesitan al menos diez episodios y tres días con cierres en verificación, con métricas de estrés.');
      if (verified) reasons.push(...verified.vetoes);
      if (verification && Object.values(verification.scenarios).some(row => row.filtersRejected > 0)) {
        blockers.push('El monto de referencia incumplió filtros del par en parte de la reproducción.');
      }
      if (input.entryBlocked) reasons.push(input.entryBlocked);

      const finalScore = metrics && verified && !verified.insufficient && !blockers.length && decision.signal !== 'insufficient'
        ? scoreV1({fit: decision.setupFit, netMean: metrics.netMean!, stressMean: stress!, maxDrawdown,
          activeDays: metrics.activeDays, positiveDays: metrics.positiveDays, independent: metrics.independent}) : null;
      const assessment: Assessment = {
        strategyId, fit: decision.signal === 'insufficient' ? null : Math.round(100 * decision.setupFit),
        status: 'insufficient', score: finalScore, reasons: [...reasons, ...blockers], decision, configuration,
        evidenceId: evidence?.id, evidenceEnd: evidence?.period.end, metrics, stressMean: stress,
      };
      if (decision.signal === 'reject' || input.entryBlocked) assessment.status = 'reject';
      else if (blockers.length || !finalScore) assessment.status = 'insufficient';
      else if (verified?.vetoes.length || finalScore.score < 55) assessment.status = 'reject';
      else if (decision.signal === 'ready' && finalScore.score >= 75) assessment.status = 'candidate';
      else assessment.status = 'watch';
      if(isResearchOnlyStrategy(strategyId)){
        if(assessment.status==='candidate')assessment.status='watch';
        assessment.reasons.push('Familia experimental. Disponible para estudio y simulación.');
      }
      return assessment;
    });
    return makeOpportunity(input, assessed, !!studied || skipped.length < families.length);
  }
}
