import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { localApi } from './helpers/local-api';
import { decodeSnapshotFileList, decodeSnapshotProgress, decodeSnapshotResult } from '../shared/snapshot-api';
import { bounds, buildSeries, type Scale, type SnapshotV2 } from '../shared/market-bars';
import { SnapshotJobError, SnapshotJobs, type SnapshotCatalogPort, type SnapshotSourcePort } from '../server/snapshot-jobs';
import { BacktestWorkQueue } from '../server/backtest-work';
import { BackgroundGate } from '../server/trading-priority';

const AS_OF = Date.UTC(2026, 4, 31, 14, 2, 37);
const HOST = 'https://data-api.binance.vision';

function marketFetch(options: { block?: () => Promise<void>; failKlines?: () => boolean } = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.origin, HOST);
    if (url.pathname === '/api/v3/exchangeInfo') {
      assert.equal(url.searchParams.get('permissions'), 'SPOT');
      return Response.json({
        symbols: [
          { symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
          { symbol: 'ETHBTC', baseAsset: 'ETH', quoteAsset: 'BTC', status: 'TRADING', isSpotTradingAllowed: true },
          { symbol: 'OLDUSDT', baseAsset: 'OLD', quoteAsset: 'USDT', status: 'BREAK', isSpotTradingAllowed: true },
          { symbol: '币安人生USDT', baseAsset: '币安人生', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
          { symbol: 'BADPAIR', baseAsset: 'BAD', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true },
        ],
      });
    }
    if (url.pathname === '/api/v3/time') return Response.json({ serverTime: AS_OF });
    if (url.pathname === '/api/v3/klines') {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (options.block) await options.block();
      if (options.failKlines?.()) return Response.json({ code: -1121, msg: 'Invalid symbol.' }, { status: 400 });
      const interval = url.searchParams.get('interval') ?? '1m';
      const step = ({ '1s': 1_000, '1m': 60_000, '5m': 300_000, '1h': 3_600_000, '4h': 14_400_000 } as Record<string, number>)[interval];
      assert.ok(step, `unexpected interval ${interval}`);
      const start = Number(url.searchParams.get('startTime'));
      const end = Number(url.searchParams.get('endTime'));
      const limit = Number(url.searchParams.get('limit'));
      assert.equal(url.searchParams.has('timeZone'), false);
      assert.ok(limit > 0 && limit <= 1000);
      const rows: unknown[][] = [];
      for (let t = start; t <= end && rows.length < limit; t += step) {
        rows.push([t, '100', '102', '99', '101', '1', t + step - 1, '100', 2, '0.4', '40', '0']);
      }
      return Response.json(rows);
    }
    throw new Error('Unexpected public route ' + url.pathname);
  }) as typeof fetch;
}

async function collect(api: Awaited<ReturnType<typeof localApi>>, path: string, auth: Record<string, string>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const response = await api.call(path, 'GET', undefined, auth);
    assert.equal(response.status, 200);
    const progress = decodeSnapshotProgress(response.body);
    assert.ok(progress, 'valid progress contract');
    if (progress.status === 'completed' || progress.status === 'failed' || progress.status === 'cancelled') return progress;
    await delay(20);
  }
  throw new Error('job did not finish');
}

test('market snapshot API creates scoped captures, validates requests, and manages saved files', async () => {
  const api = await localApi({ externalResponse: marketFetch() });
  try {
    const session = await api.call('/session');
    const auth = { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    const base = '/market-snapshots';

    const anonymous = await api.call(base + '/catalog');
    assert.equal(anonymous.status, 401);
    const catalog = await api.call(base + '/catalog', 'GET', undefined, auth);
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.stale, false);
    assert.deepEqual(catalog.body.items.map((item: { symbol: string }) => item.symbol), ['ETHBTC', 'FFUSDT']);

    const requestId = crypto.randomUUID();
    const request = { requestId, symbol: 'ff', save: true };
    const start = await api.call(base + '/jobs', 'POST', request, auth);
    assert.equal(start.status, 202);
    assert.equal(start.body.status, 'queued');
    const repeated = await api.call(base + '/jobs', 'POST', request, auth);
    assert.equal(repeated.status, 202);
    assert.equal(repeated.body.jobId, start.body.jobId);
    const conflict = await api.call(base + '/jobs', 'POST', { ...request, save: false }, auth);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'SNAPSHOT_REQUEST_CONFLICT');
    const cutoff = Date.UTC(2026, 4, 28, 23, 3, 11);
    assert.equal((await api.call(base + '/jobs', 'POST', {...request, asOf: cutoff}, auth)).status, 409);
    const future = await api.call(base + '/jobs', 'POST', {
      ...request, requestId: crypto.randomUUID(), asOf: Date.now() + 86_400_000,
    }, auth);
    assert.equal(future.status, 400);
    assert.equal(future.body.code, 'INVALID_SNAPSHOT_CUTOFF');
    assert.equal((await api.call(base + '/jobs', 'POST', { ...request, environment: 'real' }, auth)).status, 400);
    const analysis = await api.call(base + '/jobs', 'POST', { requestId: crypto.randomUUID(), symbol: 'ETH/BTC', save: false, asOf: cutoff }, auth);
    assert.equal(analysis.status, 202);

    const progress = await collect(api, base + '/jobs/' + start.body.jobId, auth);
    assert.equal(progress.status, 'completed');
    assert.equal(progress.symbol, 'FFUSDT');
    assert.equal(progress.phase, 'done');
    assert.deepEqual(progress.ready, ['micro', 'short', 'day', 'week', 'macro']);
    assert.ok(progress.pagesRead >= 19, 'micro pages plus native pages are reported');
    assert.ok(progress.pagesPlanned >= progress.pagesRead);
    assert.match(progress.snapshotId ?? '', /^[0-9a-f-]{36}$/i);

    const resultResponse = await api.call(base + '/jobs/' + start.body.jobId + '/result', 'GET', undefined, auth);
    assert.equal(resultResponse.status, 200);
    const result = decodeSnapshotResult(resultResponse.body);
    assert.ok(result);
    assert.equal(result.saved, true);
    assert.match(result.fileName ?? '', /^FFUSDT_2026-05-31T140237Z_[0-9a-f]{8}\.json$/);
    const { snapshot } = result;
    assert.equal(snapshot.version, 2);
    assert.equal(snapshot.id, progress.snapshotId);
    assert.equal(snapshot.symbol, 'FFUSDT');
    assert.ok(Math.abs(snapshot.asOf - AS_OF) <= 10, 'exchange clock uses the measured round-trip offset');
    assert.equal(snapshot.clockSource, 'exchange');
    assert.equal(snapshot.series.micro.bars.length, 960);
    assert.equal(snapshot.series.short.bars.length, 720);
    assert.equal(snapshot.series.day.bars.length, 288);
    assert.equal(snapshot.series.week.bars.length, 168);
    assert.equal(snapshot.series.macro.bars.length, 366);
    assert.equal(api.realOrders(), 0);

    const files = await api.call(base + '/files', 'GET', undefined, auth);
    assert.equal(files.status, 200);
    const list = decodeSnapshotFileList(files.body);
    assert.ok(list);
    assert.equal(list.total, 1);
    assert.equal(list.items[0].id, snapshot.id);
    assert.equal(list.items[0].quality, 'complete');
    assert.equal(list.items[0].fileName, snapshot.id + '.json');
    const opened = await api.call(base + '/files/' + snapshot.id, 'GET', undefined, auth);
    assert.equal(opened.status, 200);
    assert.equal(opened.body.snapshot.id, snapshot.id);
    assert.equal(opened.body.saved, true);
    assert.equal(opened.body.fileName, result.fileName);
    const savedAgain = await api.call(base + '/jobs/' + start.body.jobId + '/save', 'POST', {}, auth);
    assert.equal(savedAgain.status, 200);
    assert.equal(savedAgain.body.fileName, result.fileName);
    const cancelDone = await api.call(base + '/jobs/' + start.body.jobId + '/cancel', 'POST', {}, auth);
    assert.equal(cancelDone.status, 200);
    assert.equal(cancelDone.body.status, 'completed');

    const analysisProgress = await collect(api, base + '/jobs/' + analysis.body.jobId, auth);
    assert.equal(analysisProgress.status, 'completed');
    assert.equal(analysisProgress.symbol, 'ETHBTC');
    const analysisResult = await api.call(base + '/jobs/' + analysis.body.jobId + '/result', 'GET', undefined, auth);
    assert.equal(analysisResult.status, 200);
    assert.equal(analysisResult.body.saved, false);
    assert.equal(analysisResult.body.fileName, undefined);
    const historical = decodeSnapshotResult(analysisResult.body)?.snapshot;
    assert.ok(historical);
    assert.equal(historical.asOf, cutoff);
    assert.equal(historical.historical, true);
    assert.ok(historical.generatedAt > cutoff);
    assert.ok(historical.warnings.some(warning => warning.code === 'BOOK_HISTORICAL_UNAVAILABLE'));
    for (const [key, series] of Object.entries(historical.series)) {
      const range = bounds(key as Scale, cutoff);
      assert.equal(series.from, range.from);
      assert.equal(series.toExclusive, range.toExclusive);
      assert.equal(series.bars.at(-1)?.t, range.toExclusive - range.stepMs);
    }
    const savedLater = await api.call(base + '/jobs/' + analysis.body.jobId + '/save', 'POST', {}, auth);
    assert.equal(savedLater.status, 200);
    assert.equal(savedLater.body.saved, true);
    assert.equal((await api.call(base + '/files', 'GET', undefined, auth)).body.total, 2);

    // Saving a newer report for the same symbol keeps only the latest capture for that pair.
    const repeat = await api.call(base + '/jobs', 'POST', { requestId: crypto.randomUUID(), symbol: 'ff', save: true }, auth);
    assert.equal(repeat.status, 202);
    const repeatProgress = await collect(api, base + '/jobs/' + repeat.body.jobId, auth);
    assert.equal(repeatProgress.status, 'completed');
    assert.notEqual(repeatProgress.snapshotId, snapshot.id);
    const afterRepeat = decodeSnapshotFileList((await api.call(base + '/files', 'GET', undefined, auth)).body);
    assert.ok(afterRepeat);
    assert.equal(afterRepeat.total, 2);
    assert.deepEqual(
      afterRepeat.items.filter(item => item.symbol === 'FFUSDT').map(item => item.id),
      [repeatProgress.snapshotId],
    );
    assert.equal((await api.call(base + '/files/' + snapshot.id, 'GET', undefined, auth)).status, 404);
    assert.equal((await api.call(base + '/files/' + analysisProgress.snapshotId, 'GET', undefined, auth)).status, 200);
    const latestFfId = repeatProgress.snapshotId!;

    assert.equal((await api.call(base + '/files', 'DELETE', { ids: ['../spot.sqlite'] }, auth)).status, 400);
    const deleted = await api.call(base + '/files', 'DELETE', { ids: [latestFfId] }, auth);
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { deleted: [latestFfId], missing: [], failed: [] });
    const deletedAgain = await api.call(base + '/files', 'DELETE', { ids: [latestFfId] }, auth);
    assert.deepEqual(deletedAgain.body, { deleted: [], missing: [latestFfId], failed: [] });
    assert.equal((await api.call(base + '/files/' + latestFfId, 'GET', undefined, auth)).status, 404);
    assert.equal((await api.call(base + '/files/' + crypto.randomUUID(), 'GET', undefined, auth)).status, 404);
    assert.equal((await api.call(base + '/jobs/' + crypto.randomUUID(), 'GET', undefined, auth)).status, 404);
    assert.equal((await api.call(base + '/jobs/not-a-uuid', 'GET', undefined, auth)).status, 400);
    assert.ok(api.outbound.some(url => url.startsWith(HOST + '/api/v3/klines?')));
  } finally {
    await api.close();
  }
});

test('market snapshot API rejects a failed public request without publishing a partial file', async () => {
  let fail = false;
  const api = await localApi({ externalResponse: marketFetch({ failKlines: () => fail }) });
  try {
    const session = await api.call('/session');
    const auth = { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    const base = '/market-snapshots';
    const request = { requestId: crypto.randomUUID(), symbol: 'FFUSDT', save: true };
    fail = true;
    const started = await api.call(base + '/jobs', 'POST', request, auth);
    assert.equal(started.status, 202);
    const progress = await collect(api, base + '/jobs/' + started.body.jobId, auth);
    assert.equal(progress.status, 'failed');
    assert.ok(progress.error?.code);
    const result = await api.call(base + '/jobs/' + started.body.jobId + '/result', 'GET', undefined, auth);
    assert.equal(result.status, 404);
    assert.equal((await api.call(base + '/files', 'GET', undefined, auth)).body.total, 0);
    assert.equal(api.realOrders(), 0);
  } finally {
    await api.close();
  }
});

function fixtureSnapshot(id: string, asOf: number, generatedAt = asOf + 1): SnapshotV2 {
  const microFrom = bounds('micro', asOf).from;
  const rows = Array.from({ length: 15 }, (_, second) => ({
    t: microFrom + second * 1_000,
    o: '100', h: '101', l: '99', c: '100',
    baseVolume: '1', quoteVolume: '100', trades: 1, takerBuyBase: '0.4', takerBuyQuote: '40',
  }));
  const series = {} as Record<Scale, ReturnType<typeof buildSeries>>;
  for (const key of ['micro', 'short', 'day', 'week', 'macro'] as const) {
    series[key] = buildSeries(key, asOf, key === 'micro' ? rows : []);
  }
  return {
    version: 2, id, source: 'binance-spot-public', symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT',
    asOf, generatedAt, clockSource: 'exchange', catalogAt: asOf - 60_000, series, warnings: [],
  };
}

function fixtureJobs(source: SnapshotSourcePort, options: {
  now?: () => number;
  ttlMs?: number;
  maxTemporary?: number;
  library?: null;
} = {}) {
  const now = options.now ?? (() => AS_OF + 1_000);
  const catalog: SnapshotCatalogPort = {
    read: async () => ({
      at: AS_OF - 60_000, stale: false,
      items: [{ symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT', robotCompatible: true }],
    }),
  };
  let counter = 0;
  const jobs = new SnapshotJobs({
    request: marketFetch(),
    backgroundGate: new BackgroundGate(() => ({ paused: false }), 1),
    backtestQueue: new BacktestWorkQueue(),
    reportDirectory: 'unused-test-directory',
    catalog,
    source,
    library: options.library === undefined ? null : options.library,
    now,
    createId: () => `60000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    ...(options.ttlMs !== undefined ? { temporaryTtlMs: options.ttlMs } : {}),
    ...(options.maxTemporary !== undefined ? { maxTemporaryResults: options.maxTemporary } : {}),
  });
  return { jobs, now };
}

async function waitTerminal(jobs: SnapshotJobs, id: string) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const progress = jobs.get(id);
    if (progress.status === 'completed' || progress.status === 'failed' || progress.status === 'cancelled') return progress;
    await delay(2);
  }
  throw new Error('job did not reach terminal state');
}

test('B03 queue admits one active and two waiting, rejects overflow, and cancels queued and running work', async () => {
  const releases: Array<() => void> = [];
  const started: string[] = [];
  const source: SnapshotSourcePort = {
    generate: async input => {
      started.push(input.id);
      input.onProgress({ phase: 'micro', ready: [], pagesRead: 1, pagesPlanned: 19 });
      await new Promise<void>((resolve, reject) => {
        releases.push(resolve);
        input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
      });
      input.signal.throwIfAborted();
      return fixtureSnapshot(input.id, AS_OF);
    },
  };
  const { jobs } = fixtureJobs(source);
  try {
    const ids = [1, 2, 3].map(() => jobs.create({ requestId: crypto.randomUUID(), symbol: 'FFUSDT', save: false }).jobId);
    await delay(5);
    assert.equal(started.length, 1);
    assert.equal(jobs.get(ids[0]).status, 'running');
    assert.equal(jobs.get(ids[1]).status, 'queued');
    assert.equal(jobs.get(ids[2]).status, 'queued');
    assert.throws(
      () => jobs.create({ requestId: crypto.randomUUID(), symbol: 'FFUSDT', save: false }),
      (error: unknown) => error instanceof SnapshotJobError && error.status === 429 && error.code === 'SNAPSHOT_QUEUE_FULL',
    );

    const cancelledQueued = jobs.cancel(ids[1]);
    assert.equal(cancelledQueued.status, 'cancelled');
    assert.equal(jobs.cancel(ids[1]).status, 'cancelled');
    assert.throws(
      () => jobs.result(ids[1]),
      (error: unknown) => error instanceof SnapshotJobError && error.status === 404,
    );

    const cancelledRunning = jobs.cancel(ids[0]);
    assert.equal(cancelledRunning.status, 'cancelled');
    const first = await waitTerminal(jobs, ids[0]);
    assert.equal(first.status, 'cancelled');
    await delay(10);
    assert.equal(started.length, 2, 'cancelling a queued job lets the next waiting job start');
    releases[1]();
    const third = await waitTerminal(jobs, ids[2]);
    assert.equal(third.status, 'completed');
    assert.equal(jobs.result(ids[2]).snapshot.symbol, 'FFUSDT');
  } finally {
    await jobs.stop();
  }
});

test('B03 temporary results expire, keep at most five terminal results, and survive save failures as downloadable temporaries', async () => {
  let clock = AS_OF + 1_000;
  const source: SnapshotSourcePort = {
    generate: async input => {
      input.signal.throwIfAborted();
      return fixtureSnapshot(input.id, AS_OF, clock);
    },
  };
  const { jobs } = fixtureJobs(source, { now: () => clock, ttlMs: 1_000, maxTemporary: 5 });
  try {
    const ids: string[] = [];
    for (let index = 0; index < 6; index++) {
      const created = jobs.create({ requestId: crypto.randomUUID(), symbol: 'FFUSDT', save: true });
      ids.push(created.jobId);
      assert.equal((await waitTerminal(jobs, created.jobId)).status, 'completed');
    }
    assert.throws(
      () => jobs.result(ids[0]),
      (error: unknown) => error instanceof SnapshotJobError && error.status === 410 && error.code === 'RESULT_EXPIRED',
    );
    const last = jobs.result(ids[5]);
    assert.equal(last.saved, false);
    assert.match(last.saveError ?? '', /biblioteca|guardar/i);
    assert.equal((await jobs.save(ids[5])).saved, false);

    clock += 1_001;
    assert.throws(
      () => jobs.result(ids[5]),
      (error: unknown) => error instanceof SnapshotJobError && error.status === 410 && error.code === 'RESULT_EXPIRED',
    );
  } finally {
    await jobs.stop();
  }
});
