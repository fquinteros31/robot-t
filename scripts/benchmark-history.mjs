// B09.1: deterministic synthetic benchmark for history + coin stats at 10k/100k closures.
// Preparation is separated from measurement. Each scenario runs 5 warmups + 30 reads and
// reports p50/p95, bots deserialized, manual FIFO passes and an exact-result checksum so
// before/after runs can be compared value by value. Uses a throwaway file DB in an
// exclusive temp directory created for this process (never .logs/ or data/).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../server/store.ts';
import { createHistoryReader } from '../server/history.ts';
import { coinStatsCacheStats, readCoinStats, resetCoinStatsCacheStats } from '../server/coin-stats.ts';
import { presetStateViews } from '../server/preset-state.ts';

const sizes = (process.env.BENCH_SIZES ?? '10000,100000').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
const SYMBOLS = ['SOLUSDT', 'BTCUSDT', 'ETHUSDT', 'XRPUSDT', 'ADAUSDT'];
const ENVS = ['demo', 'testnet', 'real'];
const DAY_MS = 86_400_000;
const BASE = Date.UTC(2025, 0, 1);
const RANGE_FROM = '2025-11-01', RANGE_TO = '2025-12-31';

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function genBot(i, rand) {
  const symbol = SYMBOLS[Math.floor(rand() * SYMBOLS.length)];
  const environment = ENVS[Math.floor(rand() * ENVS.length)];
  const roll = rand();
  const status = roll < 0.7 ? 'COMPLETED' : roll < 0.85 ? 'CANCELLED' : roll < 0.9 ? 'SCHEDULE_MISSED' : roll < 0.96 ? 'ERROR' : 'ATTEMPT_RESTARTED';
  const finished = BASE + Math.floor(rand() * 365) * DAY_MS + Math.floor(rand() * 24) * 3_600_000; // hour ties on purpose
  const iso = new Date(finished).toISOString();
  const config = { symbol, capitalMode: 'amount', capital: 50, reservePercent: 1, entryTrailingPercent: 2, activationMode: 'none', activationValue: 0, exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false };
  const bot = {
    id: `bench-${i}`, presetId: `preset-${i % 50}`, environment, status, config,
    capitalReserved: '50', entrySubmitted: status !== 'SCHEDULE_MISSED', exitSubmitted: status === 'COMPLETED',
    tradingDisabled: status === 'COMPLETED' || status === 'CANCELLED', createdAt: new Date(finished - 3_600_000).toISOString(),
    updatedAt: iso, finishedAt: iso, buyCost: '50', sellableQty: '1', buyQty: '1', averageBuyPrice: '100', averageSellPrice: '101',
  };
  if (status === 'COMPLETED') {
    const pnl = Math.round((rand() * 6 - 3) * 100) / 100;
    bot.realizedPnl = String(pnl); bot.realizedPercent = String(pnl * 2);
    if (rand() < 0.05) bot.feesComplete = false;
    bot.exitOrder = { symbol, orderId: 1000 + i, clientOrderId: `sell-${i}`, status: 'FILLED', side: 'SELL', type: 'MARKET', origQty: '1', executedQty: '1', cummulativeQuoteQty: '101' };
  }
  if (status === 'CANCELLED' && rand() < 0.3) { // legacy restart attempts the reader must exclude
    bot.config = { ...config, loop: true }; bot.entryCancelReason = 'loop-timeout'; bot.buyCost = ''; bot.entrySubmitted = false; bot.exitOrder = undefined;
  }
  return bot;
}

function prepare(store, n) {
  const rand = mulberry32(0xB09);
  const bots = Array.from({ length: n }, (_, i) => genBot(i, rand));
  const insertBot = store.db.prepare('INSERT OR REPLACE INTO bots VALUES(?,?)');
  const insertProfile = store.db.prepare('INSERT OR IGNORE INTO bot_profiles VALUES(?,?)');
  const t0 = performance.now();
  store.transaction(() => {
    for (const bot of bots) {
      insertBot.run(bot.id, JSON.stringify(bot));
      const roll = rand();
      if (roll < 0.4) insertProfile.run(bot.id, 'prof-a');
      else if (roll < 0.55) insertProfile.run(bot.id, 'prof-b');
    }
  });
  // Manual fills for SOLUSDT (demo scope): buys before the range establish FIFO lots,
  // sells inside the range (some partial), some orders marked as managed.
  const scope = 'bench-scope', segment = 'bench-seg';
  store.manualPnl.connect(scope, segment, BASE);
  let trade = 1, orderSeq = 1;
  const fill = (time, side, qty, price, managedOrder) => {
    const order = { symbol: 'SOLUSDT', side, orderId: orderSeq++ };
    if (managedOrder) store.manualPnl.markManaged('demo', order, scope);
    store.manualPnl.record(scope, segment, { order, fill: { id: trade++, time, qty: String(qty), price: String(price), quoteQty: String(qty * price), commission: '0.01', commissionAsset: 'USDT' } });
  };
  store.transaction(() => {
    for (let i = 0; i < 600; i++) fill(BASE + i * DAY_MS * 0.5, 'BUY', 2, 100 + (i % 7), i % 23 === 0);
    for (let i = 0; i < 600; i++) {
      const at = Date.parse('2025-11-01T00:00:00Z') + i * 7_200_000;
      fill(at, 'SELL', i % 3 === 0 ? 0.5 : 1.5, 101 + (i % 5), i % 29 === 0);
    }
  });
  return performance.now() - t0;
}

const yieldLoop = () => new Promise(resolve => setImmediate(resolve));
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;

async function measure(name, fn, counters) {
  let checksum = '';
  for (let i = 0; i < 5; i++) { checksum = fn(); await yieldLoop(); }
  counters.deserialized = 0; counters.fifoPasses = 0;
  const times = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    checksum = fn();
    times.push(performance.now() - t0);
    await yieldLoop();
  }
  times.sort((a, b) => a - b);
  return { name, p50: percentile(times, 0.5), p95: percentile(times, 0.95), max: times.at(-1), deserialized: counters.deserialized, fifoPasses: counters.fifoPasses, checksum };
}

// EXPLAIN replicas of the store expressions (kept in sync with server/store.ts).
const botField = f => `json_extract(data,'$.${f}')`;
const botTime = v => `strftime('%Y-%m-%dT%H:%M:%fZ',${v})`;
const botClosed = botTime(`COALESCE(${botField('finishedAt')},${botField('updatedAt')})`);
const inactiveError = `(json_extract(data,'$.status')='ERROR' AND NOT (COALESCE(json_extract(data,'$.entrySubmitted'),0) OR (NOT COALESCE(json_extract(data,'$.tradingDisabled'),0) AND json_extract(data,'$.entryParams') IS NOT NULL) OR json_extract(data,'$.entryOrder') IS NOT NULL OR COALESCE(json_extract(data,'$.buyCost'),'')<>'' OR COALESCE(json_extract(data,'$.exitSubmitted'),0) OR json_extract(data,'$.exitOrder') IS NOT NULL))`;
const legacyRestart = `(${botField('status')}='CANCELLED' AND ${botField('config.loop')} AND COALESCE(${botField('entryCancelReason')},'') IN ('loop-timeout','drop') AND NOT COALESCE(${botField('userStopRequested')},0) AND NOT COALESCE(${botField('generalCancelRequested')},0) AND COALESCE(${botField('buyCost')},'')='' AND NOT COALESCE(${botField('exitSubmitted')},0) AND ${botField('exitOrder')} IS NULL AND CAST(COALESCE(${botField('entryOrder.executedQty')},${botField('buyQty')},0) AS REAL)=0)`;
const historyCandidate = `((${botField('status')} IN ('COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED') OR ${inactiveError}) AND ${botField('status')}<>'ATTEMPT_RESTARTED' AND NOT COALESCE(${legacyRestart},0))`;
function explain(store, label, sql, params) {
  const rows = store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params);
  console.log(`EXPLAIN ${label}: ${rows.map(r => String(r.detail)).join(' | ')}`);
}

let gitRev = process.env.BENCH_GIT_REV ?? 'unknown';
if (gitRev === 'unknown') {
  try { gitRev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() || 'unknown'; } catch { /* keep unknown */ }
}
const allResults = [];
for (const n of sizes) {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'spot-bench-'));
  assert.ok(resolve(tmpRoot).startsWith(resolve(tmpdir())), 'benchmark DB must live under the OS temp directory');
  const dbPath = join(tmpRoot, `benchmark-history-${n}.db`);
  let store;
  try {
  store = new Store(dbPath);
  const prepMs = prepare(store, n);
  resetCoinStatsCacheStats();

  const counters = { deserialized: 0, fifoPasses: 0 };
  const origCandidates = store.historyCandidates.bind(store);
  store.historyCandidates = () => { const rows = origCandidates(); counters.deserialized += rows.length; return rows; };
  if (typeof store.historyFilteredRows === 'function') {
    const origFiltered = store.historyFilteredRows.bind(store);
    store.historyFilteredRows = (...args) => { const rows = origFiltered(...args); counters.deserialized += rows.length; return rows; };
  }
  const origCoin = store.coinHistory.bind(store);
  store.coinHistory = function* (...args) { for (const bot of origCoin(...args)) { counters.deserialized++; yield bot; } };
  const origMovements = store.manualPnl.coinMovements.bind(store.manualPnl);
  store.manualPnl.coinMovements = function* (...args) { counters.fifoPasses++; yield* origMovements(...args); };

  const readHistory = createHistoryReader(store, env => ({ demo: 'prof-a', testnet: 'prof-a', real: 'prof-b' })[env]);
  const capture = { scope: 'bench-scope', capturing: true, segment: 'bench-seg' };
  const profileFor = env => ({ demo: 'prof-a', testnet: 'prof-a', real: 'prof-b' })[env];
  const coinQuery = (symbol, page) => ({ environment: 'demo', symbol, from: RANGE_FROM, to: RANGE_TO, origin: 'both', page });
  const heapStart = process.memoryUsage().heapUsed;

  const results = [];
  const histA = { environment: 'demo', result: 'all', symbol: '' };
  const histB = { environment: 'all', result: 'completed', symbol: 'SOL' };
  results.push(await measure('history first page (demo)', () => {
    const r = readHistory(histA, 25);
    return `count=${r.count} net=${r.overview?.total.net} first=${r.groups[0]?.bots[0]?.id} last=${r.groups.at(-1)?.bots.at(-1)?.id}`;
  }, counters));
  const firstPage = readHistory(histA, 25);
  results.push(await measure('history page 2', () => {
    const r = readHistory(histA, 25, firstPage.next);
    return `count=${r.count} first=${r.groups[0]?.bots[0]?.id}`;
  }, counters));
  results.push(await measure('history filter completed+SOL substring', () => {
    const r = readHistory(histB, 25);
    return `count=${r.count} net=${r.overview?.total.net} completed=${r.overview?.results.completed}`;
  }, counters));
  results.push(await measure('history day filter', () => {
    const r = readHistory({ ...histA, day: '2025-11-15' }, 25);
    return `count=${r.count} days=${r.overview?.days.length}`;
  }, counters));
  { // A-B-A alternation: 30 reads alternating filters.
    for (let i = 0; i < 5; i++) { readHistory(i % 2 ? histB : histA, 25); await yieldLoop(); }
    counters.deserialized = 0; counters.fifoPasses = 0;
    const times = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      readHistory(i % 2 ? histB : histA, 25);
      times.push(performance.now() - t0);
      await yieldLoop();
    }
    times.sort((a, b) => a - b);
    results.push({ name: 'history alternation A-B-A', p50: percentile(times, 0.5), p95: percentile(times, 0.95), max: times.at(-1), deserialized: counters.deserialized, fifoPasses: 0, checksum: 'alternating' });
  }
  results.push(await measure('coin-stats SOL page 1', () => {
    const r = readCoinStats(store, coinQuery('SOLUSDT', 1), capture, profileFor('demo'));
    return `count=${r.count} net=${r.summary.net} first=${r.movements[0]?.time}`;
  }, counters));
  const coinPage2 = await measure('coin-stats SOL page 2', () => {
    const r = readCoinStats(store, coinQuery('SOLUSDT', 2), capture, profileFor('demo'));
    return `count=${r.count} net=${r.summary.net} first=${r.movements[0]?.time}`;
  }, counters);
  results.push(coinPage2);
  results.push(await measure('coin-stats alternation SOL/BTC page 1', () => {
    const r = readCoinStats(store, coinQuery('SOLUSDT', 1), capture, profileFor('demo'));
    const b = readCoinStats(store, coinQuery('BTCUSDT', 1), capture, profileFor('demo'));
    return `sol=${r.count}/${r.summary.net} btc=${b.count}/${b.summary.net}`;
  }, counters));
  // Engine priority: a second connection holds an IMMEDIATE write transaction (engine writing);
  // coin reads on this connection must still complete under WAL.
  {
    const other = new DatabaseSync(dbPath);
    other.exec('BEGIN IMMEDIATE');
    const priority = await measure('coin-stats during engine write transaction', () => {
      const r = readCoinStats(store, coinQuery('SOLUSDT', 1), capture, profileFor('demo'));
      return `count=${r.count} net=${r.summary.net}`;
    }, counters);
    other.exec('ROLLBACK');
    other.close();
    results.push(priority);
  }
  // New closure invalidates and is measured over 30 reads (rebuild on first, cache after).
  store.save({ ...genBot(n + 777, mulberry32(42)), id: 'bench-new-closure', environment: 'demo', config: { symbol: 'SOLUSDT', capitalMode: 'amount', capital: 50, reservePercent: 1, entryTrailingPercent: 2, activationMode: 'none', activationValue: 0, exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false }, status: 'COMPLETED', finishedAt: '2025-12-31T23:00:00.000Z', updatedAt: '2025-12-31T23:00:00.000Z', realizedPnl: '1.5', realizedPercent: '3' });
  results.push(await measure('coin-stats after new closure (30 reads)', () => {
    const r = readCoinStats(store, coinQuery('SOLUSDT', 1), capture, profileFor('demo'));
    return `count=${r.count} net=${r.summary.net}`;
  }, counters));

  console.log(`\n=== BENCH n=${n} prep=${prepMs.toFixed(0)}ms heapDelta=${(((process.memoryUsage().heapUsed - heapStart) / 1048576)).toFixed(1)}MiB rss=${(process.memoryUsage().rss / 1048576).toFixed(0)}MiB ===`);
  for (const r of results) console.log(`${r.name}: p50=${r.p50.toFixed(2)}ms p95=${r.p95.toFixed(2)}ms max=${r.max.toFixed(2)}ms deserialized=${r.deserialized} fifoPasses=${r.fifoPasses} checksum="${r.checksum}"`);
  console.log(`coin cache: ${JSON.stringify(coinStatsCacheStats(store))}`);
  explain(store, 'coin-history', `SELECT data FROM bots WHERE ${historyCandidate} AND ${botField('environment')}=? AND ${botField('config.symbol')}=? AND ${botClosed}>=? AND ${botClosed}<? ORDER BY ${botClosed},rowid`, ['demo', 'SOLUSDT', '2025-11-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z']);
  explain(store, 'history-candidates', `SELECT data FROM bots WHERE ${historyCandidate} ORDER BY ${botClosed} DESC,rowid`, []);
  explain(store, 'history-filtered (demo+SOL+COMPLETED)', `SELECT data FROM bots WHERE ${historyCandidate} AND ${botField('environment')}=? AND INSTR(${botField('config.symbol')},?)>0 AND ${botField('status')}=? ORDER BY ${botClosed} DESC,rowid`, ['demo', 'SOL', 'COMPLETED']);
  allResults.push({
    n, prepMs: Number(prepMs.toFixed(1)),
    heapDeltaMiB: Number(((process.memoryUsage().heapUsed - heapStart) / 1048576).toFixed(1)),
    rssMiB: Number((process.memoryUsage().rss / 1048576).toFixed(0)),
    scenarios: results.map(r => ({ name: r.name, p50: Number(r.p50.toFixed(3)), p95: Number(r.p95.toFixed(3)), max: Number(r.max.toFixed(3)), deserialized: r.deserialized, fifoPasses: r.fifoPasses, checksum: r.checksum })),
  });
  store.close();
  store = undefined;
  } finally {
    try { store?.close(); } catch { /* already closed */ }
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}
// Robots + Tramos scenarios (M31): separate in-memory stores keep history counts untouched.
const extraResults = [];
for (const n of [50, 500, 2000]) {
  const store = new Store(':memory:');
  try {
    const now = new Date().toISOString();
    store.savePresets(Array.from({ length: n }, (_, i) => ({
      id: `bench-preset-${i}`, sortOrder: i + 1, environment: ['demo', 'testnet', 'real'][i % 3],
      createdAt: now, updatedAt: now,
      config: { symbol: SYMBOLS[i % SYMBOLS.length], capitalMode: 'amount', capital: 50, reservePercent: 1, entryTrailingPercent: 2, activationMode: 'none', activationValue: 0, exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false },
    })));
    const scenario = await measure(`robots state views ${n}`, () => {
      const views = presetStateViews(store);
      return `count=${views.length} first=${views[0]?.id} last=${views.at(-1)?.id}`;
    }, { deserialized: 0, fifoPasses: 0 });
    extraResults.push({ area: 'robots', n, ...scenario });
    console.log(`${scenario.name}: p50=${scenario.p50.toFixed(2)}ms p95=${scenario.p95.toFixed(2)}ms max=${scenario.max.toFixed(2)}ms checksum="${scenario.checksum}"`);
  } finally { store.close(); }
}
{
  const store = new Store(':memory:');
  try {
    const bot = { id: 'bench-tramo', environment: 'demo', config: { symbol: 'SOLUSDT' } };
    const day1 = Date.parse('2026-01-02T15:00:00Z');
    store.protectionActivity.recordHistorical(bot, Array.from({ length: 200 }, (_, i) => (
      { kind: 'tier', at: day1 + i * 1000, data: { kind: 'tier', tierIndex: 0, orderId: 1000 + i, stopPrice: '99', fallback: false } }
    )), 'bench-prof');
    const scenario = await measure('tramos history 200 positions page', () => {
      const r = store.protectionActivity.history(['bench-prof'], { environment: 'demo', symbol: 'SOLUSDT', size: 200 });
      return `count=${r.count} entries=${r.entries.length} next=${r.next ?? 'none'}`;
    }, { deserialized: 0, fifoPasses: 0 });
    extraResults.push({ area: 'tramos', n: 200, ...scenario });
    console.log(`${scenario.name}: p50=${scenario.p50.toFixed(2)}ms p95=${scenario.p95.toFixed(2)}ms max=${scenario.max.toFixed(2)}ms checksum="${scenario.checksum}"`);
  } finally { store.close(); }
}

console.log('\nBENCH DONE');
console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  at: new Date().toISOString(), gitRev, seed: '0xB09', sizes, results: allResults, extraScenarios: extraResults,
}, null, 2));
