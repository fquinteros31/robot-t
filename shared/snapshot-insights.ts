import { z } from 'zod';
import type { Bar, SnapshotV2 } from './market-snapshot';

const STEP = 15_000;
const HORIZON = 120; // 30 minutes
const targets = [0.5, 1, 2, 3];
const round = (value: number) => Number(value.toFixed(6));
const change = (price: number, from: number) => (price / from - 1) * 100;
const time = z.number().int().positive().max(8_640_000_000_000_000);
const price = z.number().finite().positive().max(1e100).min(1e-100);
const levels = z.array(z.tuple([price, price])).min(1).max(100);
export const bookSchema = z.object({ observedAt: time, bids: levels, asks: levels }).strict().refine(book =>
  book.bids[0][0] < book.asks[0][0] &&
  book.bids.every(([p], i) => !i || book.bids[i - 1][0] > p) &&
  book.asks.every(([p], i) => !i || book.asks[i - 1][0] < p));
export type DepthBook = z.infer<typeof bookSchema>;
const inputsSchema = z.object({
  book: bookSchema.nullable(),
  previousQuotes: z.array(z.tuple([time, price, price])).max(95),
  btcMinutes: z.array(z.tuple([time, price, price])).max(720),
  extended: z.boolean(),
  earlierBars: z.array(z.unknown()).max(1920),
}).strict();
export type InsightInputs = Omit<z.infer<typeof inputsSchema>, 'earlierBars'> & { earlierBars: Bar[] };
export const emptyInputs = (): InsightInputs => ({
  book: null, previousQuotes: [], btcMinutes: [], extended: false, earlierBars: [],
});

function walk(levels: number[][], amount: number, buy: boolean) {
  let quote = 0, base = 0, left = amount;
  for (const [p, q] of levels) {
    const available = buy ? p * q : q;
    const used = Math.min(left, available);
    quote += buy ? used : used * p;
    base += buy ? used / p : used;
    left -= used;
    if (left <= amount * 1e-12) return {base, quote, average: quote / base};
  }
  return null;
}

function liquidity(book: DepthBook) {
  const bid = book.bids[0][0], ask = book.asks[0][0];
  const depth = (rows: number[][]) => rows.reduce((sum, [p, qty]) => sum + p * qty, 0);
  return {
    bid, ask, spreadPct: round(200 * (ask - bid) / (ask + bid)),
    bidDepthQuote: depth(book.bids), askDepthQuote: depth(book.asks),
    sizes: [25, 100, 500, 1000].map(quoteAmount => {
      const buy = walk(book.asks, quoteAmount, true);
      const sell = buy && walk(book.bids, buy.base, false);
      return {
        quoteAmount, buyAverage: buy?.average ?? null, sellAverage: sell?.average ?? null,
        buySlippagePct: buy && round(change(buy.average, ask)),
        sellSlippagePct: sell && round(-change(sell.average, bid)),
        roundTripCostPct: sell && round(-change(sell.quote, quoteAmount)),
      };
    }),
  };
}

function activity(rows: Bar[], minutes: number) {
  const empty = rows.filter(row => !row.trades).length;
  const volume = rows.reduce((total, row) => total + Number(row.quoteVolume), 0);
  return {
    minutes, expected: minutes * 4, observed: rows.length,
    empty, emptyPct: rows.length ? round(100 * empty / rows.length) : null,
    trades: rows.reduce((total, row) => total + row.trades, 0),
    quoteVolume: volume,
    takerBuyPct: volume ? round(100 * rows.reduce((total, row) => total + Number(row.takerBuyQuote), 0) / volume) : null,
  };
}

// Historical envelopes only. A low and a rebound in the same candle have no known order.
function episode(rows: Bar[], start: number, reference: number, end: number, afterBreak: boolean) {
  let trough = start;
  const deadline = Math.min(end, start + HORIZON + 1);
  let confirmed = -1;
  for (let i = start + 1; i < deadline; i++) {
    if (!rows[i].trades) continue;
    if (Number(rows[i].l) < Number(rows[trough].l)) trough = i;
    else if (change(Number(rows[i].h), Number(rows[trough].l)) >= 0.5 - 1e-9) {
      confirmed = i;
      break;
    }
  }
  const low = Number(rows[trough].l);
  const elapsed = (i: number) => (i - trough) * 15;
  const hits = targets.map(pct => ({pct, seconds: null as number | null}));
  let peak = low, peakIndex = trough;
  let retest: number | null = null, broken: number | null = null;
  let retestPeak = 0;
  let ambiguous = false;
  const until = confirmed < 0 ? deadline : Math.min(end, trough + HORIZON + 1);
  // Even an unconfirmed episode can reach a small peak before the observation ends.
  for (let i = trough + 1; i < until; i++) {
    const row = rows[i];
    if (!row.trades) continue;
    const l = Number(row.l), h = Number(row.h);
    if (l < low) {
      broken = i;
      ambiguous = h > peak;
      break;
    }
    if (retest !== null) retestPeak = Math.max(retestPeak, h);
    else if (confirmed >= 0 && i > confirmed && l <= low * 1.002) retest = i;
    if (h > peak) { peak = h; peakIndex = i; }
    for (const hit of hits) if (hit.seconds === null && change(h, low) >= hit.pct - 1e-9) hit.seconds = elapsed(i);
  }
  const last = broken ?? until - 1;
  const result = {
    cause: afterBreak ? 'lower-low' : 'drop',
    triggerAt: rows[start].t, reference, triggerLow: Number(rows[start].l),
    dropPct: round(-change(Number(rows[start].l), reference)),
    lowAt: rows[trough].t, low, extraDropPct: round(-change(low, Number(rows[start].l))),
    peak, peakPct: round(change(peak, low)), peakSeconds: elapsed(peakIndex), hits,
    roomAfterTrailing: [0.3, 0.5, 0.7].map(trailingPct => ({
      trailingPct, remainingPct: change(peak, low) >= trailingPct - 1e-9
        ? round(change(peak, low * (1 + trailingPct / 100))) : null,
    })),
    retestSeconds: retest === null ? null : elapsed(retest),
    retestPrice: retest === null ? null : Number(rows[retest].l),
    reboundAfterRetestPct: retest === null || !retestPeak ? null :
      round(Math.max(0, change(retestPeak, Number(rows[retest].l)))),
    breakSeconds: broken === null ? null : elapsed(broken),
    breakAfterPeakSeconds: broken === null ? null : (broken - peakIndex) * 15,
    breakPrice: broken === null ? null : Number(rows[broken].l),
    ambiguousBreakBar: ambiguous, observedSeconds: elapsed(last),
    end: broken !== null ? 'break' : elapsed(last) === 1800 ? 'horizon' :
      confirmed < 0 && deadline === start + HORIZON + 1 ? 'confirmation-timeout' : 'cut-or-gap',
  };
  return {result, broken, next: confirmed < 0 ? deadline : confirmed + 1};
}

function rebounds(rows: Bar[]) {
  const events: ReturnType<typeof episode>['result'][] = [];
  for (let from = 0, end = 0; from < rows.length; from = end) {
    end = from + 1;
    while (end < rows.length && rows[end].t === rows[end - 1].t + STEP) end++;
    let pendingBreak: number | null = null, firstPeak = from;
    for (let i = from; i < end; i++) {
      if (!rows[i].trades) continue;
      let reference = Number(rows[i].o);
      for (let k = Math.max(firstPeak, i - 59); k < i; k++) {
        if (rows[k].trades) reference = Math.max(reference, Number(rows[k].h));
      }
      if (i === pendingBreak) {
        reference = events[events.length - 1].low;
      } else if (change(Number(rows[i].l), reference) > -1 + 1e-9) continue;
      const event = episode(rows, i, reference, end, i === pendingBreak);
      events.push(event.result);
      pendingBreak = event.broken;
      if (pendingBreak !== null) i = pendingBreak - 1;
      else {
        i = Math.max(i, event.next - 1);
        firstPeak = i;
      }
    }
  }
  return events;
}

export function buildInsights(snapshot: Pick<SnapshotV2, 'series'>, inputs: InsightInputs) {
  const {micro, short} = snapshot.series;
  const rows = [...inputs.earlierBars, ...micro.bars];
  const duration = inputs.extended ? 720 : 240;
  const btc = inputs.btcMinutes;
  const lastTrade = [...rows].reverse().find(row => row.trades > 0);
  const comparison = [5, 15, 60, 240, 720].map(minutes => {
    const start = short.toExclusive - minutes * 60_000;
    const segment = short.bars.filter(row => row.t >= start);
    const pairPct = segment.length === minutes ? round(change(Number(segment[minutes - 1].c), Number(segment[0].o))) : null;
    const btcPct = btc.length === 720 ? round(change(btc[719][2], btc[720 - minutes][1])) : null;
    return {minutes, pairPct, btcPct, differencePoints: pairPct !== null && btcPct !== null ? round(pairPct - btcPct) : null};
  });
  return {
    version: 1 as const, inputs, comparison, lastActiveBarAt: lastTrade?.t ?? null,
    activity: [5, 15, 60, 240, ...(inputs.extended ? [720] : [])].map(minutes =>
      activity(rows.filter(row => row.t >= micro.toExclusive - minutes * 60_000), minutes)),
    liquidity: inputs.book && liquidity(inputs.book),
    spreadHistory: inputs.previousQuotes.map(([observedAt, bid, ask]) =>
      ({observedAt, spreadPct: round(200 * (ask - bid) / (bid + ask))})),
    rules: {durationMinutes: duration, lookbackMinutes: 15, dropPct: 1, confirmPct: 0.5, nearLowPct: 0.2, horizonMinutes: 30},
    episodes: rebounds(rows),
  };
}
export type SnapshotInsights = ReturnType<typeof buildInsights>;

// Never trust cached calculations or pass through extra fields from a file.
export function decodeInsights(raw: unknown, snapshot: SnapshotV2, decodeBar: (value: unknown) => Bar | null) {
  if (!raw || typeof raw !== 'object' || !('inputs' in raw)) return null;
  const parsed = inputsSchema.safeParse(raw.inputs);
  if (!parsed.success) return null;
  const {extended, earlierBars, btcMinutes, book, previousQuotes} = parsed.data;
  const {short, micro} = snapshot.series;
  if (book && (snapshot.historical || book.observedAt < snapshot.asOf || book.observedAt > snapshot.generatedAt)) return null;
  if (previousQuotes.some(([at, bid, ask], i) => bid >= ask || at >= snapshot.asOf ||
    (i > 0 && previousQuotes[i - 1][0] >= at))) return null;
  if (btcMinutes.length && (btcMinutes.length !== 720 ||
    btcMinutes.some(([t], i) => t !== short.from + i * 60_000))) return null;
  if (!extended && earlierBars.length) return null;
  const bars: Bar[] = [];
  for (const row of earlierBars) {
    const bar = decodeBar(row);
    if (!bar || bar.t % STEP || bar.t >= micro.from || bar.t < micro.from - 1920 * STEP ||
      (bars.length && bars[bars.length - 1].t >= bar.t)) return null;
    bars.push(bar);
  }
  const result = buildInsights(snapshot, {...parsed.data, earlierBars: bars});
  return sameValues(result, raw) ? result : null;
}

function sameValues(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (!expected || !actual || typeof expected !== 'object' || typeof actual !== 'object' ||
    Array.isArray(expected) !== Array.isArray(actual)) return false;
  return Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) &&
      sameValues(value, (actual as Record<string, unknown>)[key]));
}
