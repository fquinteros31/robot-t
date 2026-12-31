import { setImmediate as yieldTurn } from 'node:timers/promises';
import { aggregate15s } from '../shared/market-bars';
import type { Bar, Scale } from '../shared/market-snapshot';
import { costFloorPct } from '../shared/market-features';
import type { BotConfig, SymbolInfo } from '../shared/types';
import { netPct, replayMetrics, type SimulatedTrade } from '../shared/strategies/metrics';
import type { CandidateReplay, ReplayCandidate, ReplayPathOrder, ScenarioReplay } from '../shared/strategies/evidence';
import { experimentExit, type StrategyRequest } from '../shared/strategies/parameters';
import { advanceStrategyHistory, evaluateStrategy, type EvaluationState } from '../shared/strategies/registry';
import { EXECUTION_SCENARIOS, type ResearchBlock, type ResearchInputs, type ResearchScenario } from '../shared/strategies/research-plan';
import type { SignalDecision } from '../shared/strategies/types';
import { isResearchOnlyStrategy } from '../shared/strategies/types';
import { advance, startWatch, watchPolicy, type WatchEvent, type WatchState } from '../shared/strategies/watch';
import { D, entryParams, price, quantity } from './rules';
import { configuredWatchPolicy } from '../shared/strategies/config';
import { expandProtectionTiers } from '../shared/stop-protection';

type PathOrder = ReplayPathOrder;
type Decider = (cost: number, frozen?: WatchState['rule']) => SignalDecision;

function combineBars(rows: Bar[], t: number): Bar {
  const sum = (field: 'baseVolume' | 'quoteVolume' | 'takerBuyBase' | 'takerBuyQuote') =>
    rows.reduce((total, row) => total.plus(row[field]), D(0)).toFixed();
  return {t, o: rows[0].o, c: rows.at(-1)!.c,
    h: rows.reduce((best, bar) => Number(bar.h) > Number(best) ? bar.h : best, rows[0].h),
    l: rows.reduce((best, bar) => Number(bar.l) < Number(best) ? bar.l : best, rows[0].l),
    baseVolume: sum('baseVolume'), quoteVolume: sum('quoteVolume'), takerBuyBase: sum('takerBuyBase'),
    takerBuyQuote: sum('takerBuyQuote'), trades: rows.reduce((total, row) => total + row.trades, 0)};
}

class ReplayContext {
  private seconds: Bar[] = [];
  private micros: Bar[] = [];
  private minutes: Bar[] = [];
  private drop?: EvaluationState['drop'];

  constructor(readonly closed: Record<Scale, Bar[]>, private readonly marketInfo: SymbolInfo) {}

  append(bar: Bar) {
    this.seconds.push(bar);
    if (this.seconds.length < 15) return false;
    const micro = aggregate15s(bar.t - 14_000, this.seconds);
    this.seconds = [];
    if (!micro) throw new Error('Faltan segundos consecutivos para construir las velas de investigación.');
    this.push('micro', micro, 960);
    this.micros.push(micro);
    if (this.micros.length === 4) {
      const minute = combineBars(this.micros, this.micros[0].t);
      this.micros = [];
      this.push('short', minute, 720);
      this.minutes.push(minute);
      if (this.minutes.length === 5) {
        this.push('day', combineBars(this.minutes, this.minutes[0].t), 576);
        this.minutes = [];
      }
    }
    const at = bar.t + 1000;
    this.drop = advanceStrategyHistory({symbol: this.marketInfo.symbol, at, closed: this.closed, costFloorPct: 0}, this.drop);
    return true;
  }

  private push(scale: Scale, bar: Bar, limit: number) {
    const rows = this.closed[scale];
    rows.push(bar);
    if (rows.length > limit) rows.shift();
  }

  decide(at: number, cost: number, request: StrategyRequest, frozen?: WatchState['rule']) {
    return evaluateStrategy({symbol: this.marketInfo.symbol, at, closed: this.closed,
      marketInfo: this.marketInfo, costFloorPct: costFloorPct(cost, cost)}, request,
    {drop: this.drop, frozenRange: frozen?.kind === 'range' ? frozen : undefined});
  }
}

interface Position {
  trade: SimulatedTrade;
  qty: number;
  best: number;
  stop: number;
  tier: number;
  trailing?: number;
}

class ReplayPath {
  readonly trades: SimulatedTrade[] = [];
  readonly cost: number;
  private readonly latency: number;
  private readonly config: BotConfig;
  private readonly policy;
  private state?: WatchState;
  private waitingUntil?: number;
  private buyLow?: number;
  private orderQty = 0;
  private position?: Position;
  private equity: number;
  private peakEquity: number;
  maxDrawdown = 0;
  filtersRejected = 0;
  private last = 0;
  private episode?: number;
  private lastTradeAt?:number;

  constructor(readonly order: PathOrder, readonly scenario: ResearchScenario, private readonly request: StrategyRequest,
    private readonly profile: Required<Omit<ResearchInputs, 'endDate'>>, private readonly market: SymbolInfo,
    private readonly block: ResearchBlock, repeat: boolean, config?: BotConfig, private readonly fixed?:SignalDecision) {
    this.policy = config ? configuredWatchPolicy(config) : watchPolicy(request.id, repeat);
    this.cost = profile.costPerSidePct * (scenario === 'cost' ? 1.5 : 1);
    this.latency = (profile.delaySeconds + (scenario === 'delay' ? 1 : 0)) * 1000;
    this.equity = this.peakEquity = profile.capitalUsdt * 2;
    this.config = config ?? {symbol: market.symbol, capitalMode: 'amount', capital: profile.capitalUsdt, reservePercent: 0,
      activationMode: 'none', activationValue: 0, sellPercent: 100, partialConfirmed: false,
      entryTrailingPercent: request.params.entryTrailingPercent, ...experimentExit(request.params)};
  }

  onFixedSignal(at:number) {
    if(!this.fixed||this.state||at<this.fixed.decidedAt||at>=this.block.stopEntriesAt)return;
    this.state=startWatch(this.fixed,at,this.policy);
    if(!this.state)return;
    this.waitingUntil=at+this.latency;
    const rule=this.state.rule;
    this.episode=rule.kind==='range'?this.fixed.decidedAt:rule.eventAt;
  }

  private update(event: WatchEvent) {
    if (!this.state) return;
    const update = advance(this.state, event, this.policy);
    this.state = update.state;
    if (update.effect === 'cancel-buy') {
      this.state = advance(this.state, {kind: 'buy-cancelled', at: event.at}, this.policy).state;
      this.buyLow = undefined;
    }
  }

  private mark(market: number) {
    const position = this.position;
    const marked = this.equity + (position ? position.qty *
      (market * (1 - this.cost / 100) - position.trade.buy * (1 + this.cost / 100)) : 0);
    this.peakEquity = Math.max(this.peakEquity, marked);
    this.maxDrawdown = Math.max(this.maxDrawdown, 100 * (1 - marked / this.peakEquity));
  }

  second(bar: Bar) {
    this.last = Number(bar.c);
    if(bar.trades)this.lastTradeAt=bar.t;
    if (!this.state || this.state.phase === 'stopped') return;
    const quoteAge=bar.t-(this.lastTradeAt??this.state.lastAt);
    if(this.config.marketStrategy&&quoteAge>5000&&this.state.phase!=='holding')
      this.update({kind:'data-lost',at:bar.t});
    if (this.state.phase !== 'holding') this.update({kind: 'clock', at: bar.t});
    const open = Number(bar.o), high = Number(bar.h), low = Number(bar.l);
    if (this.state.phase === 'armed' && this.waitingUntil !== undefined && bar.t >= this.waitingUntil&&
      (!this.config.marketStrategy||this.lastTradeAt!==undefined&&quoteAge<=2000)) {
      this.update({kind: 'price', at: bar.t, price: open});
      if (this.state.phase === 'armed' && bar.t < this.block.stopEntriesAt) {
        try {
          this.orderQty = Number(entryParams(this.config, this.market, String(open), String(this.profile.capitalUsdt)).quantity);
          this.update({kind: 'buy-sent', at: bar.t});
          this.buyLow = undefined;
        } catch {
          this.filtersRejected++;
          this.update({kind: 'stop', at: bar.t});
        }
      }
      this.waitingUntil = undefined;
    }
    if (!bar.trades) return;
    const path = this.order === 'low-first' ? [open, low, high, this.last] : [open, high, low, this.last];
    for (let i = 0; i < path.length; i++) this.observe(bar.t, path[i], i === 0);
  }

  private observe(at: number, market: number, opening: boolean) {
    if (this.position) {
      this.observePosition(at, market, opening);
      this.update({kind: 'price', at, price: market});
      return;
    }
    if (this.state?.phase === 'pending') {
      const trigger = this.buyLow === undefined ? undefined : this.buyLow * (1 + this.config.entryTrailingPercent / 100);
      if (trigger !== undefined && market >= trigger && at < this.block.stopEntriesAt) {
        const buy = opening ? market : trigger;
        this.update({kind: 'price', at, price: buy});
        if (this.state.phase === 'pending') {
          try {
            const stop = Number(price(D(buy).mul(1 - this.config.exitPercent / 100), this.market, 'up'));
            quantity(this.orderQty, this.market, stop);
            if (stop >= buy || this.orderQty * buy * (1 + this.cost / 100) > this.equity) throw new Error('Salida o capital inválido.');
            const trade = {episode: this.episode ?? at, buy, entryAt: at, netPct: 0};
            this.position = {trade, qty: this.orderQty, best: buy, stop, tier: -1};
            this.trades.push(trade);
            this.update({kind: 'buy-filled', at});
            this.mark(buy);
            this.observePosition(at, market, false);
            return;
          } catch {
            this.filtersRejected++;
            this.update({kind: 'stop', at});
            return;
          }
        }
      }
      this.buyLow = Math.min(this.buyLow ?? market, market);
    }
    this.update({kind: 'price', at, price: market});
  }

  private observePosition(at: number, market: number, opening: boolean) {
    const position = this.position!;
    const stop = position.trailing === undefined ? position.stop : Math.max(position.stop, position.best * (1 - position.trailing / 100));
    if (market <= stop) {
      const sell = opening ? market : stop;
      const net = netPct(position.trade.buy, sell, this.cost, this.cost);
      Object.assign(position.trade, {sell, exitAt: at, netPct: net});
      this.equity += position.qty * position.trade.buy * (1 + this.cost / 100) * net / 100;
      this.position = undefined;
      this.update({kind: 'position-closed', at, netPct: net});
      this.mark(sell);
      return;
    }
    position.best = Math.max(position.best, market);
    const tiers = expandProtectionTiers(this.config.stopProtection!.tiers);
    for (let i = position.tier + 1; i < tiers.length; i++) {
      const tier = tiers[i];
      if (!tier) continue;
      if (market < position.trade.buy * (1 + tier.rise / 100)) break;
      if (tier.mode === 'stop') {
        try {
          const next = Number(price(D(position.trade.buy).mul(1 + tier.gain / 100), this.market, 'up'));
          quantity(position.qty, this.market, next);
          if (next > Math.max(stop, position.stop) && next < market) {
            position.stop = next;
            position.trailing = undefined;
            position.tier = i;
          }
        } catch { /* A rejected hypothetical replacement leaves the previous stop working. */ }
      } else if (market * (1 - tier.percent / 100) > Math.max(stop, position.stop)) {
        position.trailing = tier.percent;
        position.tier = i;
      }
    }
    this.mark(market);
  }

  onClose(at: number, market: number, decide: Decider) {
    if (at % 60_000 === 0) this.update({kind: 'minute-close', at, price: market});
    if(this.fixed)return;
    if (at >= this.block.stopEntriesAt || this.equity < this.profile.capitalUsdt ||
        this.state && !['watching', 'stopped'].includes(this.state.phase)) return;
    if (this.request.id !== 'flash-rebound' && at % 60_000 !== 0) return;
    const proposal = decide(this.cost, this.state?.phase === 'watching' ? this.state.rule : undefined);
    if (proposal.rule && proposal.rule.kind !== 'range' && proposal.rule.eventAt < this.block.from &&
        !(isResearchOnlyStrategy(proposal.rule.kind)&&this.config.marketStrategy)) return;
    const old = this.state;
    if (old?.phase === 'watching') this.update({kind: 'setup', at, decision: proposal});
    else this.state = startWatch(proposal, at, this.policy, old) ?? old;
    if (this.state?.phase !== 'armed') return;
    this.waitingUntil = at + this.latency;
    this.episode = this.state.rule.kind === 'range' ? at : this.state.rule.eventAt;
  }

  finish() {
    if (this.position) {
      this.position.trade.netPct = netPct(this.position.trade.buy, this.last, this.cost, this.cost);
    }
    return this.trades;
  }
}

export class StrategyReplay {
  private readonly context: ReplayContext;
  private readonly runs: {candidate: ReplayCandidate; paths: ReplayPath[]}[];
  readonly observations: SignalDecision[] = [];

  constructor(readonly block: ResearchBlock, market: SymbolInfo, profile: Required<Omit<ResearchInputs, 'endDate'>>,
    candidates: ReplayCandidate[], warmup: Record<Scale, Bar[]>,
    private readonly options?:{config:BotConfig; fixed?:SignalDecision; shadow?:boolean; costPerSidePct:number}) {
    this.context = new ReplayContext(warmup, market);
    this.runs = candidates.map(candidate => ({candidate, paths: options?.shadow ? [] : EXECUTION_SCENARIOS.flatMap(scenario =>
      (['low-first', 'high-first'] as const).map(order =>
        new ReplayPath(order, scenario, candidate.request, profile, market, block, !!candidate.repeat,options?.config,options?.fixed)))}));
  }

  async append(rows: readonly Bar[], signal: AbortSignal, wait: (signal: AbortSignal) => Promise<void>) {
    for (let i = 0; i < rows.length; i++) {
      if (i % 500 === 0) { signal.throwIfAborted(); await yieldTurn(); await wait(signal); }
      const bar = rows[i];
      for (const run of this.runs) for (const path of run.paths) {path.onFixedSignal(bar.t);path.second(bar);}
      if (!this.context.append(bar)) continue;
      const at = bar.t + 1000;
      const market = Number(bar.c);
      for (const {candidate, paths} of this.runs) {
        if(this.options?.shadow){
          if(candidate.request.id==='flash-rebound'||at%60_000===0)
            this.observations.push(this.context.decide(at,this.options.costPerSidePct,candidate.request));
          continue;
        }
        const cached = new Map<string, SignalDecision>();
        const decide: Decider = (cost, frozen) => {
          const key = String(cost) + (frozen?.kind === 'range' ? '|' + frozen.floor + '|' + frozen.ceiling : '');
          const existing = cached.get(key);
          if (existing) return existing;
          const next = this.context.decide(at, cost, candidate.request, frozen);
          cached.set(key, next);
          return next;
        };
        for (const path of paths) path.onClose(at, market, decide);
      }
    }
  }

  contextAtEnd() {
    return this.context.closed;
  }

  summarize(): CandidateReplay[] {
    return this.runs.map(({candidate, paths}) => {
      const scenarios = {} as Record<ResearchScenario, ScenarioReplay>;
      for (const scenario of EXECUTION_SCENARIOS) {
        const [low, high] = paths.filter(path => path.scenario === scenario);
        const a = low.finish(), b = high.finish();
        const lowMetrics = replayMetrics(a, b, low.maxDrawdown, this.block.from, this.block.end);
        const highMetrics = replayMetrics(b, a, high.maxDrawdown, this.block.from, this.block.end);
        const lowIsWorse = (lowMetrics.netMean ?? -Infinity) < (highMetrics.netMean ?? -Infinity) ||
          (lowMetrics.netMean ?? -Infinity) === (highMetrics.netMean ?? -Infinity) && lowMetrics.net + lowMetrics.openNet <= highMetrics.net + highMetrics.openNet;
        scenarios[scenario] = {conservative: lowIsWorse ? lowMetrics : highMetrics,
          favorable: lowIsWorse ? highMetrics : lowMetrics, paths: {'low-first': lowMetrics, 'high-first': highMetrics},
          filtersRejected: Math.max(low.filtersRejected, high.filtersRejected)};
      }
      return {candidate, scenarios};
    });
  }
}

export type { CandidateReplay, ReplayCandidate } from '../shared/strategies/evidence';
