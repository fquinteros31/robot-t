import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BinanceRateLimitCoordinator,
  SharedEgressBudget,
} from '../server/binance-rate-limit';
import {
  CATALOG_TTL_MS,
  PublicSpotCatalog,
  resolveCatalogSymbol,
  SnapshotHttpError,
  SnapshotRateLimitError,
  type CatalogItem,
} from '../server/public-spot-catalog';
import { SnapshotCache } from '../server/snapshot-cache';
import {
  ExchangeClock,
  SnapshotSource,
  collectSeries,
  downloadKlinePages,
  parseKlinesPage,
  type KlinePage,
  type SeriesProgress,
} from '../server/snapshot-source';
import { decodeSnapshotV2, type Bar } from '../shared/market-snapshot';

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

test('el reloj en vivo intenta otro endpoint ante una lectura lenta y renueva los fallos antes de 60 segundos',async()=>{
  let now=Date.UTC(2026,11,30);
  const hosts:string[]=[];
  let denied=false;
  const request:typeof fetch=async input=>{
    const url=new URL(String(input));
    hosts.push(url.hostname);
    if(denied)return Response.json({}, {status:403});
    now+=url.hostname==='data-api.binance.vision'?1800:100;
    return Response.json({serverTime:now});
  };
  const clock=new ExchangeClock({request,now:()=>now,retries:0,
    limiter:new BinanceRateLimitCoordinator(()=>now),budget:new SharedEgressBudget(()=>now)},
    {maxLatencyMs:1500,retryMs:8000});
  const reading=await clock.refresh();
  assert.equal(reading.latencyMs,100);
  assert.deepEqual(hosts,['data-api.binance.vision','api-gcp.binance.com']);
  denied=true;
  now+=60_000;
  const unavailable=await clock.refresh();
  assert.equal(unavailable.issue?.httpStatus,403);
  assert.equal(hosts.length,3);
  denied=false;
  now+=8000;
  assert.equal((await clock.refresh()).clockSource,'exchange');
  assert.equal(hosts.length,5);
});

test('un límite de Binance impide consultar el reloj alternativo durante la pausa',async()=>{
  let now=Date.UTC(2026,11,30);
  const hosts:string[]=[];
  const clock=new ExchangeClock({
    request:async input=>{
      hosts.push(new URL(String(input)).hostname);
      return Response.json({}, {status:429,headers:{'Retry-After':'30'}});
    },now:()=>now,retries:0,limiter:new BinanceRateLimitCoordinator(()=>now),budget:new SharedEgressBudget(()=>now),
  },{maxLatencyMs:1500,retryMs:8000});
  const limited=await clock.refresh();
  assert.equal(limited.issue?.kind,'rate-limit');
  now+=10_000;
  assert.equal((await clock.refresh()).renewed,false);
  assert.deepEqual(hosts,['data-api.binance.vision']);
});

function fakeFetch(handler: Handler, expectedHost = 'data-api.binance.vision'): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    assert.equal(url.origin, `https://${expectedHost}`);
    assert.equal(new Headers(init?.headers).has('X-MBX-APIKEY'), false);
    return handler(url, init);
  }) as typeof fetch;
}

function kline(
  t: number,
  stepMs: number,
  overrides: {
    o?: string;
    h?: string;
    l?: string;
    c?: string;
    base?: string;
    quote?: string;
    trades?: number;
    takerBase?: string;
    takerQuote?: string;
    closeTime?: number;
    extra?: boolean;
  } = {},
): unknown[] {
  const row: unknown[] = [
    t,
    overrides.o ?? '100',
    overrides.h ?? '101',
    overrides.l ?? '99',
    overrides.c ?? '100',
    overrides.base ?? '1.5',
    overrides.closeTime ?? t + stepMs - 1,
    overrides.quote ?? '150',
    overrides.trades ?? 0,
    overrides.takerBase ?? '0.5',
    overrides.takerQuote ?? '75',
  ];
  if (overrides.extra) row.push('0');
  return row;
}

function rangeRows(start: number, endTimeInclusive: number, stepMs: number): unknown[] {
  const rows: unknown[] = [];
  for (let t = start; t <= endTimeInclusive; t += stepMs) rows.push(kline(t, stepMs));
  return rows;
}

function barArray(start: number, stepMs: number, count: number): Bar[] {
  return Array.from({ length: count }, (_, index) => ({
    t: start + index * stepMs,
    o: '100',
    h: '101',
    l: '99',
    c: '100',
    baseVolume: '1.5',
    quoteVolume: '150',
    trades: 0,
    takerBuyBase: '0.5',
    takerBuyQuote: '75',
  }));
}

test('A04 catálogo público filtrado, resolución exacta, solo análisis, caché 15m/stale 24h y dedup', async () => {
  const baseNow = Date.parse('2026-05-31T14:02:37Z');
  let now = baseNow;
  const exchangeInfo = {
    symbols: [
      { symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'ETHBTC', baseAsset: 'ETH', quoteAsset: 'BTC', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'OLDUSDT', baseAsset: 'OLD', quoteAsset: 'USDT', status: 'BREAK', isSpotTradingAllowed: true },
      { symbol: 'NOSPOTUSDT', baseAsset: 'NOSPOT', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: false },
      { symbol: '币安人生USDT', baseAsset: '币安人生', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'BADPAIR', baseAsset: 'BAD', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: `${'A'.repeat(31)}USDT`, baseAsset: 'A'.repeat(31), quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'XYZBTC', baseAsset: 'XYZ', quoteAsset: 'BTC', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'XYZETH', baseAsset: 'XYZ', quoteAsset: 'ETH', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'XYZUSDT', baseAsset: 'XYZ', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
    ],
  };
  let failing = false;
  let fetchCount = 0;
  const requests: URL[] = [];
  const sleeps: number[] = [];
  const fetcher = fakeFetch(url => {
    requests.push(url);
    if (url.pathname !== '/api/v3/exchangeInfo') throw new Error('Unexpected public route ' + url.pathname);
    assert.equal(url.searchParams.get('permissions'), 'SPOT');
    fetchCount++;
    if (failing) return new Response(JSON.stringify({ msg: 'down' }), { status: 503 });
    return Response.json(exchangeInfo);
  });
  const catalog = new PublicSpotCatalog({
    request: fetcher,
    now: () => now,
    sleep: async ms => {
      sleeps.push(ms);
    },
    random: () => 0,
  });

  const first = await catalog.read();
  assert.equal(first.stale, false);
  assert.deepEqual(first.items.map(item => item.symbol), ['ETHBTC', 'FFUSDT', 'XYZBTC', 'XYZETH', 'XYZUSDT']);
  const ff = first.items.find(item => item.symbol === 'FFUSDT')!;
  const ethBtc = first.items.find(item => item.symbol === 'ETHBTC')!;
  assert.equal(ff.robotCompatible, true);
  assert.equal(ethBtc.robotCompatible, false);

  const resolvedFf = resolveCatalogSymbol(first.items, 'ff');
  assert.equal(resolvedFf.status, 'resolved');
  if (resolvedFf.status === 'resolved') {
    assert.equal(resolvedFf.item.symbol, 'FFUSDT');
    assert.equal(resolvedFf.analysisOnly, false);
  }
  for (const query of ['FF/USDT', 'FFUSDT', 'ff']) {
    const result = resolveCatalogSymbol(first.items, query);
    assert.equal(result.status, 'resolved');
    if (result.status === 'resolved') assert.equal(result.item.symbol, 'FFUSDT');
  }
  const resolvedEth = resolveCatalogSymbol(first.items, 'ETH/BTC');
  assert.equal(resolvedEth.status, 'resolved');
  if (resolvedEth.status === 'resolved') {
    assert.equal(resolvedEth.item.symbol, 'ETHBTC');
    assert.equal(resolvedEth.analysisOnly, true);
  }
  assert.equal(first.items.some(item => item.symbol === 'ETHBTCUSDT'), false);
  assert.equal(first.items.some(item => item.symbol === 'OLDUSDT' || item.symbol === 'NOSPOTUSDT'), false);

  const ambiguous = resolveCatalogSymbol(first.items.filter(item => item.symbol !== 'XYZUSDT'), 'xyz');
  assert.equal(ambiguous.status, 'ambiguous');
  if (ambiguous.status === 'ambiguous') {
    assert.deepEqual(ambiguous.matches.map(item => item.symbol), ['XYZBTC', 'XYZETH']);
    assert.match(ambiguous.message, /par explícito/i);
  }
  const preferred = resolveCatalogSymbol(first.items, 'xyz');
  assert.equal(preferred.status, 'resolved');
  if (preferred.status === 'resolved') assert.equal(preferred.item.symbol, 'XYZUSDT');
  assert.equal(resolveCatalogSymbol(first.items, 'ñandú/USDT').status, 'not-found');

  // Fresh 15-minute cache does not request again.
  await catalog.read();
  assert.equal(fetchCount, 1);
  assert.equal(requests.every(url => url.origin === 'https://data-api.binance.vision'), true);

  // Failed refresh within 24 h returns the previous catalog marked as such.
  failing = true;
  now += CATALOG_TTL_MS;
  const stale = await catalog.read();
  assert.equal(stale.stale, true);
  assert.equal(stale.at, first.at);
  assert.match(stale.warning ?? '', /Catálogo anterior/);
  assert.deepEqual(stale.items.map(item => item.symbol), first.items.map(item => item.symbol));
  assert.equal(fetchCount, 4); // initial + 3 bounded attempts (initial + 2 retries)
  assert.deepEqual(sleeps, [1000, 3000]);

  // Beyond 24 h the stale catalog can no longer be used.
  now = first.at + 24 * 60 * 60_000 + 1;
  await assert.rejects(catalog.read(), /HTTP 503|no respondió/);

  // Concurrent reads share one in-flight request.
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let inFlightCalls = 0;
  const slow = new PublicSpotCatalog({
    request: fakeFetch(async () => {
      inFlightCalls++;
      await gate;
      return Response.json(exchangeInfo);
    }),
    now: () => baseNow,
  });
  const one = slow.read();
  const two = slow.read();
  release();
  const [a, b] = await Promise.all([one, two]);
  assert.equal(inFlightCalls, 1);
  assert.deepEqual(a.items, b.items);
});

test('reloj: punto medio/latencia, renovación 60s y fallback local marcado solo lectura', async () => {
  let now = 1_000_000;
  let calls = 0;
  const serverTime = 5_000_000;
  const fetcher = fakeFetch(url => {
    if (url.pathname !== '/api/v3/time') throw new Error('Unexpected route');
    calls++;
    now += 100;
    return Response.json({ serverTime });
  });
  const clock = new ExchangeClock({ request: fetcher, now: () => now });
  const first = await clock.sync();
  assert.equal(first.clockSource, 'exchange');
  assert.equal(first.latencyMs, 100);
  assert.equal(first.offsetMs, serverTime - 1_000_050);
  assert.equal(first.asOf, serverTime + 50);
  assert.equal(first.renewed, true);

  now += 50_000;
  const cached = await clock.refresh();
  assert.equal(calls, 1);
  assert.equal(cached.renewed, false);
  now += 10_000;
  const renewed = await clock.refresh();
  assert.equal(calls, 2);
  assert.equal(renewed.renewed, true);

  let failCalls = 0;
  const localNow = 2_000_000;
  const failing = fakeFetch(() => {
    failCalls++;
    return new Response('{}', { status: 503 });
  });
  const localClock = new ExchangeClock({
    request: failing,
    now: () => localNow,
    sleep: async () => {},
    random: () => 0,
  });
  const fallback = await localClock.sync();
  assert.equal(fallback.clockSource, 'local-estimate');
  assert.equal(fallback.asOf, localNow);
  assert.equal(fallback.warning?.code, 'CLOCK_LOCAL_ESTIMATE');
  assert.match(fallback.warning?.message ?? '', /lectura/);
  assert.equal(failCalls, 3);
});

test('A06 parser estricto de índices 0..10: inválidos, futuros, cero trades, duplicados/conflictos y unidades', () => {
  const cursor = 1_000_000;
  const edge = cursor + 8_000;
  const sourceMs = 1000;
  const rows: unknown[] = [];
  const validZeroTrades = kline(cursor, sourceMs, { trades: 0, extra: true });
  rows.push(validZeroTrades);
  rows.push(kline(edge + 1_000, sourceMs)); // future row outside the requested page
  const negative = kline(cursor + 1_000, sourceMs);
  negative[1] = '-1';
  rows.push(negative);
  rows.push(kline(cursor + 2_000, sourceMs, { c: '102', h: '101', l: '99' })); // high < close
  const missingVolume = kline(cursor + 3_000, sourceMs);
  missingVolume[5] = undefined;
  rows.push(missingVolume);
  const misaligned = kline(cursor + 4_500, sourceMs);
  rows.push(misaligned); // floor cell cursor+4000 is invalid
  rows.push(kline(cursor + 5_000, sourceMs));
  rows.push(kline(cursor + 5_000, sourceMs)); // identical duplicate
  rows.push(kline(cursor + 6_000, sourceMs, { c: '100' }));
  rows.push(kline(cursor + 6_000, sourceMs, { c: '100.5', h: '102' })); // conflict
  rows.push(kline(cursor + 7_000, sourceMs, { base: '1', takerBase: '2' })); // taker > total

  const parsed = parseKlinesPage(rows, { cursor, edge, sourceMs });
  assert.deepEqual(parsed.bars.map(bar => bar.t), [cursor, cursor + 5_000]);
  assert.equal(parsed.bars[0].trades, 0);
  assert.equal(parsed.duplicates, 1);
  assert.equal(parsed.conflicts, 1);
  assert.equal(parsed.invalid, 5);
  assert.equal(parsed.bars.some(bar => bar.t === edge + 1_000), false);
  assert.deepEqual(parsed.bars[1], {
    t: cursor + 5_000,
    o: '100',
    h: '101',
    l: '99',
    c: '100',
    baseVolume: '1.5',
    quoteVolume: '150',
    trades: 0,
    takerBuyBase: '0.5',
    takerBuyQuote: '75',
  });
  const reasonAt = (t: number) => parsed.gaps.find(gap => gap.from <= t && t < gap.toExclusive)?.reason;
  assert.equal(reasonAt(cursor + 1_000), 'invalid');
  assert.equal(reasonAt(cursor + 2_000), 'invalid');
  assert.equal(reasonAt(cursor + 3_000), 'invalid');
  assert.equal(reasonAt(cursor + 4_000), 'invalid');
  assert.equal(reasonAt(cursor + 6_000), 'conflict');
  assert.equal(reasonAt(cursor + 7_000), 'invalid');
  assert.equal(reasonAt(cursor), undefined);
});

test('A05 paginación micro de 15 páginas (400 s finales), grupos que cruzan página y unidades', async () => {
  const asOf = Date.parse('2026-05-31T14:02:37Z');
  const toExclusive = Date.parse('2026-05-31T14:02:30Z');
  const from = toExclusive - 4 * 3_600_000;
  const calls: URL[] = [];
  const fetcher = fakeFetch(url => {
    assert.equal(url.pathname, '/api/v3/klines');
    assert.equal(url.searchParams.get('symbol'), 'FFUSDT');
    assert.equal(url.searchParams.get('interval'), '1s');
    assert.equal(url.searchParams.get('limit'), '1000');
    assert.equal(url.searchParams.has('timeZone'), false);
    calls.push(url);
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    return Response.json(rangeRows(start, end, 1000));
  });
  const progress: SeriesProgress[] = [];
  const result = await collectSeries({
    symbol: 'FFUSDT',
    scale: 'micro',
    asOf,
    request: fetcher,
    now: () => asOf,
    signal: new AbortController().signal,
    onProgress: event => progress.push(event),
  });
  assert.equal(calls.length, 15);
  assert.equal(result.pagesPlanned, 15);
  assert.equal(result.pagesRead, 15);
  assert.equal(result.series.status, 'complete');
  assert.equal(result.series.expected, 960);
  assert.equal(result.series.bars.length, 960);
  assert.equal(calls[0].searchParams.get('startTime'), String(from));
  const lastStart = Number(calls[14].searchParams.get('startTime'));
  assert.equal(lastStart, from + 14_000_000);
  assert.equal(toExclusive - lastStart, 400_000);
  assert.equal(calls[14].searchParams.get('endTime'), String(toExclusive - 1));
  assert.equal(result.series.bars[0].t, from);
  assert.equal(result.series.bars.at(-1)?.t, toExclusive - 15_000);
  assert.ok(progress.some(event => event.phase === 'download' && event.pagesRead === 15));
  assert.ok(progress.some(event => event.phase === 'assemble'));

  // 10:19:00 UTC group crosses the page-1/page-2 boundary (page 1 ends at 10:19:09).
  const crossing = result.series.bars.find(bar => bar.t === Date.parse('2026-05-31T10:19:00Z'));
  assert.ok(crossing);
  assert.equal(crossing.h, '101');
  assert.equal(crossing.l, '99');
  assert.equal(crossing.o, '100');
  assert.equal(crossing.c, '100');
  assert.equal(crossing.baseVolume, '22.5');
  assert.equal(crossing.quoteVolume, '2250');
  assert.equal(crossing.takerBuyBase, '7.5');
  assert.equal(crossing.takerBuyQuote, '1125');
  assert.equal(crossing.trades, 0);
});

test('A05 páginas iniciales vacías de una moneda nueva no descartan páginas recientes', async () => {
  const asOf = Date.parse('2026-05-31T14:02:37Z');
  const toExclusive = Date.parse('2026-05-31T14:02:30Z');
  const from = toExclusive - 4 * 3_600_000;
  const listingAt = from + 9_000_000; // aligned to 15 s, page 10 begins here
  const calls: URL[] = [];
  const fetcher = fakeFetch(url => {
    assert.equal(url.searchParams.get('symbol'), 'NEWUSDT');
    calls.push(url);
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    if (end < listingAt) return Response.json([]);
    return Response.json(rangeRows(Math.max(start, listingAt), end, 1000));
  });
  const result = await collectSeries({
    symbol: 'NEWUSDT',
    scale: 'micro',
    asOf,
    request: fetcher,
    now: () => asOf,
    signal: new AbortController().signal,
  });
  assert.equal(calls.length, 15);
  assert.equal(result.pagesPlanned, 15);
  assert.equal(result.series.status, 'partial');
  assert.equal(result.series.bars.length, (toExclusive - listingAt) / 15_000);
  assert.deepEqual(result.series.gaps, [{ from, toExclusive: listingAt, reason: 'missing' }]);
});

test('A05 repite una vez el tramo final de 400 s sin mover asOf cuando la última vela tarda', async () => {
  const asOf = Date.parse('2026-05-31T14:02:37Z');
  const toExclusive = Date.parse('2026-05-31T14:02:30Z');
  const from = toExclusive - 4 * 3_600_000;
  const lastStart = from + 14_000_000;
  const lastSecond = toExclusive - 1000;
  let finalCalls = 0;
  let totalCalls = 0;
  const fetcher = fakeFetch(url => {
    totalCalls++;
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    if (start === lastStart) {
      finalCalls++;
      const rows = rangeRows(start, end, 1000);
      if (finalCalls === 1) return Response.json(rows.filter(row => (row as unknown[])[0] !== lastSecond));
      return Response.json(rows);
    }
    return Response.json(rangeRows(start, end, 1000));
  });
  const result = await collectSeries({
    symbol: 'FFUSDT',
    scale: 'micro',
    asOf,
    request: fetcher,
    now: () => asOf,
    signal: new AbortController().signal,
  });
  assert.equal(finalCalls, 2);
  assert.equal(totalCalls, 16);
  assert.equal(result.finalRetryUsed, true);
  assert.equal(result.pagesPlanned, 15);
  assert.equal(result.pagesRead, 16);
  assert.equal(result.series.status, 'complete');
  assert.equal(result.series.bars.at(-1)?.t, toExclusive - 15_000);
  assert.equal(result.series.toExclusive, toExclusive);
});

test('A06 cobertura y huecos exactos por tramo con vela futura, inválidos, duplicados, conflicto y cero trades', async () => {
  const asOf = Date.parse('2026-05-31T14:02:37Z');
  const toExclusive = Date.parse('2026-05-31T14:02:00Z');
  const from = toExclusive - 12 * 3_600_000;
  const stepMs = 60_000;
  const missingT = from + 10 * stepMs;
  const invalidHighT = from + 20 * stepMs;
  const zeroTradesT = from + 30 * stepMs;
  const invalidNegativeT = from + 40 * stepMs;
  const duplicateT = from + 50 * stepMs;
  const conflictT = from + 60 * stepMs;
  let calls = 0;
  const fetcher = fakeFetch(url => {
    assert.equal(url.searchParams.get('symbol'), 'FFUSDT');
    assert.equal(url.searchParams.get('interval'), '1m');
    calls++;
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    const rows = rangeRows(start, end, stepMs).filter(row => (row as unknown[])[0] !== missingT);
    const high = rows.find(row => (row as unknown[])[0] === invalidHighT) as unknown[];
    high[4] = '102';
    const zero = rows.find(row => (row as unknown[])[0] === zeroTradesT) as unknown[];
    zero[8] = 0;
    const negative = rows.find(row => (row as unknown[])[0] === invalidNegativeT) as unknown[];
    negative[3] = '-1';
    rows.push(kline(duplicateT, stepMs));
    rows.push(kline(conflictT, stepMs, { c: '100' }));
    rows.push(kline(conflictT, stepMs, { c: '100.5', h: '102' }));
    rows.push(kline(toExclusive, stepMs)); // future row outside the requested range
    return Response.json(rows);
  });
  const result = await collectSeries({
    symbol: 'FFUSDT',
    scale: 'short',
    asOf,
    request: fetcher,
    now: () => asOf,
    signal: new AbortController().signal,
  });
  // One page plus one bounded conflict retry.
  assert.equal(calls, 2);
  assert.equal(result.series.expected, 720);
  assert.equal(result.series.status, 'partial');
  assert.equal(result.series.bars.length, 716);
  const gapCells = result.series.gaps.reduce((sum, gap) => sum + (gap.toExclusive - gap.from) / stepMs, 0);
  assert.equal(result.series.bars.length + gapCells, 720);
  const reasonAt = (time: number) => result.series.gaps.find(gap => gap.from <= time && time < gap.toExclusive)?.reason;
  assert.equal(reasonAt(missingT), 'missing');
  assert.equal(reasonAt(invalidHighT), 'invalid');
  assert.equal(reasonAt(invalidNegativeT), 'invalid');
  assert.equal(reasonAt(conflictT), 'conflict');
  assert.equal(result.series.bars.some(bar => bar.t === missingT), false);
  assert.equal(result.series.bars.some(bar => bar.t === invalidHighT), false);
  assert.equal(result.series.bars.some(bar => bar.t === invalidNegativeT), false);
  assert.equal(result.series.bars.some(bar => bar.t === conflictT), false);
  assert.equal(result.series.bars.some(bar => bar.t === toExclusive), false);
  assert.equal(result.series.bars.find(bar => bar.t === zeroTradesT)?.trades, 0);
  assert.equal(result.series.bars.find(bar => bar.t === duplicateT)?.trades, 0);
  for (const gap of result.series.gaps) {
    assert.equal(gap.from % stepMs, 0);
    assert.equal(gap.toExclusive % stepMs, 0);
  }
});

test('A07 5xx/red con dos reintentos cancelables, 429/418 Retry-After compartido y 4xx explícito', async () => {
  const start = Date.parse('2026-05-31T14:00:00Z');
  const interval = '1m' as const;
  const from = start;
  const toExclusive = start + 60_000;
  const baseOptions = {
    symbol: 'FFUSDT',
    interval,
    from,
    toExclusive,
    waitForBackground: async () => {},
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
    random: () => 0,
  };
  const sleeps: number[] = [];
  let now = 1_000_000;
  const limiter = new BinanceRateLimitCoordinator(() => now);
  let attempts = 0;
  const urls: string[] = [];
  const fetcher = fakeFetch(url => {
    urls.push(url.href);
    attempts++;
    if (attempts <= 2) return new Response('{}', { status: 503 });
    const startTime = Number(url.searchParams.get('startTime'));
    const endTime = Number(url.searchParams.get('endTime'));
    return Response.json(rangeRows(startTime, endTime, 60_000));
  });
  const pages: KlinePage[] = [];
  for await (const page of downloadKlinePages({
    ...baseOptions,
    request: fetcher,
    now: () => now,
    limiter,
    signal: new AbortController().signal,
  })) pages.push(page);
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps, [1000, 3000]);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].bars.length, 1);
  assert.equal(urls.every(href => href.startsWith('https://data-api.binance.vision/')), true);

  let rateCalls = 0;
  const rateLimiter = new BinanceRateLimitCoordinator(() => now);
  now = 2_000_000;
  const rateFetcher = fakeFetch(() => {
    rateCalls++;
    return new Response(JSON.stringify({ msg: 'too many requests' }), {
      status: 429,
      headers: { 'retry-after': '2' },
    });
  });
  await assert.rejects(
    downloadKlinePages({
      ...baseOptions,
      request: rateFetcher,
      now: () => now,
      limiter: rateLimiter,
      signal: new AbortController().signal,
      sleep: async () => {},
    }).next(),
    error => error instanceof SnapshotRateLimitError && error.status === 429 && error.retryAt === now + 2000,
  );
  assert.equal(rateCalls, 1);
  await assert.rejects(
    downloadKlinePages({
      ...baseOptions,
      request: rateFetcher,
      now: () => now,
      limiter: rateLimiter,
      signal: new AbortController().signal,
      sleep: async () => {},
    }).next(),
    error => error instanceof SnapshotRateLimitError,
  );
  assert.equal(rateCalls, 1, 'shared pause prevents another request while paused');

  now += 2000;
  let calls418 = 0;
  const fetcher418 = fakeFetch(() => {
    calls418++;
    return new Response('{}', { status: 418, headers: { 'retry-after': '1' } });
  });
  await assert.rejects(
    downloadKlinePages({
      ...baseOptions,
      request: fetcher418,
      now: () => now,
      limiter: rateLimiter,
      signal: new AbortController().signal,
      sleep: async () => {},
    }).next(),
    error => error instanceof SnapshotRateLimitError && error.status === 418,
  );
  assert.equal(calls418, 1);

  let badCalls = 0;
  const badFetcher = fakeFetch(() => {
    badCalls++;
    return new Response(JSON.stringify({ msg: 'Invalid symbol.' }), { status: 400 });
  });
  await assert.rejects(
    downloadKlinePages({
      ...baseOptions,
      request: badFetcher,
      now: () => now,
      limiter: new BinanceRateLimitCoordinator(() => now),
      signal: new AbortController().signal,
      sleep: async () => {},
    }).next(),
    error => error instanceof SnapshotHttpError && error.status === 400 && /Invalid symbol/.test(error.message),
  );
  assert.equal(badCalls, 1, 'parameter 4xx is not retried');
  const budget = new SharedEgressBudget(() => now, { limit: 100, windowMs: 60_000 });
  assert.equal(budget.remaining('opaque-egress'), 100);
});

test('A07 prioridad de trading pausa entre páginas sin ráfaga y conserva el trabajo terminado', async () => {
  const asOf = Date.parse('2026-05-31T14:02:37Z');
  let paused = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let enteredWait!: () => void;
  const waitEntered = new Promise<void>(resolve => {
    enteredWait = resolve;
  });
  let klineCalls = 0;
  const fetcher = fakeFetch(url => {
    klineCalls++;
    if (klineCalls === 1) paused = true;
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    return Response.json(rangeRows(start, end, 1000));
  });
  const waitForBackground = async (signal?: AbortSignal) => {
    if (paused) {
      paused = false;
      enteredWait();
      await gate;
      signal?.throwIfAborted();
    }
  };
  const pending = collectSeries({
    symbol: 'FFUSDT',
    scale: 'micro',
    asOf,
    request: fetcher,
    now: () => asOf,
    signal: new AbortController().signal,
    waitForBackground,
  });
  await waitEntered;
  assert.equal(klineCalls, 1, 'no request starts while priority is paused');
  release();
  const result = await pending;
  assert.equal(klineCalls, 15);
  assert.equal(result.series.status, 'complete');
});

test('caché v2 LRU por bytes, claves aisladas, bloques completos, dedup y cancelación solo sin consumidores', async () => {
  const cache = new SnapshotCache();
  const start = Date.parse('2026-05-31T10:00:00Z');
  const key = { symbol: 'FFUSDT', interval: '1m' as const, start, end: start + 3_600_000 };
  assert.equal(cache.set(key, barArray(start, 60_000, 60)), true);
  assert.equal(cache.set({ ...key, symbol: 'ETHUSDT' }, barArray(start, 60_000, 60)), true);
  assert.equal(cache.set({ ...key, start: start + 3_600_000, end: start + 7_200_000 }, barArray(start + 3_600_000, 60_000, 60)), true);
  assert.equal(cache.set({ ...key, symbol: 'PARTIAL' }, barArray(start, 60_000, 59)), false);
  assert.equal(cache.has(key), true);
  assert.equal(cache.has({ ...key, symbol: 'ETHUSDT' }), true);
  assert.equal(cache.has({ ...key, interval: '5m' }), false);
  assert.equal(cache.has({ ...key, version: 2, source: 'binance-spot-public' }), true);
  assert.equal(cache.set({ ...key, symbol: 'BAD' }, barArray(start, 60_000, 60).map((bar, index) => index === 1 ? { ...bar, o: '100.0' } : bar)), false);

  const probe = new SnapshotCache();
  probe.set(key, barArray(start, 60_000, 60));
  const oneBlockBytes = probe.stats().bytes;
  const small = new SnapshotCache(Math.floor(oneBlockBytes * 2.2));
  const k1 = { ...key, start, end: start + 3_600_000 };
  const k2 = { ...key, start: start + 3_600_000, end: start + 7_200_000 };
  const k3 = { ...key, start: start + 7_200_000, end: start + 10_800_000 };
  small.set(k1, barArray(k1.start, 60_000, 60));
  small.set(k2, barArray(k2.start, 60_000, 60));
  small.get(k1); // refresh k1 so k2 becomes least recently used
  small.set(k3, barArray(k3.start, 60_000, 60));
  assert.equal(small.has(k1), true);
  assert.equal(small.has(k2), false);
  assert.equal(small.has(k3), true);
  assert.ok(small.stats().bytes <= small.stats().maxBytes);

  let loads = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let loaderSignalAborted = false;
  let entered!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const loader = async (signal: AbortSignal) => {
    loads++;
    signal.addEventListener('abort', () => {
      loaderSignalAborted = true;
    });
    entered();
    await gate;
    signal.throwIfAborted();
    return 'shared-value';
  };
  const controller = new AbortController();
  const first = cache.share('same-key', loader, controller.signal);
  const second = cache.share('same-key', loader);
  await started;
  controller.abort();
  await assert.rejects(first, /abort/i);
  assert.equal(loaderSignalAborted, false);
  assert.equal(loads, 1);
  release();
  assert.deepEqual((await second).value, 'shared-value');

  let abortedSole = false;
  let enteredSole!: () => void;
  const startedSole = new Promise<void>(resolve => {
    enteredSole = resolve;
  });
  const soleController = new AbortController();
  const sole = cache.share('sole-key', signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      abortedSole = true;
      reject(signal.reason);
    });
    enteredSole();
  }), soleController.signal);
  const rejected = assert.rejects(sole, /abort/i);
  await startedSole;
  soleController.abort();
  await rejected;
  assert.equal(abortedSole, true);
  assert.equal((await cache.share('sole-key', async () => 42)).value, 42);
});

test('A07/caché: bloques terminados sobreviven a un fallo y la siguiente captura pide solo extremos faltantes', async () => {
  const cache = new SnapshotCache();
  const asOf = Date.parse('2026-05-31T14:00:00Z');
  const toExclusive = Date.parse('2026-05-31T14:00:00Z');
  const from = toExclusive - 4 * 3_600_000;
  const failedPageStart = from + 2_000_000;
  const firstCalls: string[] = [];
  let fail = true;
  const fetcher = fakeFetch(url => {
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    firstCalls.push(`${start}-${end}`);
    if (fail && start === failedPageStart) return new Response('{}', { status: 503 });
    return Response.json(rangeRows(start, end, 1000));
  });
  const first = await collectSeries({
    symbol: 'FFUSDT',
    scale: 'micro',
    asOf,
    request: fetcher,
    now: () => asOf,
    signal: new AbortController().signal,
    cache,
    sleep: async () => {},
    random: () => 0,
  });
  assert.equal(first.series.status, 'partial');
  assert.equal(first.cacheBlocksStored, 2);
  assert.match(first.series.gaps.find(gap => gap.reason === 'unavailable')?.reason ?? '', /unavailable/);
  assert.ok(firstCalls.some(call => call.startsWith(`${failedPageStart}-`)));

  fail = false;
  const secondCalls: string[] = [];
  const secondFetcher = fakeFetch(url => {
    const start = Number(url.searchParams.get('startTime'));
    const end = Number(url.searchParams.get('endTime'));
    secondCalls.push(`${start}-${end}`);
    return Response.json(rangeRows(start, end, 1000));
  });
  const second = await collectSeries({
    symbol: 'FFUSDT',
    scale: 'micro',
    asOf,
    request: secondFetcher,
    now: () => asOf,
    signal: new AbortController().signal,
    cache,
    sleep: async () => {},
    random: () => 0,
  });
  assert.equal(second.series.status, 'complete');
  assert.equal(second.cacheBlocksRead, 2);
  assert.equal(second.pagesPlanned, Math.ceil((toExclusive - (from + 30 * 60_000)) / 1_000_000));
  assert.equal(secondCalls[0].split('-')[0], String(from + 30 * 60_000));
  assert.ok(secondCalls.length <= second.pagesPlanned);
  const cachedBar = second.series.bars.find(bar => bar.t === from)!;
  assert.equal(cachedBar.baseVolume, '22.5');
  assert.equal(cachedBar.quoteVolume, '2250');
  assert.equal(cachedBar.takerBuyQuote, '1125');
  assert.equal(cachedBar.trades, 0);
});

test('fachada B03: catálogo, reloj y generación de cinco series con progreso', async () => {
  const asOf = Date.parse('2026-05-31T14:02:37Z');
  const now = asOf;
  const exchangeInfo = {
    symbols: [
      { symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
      { symbol: 'ETHBTC', baseAsset: 'ETH', quoteAsset: 'BTC', status: 'TRADING', isSpotTradingAllowed: true },
    ],
  };
  const steps: Record<string, number> = {
    '1s': 1_000,
    '1m': 60_000,
    '5m': 300_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
  };
  const fetcher = fakeFetch(url => {
    if (url.pathname === '/api/v3/exchangeInfo') return Response.json(exchangeInfo);
    if (url.pathname === '/api/v3/time') return Response.json({ serverTime: asOf });
    if (url.pathname === '/api/v3/klines') {
      const interval = url.searchParams.get('interval') as string;
      const start = Number(url.searchParams.get('startTime'));
      const end = Number(url.searchParams.get('endTime'));
      return Response.json(rangeRows(start, end, steps[interval]));
    }
    throw new Error('Unexpected route ' + url.pathname);
  });
  const source = new SnapshotSource({
    request: fetcher,
    now: () => now,
    sleep: async () => {},
    random: () => 0,
  });
  const catalog = await source.readCatalog();
  assert.equal(catalog.stale, false);
  const resolved = await source.resolveSymbol('ff');
  assert.equal(resolved.resolution.status, 'resolved');
  if (resolved.resolution.status === 'resolved') assert.equal(resolved.resolution.item.symbol, 'FFUSDT');
  const clock = await source.readClock();
  assert.equal(clock.clockSource, 'exchange');
  assert.equal(clock.asOf, asOf);

  const progress: { phase: string; ready: string[]; pagesRead: number; pagesPlanned: number }[] = [];
  const generated = await source.generateFiveSeries({
    symbol: 'FFUSDT',
    baseAsset: 'FF',
    quoteAsset: 'USDT',
    catalogAt: catalog.at,
    asOf: clock.asOf,
    clockSource: clock.clockSource,
    signal: new AbortController().signal,
    onProgress: event => progress.push({
      phase: event.phase,
      ready: event.ready,
      pagesRead: event.pagesRead,
      pagesPlanned: event.pagesPlanned,
    }),
  });
  assert.equal(generated.snapshot.version, 2);
  assert.equal(generated.snapshot.source, 'binance-spot-public');
  assert.equal(generated.snapshot.symbol, 'FFUSDT');
  assert.equal(generated.snapshot.baseAsset, 'FF');
  assert.equal(generated.snapshot.quoteAsset, 'USDT');
  assert.deepEqual(Object.keys(generated.series), ['micro', 'short', 'day', 'week', 'macro']);
  assert.equal(generated.series.micro.status, 'complete');
  assert.equal(generated.series.micro.bars.length, 960);
  assert.equal(generated.series.short.bars.length, 720);
  assert.equal(generated.series.day.bars.length, 288);
  assert.equal(generated.series.week.bars.length, 168);
  assert.equal(generated.series.macro.status, 'complete');
  assert.ok(generated.series.macro.expected >= 354 && generated.series.macro.expected <= 372);
  assert.equal(generated.pagesPlanned, 19);
  assert.equal(generated.pagesRead, 19);
  assert.deepEqual(progress.at(-1), {
    phase: 'done',
    ready: ['micro', 'short', 'day', 'week', 'macro'],
    pagesRead: 19,
    pagesPlanned: 19,
  });
  assert.ok(progress.some(event => event.phase === 'micro' && event.ready.length === 0));
  assert.ok(progress.some(event => event.phase === 'short' && event.ready.includes('micro')));
  const decoded = decodeSnapshotV2(JSON.stringify(generated.snapshot));
  assert.ok(decoded);
  assert.equal(decoded?.id, generated.snapshot.id);
});

test('resolución de símbolos no concatena USDT a un par explícito y prefiere USDT solo cuando corresponde', () => {
  const items: CatalogItem[] = [
    { symbol: 'ETHBTC', baseAsset: 'ETH', quoteAsset: 'BTC', robotCompatible: false },
    { symbol: 'ETHUSDT', baseAsset: 'ETH', quoteAsset: 'USDT', robotCompatible: true },
    { symbol: 'ETHFDUSD', baseAsset: 'ETH', quoteAsset: 'FDUSD', robotCompatible: false },
  ];
  const explicit = resolveCatalogSymbol(items, 'ETH/BTC');
  assert.equal(explicit.status, 'resolved');
  if (explicit.status === 'resolved') assert.equal(explicit.item.symbol, 'ETHBTC');
  const missing = resolveCatalogSymbol(items, 'ETH/XYZ');
  assert.equal(missing.status, 'not-found');
  assert.equal(items.some(item => item.symbol === 'ETHXYZUSDT'), false);
  const ambiguous = resolveCatalogSymbol(items.filter(item => item.quoteAsset !== 'USDT'), 'ETH');
  assert.equal(ambiguous.status, 'ambiguous');
  const preferred = resolveCatalogSymbol(items, 'ETH');
  assert.equal(preferred.status, 'resolved');
  if (preferred.status === 'resolved') assert.equal(preferred.item.symbol, 'ETHUSDT');
});
