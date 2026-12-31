import { bounds, SCALE_KEYS, type Bar, type Scale, type SnapshotV2 } from './market-snapshot';

export const MARKET_FEATURE_VERSION = 1;
export const OUTCOME_MINUTES = [1, 5, 15, 30, 60] as const;
const pct = (price: number, reference: number) => 100 * (price / reference - 1);
export function returnPct(bars: readonly Bar[], n: number, stepMs: number) {
  const tail = bars.slice(-n - 1);
  if (n < 1 || tail.length !== n + 1 || !contiguous(tail, stepMs)) return null;
  return pct(Number(tail[n].c), Number(tail[0].c));
}
export function contiguous(bars: readonly Bar[], stepMs: number) {
  return bars.every((bar, index) => index === 0 || bar.t === bars[index - 1].t + stepMs);
}
export function amplitude(bars: readonly Bar[]) {
  if (!bars.length) return null;
  return pct(Math.max(...bars.map(bar => Number(bar.h))), Math.min(...bars.map(bar => Number(bar.l))));
}
export function rangePosition(close: number, floor: number, ceiling: number) {
  return ceiling > floor ? (close - floor) / (ceiling - floor) : null;
}
export function dropMeasurement(bars: readonly Bar[], n: number, stepMs: number) {
  const tail = bars.slice(-n);
  if (n < 1 || tail.length !== n || !contiguous(tail, stepMs)) return null;
  const last = tail[n - 1];
  const reference = Math.max(Number(last.o), ...tail.slice(0, -1).map(bar => Number(bar.h)));
  return {dropPct: -pct(Number(last.l), reference), reference};
}
export function dropPct(bars: readonly Bar[], n: number, stepMs: number) {
  return dropMeasurement(bars, n, stepMs)?.dropPct ?? null;
}
export function bounceSince(bars: readonly Bar[], eventAt: number, stepMs: number) {
  const rows = bars.filter(bar => bar.t >= eventAt);
  if (!rows.length || rows[0].t !== eventAt || !contiguous(rows, stepMs)) return null;
  const low = rows.reduce((best, bar) => Number(bar.l) < Number(best.l) ? bar : best);
  return {pct: pct(Number(rows[rows.length - 1].c), Number(low.l)), lowAt: low.t};
}
export function volumeRatio(bars: readonly Bar[], stepMs: number) {
  const tail = bars.slice(-21);
  if (tail.length !== 21 || !contiguous(tail, stepMs)) return null;
  const median = tail.slice(0, 20).map(bar => Number(bar.quoteVolume)).sort((a, b) => a - b);
  const divisor = (median[9] + median[10]) / 2;
  return divisor > 0 ? Number(tail[20].quoteVolume) / divisor : null;
}
export function costFloorPct(entry: number, exit: number) {
  return pct(1 + entry / 100, 1 - exit / 100);
}

export function trend24h(bars: readonly Bar[]) {
  const rows = bars.slice(-288);
  if (rows.length !== 288 || !contiguous(rows, 300_000)) return null;
  let lowerLows = 0, higherHighs = 0;
  let previousLow = 0, previousHigh = 0;
  for (let i = 0; i < 288; i += 48) {
    const block = rows.slice(i, i + 48);
    const low = Math.min(...block.map(bar => Number(bar.l)));
    const high = Math.max(...block.map(bar => Number(bar.h)));
    if (i > 0 && low < previousLow) lowerLows++;
    if (i > 0 && high > previousHigh) higherHighs++;
    previousLow = low;
    previousHigh = high;
  }
  return {lowerLows, higherHighs, returnPct: pct(Number(rows[287].c), Number(rows[0].o))};
}

export function featuresAtDecision(snapshot: SnapshotV2, decisionAt: number, startAt: number, entryCostPct: number, exitCostPct: number) {
  const windows = SCALE_KEYS.map(key => {
    const span = bounds(key, decisionAt);
    const rows = snapshot.series[key].bars.filter(bar => bar.t >= span.from && bar.t + span.stepMs <= decisionAt);
    const endsAtCut = rows.at(-1)?.t === span.toExclusive - span.stepMs;
    const complete = endsAtCut && rows.length === span.expected && contiguous(rows, span.stepMs);
    const current = endsAtCut ? rows : [];
    const low = complete ? Math.min(...rows.map(bar => Number(bar.l))) : null;
    const high = complete ? Math.max(...rows.map(bar => Number(bar.h))) : null;
    const dropBars = key === 'micro' ? 4 : key === 'short' ? 15 : 1;
    return {
      scale: key, ...span, observed: rows.length,
      status: complete ? 'complete' as const : 'INSUFFICIENT_WARMUP' as const,
      returnPct: returnPct(current, 1, span.stepMs),
      amplitudePct: complete ? amplitude(rows) : null,
      position: low !== null && high !== null ? rangePosition(Number(rows.at(-1)!.c), low, high) : null,
      dropBars,
      dropPct: dropPct(current, dropBars, span.stepMs),
      bounce: bounceSince(current, Math.ceil(startAt / span.stepMs) * span.stepMs, span.stepMs),
      volumeRatio: volumeRatio(current, span.stepMs),
    };
  });
  const day = bounds('day', decisionAt);
  const rows = snapshot.series.day.bars.filter(bar => bar.t >= day.from && bar.t + day.stepMs <= decisionAt);
  const trend = trend24h(rows);
  return {
    version: MARKET_FEATURE_VERSION, windows, entryCostPct, exitCostPct, costFloorPct: costFloorPct(entryCostPct, exitCostPct),
    lowerLows: trend?.lowerLows ?? null,
    higherHighs: trend?.higherHighs ?? null,
  };
}

export type OutcomeLevel = 'target' | 'stop' | 'ambiguous' | 'neither';
export type CaseOutcome =
  | {minutes: number; status: 'pending' | 'unavailable'}
  | {minutes: number; status: 'observed'; scale: Scale; stepMs: number; bestPct: number; worstPct: number;
     closePct: number; bestAt: number; worstAt: number; bestAfterMs: number; worstAfterMs: number;
     first: OutcomeLevel; firstAt: number | null; captureIds: string[]};

export function caseOutcomes(captures: readonly SnapshotV2[], at: number, price: number, targetPct: number, stopPct: number): CaseOutcome[] {
  const endOfFollowUp = at + 60 * 60_000;
  const newest = Math.max(...captures.map(capture => capture.asOf));
  const windows = SCALE_KEYS.map(scale => {
    const stepMs = captures[0].series[scale].stepMs;
    const rows = new Map<number, {bar: Bar; captureId: string}>();
    const conflicts = new Set<number>();
    for (const capture of captures) {
      for (const bar of capture.series[scale].bars) {
        if (bar.t < at || bar.t >= endOfFollowUp) continue;
        const previous = rows.get(bar.t)?.bar;
        if (previous && (previous.o !== bar.o || previous.h !== bar.h || previous.l !== bar.l || previous.c !== bar.c)) {
          conflicts.add(bar.t);
        } else if (!previous) {
          rows.set(bar.t, {bar, captureId: capture.id});
        }
      }
    }
    return {scale, stepMs, rows, conflicts};
  });
  return OUTCOME_MINUTES.map((minutes): CaseOutcome => {
    const end = at + minutes * 60_000;
    for (const {scale, stepMs, rows, conflicts} of windows) {
      if (at % stepMs || end % stepMs) continue;
      const bars: Bar[] = [];
      const ids = new Set<string>();
      for (let t = at; t < end; t += stepMs) {
        const row = rows.get(t);
        if (!row || conflicts.has(t)) break;
        bars.push(row.bar);
        ids.add(row.captureId);
      }
      if (!bars.length || bars.length * stepMs !== end - at) continue;
      const high = bars.reduce((best, bar) => Number(bar.h) > Number(best.h) ? bar : best);
      const low = bars.reduce((best, bar) => Number(bar.l) < Number(best.l) ? bar : best);
      const target = (value: string) => pct(Number(value), price) >= targetPct - 1e-10;
      const stop = (value: string) => pct(Number(value), price) <= -stopPct + 1e-10;
      let first: OutcomeLevel = 'neither';
      let firstAt: number | null = null;
      for (const bar of bars) {
        if (target(bar.o)) first = 'target';
        else if (stop(bar.o)) first = 'stop';
        else if (target(bar.h) && stop(bar.l)) first = 'ambiguous';
        else if (target(bar.h)) first = 'target';
        else if (stop(bar.l)) first = 'stop';
        if (first !== 'neither') { firstAt = bar.t; break; }
      }
      return {minutes, status: 'observed', scale, stepMs, bestPct: pct(Number(high.h), price), worstPct: pct(Number(low.l), price),
        closePct: pct(Number(bars.at(-1)!.c), price), bestAt: high.t, worstAt: low.t, bestAfterMs: high.t - at, worstAfterMs: low.t - at,
        first, firstAt, captureIds: [...ids]};
    }
    return {minutes, status: newest < end ? 'pending' : 'unavailable'};
  });
}
