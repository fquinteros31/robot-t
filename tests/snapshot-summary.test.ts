import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bar, Scale, Series, SnapshotV2 } from '../shared/market-snapshot';
import { snapshotCounts, snapshotQuality, summarizeScale, summarizeSnapshot } from '../shared/snapshot-summary';

function closeTo(actual: number | null, expected: number, digits = 9) {
  assert.notEqual(actual, null);
  assert.ok(
    Math.abs(actual! - expected) < 10 ** -digits,
    `expected ${expected}, received ${actual}`,
  );
}

function bar(time: number, close: number, options: Partial<Bar> = {}): Bar {
  const price = String(close);
  return {
    t: time,
    o: price,
    h: String(close + 1),
    l: String(close - 1),
    c: price,
    baseVolume: '1.5',
    quoteVolume: '12.25',
    trades: 2,
    takerBuyBase: '0.4',
    takerBuyQuote: '4',
    ...options,
  };
}

function makeSeries(
  key: Scale,
  bars: Bar[],
  options: {
    expected?: number;
    from?: number;
    stepMs?: number;
    status?: Series['status'];
    gaps?: Series['gaps'];
  } = {},
): Series {
  const stepMs = options.stepMs ?? 15_000;
  const from = options.from ?? 1_000_000;
  const expected = options.expected ?? bars.length;
  return {
    key,
    stepMs,
    source: key === 'micro' ? '1s' : key === 'short' ? '1m' : key === 'day' ? '5m' : key === 'week' ? '1h' : '4h',
    from,
    toExclusive: from + expected * stepMs,
    expected,
    status: options.status ?? 'complete',
    gaps: options.gaps ?? [],
    bars,
  };
}

function makeSnapshot(series: Record<Scale, Series>, id = '11111111-1111-4111-8111-111111111111'): SnapshotV2 {
  const asOf = Date.UTC(2026, 4, 31, 14, 2, 37);
  return {
    version: 2,
    id,
    source: 'binance-spot-public',
    symbol: 'FFUSDT',
    baseAsset: 'FF',
    quoteAsset: 'USDT',
    asOf,
    generatedAt: asOf + 500,
    clockSource: 'exchange',
    catalogAt: asOf - 60_000,
    series,
    warnings: [],
  };
}

test('complete micro summary uses Decimal for amounts and derives finite metrics, drawdown, moves and 1/3/5 min extremes', () => {
  const base = 1_000_000;
  const closes = [100, 110, 100, 120, 90, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118];
  const bars = closes.map((close, index) => {
    if (index === 0) return bar(base + index * 15_000, close, {o: '150', h: '150', l: '99'});
    return bar(base + index * 15_000, close);
  });
  const series = makeSeries('micro', bars, {from: base, expected: 24, stepMs: 15_000});
  const summary = summarizeScale(series);

  assert.equal(summary.key, 'micro');
  assert.equal(summary.complete, true);
  assert.equal(summary.status, 'complete');
  assert.equal(summary.observed, 24);
  assert.equal(summary.expected, 24);
  assert.equal(summary.coverage, 1);
  assert.equal(summary.firstAt, base);
  assert.equal(summary.lastAt, base + 23 * 15_000);
  assert.equal(summary.open, '150');
  assert.equal(summary.close, '118');
  assert.equal(summary.high, '150');
  assert.equal(summary.low, '89');
  closeTo(summary.changePct, 100 * (118 / 150 - 1));
  closeTo(summary.amplitudePct, 100 * (150 / 89 - 1));
  assert.equal(summary.baseVolume, '36');
  assert.equal(summary.quoteVolume, '294');
  assert.equal(summary.takerBuyBase, '9.6');
  assert.equal(summary.takerBuyQuote, '96');
  assert.equal(summary.trades, 48);
  closeTo(summary.takerBuyPct, 100 * 96 / 294);
  // Worst close-to-close drop measured from the initial open 150 down to close 90.
  closeTo(summary.worstDrawdownPct, 100 * (90 / 150 - 1));

  assert.equal(summary.maxRise?.fromAt, base + 2 * 15_000);
  assert.equal(summary.maxRise?.toAt, base + 3 * 15_000);
  assert.equal(summary.maxRise?.durationMs, 15_000);
  closeTo(summary.maxRise?.pct ?? null, 20);
  assert.equal(summary.maxRise?.fromClose, '100');
  assert.equal(summary.maxRise?.toClose, '120');
  assert.equal(summary.maxFall?.fromAt, base + 3 * 15_000);
  assert.equal(summary.maxFall?.toAt, base + 4 * 15_000);
  closeTo(summary.maxFall?.pct ?? null, -25);

  assert.deepEqual(summary.microReturns.map(item => [item.minutes, item.steps, item.windows]), [
    [1, 4, 20],
    [3, 12, 12],
    [5, 20, 4],
  ]);
  const [oneMinute, threeMinutes, fiveMinutes] = summary.microReturns;
  assert.equal(oneMinute.maxRise?.fromAt, base + 4 * 15_000);
  assert.equal(oneMinute.maxRise?.toAt, base + 8 * 15_000);
  assert.equal(oneMinute.maxRise?.durationMs, 60_000);
  closeTo(oneMinute.maxRise?.pct ?? null, 100 * (103 / 90 - 1));
  assert.equal(oneMinute.maxFall?.fromAt, base + 3 * 15_000);
  assert.equal(oneMinute.maxFall?.toAt, base + 7 * 15_000);
  closeTo(oneMinute.maxFall?.pct ?? null, -15);

  assert.equal(threeMinutes.maxRise?.fromAt, base + 4 * 15_000);
  assert.equal(threeMinutes.maxRise?.toAt, base + 16 * 15_000);
  closeTo(threeMinutes.maxRise?.pct ?? null, 100 * (111 / 90 - 1));
  assert.equal(threeMinutes.maxFall?.fromAt, base + 3 * 15_000);
  assert.equal(threeMinutes.maxFall?.toAt, base + 15 * 15_000);
  closeTo(threeMinutes.maxFall?.pct ?? null, 100 * (110 / 120 - 1));

  assert.equal(fiveMinutes.maxRise?.fromAt, base + 2 * 15_000);
  assert.equal(fiveMinutes.maxRise?.toAt, base + 22 * 15_000);
  closeTo(fiveMinutes.maxRise?.pct ?? null, 17);
  assert.equal(fiveMinutes.maxFall?.fromAt, base + 3 * 15_000);
  assert.equal(fiveMinutes.maxFall?.toAt, base + 23 * 15_000);
  closeTo(fiveMinutes.maxFall?.pct ?? null, 100 * (118 / 120 - 1));
});

test('zero quote volume yields null takerBuyPct while observed prices and zero totals remain exact', () => {
  const base = 2_000_000;
  const bars = [
    bar(base, 10, {o: '10', h: '11', l: '9', c: '10', baseVolume: '0', quoteVolume: '0', trades: 0, takerBuyBase: '0', takerBuyQuote: '0'}),
    bar(base + 60_000, 10, {o: '10', h: '10', l: '10', c: '10', baseVolume: '0', quoteVolume: '0', trades: 0, takerBuyBase: '0', takerBuyQuote: '0'}),
  ];
  const series = makeSeries('short', bars, {from: base, expected: 2, stepMs: 60_000});
  const summary = summarizeScale(series);
  assert.equal(summary.complete, true);
  assert.equal(summary.open, '10');
  assert.equal(summary.close, '10');
  assert.equal(summary.changePct, 0);
  closeTo(summary.amplitudePct, 100 * (11 / 9 - 1));
  assert.equal(summary.baseVolume, '0');
  assert.equal(summary.quoteVolume, '0');
  assert.equal(summary.trades, 0);
  assert.equal(summary.takerBuyPct, null);
  assert.equal(summary.worstDrawdownPct, 0);
  assert.equal(summary.maxRise?.pct, 0);
  assert.equal(summary.maxFall?.pct, 0);
  assert.deepEqual(summary.microReturns, []);
});

test('partial and unavailable scales show only observed extremes and coverage, hiding totals, returns and records', () => {
  const base = 3_000_000;
  const step = 300_000;
  const observed = [
    bar(base, 100, {h: '105', l: '95'}),
    bar(base + step, 102, {h: '106', l: '98'}),
    bar(base + 3 * step, 101, {h: '104', l: '97'}),
    bar(base + 4 * step, 103, {h: '107', l: '99'}),
  ];
  const partial = makeSeries('day', observed, {
    from: base,
    expected: 5,
    stepMs: step,
    status: 'partial',
    gaps: [{from: base + 2 * step, toExclusive: base + 3 * step, reason: 'missing'}],
  });
  const summary = summarizeScale(partial);
  assert.equal(summary.complete, false);
  assert.equal(summary.status, 'partial');
  assert.equal(summary.observed, 4);
  assert.equal(summary.expected, 5);
  assert.equal(summary.coverage, 0.8);
  assert.equal(summary.gaps, 1);
  assert.equal(summary.open, '100');
  assert.equal(summary.close, '103');
  assert.equal(summary.high, '107');
  assert.equal(summary.low, '95');
  assert.equal(summary.changePct, null);
  assert.equal(summary.amplitudePct, null);
  assert.equal(summary.baseVolume, null);
  assert.equal(summary.quoteVolume, null);
  assert.equal(summary.takerBuyBase, null);
  assert.equal(summary.takerBuyQuote, null);
  assert.equal(summary.trades, null);
  assert.equal(summary.takerBuyPct, null);
  assert.equal(summary.worstDrawdownPct, null);
  assert.equal(summary.maxRise, null);
  assert.equal(summary.maxFall, null);
  assert.deepEqual(summary.microReturns, []);

  const unavailable = makeSeries('macro', [], {
    from: base,
    expected: 4,
    stepMs: 14_400_000,
    status: 'unavailable',
    gaps: [{from: base, toExclusive: base + 4 * 14_400_000, reason: 'unavailable'}],
  });
  const empty = summarizeScale(unavailable);
  assert.equal(empty.complete, false);
  assert.equal(empty.status, 'unavailable');
  assert.equal(empty.observed, 0);
  assert.equal(empty.coverage, 0);
  assert.equal(empty.gaps, 1);
  assert.equal(empty.open, null);
  assert.equal(empty.close, null);
  assert.equal(empty.high, null);
  assert.equal(empty.low, null);
  assert.equal(empty.changePct, null);
  assert.equal(empty.quoteVolume, null);
  assert.equal(empty.trades, null);
  assert.equal(empty.worstDrawdownPct, null);
  assert.equal(empty.maxRise, null);
  assert.equal(empty.maxFall, null);
  assert.deepEqual(empty.microReturns, []);
});

test('micro extremes never cross a missing step even if a series is marked complete inconsistently', () => {
  const base = 4_000_000;
  const step = 15_000;
  const times = [0, 1, 2, 4, 5, 6].map(index => base + index * step);
  const closes = [100, 100, 100, 1000, 1000, 1000];
  const bars = times.map((time, index) => bar(time, closes[index]));
  const series = makeSeries('micro', bars, {from: base, expected: 6, stepMs: step});
  const summary = summarizeScale(series);
  assert.equal(summary.complete, true);
  assert.equal(summary.maxRise?.pct, 0);
  assert.equal(summary.maxFall?.pct, 0);
  assert.deepEqual(summary.microReturns.map(item => item.windows), [0, 0, 0]);
  assert.ok(summary.microReturns.every(item => item.maxRise === null && item.maxFall === null));
});

test('snapshot summary aggregates A14 states without presenting partial totals as complete', () => {
  const base = 5_000_000;
  const completeDay = makeSeries('day', [
    bar(base, 100, {o: '100', h: '110', l: '90', c: '105'}),
  ], {from: base, expected: 1, stepMs: 300_000});
  const completeWeek = makeSeries('week', [
    bar(base, 200, {o: '200', h: '210', l: '190', c: '205'}),
  ], {from: base, expected: 1, stepMs: 3_600_000});
  const completeMacro = makeSeries('macro', [
    bar(base, 300, {o: '300', h: '310', l: '290', c: '305'}),
  ], {from: base, expected: 1, stepMs: 14_400_000});
  const partialShort = makeSeries('short', [
    bar(base, 100, {o: '100', h: '101', l: '99', c: '100'}),
  ], {
    from: base,
    expected: 2,
    stepMs: 60_000,
    status: 'partial',
    gaps: [{from: base + 60_000, toExclusive: base + 120_000, reason: 'missing'}],
  });
  const unavailableMicro = makeSeries('micro', [], {
    from: base,
    expected: 3,
    stepMs: 15_000,
    status: 'unavailable',
    gaps: [{from: base, toExclusive: base + 45_000, reason: 'unavailable'}],
  });
  const snapshot = makeSnapshot(
    {micro: unavailableMicro, short: partialShort, day: completeDay, week: completeWeek, macro: completeMacro},
    '22222222-2222-4222-8222-222222222222',
  );
  const summary = summarizeSnapshot(snapshot);
  assert.equal(summary.symbol, 'FFUSDT');
  assert.equal(summary.completeCount, 3);
  assert.equal(summary.partialCount, 1);
  assert.equal(summary.unavailableCount, 1);
  assert.equal(summary.series.micro.quoteVolume, null);
  assert.equal(summary.series.short.quoteVolume, null);
  assert.equal(summary.series.day.quoteVolume, '12.25');
  assert.equal(summary.series.week.quoteVolume, '12.25');
  assert.equal(summary.series.macro.quoteVolume, '12.25');
  assert.equal(snapshotQuality(snapshot), 'partial');
  const counts = snapshotCounts(snapshot);
  assert.deepEqual(counts.micro, {bars: 0, expected: 3, gaps: 1, status: 'unavailable'});
  assert.deepEqual(counts.short, {bars: 1, expected: 2, gaps: 1, status: 'partial'});
  assert.deepEqual(counts.day, {bars: 1, expected: 1, gaps: 0, status: 'complete'});

  const allUnavailable = makeSnapshot({
    micro: makeSeries('micro', [], {status: 'unavailable', gaps: [{from: base, toExclusive: base, reason: 'unavailable'}]}),
    short: makeSeries('short', [], {status: 'unavailable', gaps: [{from: base, toExclusive: base, reason: 'unavailable'}]}),
    day: makeSeries('day', [], {status: 'unavailable', gaps: [{from: base, toExclusive: base, reason: 'unavailable'}]}),
    week: makeSeries('week', [], {status: 'unavailable', gaps: [{from: base, toExclusive: base, reason: 'unavailable'}]}),
    macro: makeSeries('macro', [], {status: 'unavailable', gaps: [{from: base, toExclusive: base, reason: 'unavailable'}]}),
  }, '33333333-3333-4333-8333-333333333333');
  assert.equal(snapshotQuality(allUnavailable), 'unavailable');

  const allComplete = makeSnapshot(
    {micro: completeDay, short: completeDay, day: completeDay, week: completeWeek, macro: completeMacro},
    '44444444-4444-4444-8444-444444444444',
  );
  assert.equal(snapshotQuality(allComplete), 'complete');
});
