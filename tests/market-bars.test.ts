import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  SCALE_KEYS,
  SCALE_SPECS,
  MAX_SNAPSHOT_BYTES,
  bounds,
  aggregate15s,
  buildSeries,
  decodeBar,
  decodeSnapshotV2,
  assertValidSeries,
  type Scale,
  type Bar,
  type Gap,
  type Series,
  type SnapshotV2,
} from '../shared/market-bars';

const H = 3_600_000;
const EXAMPLE_AS_OF = Date.parse('2026-05-31T14:02:37Z');

function iso(t: number): string {
  return new Date(t).toISOString().replace('.000Z', 'Z');
}

function barAt(t: number, overrides: Partial<Bar> = {}): Bar {
  return {
    t,
    o: '100',
    h: '102',
    l: '99',
    c: '101',
    baseVolume: '1',
    quoteVolume: '100',
    trades: 2,
    takerBuyBase: '0.4',
    takerBuyQuote: '40',
    ...overrides,
  };
}

function a01Rows(start: number): Bar[] {
  return Array.from({ length: 15 }, (_, i) => {
    const open = 100 + i;
    return barAt(start + i * 1_000, {
      o: String(open),
      h: String(open + 2),
      l: String(open - 1),
      c: String(open + 1),
      baseVolume: '1',
      quoteVolume: '100',
      trades: 2,
      takerBuyBase: '0.4',
      takerBuyQuote: '40',
    });
  });
}

function block(start: number, base = 100): Bar[] {
  return Array.from({ length: 15 }, (_, i) => {
    const open = base + i;
    return barAt(start + i * 1_000, {
      o: String(open),
      h: String(open + 2),
      l: String(open - 1),
      c: String(open + 1),
      baseVolume: '1',
      quoteVolume: '100',
      trades: 2,
      takerBuyBase: '0.4',
      takerBuyQuote: '40',
    });
  });
}

function fullRows(key: Scale, asOf: number): Bar[] {
  const b = bounds(key, asOf);
  const spec = SCALE_SPECS[key];
  const rows: Bar[] = [];
  if (key === 'micro') {
    for (let t = b.from; t < b.toExclusive; t += spec.sourceStepMs) rows.push(barAt(t));
  } else {
    for (let t = b.from; t < b.toExclusive; t += spec.stepMs) rows.push(barAt(t));
  }
  return rows;
}

function edgeRows(key: Scale, asOf: number): Bar[] {
  const b = bounds(key, asOf);
  const spec = SCALE_SPECS[key];
  if (key === 'micro') {
    const rows: Bar[] = [];
    for (let i = 0; i < 15; i++) {
      rows.push(barAt(b.from + i * 1_000));
      rows.push(barAt(b.toExclusive - b.stepMs + i * 1_000));
      rows.push(barAt(b.toExclusive + i * 1_000));
    }
    return rows;
  }
  return [
    barAt(b.from),
    barAt(b.toExclusive - b.stepMs),
    barAt(b.toExclusive),
    barAt(b.toExclusive + spec.stepMs),
  ];
}

function makeSnapshot(): SnapshotV2 {
  const asOf = EXAMPLE_AS_OF;
  const series = {} as Record<Scale, Series>;
  for (const key of SCALE_KEYS) series[key] = buildSeries(key, asOf, fullRows(key, asOf));
  return {
    version: 2,
    id: randomUUID(),
    source: 'binance-spot-public',
    symbol: 'FFUSDT',
    baseAsset: 'FF',
    quoteAsset: 'USDT',
    asOf,
    generatedAt: asOf + 2_500,
    clockSource: 'exchange',
    catalogAt: asOf - 1_000,
    series,
    warnings: [
      { code: 'CLOCK_EXCHANGE', message: 'Reloj tomado del exchange' },
      { code: 'LATE_FINAL_CANDLE', scale: 'micro', message: 'Tramo final repetido una vez' },
    ],
  };
}

const SNAPSHOT = makeSnapshot();
function snapshotClone(): any {
  return JSON.parse(JSON.stringify(SNAPSHOT));
}

test('A01: agrega 15 filas de 1 s en una vela exacta de 15 s con Decimal y trades seguros', () => {
  const start = Date.UTC(2026, 4, 31, 10, 2, 30);
  const rows = a01Rows(start);
  assert.deepEqual(aggregate15s(start, rows), {
    t: start,
    o: '100',
    h: '116',
    l: '99',
    c: '115',
    baseVolume: '15',
    quoteVolume: '1500',
    trades: 30,
    takerBuyBase: '6',
    takerBuyQuote: '600',
  });

  assert.equal(aggregate15s(start + 1_000, rows), undefined);
  assert.equal(aggregate15s(start, rows.slice(0, 14)), undefined);
  assert.equal(aggregate15s(start, [...rows, barAt(start + 15_000)]), undefined);

  const displaced = [...rows];
  displaced[7] = barAt(start + 8_000);
  assert.equal(aggregate15s(start, displaced), undefined);

  const invalid = [...rows];
  invalid[3] = barAt(start + 3_000, { h: '100.5' });
  assert.equal(aggregate15s(start, invalid), undefined);

  const decimalRows = Array.from({ length: 15 }, (_, i) => barAt(start + i * 1_000, {
    baseVolume: '0.1',
    quoteVolume: '0.2',
    takerBuyBase: '0.05',
    takerBuyQuote: '0.1',
    trades: 0,
  }));
  const decimalBar = aggregate15s(start, decimalRows);
  assert.ok(decimalBar);
  assert.equal(decimalBar.baseVolume, '1.5');
  assert.equal(decimalBar.quoteVolume, '3');
  assert.equal(decimalBar.takerBuyBase, '0.75');
  assert.equal(decimalBar.takerBuyQuote, '1.5');
  assert.equal(decimalBar.trades, 0);

  const overflow = [...rows];
  overflow[0] = { ...overflow[0], trades: Number.MAX_SAFE_INTEGER };
  overflow[1] = { ...overflow[1], trades: 1 };
  assert.equal(aggregate15s(start, overflow), undefined);
});

test('A02: hueco en el segundo 7 no desplaza el siguiente bloque de 15 s', () => {
  const from = bounds('micro', EXAMPLE_AS_OF).from;
  const rows = [...block(from, 100).filter((_, i) => i !== 7), ...block(from + 15_000, 200)];
  const series = buildSeries('micro', EXAMPLE_AS_OF, rows);

  assert.equal(series.status, 'partial');
  assert.equal(series.bars.length, 1);
  assert.equal(series.bars[0].t, from + 15_000);
  assert.deepEqual(series.gaps[0], { from, toExclusive: from + 15_000, reason: 'missing' });
  assert.deepEqual(series.gaps[1], {
    from: from + 30_000,
    toExclusive: series.toExclusive,
    reason: 'missing',
  });
  assertValidSeries(series);
});

test('A02: duplicado idéntico no altera totales y duplicado contradictorio marca conflicto', () => {
  const from = bounds('micro', EXAMPLE_AS_OF).from;
  const first = block(from, 100);
  const second = block(from + 15_000, 200);

  const identical = buildSeries('micro', EXAMPLE_AS_OF, [...first, ...second, first[7]]);
  assert.equal(identical.status, 'partial');
  assert.equal(identical.bars.length, 2);
  assert.equal(identical.bars[0].t, from);
  assert.equal(identical.bars[0].o, '100');
  assert.equal(identical.bars[0].h, '116');
  assert.equal(identical.bars[0].l, '99');
  assert.equal(identical.bars[0].c, '115');
  assert.equal(identical.bars[0].baseVolume, '15');
  assert.equal(identical.bars[0].quoteVolume, '1500');
  assert.equal(identical.bars[0].trades, 30);
  assert.equal(identical.bars[0].takerBuyBase, '6');
  assert.equal(identical.bars[0].takerBuyQuote, '600');
  assert.equal(identical.bars[1].t, from + 15_000);
  assert.equal(identical.gaps[0].from, from + 30_000);

  const conflictingRows = [...first, ...second, { ...first[7], h: '110' }];
  const conflicting = buildSeries('micro', EXAMPLE_AS_OF, conflictingRows);
  assert.equal(conflicting.status, 'partial');
  assert.equal(conflicting.bars.length, 1);
  assert.equal(conflicting.bars[0].t, from + 15_000);
  assert.deepEqual(conflicting.gaps[0], { from, toExclusive: from + 15_000, reason: 'conflict' });
  assertValidSeries(conflicting);

  const shortFrom = bounds('short', EXAMPLE_AS_OF).from;
  const nativeRows = [
    barAt(shortFrom),
    barAt(shortFrom),
    { ...barAt(shortFrom), h: '103' },
    barAt(shortFrom + 60_000),
  ];
  const native = buildSeries('short', EXAMPLE_AS_OF, nativeRows);
  assert.equal(native.bars.length, 1);
  assert.equal(native.bars[0].t, shortFrom + 60_000);
  assert.deepEqual(native.gaps[0], {
    from: shortFrom,
    toExclusive: shortFrom + 60_000,
    reason: 'conflict',
  });

  const identicalNative = buildSeries('short', EXAMPLE_AS_OF, [
    barAt(shortFrom), barAt(shortFrom), barAt(shortFrom + 60_000),
  ]);
  assert.equal(identicalNative.bars.length, 2);
  assert.equal(identicalNative.bars[0].t, shortFrom);
  assert.equal(identicalNative.bars[0].trades, 2);
});

test('A03: bordes exactos UTC y 960/720/288/168/366 velas en el ejemplo', () => {
  assert.deepEqual(bounds('micro', EXAMPLE_AS_OF), {
    from: Date.parse('2026-05-31T10:02:30Z'),
    toExclusive: Date.parse('2026-05-31T14:02:30Z'),
    stepMs: 15_000,
    expected: 960,
  });
  assert.deepEqual(bounds('short', EXAMPLE_AS_OF), {
    from: Date.parse('2026-05-31T02:02:00Z'),
    toExclusive: Date.parse('2026-05-31T14:02:00Z'),
    stepMs: 60_000,
    expected: 720,
  });
  assert.deepEqual(bounds('day', EXAMPLE_AS_OF), {
    from: Date.parse('2026-05-30T14:00:00Z'),
    toExclusive: Date.parse('2026-05-31T14:00:00Z'),
    stepMs: 300_000,
    expected: 288,
  });
  assert.deepEqual(bounds('week', EXAMPLE_AS_OF), {
    from: Date.parse('2026-05-24T14:00:00Z'),
    toExclusive: Date.parse('2026-05-31T14:00:00Z'),
    stepMs: H,
    expected: 168,
  });
  assert.deepEqual(bounds('macro', EXAMPLE_AS_OF), {
    from: Date.parse('2026-03-31T12:00:00Z'),
    toExclusive: Date.parse('2026-05-31T12:00:00Z'),
    stepMs: 4 * H,
    expected: 366,
  });

  const expectedCounts: Record<Scale, number> = {
    micro: 960, short: 720, day: 288, week: 168, macro: 366,
  };
  for (const key of SCALE_KEYS) {
    const series = SNAPSHOT.series[key];
    const b = bounds(key, EXAMPLE_AS_OF);
    assert.equal(series.expected, expectedCounts[key]);
    assert.equal(series.status, 'complete');
    assert.equal(series.gaps.length, 0);
    assert.equal(series.bars.length, expectedCounts[key]);
    assert.equal(series.bars[0].t, b.from);
    assert.equal(series.bars[series.bars.length - 1].t + b.stepMs, b.toExclusive);
    assert.ok(b.toExclusive <= EXAMPLE_AS_OF);
    assertValidSeries(series);
  }
});

test('A03: nunca se incluye la vela en curso ni filas fuera de la ventana', () => {
  for (const key of SCALE_KEYS) {
    const b = bounds(key, EXAMPLE_AS_OF);
    const series = buildSeries(key, EXAMPLE_AS_OF, edgeRows(key, EXAMPLE_AS_OF));
    assert.equal(series.bars.length, 2);
    assert.equal(series.bars[0].t, b.from);
    assert.equal(series.bars[1].t, b.toExclusive - b.stepMs);
    assert.equal(series.bars[1].t + series.stepMs, b.toExclusive);
    assert.ok(b.toExclusive <= EXAMPLE_AS_OF);
    assert.ok(series.bars.every(bar => bar.t < b.toExclusive));
    assertValidSeries(series);
  }
});

test('A03: fin de mes, febrero bisiesto y cambios de hora de Chile en UTC', () => {
  const leapEnd = Date.parse('2024-04-30T12:00:00Z');
  assert.deepEqual(bounds('macro', leapEnd), {
    from: Date.parse('2024-02-29T12:00:00Z'),
    toExclusive: leapEnd,
    stepMs: 4 * H,
    expected: 366,
  });

  assert.equal(
    bounds('macro', Date.parse('2025-04-30T12:00:00Z')).from,
    Date.parse('2025-02-28T12:00:00Z'),
  );
  assert.equal(
    bounds('macro', Date.parse('2026-03-31T12:00:00Z')).from,
    Date.parse('2026-01-31T12:00:00Z'),
  );

  // Chile vuelve a UTC-4 el 2026-04-05 a las 03:00 UTC.
  const dstEnd = Date.parse('2026-04-05T03:12:34Z');
  assert.equal(iso(bounds('micro', dstEnd).toExclusive), '2026-04-05T03:12:30Z');
  assert.equal(iso(bounds('micro', dstEnd).from), '2026-04-04T23:12:30Z');
  assert.equal(iso(bounds('short', dstEnd).toExclusive), '2026-04-05T03:12:00Z');
  assert.equal(iso(bounds('short', dstEnd).from), '2026-04-04T15:12:00Z');
  assert.equal(iso(bounds('day', dstEnd).toExclusive), '2026-04-05T03:10:00Z');
  assert.equal(iso(bounds('day', dstEnd).from), '2026-04-04T03:10:00Z');
  assert.equal(iso(bounds('week', dstEnd).toExclusive), '2026-04-05T03:00:00Z');
  assert.equal(iso(bounds('week', dstEnd).from), '2026-03-29T03:00:00Z');
  assert.equal(iso(bounds('macro', dstEnd).toExclusive), '2026-04-05T00:00:00Z');
  assert.equal(iso(bounds('macro', dstEnd).from), '2026-02-05T00:00:00Z');
  assert.equal(bounds('macro', dstEnd).expected, 354);

  // Chile pasa a UTC-3 el 2026-09-06 a las 04:00 UTC.
  const dstStart = Date.parse('2026-09-06T04:12:30Z');
  assert.equal(iso(bounds('micro', dstStart).toExclusive), '2026-09-06T04:12:30Z');
  assert.equal(iso(bounds('short', dstStart).toExclusive), '2026-09-06T04:12:00Z');
  assert.equal(iso(bounds('day', dstStart).toExclusive), '2026-09-06T04:10:00Z');
  assert.equal(iso(bounds('week', dstStart).toExclusive), '2026-09-06T04:00:00Z');
  assert.equal(iso(bounds('macro', dstStart).toExclusive), '2026-09-06T04:00:00Z');

  for (const asOf of [dstEnd, dstStart]) {
    for (const key of SCALE_KEYS) {
      const b = bounds(key, asOf);
      const series = buildSeries(key, asOf, edgeRows(key, asOf));
      assert.equal(series.bars[0].t, b.from);
      assert.equal(series.bars[series.bars.length - 1].t, b.toExclusive - b.stepMs);
      assert.equal(series.bars[series.bars.length - 1].t + b.stepMs, b.toExclusive);
      assert.ok(b.toExclusive <= asOf);
      assertValidSeries(series);
    }
  }
});

test('buildSeries rellena la cuadrícula, une huecos por razón y acepta problemas externos', () => {
  const b = bounds('short', EXAMPLE_AS_OF);
  const before = buildSeries('short', EXAMPLE_AS_OF, [], [
    { from: b.from, toExclusive: b.from + 120_000, reason: 'beforeListing' },
  ]);
  assert.equal(before.status, 'unavailable');
  assert.equal(before.bars.length, 0);
  assert.deepEqual(before.gaps[0], {
    from: b.from,
    toExclusive: b.from + 120_000,
    reason: 'beforeListing',
  });
  assert.deepEqual(before.gaps[1], {
    from: b.from + 120_000,
    toExclusive: before.toExclusive,
    reason: 'missing',
  });
  assertValidSeries(before);

  const m = bounds('micro', EXAMPLE_AS_OF);
  const twoBlocks = [...block(m.from, 100), ...block(m.from + 15_000, 200)];
  const merged = buildSeries('micro', EXAMPLE_AS_OF, twoBlocks, [
    { from: m.from + 30_000, toExclusive: m.from + 45_000, reason: 'unavailable' },
    { from: m.from + 45_000, toExclusive: m.from + 60_000, reason: 'unavailable' },
  ]);
  assert.equal(merged.bars.length, 2);
  assert.deepEqual(merged.gaps[0], {
    from: m.from + 30_000,
    toExclusive: m.from + 60_000,
    reason: 'unavailable',
  });
  assert.deepEqual(merged.gaps[1], {
    from: m.from + 60_000,
    toExclusive: merged.toExclusive,
    reason: 'missing',
  });
  assertValidSeries(merged);

  const missingSeven = block(m.from, 100).filter((_, i) => i !== 7);
  const externalUnaligned = buildSeries('micro', EXAMPLE_AS_OF, [
    ...missingSeven,
    ...block(m.from + 15_000, 200),
  ], [
    { from: m.from + 7_000, toExclusive: m.from + 8_000, reason: 'unavailable' },
  ]);
  assert.equal(externalUnaligned.bars.length, 1);
  assert.equal(externalUnaligned.bars[0].t, m.from + 15_000);
  assert.deepEqual(externalUnaligned.gaps[0], {
    from: m.from,
    toExclusive: m.from + 15_000,
    reason: 'unavailable',
  });

  const invalidRows = block(m.from, 100);
  invalidRows[7] = barAt(m.from + 7_000, { h: '100' });
  const invalid = buildSeries('micro', EXAMPLE_AS_OF, invalidRows);
  assert.equal(invalid.bars.length, 0);
  assert.equal(invalid.status, 'unavailable');
  assert.deepEqual(invalid.gaps[0], {
    from: m.from,
    toExclusive: m.from + 15_000,
    reason: 'invalid',
  });

  const overflowRows = block(m.from, 100);
  overflowRows[0] = { ...overflowRows[0], trades: Number.MAX_SAFE_INTEGER };
  overflowRows[1] = { ...overflowRows[1], trades: 1 };
  const overflow = buildSeries('micro', EXAMPLE_AS_OF, overflowRows);
  assert.equal(overflow.bars.length, 0);
  assert.equal(overflow.gaps[0].reason, 'invalid');
});

test('buildSeries acepta velas con cero operaciones y volúmenes cero como cobertura', () => {
  const b = bounds('short', EXAMPLE_AS_OF);
  const zero = barAt(b.from, {
    baseVolume: '0',
    quoteVolume: '0',
    trades: 0,
    takerBuyBase: '0',
    takerBuyQuote: '0',
  });
  const series = buildSeries('short', EXAMPLE_AS_OF, [zero]);
  assert.equal(series.status, 'partial');
  assert.equal(series.bars.length, 1);
  assert.deepEqual(series.bars[0], zero);
  assert.equal(series.gaps.length, 1);
  assert.equal(series.gaps[0].from, b.from + b.stepMs);
  assert.equal(series.bars.length + (series.gaps[0].toExclusive - series.gaps[0].from) / b.stepMs, series.expected);
  assertValidSeries(series);
});

test('decodeBar valida decimales canónicos, OHLC, volúmenes y trades', () => {
  const zero = barAt(1_000, {
    baseVolume: '0',
    quoteVolume: '0',
    trades: 0,
    takerBuyBase: '0',
    takerBuyQuote: '0',
  });
  assert.deepEqual(decodeBar(zero), zero);
  assert.equal(decodeBar({ ...zero, baseVolume: '0.0' }), null);
  assert.equal(decodeBar({ ...zero, o: '100.0' }), null);
  assert.equal(decodeBar({ ...zero, h: '100.5' }), null);
  assert.equal(decodeBar({ ...zero, takerBuyQuote: '1' }), null);
  assert.equal(decodeBar({ ...zero, trades: -1 }), null);
});

test('assertValidSeries acepta las cinco series y rechaza orden, estado, llaves y huecos inválidos', () => {
  for (const key of SCALE_KEYS) assertValidSeries(SNAPSHOT.series[key]);

  const complete = SNAPSHOT.series.short;
  const badStatus: any = JSON.parse(JSON.stringify(complete));
  badStatus.status = 'partial';
  assert.throws(() => assertValidSeries(badStatus), /Serie inválida/);

  const badOrder: any = JSON.parse(JSON.stringify(complete));
  const first = badOrder.bars[0];
  badOrder.bars[0] = badOrder.bars[1];
  badOrder.bars[1] = first;
  assert.throws(() => assertValidSeries(badOrder), /Serie inválida/);

  const badKeys: any = JSON.parse(JSON.stringify(complete));
  badKeys.extra = 1;
  assert.throws(() => assertValidSeries(badKeys), /Serie inválida/);

  const b = bounds('short', EXAMPLE_AS_OF);
  const reasons = buildSeries('short', EXAMPLE_AS_OF, [], [
    { from: b.from, toExclusive: b.from + 60_000, reason: 'beforeListing' },
    { from: b.from + 60_000, toExclusive: b.from + 120_000, reason: 'unavailable' },
  ]);
  assert.equal(reasons.status, 'unavailable');
  assert.equal(reasons.gaps[0].reason, 'beforeListing');
  assert.equal(reasons.gaps[1].reason, 'unavailable');
  assert.equal(reasons.gaps[2].reason, 'missing');
  assert.doesNotThrow(() => assertValidSeries(reasons));

  const split: any = JSON.parse(JSON.stringify(reasons));
  const lastGap: Gap = split.gaps[2];
  split.gaps.splice(2, 1,
    { from: lastGap.from, toExclusive: lastGap.from + 60_000, reason: 'missing' },
    { from: lastGap.from + 60_000, toExclusive: lastGap.toExclusive, reason: 'missing' },
  );
  assert.throws(() => assertValidSeries(split), /Serie inválida/);
});

test('decodeSnapshotV2 decodifica objeto y JSON y conserva la forma exacta', () => {
  assert.equal(MAX_SNAPSHOT_BYTES, 16 * 1024 * 1024);
  assert.deepEqual(decodeSnapshotV2(SNAPSHOT), SNAPSHOT);
  assert.deepEqual(decodeSnapshotV2(JSON.stringify(SNAPSHOT)), SNAPSHOT);
});

test('decodeSnapshotV2 acepta series parciales y vacías válidas', () => {
  const raw = snapshotClone();
  const partial = buildSeries('micro', EXAMPLE_AS_OF, block(bounds('micro', EXAMPLE_AS_OF).from, 100));
  assert.equal(partial.status, 'partial');
  const empty = buildSeries('day', EXAMPLE_AS_OF, []);
  assert.equal(empty.status, 'unavailable');
  raw.series.micro = partial;
  raw.series.day = empty;
  const decoded = decodeSnapshotV2(raw);
  assert.ok(decoded);
  assert.deepEqual(decoded.series.micro, partial);
  assert.deepEqual(decoded.series.day, empty);
});

test('decodeSnapshotV2 rechaza versión, llaves, UUID, símbolos, reloj, tiempos y avisos inválidos', () => {
  const cases: Array<(raw: any) => void> = [
    raw => { raw.version = 1; },
    raw => { raw.version = 3; },
    raw => { delete raw.warnings; },
    raw => { raw.extra = 'x'; },
    raw => { raw.id = 'no-es-uuid'; },
    raw => { raw.id = '00000000-0000-4000-8000-00000000000g'; },
    raw => { raw.source = 'binance-futures'; },
    raw => { raw.symbol = 'FF/USDT'; },
    raw => { raw.symbol = 'FFUSDC'; },
    raw => { raw.baseAsset = 'ff'; },
    raw => { raw.quoteAsset = ''; },
    raw => { raw.clockSource = 'manual'; },
    raw => { raw.asOf = EXAMPLE_AS_OF + 0.5; },
    raw => { raw.asOf = '2026-05-31T14:02:37Z'; },
    raw => { raw.generatedAt = raw.asOf - 1; },
    raw => { raw.catalogAt = raw.generatedAt + 1; },
    raw => { raw.asOf = 0; },
    raw => { raw.series.extra = {}; },
    raw => { delete raw.series.macro; },
    raw => { raw.series.micro.key = 'short'; },
    raw => { raw.series.short.stepMs = 30_000; },
    raw => { raw.series.short.source = '1s'; },
    raw => { raw.series.day.from += 300_000; },
    raw => { raw.series.day.toExclusive += 300_000; },
    raw => { raw.series.week.expected += 1; },
    raw => { raw.warnings = 'x'; },
    raw => { raw.warnings = [{ code: '', message: 'x' }]; },
    raw => { raw.warnings = [{ code: 'X', message: '' }]; },
    raw => { raw.warnings = [{ code: 'X', scale: 'nan', message: 'x' }]; },
    raw => { raw.warnings = [{ code: 'X', message: 'x', extra: 1 }]; },
    raw => { raw.warnings = Array.from({ length: 201 }, () => ({ code: 'X', message: 'x' })); },
  ];
  for (const mutate of cases) {
    const raw = snapshotClone();
    mutate(raw);
    assert.equal(decodeSnapshotV2(raw), null);
  }
  assert.equal(decodeSnapshotV2(null), null);
  assert.equal(decodeSnapshotV2(undefined), null);
  assert.equal(decodeSnapshotV2([]), null);
  assert.equal(decodeSnapshotV2(42), null);
  assert.equal(decodeSnapshotV2('{'), null);
  assert.equal(decodeSnapshotV2('null'), null);
  assert.equal(decodeSnapshotV2('{"version":2}'), null);
});

test('decodeSnapshotV2 rechaza barras inválidas, desalineadas, desordenadas o con llaves extra', () => {
  const invalidBars: Array<(bar: any) => void> = [
    bar => { bar.o = '100.0'; },
    bar => { bar.o = '0100'; },
    bar => { bar.h = '1e2'; },
    bar => { bar.o = '0'; },
    bar => { bar.c = '-1'; },
    bar => { bar.baseVolume = '-1'; },
    bar => { bar.baseVolume = '0.0'; },
    bar => { bar.quoteVolume = '1.00'; },
    bar => { bar.takerBuyBase = '1.1'; },
    bar => { bar.takerBuyQuote = '100.1'; },
    bar => { bar.h = '100.5'; },
    bar => { bar.l = '100.5'; },
    bar => { bar.trades = -1; },
    bar => { bar.trades = 1.5; },
    bar => { bar.trades = Number.MAX_SAFE_INTEGER + 1; },
    bar => { bar.extra = 1; },
    bar => { delete bar.takerBuyQuote; },
  ];
  for (const mutate of invalidBars) {
    const raw = snapshotClone();
    mutate(raw.series.short.bars[0]);
    assert.equal(decodeSnapshotV2(raw), null);
  }

  let raw = snapshotClone();
  raw.series.short.bars[0].t += 1;
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short.bars[0].t = raw.series.short.toExclusive;
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  const first = raw.series.short.bars[0];
  raw.series.short.bars[0] = raw.series.short.bars[1];
  raw.series.short.bars[1] = first;
  assert.equal(decodeSnapshotV2(raw), null);
});

test('decodeSnapshotV2 rechaza huecos, cobertura, estado y colecciones excesivas', () => {
  const b = bounds('short', EXAMPLE_AS_OF);
  const partial = buildSeries('short', EXAMPLE_AS_OF, [barAt(b.from)]);
  assert.equal(partial.status, 'partial');
  assert.equal(partial.gaps.length, 1);

  let raw = snapshotClone();
  raw.series.short = JSON.parse(JSON.stringify(partial));
  raw.series.short.status = 'complete';
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short.status = 'partial';
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short.bars.splice(5, 1);
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short.gaps = [{
    from: b.from + 5 * 60_000,
    toExclusive: b.from + 6 * 60_000,
    reason: 'missing',
  }];
  raw.series.short.status = 'partial';
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short = JSON.parse(JSON.stringify(partial));
  raw.series.short.gaps[0].reason = 'bad';
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short = JSON.parse(JSON.stringify(partial));
  raw.series.short.gaps[0].from += 1;
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short = JSON.parse(JSON.stringify(partial));
  raw.series.short.gaps[raw.series.short.gaps.length - 1].toExclusive = b.toExclusive + 60_000;
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short = JSON.parse(JSON.stringify(partial));
  const gap = raw.series.short.gaps[0];
  raw.series.short.gaps.splice(0, 1,
    { from: gap.from, toExclusive: gap.from + 60_000, reason: 'missing' },
    { from: gap.from + 60_000, toExclusive: gap.toExclusive, reason: 'missing' },
  );
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.short.bars.push({ ...raw.series.short.bars[0] });
  assert.equal(decodeSnapshotV2(raw), null);

  raw = snapshotClone();
  raw.series.day.bars = Array.from({ length: 289 }, () => raw.series.day.bars[0]);
  assert.equal(decodeSnapshotV2(raw), null);
});

test('decodeSnapshotV2 aplica el límite de tamaño a texto y a objeto', () => {
  const json = JSON.stringify(SNAPSHOT);
  const bytes = new TextEncoder().encode(json).length;
  assert.ok(bytes > 100);
  assert.deepEqual(decodeSnapshotV2(json, { maxBytes: bytes }), SNAPSHOT);
  assert.equal(decodeSnapshotV2(json, { maxBytes: bytes - 1 }), null);
  assert.equal(decodeSnapshotV2(SNAPSHOT, { maxBytes: bytes - 1 }), null);
  assert.equal(decodeSnapshotV2(json, { maxBytes: -1 }), null);
});
