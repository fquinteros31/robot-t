import Decimal from 'decimal.js';
import type { Bar, Scale, Series, SnapshotV2 } from './market-snapshot';
import { SCALE_KEYS } from './market-bars';

export type SnapshotQuality = 'complete' | 'partial' | 'unavailable';

export interface PriceMove {
  /** Variación porcentual entre los dos cierres. */
  pct: number;
  fromAt: number;
  toAt: number;
  durationMs: number;
  fromClose: string;
  toClose: string;
}

export interface MicroReturnSummary {
  minutes: 1 | 3 | 5;
  steps: 4 | 12 | 20;
  windows: number;
  maxRise: PriceMove | null;
  maxFall: PriceMove | null;
}

export interface ScaleSummary {
  key: Scale;
  status: Series['status'];
  complete: boolean;
  stepMs: number;
  from: number;
  toExclusive: number;
  expected: number;
  observed: number;
  gaps: number;
  /** Fracción observada/esperada entre 0 y 1. */
  coverage: number;
  firstAt: number | null;
  lastAt: number | null;
  open: string | null;
  close: string | null;
  high: string | null;
  low: string | null;
  changePct: number | null;
  amplitudePct: number | null;
  baseVolume: string | null;
  quoteVolume: string | null;
  takerBuyBase: string | null;
  takerBuyQuote: string | null;
  trades: number | null;
  takerBuyPct: number | null;
  /** Peor caída porcentual entre cierres desde el mayor cierre anterior (incluida la apertura). <= 0. */
  worstDrawdownPct: number | null;
  maxRise: PriceMove | null;
  maxFall: PriceMove | null;
  microReturns: MicroReturnSummary[];
}

export interface SnapshotCountEntry {
  bars: number;
  expected: number;
  gaps: number;
  status: Series['status'];
}

export type SnapshotCounts = Record<Scale, SnapshotCountEntry>;

export interface SnapshotSummary {
  id: string;
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  asOf: number;
  generatedAt: number;
  clockSource: SnapshotV2['clockSource'];
  catalogAt: number;
  series: Record<Scale, ScaleSummary>;
  completeCount: number;
  partialCount: number;
  unavailableCount: number;
  warnings: SnapshotV2['warnings'];
}

const MICRO_RETURN_HORIZONS = [
  { minutes: 1, steps: 4 },
  { minutes: 3, steps: 12 },
  { minutes: 5, steps: 20 },
] as const satisfies readonly { minutes: 1 | 3 | 5; steps: 4 | 12 | 20 }[];

function decimal(value: string): Decimal {
  return new Decimal(value);
}

function canonical(value: Decimal): string {
  return value.toFixed();
}

function finiteOrNull(value: Decimal): number | null {
  if (!value.isFinite()) return null;
  const number = value.toNumber();
  return Number.isFinite(number) ? number : null;
}

function changePct(from: Decimal | string, to: Decimal | string): number | null {
  const base = from instanceof Decimal ? from : decimal(from);
  const end = to instanceof Decimal ? to : decimal(to);
  if (base.isZero()) return null;
  return finiteOrNull(end.div(base).minus(1).times(100));
}

function isContiguous(bars: readonly Bar[], start: number, end: number, stepMs: number): boolean {
  for (let index = start + 1; index <= end; index++) {
    if (bars[index].t - bars[index - 1].t !== stepMs) return false;
  }
  return true;
}

function moveBetween(
  bars: readonly Bar[],
  fromIndex: number,
  toIndex: number,
  stepMs: number,
): PriceMove | null {
  if (fromIndex < 0 || toIndex >= bars.length || fromIndex >= toIndex) return null;
  if (!isContiguous(bars, fromIndex, toIndex, stepMs)) return null;
  const fromClose = canonical(decimal(bars[fromIndex].c));
  const toClose = canonical(decimal(bars[toIndex].c));
  const pct = changePct(fromClose, toClose);
  if (pct === null) return null;
  const fromAt = bars[fromIndex].t;
  const toAt = bars[toIndex].t;
  return {pct, fromAt, toAt, durationMs: toAt - fromAt, fromClose, toClose};
}

function extremeMoves(
  bars: readonly Bar[],
  stepMs: number,
  steps: number,
): {windows: number; maxRise: PriceMove | null; maxFall: PriceMove | null} {
  let maxRise: PriceMove | null = null;
  let maxFall: PriceMove | null = null;
  let windows = 0;
  for (let index = steps; index < bars.length; index++) {
    const move = moveBetween(bars, index - steps, index, stepMs);
    if (!move) continue;
    windows++;
    if (!maxRise || move.pct > maxRise.pct) maxRise = move;
    if (!maxFall || move.pct < maxFall.pct) maxFall = move;
  }
  return {windows, maxRise, maxFall};
}

function emptySummary(series: Series): ScaleSummary {
  const observed = series.bars.length;
  const coverage = series.expected > 0 ? Math.min(1, Math.max(0, observed / series.expected)) : 0;
  return {
    key: series.key,
    status: series.status,
    complete: false,
    stepMs: series.stepMs,
    from: series.from,
    toExclusive: series.toExclusive,
    expected: series.expected,
    observed,
    gaps: series.gaps.length,
    coverage,
    firstAt: null,
    lastAt: null,
    open: null,
    close: null,
    high: null,
    low: null,
    changePct: null,
    amplitudePct: null,
    baseVolume: null,
    quoteVolume: null,
    takerBuyBase: null,
    takerBuyQuote: null,
    trades: null,
    takerBuyPct: null,
    worstDrawdownPct: null,
    maxRise: null,
    maxFall: null,
    microReturns: [],
  };
}

export function summarizeScale(series: Series): ScaleSummary {
  const summary = emptySummary(series);
  const bars = series.bars;
  if (!bars.length) return summary;

  const first = bars[0];
  const last = bars[bars.length - 1];
  summary.firstAt = first.t;
  summary.lastAt = last.t;

  let high = decimal(first.h);
  let low = decimal(first.l);
  for (const bar of bars) {
    const barHigh = decimal(bar.h);
    const barLow = decimal(bar.l);
    if (barHigh.gt(high)) high = barHigh;
    if (barLow.lt(low)) low = barLow;
  }
  summary.open = canonical(decimal(first.o));
  summary.close = canonical(decimal(last.c));
  summary.high = canonical(high);
  summary.low = canonical(low);

  const complete = series.status === 'complete' && series.gaps.length === 0 && bars.length === series.expected;
  summary.complete = complete;
  if (!complete) return summary;

  summary.changePct = changePct(summary.open, summary.close);
  summary.amplitudePct = changePct(summary.low, summary.high);

  let baseVolume = new Decimal(0);
  let quoteVolume = new Decimal(0);
  let takerBuyBase = new Decimal(0);
  let takerBuyQuote = new Decimal(0);
  let trades = 0;
  for (const bar of bars) {
    baseVolume = baseVolume.plus(bar.baseVolume);
    quoteVolume = quoteVolume.plus(bar.quoteVolume);
    takerBuyBase = takerBuyBase.plus(bar.takerBuyBase);
    takerBuyQuote = takerBuyQuote.plus(bar.takerBuyQuote);
    trades += bar.trades;
  }
  summary.baseVolume = canonical(baseVolume);
  summary.quoteVolume = canonical(quoteVolume);
  summary.takerBuyBase = canonical(takerBuyBase);
  summary.takerBuyQuote = canonical(takerBuyQuote);
  summary.trades = Number.isSafeInteger(trades) ? trades : null;
  if (!quoteVolume.isZero()) {
    summary.takerBuyPct = finiteOrNull(takerBuyQuote.div(quoteVolume).times(100));
  }

  let peak = decimal(first.o);
  let worst = new Decimal(0);
  for (const bar of bars) {
    const close = decimal(bar.c);
    if (!peak.isZero()) {
      const drawdown = close.div(peak).minus(1).times(100);
      if (drawdown.lt(worst)) worst = drawdown;
    }
    if (close.gt(peak)) peak = close;
  }
  summary.worstDrawdownPct = finiteOrNull(worst);

  const baseMoves = extremeMoves(bars, series.stepMs, 1);
  summary.maxRise = baseMoves.maxRise;
  summary.maxFall = baseMoves.maxFall;

  if (series.key === 'micro') {
    summary.microReturns = MICRO_RETURN_HORIZONS.map(horizon => {
      const moves = extremeMoves(bars, series.stepMs, horizon.steps);
      return {
        minutes: horizon.minutes,
        steps: horizon.steps,
        windows: moves.windows,
        maxRise: moves.maxRise,
        maxFall: moves.maxFall,
      };
    });
  }
  return summary;
}

export function snapshotCounts(snapshot: SnapshotV2): SnapshotCounts {
  const counts = {} as SnapshotCounts;
  for (const key of SCALE_KEYS) {
    const series = snapshot.series[key];
    counts[key] = {
      bars: series.bars.length,
      expected: series.expected,
      gaps: series.gaps.length,
      status: series.status,
    };
  }
  return counts;
}

export function snapshotQuality(snapshot: SnapshotV2): SnapshotQuality {
  const series = SCALE_KEYS.map(key => snapshot.series[key]);
  if (series.every(item => item.status === 'complete' && item.gaps.length === 0)) return 'complete';
  if (series.every(item => item.bars.length === 0)) return 'unavailable';
  return 'partial';
}

export function summarizeSnapshot(snapshot: SnapshotV2): SnapshotSummary {
  const series = {} as Record<Scale, ScaleSummary>;
  let completeCount = 0;
  let partialCount = 0;
  let unavailableCount = 0;
  for (const key of SCALE_KEYS) {
    const summary = summarizeScale(snapshot.series[key]);
    series[key] = summary;
    if (summary.status === 'unavailable') unavailableCount++;
    else if (summary.complete) completeCount++;
    else partialCount++;
  }
  return {
    id: snapshot.id,
    symbol: snapshot.symbol,
    baseAsset: snapshot.baseAsset,
    quoteAsset: snapshot.quoteAsset,
    asOf: snapshot.asOf,
    generatedAt: snapshot.generatedAt,
    clockSource: snapshot.clockSource,
    catalogAt: snapshot.catalogAt,
    series,
    completeCount,
    partialCount,
    unavailableCount,
    warnings: snapshot.warnings.map(warning =>
      warning.scale === undefined
        ? {code: warning.code, message: warning.message}
        : {code: warning.code, scale: warning.scale, message: warning.message},
    ),
  };
}
