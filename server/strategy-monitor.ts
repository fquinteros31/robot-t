import type { Bar } from '../shared/market-snapshot';
import { strategyRequest, strategyRule } from '../shared/strategies/config';
import { evaluateStrategy } from '../shared/strategies/registry';
import type { ReadContext, SignalDecision, StrategyId } from '../shared/strategies/types';
import { isResearchOnlyStrategy } from '../shared/strategies/types';
import type { BotConfig, Environment } from '../shared/types';

interface Trade {at: number; price: number; low: number; high: number; exchangeAt: number; gapAt?:number}
interface Minute {bar: Bar; at: number}

export interface ValidatedStrategySource {
  readonly families: readonly StrategyId[];
  context(symbol: string): ReadContext | undefined;
}

/** Isolates quotes and closed-bar observations from order placement. The binary starts with no activated source. */
export class StrategyMonitor {
  private readonly trades = new Map<string, Trade>();
  private readonly minutes = new Map<string, Minute[]>();
  private readonly minuteGaps = new Map<string, number>();
  private readonly tracked = new Set<string>();

  constructor(private source?: ValidatedStrategySource) {}

  canActivate(environment: Environment, kind: StrategyId) {
    return environment === 'demo' && !isResearchOnlyStrategy(kind) && !!this.source?.families.includes(kind);
  }

  canObserve(environment: Environment, kind: StrategyId) {
    return this.canActivate(environment, kind);
  }

  setSource(source?: ValidatedStrategySource) {
    this.source = source;
    // A change of source cannot preserve freshness or coverage of a previous feed.
    this.trades.clear();
    this.minutes.clear();
    this.minuteGaps.clear();
  }

  watch(symbols: Iterable<string>) {
    this.tracked.clear();
    for (const symbol of symbols) this.tracked.add(symbol);
    for (const symbol of this.trades.keys()) if (!this.tracked.has(symbol)) this.trades.delete(symbol);
    for (const symbol of this.minutes.keys()) if (!this.tracked.has(symbol)) this.minutes.delete(symbol);
    for (const symbol of this.minuteGaps.keys()) if (!this.tracked.has(symbol)) this.minuteGaps.delete(symbol);
  }

  track(symbol: string) { this.tracked.add(symbol); }

  observeTrade(symbol: string, price: number, exchangeAt: number, at: number) {
    if (!this.tracked.has(symbol) || ![price,exchangeAt,at].every(Number.isFinite) || price <= 0) return;
    const previous = this.trades.get(symbol);
    const low = Math.min(previous?.low ?? price, price);
    const high = Math.max(previous?.high ?? price, price);
    if (previous && exchangeAt < previous.exchangeAt) {
      this.trades.set(symbol, {...previous, low, high});
      return;
    }
    const gapAt=previous&&at-previous.at>5000?at:previous?.gapAt;
    this.trades.set(symbol, {at, price, low, high, exchangeAt,gapAt});
  }

  /** The source must supply real, closed, ordered candles. REST tickers cannot substitute for this. */
  observeClosedMinute(symbol: string, bar: Bar) {
    if (!this.tracked.has(symbol) || !Number.isSafeInteger(bar.t) || bar.t % 60_000 !== 0 ||
        !Number.isFinite(Number(bar.c)) || Number(bar.c) <= 0) return;
    const rows = this.minutes.get(symbol) ?? [];
    const at = bar.t + 60_000;
    const previous=rows.at(-1)?.at;
    if(previous!==undefined){
      if(at<=previous)return;
      if(at-previous>60_000)this.minuteGaps.set(symbol,at);
    }
    rows.push({bar, at});
    this.minutes.set(symbol, rows.slice(-10));
  }

  take(symbol: string, now: number, marketAt=now) {
    const quote = this.trades.get(symbol);
    const context = this.source?.context(symbol);
    if (context?.symbol === symbol && context.at <= marketAt) {
      const minute = context.closed.short;
      const previous = this.minutes.get(symbol)?.at(-1)?.at ?? marketAt - 60_000;
      for (const bar of minute.slice(-12)) if (bar.t + 60_000 > previous && bar.t + 60_000 <= context.at) this.observeClosedMinute(symbol, bar);
    }
    // Leave the observations available until all runs for this symbol have been evaluated.
    const latest = this.minutes.get(symbol)?.at(-1)?.at;
    const healthy = context?.symbol===symbol && marketAt-context.at<=5000 && context.at<=marketAt &&
      latest !== undefined && latest<=marketAt && marketAt-latest<=65_000;
    return {quote, minutes: this.minutes.get(symbol) ?? [], healthy,minuteGapAt:this.minuteGaps.get(symbol)};
  }

  resetExtremes(symbol: string, at: number) {
    const latest = this.trades.get(symbol);
    if (latest?.at === at) this.trades.set(symbol, {...latest, low: latest.price, high: latest.price});
  }

  decision(config: BotConfig, now: number, marketAt=now): SignalDecision | undefined {
    const source = this.source?.context(config.symbol);
    const family = config.marketStrategy;
    const selection = strategyRequest(config);
    if (!source || !family || !selection || source.symbol !== config.symbol || marketAt-source.at>2000 || source.at>marketAt) return;
    const result=evaluateStrategy(source, selection, {frozenRange: strategyRule(family)});
    // Proposal validity is checked against the engine clock; the rule keeps exchange timestamps for evidence.
    const clockOffsetMs=now-marketAt;
    return {...result,decidedAt:result.decidedAt+clockOffsetMs,validUntil:result.validUntil+clockOffsetMs,clockOffsetMs};
  }
}
