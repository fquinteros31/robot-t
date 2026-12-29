// M31 controlled-adapter scenarios shared by scripts/benchmark-engine.mjs and
// tests/benchmark-engine.test.ts. No real network and no private data: the only
// gateway is the deterministic Demo fixture over a throwaway store (in-memory or a
// file under an exclusive OS temp directory), the engine clock is injected, and
// navigation cycles run against fake timers/event targets driving the real
// startVisualPolling cleanup contract. Every scenario asserts its invariants on
// every rep (exact BUY/SELL send counts, no listener/timer accumulation) and
// returns only aggregate counts and a body-free checksum for the JSON report.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BinanceError } from '../server/binance';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { Store } from '../server/store';
import { START_GRACE_MS, chileToUtc } from '../shared/schedule';
import { startVisualPolling } from '../src/visual-polling';
import type { BotConfig, Order } from '../shared/types';

export interface RepResult {
  durations: Record<string, number>;
  checksum: string;
  counts: Record<string, number>;
}

export interface OperationSummary { p50: number; p95: number; max: number }

export interface ScenarioSummary {
  name: string;
  area: 'motor' | 'navegacion';
  operations: Record<string, OperationSummary>;
  checksum: string;
  counts: Record<string, number>;
  reps: number;
  warmups: number;
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;

/** Runs warmups + reps of one scenario; every rep must return the same checksum. */
export async function measureReps(
  name: string,
  area: ScenarioSummary['area'],
  opts: { warmups: number; reps: number },
  run: (rep: number) => Promise<RepResult>,
): Promise<ScenarioSummary> {
  for (let i = 0; i < opts.warmups; i++) await run(i);
  const byOperation = new Map<string, number[]>();
  let checksum: string | undefined;
  let counts: Record<string, number> = {};
  for (let i = 0; i < opts.reps; i++) {
    const r = await run(i);
    checksum ??= r.checksum;
    assert.equal(r.checksum, checksum, `${name}: rep ${i} checksum drifted (${r.checksum} != ${checksum})`);
    counts = r.counts;
    for (const [op, ms] of Object.entries(r.durations)) {
      const list = byOperation.get(op) ?? [];
      list.push(ms);
      byOperation.set(op, list);
    }
  }
  const operations: Record<string, OperationSummary> = {};
  for (const [op, times] of [...byOperation].sort(([a], [b]) => a.localeCompare(b))) {
    times.sort((a, b) => a - b);
    operations[op] = {
      p50: Number(percentile(times, 0.5).toFixed(3)),
      p95: Number(percentile(times, 0.95).toFixed(3)),
      max: Number(times.at(-1)!.toFixed(3)),
    };
  }
  return { name, area, operations, checksum: checksum ?? '', counts, reps: opts.reps, warmups: opts.warmups };
}

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t0 = performance.now();
  const value = await fn();
  return [value, performance.now() - t0];
}

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function drain(engine: Engine) {
  await engine.exclusive(async () => {});
  await turn();
}

const BASE_CONFIG: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 100, reservePercent: 0,
  entryTrailingPercent: 0.5, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};
const SCHEDULED_LOCAL = '2026-10-21T10:30:00';
const SCHEDULED_DUE = Date.parse(chileToUtc(SCHEDULED_LOCAL));
const DELAYED_BASE = Date.parse('2026-01-05T12:00:00Z');

export type FixtureStorage = 'memory' | 'file';

interface SendCounts { buySends: number; sellSends: number; placeIds: string[] }

interface Fixture {
  store: Store;
  gateway: Demo;
  engine: Engine;
  counts: SendCounts;
  dbPath?: string;
  setNow: (value: number) => void;
  orderCount: () => number;
  close: () => void;
}

let fixtureSeq = 0;

/**
 * Controlled fixture: Demo gateway wrapped with a send counter (the only "network"),
 * an injected engine clock and a throwaway store. `root` (file storage) must be an
 * exclusive temp directory created by the caller; each fixture file is removed on close.
 */
function createFixture(opts: {
  now: number;
  storage?: FixtureStorage;
  root?: string;
  sellHook?: (params: Record<string, string>, proceed: () => Promise<Order>) => Promise<Order>;
}): Fixture {
  const storage = opts.storage ?? 'memory';
  let dbPath: string | undefined;
  if (storage === 'file') {
    assert.ok(opts.root, 'file storage requires an exclusive temp root');
    assert.ok(resolve(opts.root).startsWith(resolve(tmpdir())), 'benchmark DB must live under the OS temp directory');
    dbPath = join(opts.root, `engine-${fixtureSeq++}.db`);
  }
  const store = new Store(dbPath ?? ':memory:');
  const gateway = new Demo(store);
  const counts: SendCounts = { buySends: 0, sellSends: 0, placeIds: [] };
  const originalPlace = gateway.place.bind(gateway);
  gateway.place = async params => {
    counts.placeIds.push(params.newClientOrderId ?? '');
    if (params.side === 'BUY') counts.buySends++;
    else if (params.side === 'SELL') counts.sellSends++;
    if (params.side === 'SELL' && opts.sellHook) return opts.sellHook(params, () => originalPlace(params));
    return originalPlace(params);
  };
  let now = opts.now;
  const engine = new Engine(store, gateway, () => now);
  return {
    store, gateway, engine, counts, dbPath,
    setNow: value => { now = value; },
    orderCount: () => Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n),
    close: () => {
      store.close();
      if (dbPath) for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
    },
  };
}

function assertNoResendOfSameId(counts: SendCounts) {
  assert.equal(new Set(counts.placeIds).size, counts.placeIds.length, 'the same clientOrderId must never be sent twice');
}

/** Scheduled activation fired at due+delayMs: exactly one BUY, startedAt set from the injected clock. */
export async function runScheduledActivationOnce(opts: { delayMs: number; storage?: FixtureStorage; root?: string }): Promise<RepResult> {
  assert.ok(opts.delayMs <= START_GRACE_MS, 'delay beyond the grace window is the SCHEDULE_MISSED scenario');
  const f = createFixture({ now: SCHEDULED_DUE - 100_000, storage: opts.storage, root: opts.root });
  try {
    const config: BotConfig = { ...BASE_CONFIG, scheduledLocal: SCHEDULED_LOCAL };
    const bot = await f.engine.create(config, randomUUID());
    assert.equal(bot.status, 'SCHEDULED');
    assert.equal(bot.entrySubmitted, false);
    f.setNow(SCHEDULED_DUE - 90_000);
    f.engine.prepareScheduled();
    await turn();
    f.setNow(SCHEDULED_DUE + opts.delayMs);
    const [, runScheduledMs] = await timed(() => f.engine.runScheduled());
    await f.engine.runScheduled(); // duplicate dispatch must not resend
    const after = f.store.bot(bot.id);
    assert.equal(after.status, 'ENTRY_PENDING');
    assert.equal(after.entrySubmitted, true);
    assert.equal(after.startedAt, new Date(SCHEDULED_DUE + opts.delayMs).toISOString());
    assert.equal(f.counts.buySends, 1);
    assert.equal(f.counts.sellSends, 0);
    assertNoResendOfSameId(f.counts);
    const latenessMs = Date.parse(after.startedAt!) - SCHEDULED_DUE;
    assert.equal(latenessMs, opts.delayMs);
    return {
      durations: { runScheduledMs },
      checksum: `status=${after.status} buys=1 sells=0 latenessMs=${latenessMs}`,
      counts: { buys: 1, sells: 0, orders: f.orderCount(), latenessMs },
    };
  } finally { f.close(); }
}

/** Past the 60 s grace window the scheduled start is missed and nothing is sent. */
export async function checkScheduledMissedOnce(opts: { storage?: FixtureStorage; root?: string } = {}): Promise<RepResult> {
  const f = createFixture({ now: SCHEDULED_DUE - 100_000, storage: opts.storage, root: opts.root });
  try {
    const bot = await f.engine.create({ ...BASE_CONFIG, scheduledLocal: SCHEDULED_LOCAL }, randomUUID());
    f.setNow(SCHEDULED_DUE + START_GRACE_MS + 1_000);
    await f.engine.runScheduled();
    await f.engine.runScheduled();
    const after = f.store.bot(bot.id);
    assert.equal(after.status, 'SCHEDULE_MISSED');
    assert.equal(after.entrySubmitted, false);
    assert.equal(f.counts.buySends, 0);
    assert.equal(f.orderCount(), 0);
    return {
      durations: {},
      checksum: `status=${after.status} buys=0 orders=0`,
      counts: { buys: 0, sells: 0, orders: 0 },
    };
  } finally { f.close(); }
}

/** Partial BUY creates no exit; FILLED creates exactly one; extra reconciles send nothing. */
export async function runPartialPurchaseOnce(opts: { storage?: FixtureStorage; root?: string } = {}): Promise<RepResult> {
  const f = createFixture({ now: DELAYED_BASE, storage: opts.storage, root: opts.root });
  try {
    const bot = await f.engine.create(BASE_CONFIG, randomUUID());
    assert.equal(f.counts.buySends, 1);
    await f.gateway.inject(bot.entryClientId, 'partial');
    const [, reconcilePartialMs] = await timed(() => f.engine.reconcile());
    let current = f.store.bot(bot.id);
    assert.equal(current.status, 'ENTRY_PARTIALLY_FILLED');
    assert.equal(current.exitOrder, undefined);
    assert.equal(f.counts.sellSends, 0);
    await f.engine.reconcile();
    assert.equal(f.counts.sellSends, 0, 'a partial BUY must never trigger a duplicate reconciliation send');
    await f.gateway.inject(bot.entryClientId, 'filled');
    const [, reconcileFilledMs] = await timed(() => f.engine.reconcile());
    current = f.store.bot(bot.id);
    assert.equal(current.exitOrder?.side, 'SELL');
    assert.equal(current.tradingDisabled, true);
    assert.equal(f.counts.sellSends, 1);
    const exitClientId = current.exitClientId;
    const [, reconcileDuplicateMs] = await timed(() => f.engine.reconcile());
    await f.engine.reconcile();
    current = f.store.bot(bot.id);
    assert.equal(current.exitClientId, exitClientId);
    assert.equal(f.counts.buySends, 1);
    assert.equal(f.counts.sellSends, 1);
    assert.equal(f.orderCount(), 2);
    assertNoResendOfSameId(f.counts);
    return {
      durations: { reconcilePartialMs, reconcileFilledMs, reconcileDuplicateMs },
      checksum: `partialStatus=ENTRY_PARTIALLY_FILLED finalStatus=${current.status} buys=1 sells=1 orders=2`,
      counts: { buys: 1, sells: 1, orders: 2 },
    };
  } finally { f.close(); }
}

/** Concurrent reconciles racing the FILLED transition still create a single exit. */
export async function runExitDuplicatesOnce(opts: { storage?: FixtureStorage; root?: string } = {}): Promise<RepResult> {
  const f = createFixture({ now: DELAYED_BASE, storage: opts.storage, root: opts.root });
  try {
    const bot = await f.engine.create(BASE_CONFIG, randomUUID());
    await f.gateway.inject(bot.entryClientId, 'filled');
    const [, concurrentMs] = await timed(() => Promise.all([f.engine.reconcile(), f.engine.reconcile(), f.engine.reconcile()]));
    await drain(f.engine);
    const [, duplicateMs] = await timed(() => f.engine.reconcile());
    const current = f.store.bot(bot.id);
    assert.equal(current.exitOrder?.side, 'SELL');
    assert.equal(current.tradingDisabled, true);
    assert.equal(f.counts.buySends, 1);
    assert.equal(f.counts.sellSends, 1);
    assert.equal(f.orderCount(), 2);
    assertNoResendOfSameId(f.counts);
    return {
      durations: { concurrentReconcileMs: concurrentMs, duplicateReconcileMs: duplicateMs },
      checksum: `status=${current.status} buys=1 sells=1 orders=2`,
      counts: { buys: 1, sells: 1, orders: 2 },
    };
  } finally { f.close(); }
}

/**
 * Delayed start (startDelaySeconds) vs. eligibility: with overshootMs=0 the first
 * reconcile at the eligibility instant sends; with overshootMs>0 the send happens
 * on that later poll, so the measured overshoot is exactly the poll delay and
 * still exactly one BUY is sent.
 */
export async function runDelayedStartOnce(opts: { overshootMs: number; storage?: FixtureStorage; root?: string }): Promise<RepResult> {
  const f = createFixture({ now: DELAYED_BASE, storage: opts.storage, root: opts.root });
  try {
    const bot = await f.engine.create({ ...BASE_CONFIG, startDelaySeconds: 5 }, randomUUID());
    assert.equal(bot.status, 'WAITING_START');
    assert.equal(bot.entrySubmitted, false);
    assert.equal(bot.entrySendAfter, new Date(DELAYED_BASE + 5_000).toISOString());
    f.setNow(DELAYED_BASE + 4_000);
    await f.engine.reconcile();
    assert.equal(f.store.bot(bot.id).status, 'WAITING_START');
    assert.equal(f.counts.buySends, 0, 'nothing may be sent before the delayed-start eligibility instant');
    f.setNow(DELAYED_BASE + 5_000 + opts.overshootMs);
    const [, eligibleReconcileMs] = await timed(() => f.engine.reconcile());
    await f.engine.reconcile(); // duplicate poll after sending
    const current = f.store.bot(bot.id);
    assert.equal(current.status, 'ENTRY_PENDING');
    assert.equal(f.counts.buySends, 1);
    assert.equal(f.counts.sellSends, 0);
    assertNoResendOfSameId(f.counts);
    const overshootMs = (DELAYED_BASE + 5_000 + opts.overshootMs) - Date.parse(bot.entrySendAfter!);
    assert.equal(overshootMs, opts.overshootMs);
    return {
      durations: { eligibleReconcileMs },
      checksum: `status=${current.status} buys=1 overshootMs=${overshootMs}`,
      counts: { buys: 1, sells: 0, orders: f.orderCount(), overshootMs },
    };
  } finally { f.close(); }
}

/** A lost SELL response (ambiguous) is recovered by lookup, never by resending. */
export async function checkExitLostResponseOnce(opts: { storage?: FixtureStorage; root?: string } = {}): Promise<RepResult> {
  const f = createFixture({
    now: DELAYED_BASE, storage: opts.storage, root: opts.root,
    sellHook: async (params, proceed) => {
      const order = await proceed();
      await f.gateway.inject(params.newClientOrderId, 'sell');
      throw new BinanceError(-1007, true);
    },
  });
  try {
    const bot = await f.engine.create(BASE_CONFIG, randomUUID());
    await f.gateway.inject(bot.entryClientId, 'filled');
    await f.engine.reconcile();
    assert.equal(f.counts.sellSends, 1);
    assert.equal(f.store.bot(bot.id).status, 'EXIT_CREATING');
    const recovered = new Engine(f.store, f.gateway, () => DELAYED_BASE);
    await recovered.reconcile();
    await drain(recovered);
    const current = f.store.bot(bot.id);
    assert.equal(current.status, 'COMPLETED');
    assert.equal(f.counts.sellSends, 1, 'recovery must look the exit up, not send a second SELL');
    assert.equal(f.orderCount(), 2);
    assertNoResendOfSameId(f.counts);
    return {
      durations: {},
      checksum: `status=${current.status} sellAttempts=1 orders=2`,
      counts: { buys: f.counts.buySends, sells: 1, orders: 2 },
    };
  } finally { f.close(); }
}

/** Reopening the file DB with a fresh engine never duplicates the persisted exit. */
export async function checkRestartNoDuplicateOnce(): Promise<RepResult & { tmpCleaned: boolean }> {
  const root = mkdtempSync(join(tmpdir(), 'spot-bench-engine-restart-'));
  assert.ok(resolve(root).startsWith(resolve(tmpdir())));
  const dbPath = join(root, 'restart.db');
  let result!: RepResult;
  try {
    let store = new Store(dbPath);
    let gateway = new Demo(store);
    let engine = new Engine(store, gateway, () => DELAYED_BASE);
    const bot = await engine.create(BASE_CONFIG, randomUUID());
    await gateway.inject(bot.entryClientId, 'filled');
    await engine.reconcile();
    assert.equal(store.bot(bot.id).exitOrder?.side, 'SELL');
    store.close();
    let store2: Store | undefined = new Store(dbPath);
    try {
      const gateway2 = new Demo(store2);
      const counts2: SendCounts = { buySends: 0, sellSends: 0, placeIds: [] };
      const original2 = gateway2.place.bind(gateway2);
      gateway2.place = async params => {
        counts2.placeIds.push(params.newClientOrderId ?? '');
        if (params.side === 'SELL') counts2.sellSends++; else counts2.buySends++;
        return original2(params);
      };
      const engine2 = new Engine(store2, gateway2, () => DELAYED_BASE);
      await engine2.reconcile();
      await engine2.reconcile();
      await drain(engine2);
      const orders = Number(store2.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n);
      assert.equal(orders, 2);
      assert.equal(counts2.sellSends, 0, 'no SELL may be resent after restart');
      assert.equal(counts2.buySends, 0);
      assert.equal(store2.bot(bot.id).tradingDisabled, true);
      result = {
        durations: {},
        checksum: `orders=${orders} sellSendsAfterRestart=0`,
        counts: { buys: 1, sells: 1, orders, sellSendsAfterRestart: 0 },
      };
    } finally { store2?.close(); store2 = undefined; }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return { ...result, tmpCleaned: !existsSync(root) };
}

// --- Navigation: section cycles over the real startVisualPolling contract ---

// Mirrors SECTIONS in src/App.tsx (not exported there); poll intervals are the
// representative cadences of the real per-section call sites. Keep in sync.
const NAV_SECTIONS: { id: string; intervalMs: number }[] = [
  { id: 'dashboard', intervalMs: 15_000 },
  { id: 'robots', intervalMs: 2_000 },
  { id: 'bstocks', intervalMs: 3_000 },
  { id: 'protection', intervalMs: 1_000 },
  { id: 'backtest', intervalMs: 1_000 },
  { id: 'history', intervalMs: 5_000 },
  { id: 'coin', intervalMs: 2_000 },
  { id: 'guide', intervalMs: 60_000 },
  { id: 'settings', intervalMs: 10_000 },
];

type Listener = (event?: unknown) => void;

class FakeTarget {
  private listeners = new Map<string, Set<Listener>>();
  add(type: string, cb: Listener) { const set = this.listeners.get(type) ?? new Set<Listener>(); set.add(cb); this.listeners.set(type, set); }
  remove(type: string, cb: Listener) { this.listeners.get(type)?.delete(cb); }
  dispatch(type: string, event?: unknown) { for (const cb of [...(this.listeners.get(type) ?? [])]) cb(event); }
  count(type?: string) {
    if (type) return this.listeners.get(type)?.size ?? 0;
    return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0);
  }
}

class FakeClock {
  private nowMs = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; cb: () => void }>();
  private realSetTimeout = globalThis.setTimeout;
  private realClearTimeout = globalThis.clearTimeout;

  install() {
    (globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((cb: () => void, ms = 0) => {
      const id = this.nextId++;
      this.timers.set(id, { at: this.nowMs + ms, cb });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    (globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = ((id: unknown) => {
      this.timers.delete(id as number);
    }) as typeof clearTimeout;
  }
  restore() {
    globalThis.setTimeout = this.realSetTimeout;
    globalThis.clearTimeout = this.realClearTimeout;
  }
  pending() { return this.timers.size; }
  private async flush() { for (let i = 0; i < 25; i++) await Promise.resolve(); }
  async advance(ms: number) {
    const target = this.nowMs + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.nowMs = due[1].at;
      due[1].cb();
      await this.flush();
    }
    this.nowMs = target;
    await this.flush();
  }
  async settle() { await this.flush(); }
}

/**
 * Cycles through every section the way App does (SectionLoader keyed by tab:
 * the previous section unmounts, its poller stops, the next mounts), plus the
 * shell listeners (window popstate once; document keydown only while the menu
 * is open). Asserts after every step that listeners/timers never accumulate.
 */
export async function runNavigationCycleOnce(opts: { cycles?: number } = {}): Promise<RepResult & { heapDeltaMiB: number }> {
  const cycles = opts.cycles ?? 3;
  const clock = new FakeClock();
  const documentTarget = new FakeTarget();
  const windowTarget = new FakeTarget();
  const realDocument = (globalThis as { document?: unknown }).document;
  let hidden = false;
  (globalThis as { document: unknown }).document = {
    get hidden() { return hidden; },
    addEventListener: (type: string, cb: Listener) => documentTarget.add(type, cb),
    removeEventListener: (type: string, cb: Listener) => documentTarget.remove(type, cb),
  };
  const heapStart = process.memoryUsage().heapUsed;
  const runs = new Map<string, number>();
  let peakTimers = 0;
  let peakDocumentListeners = 0;
  const sample = () => {
    peakTimers = Math.max(peakTimers, clock.pending());
    peakDocumentListeners = Math.max(peakDocumentListeners, documentTarget.count());
  };
  clock.install();
  try {
    const onPop: Listener = () => {};
    const onMenuKey: Listener = () => {};
    windowTarget.add('popstate', onPop); // App shell: registered once
    let cycleDurationMs = 0;
    for (let cycle = 0; cycle < cycles; cycle++) {
      const cycleStart = performance.now();
      for (const section of NAV_SECTIONS) {
        const stop = startVisualPolling({
          intervalMs: section.intervalMs,
          run: async () => { runs.set(section.id, (runs.get(section.id) ?? 0) + 1); return true; },
        });
        await clock.settle();
        sample();
        assert.equal(documentTarget.count('visibilitychange'), 1, `${section.id}: exactly one poller listener while mounted`);
        assert.ok(clock.pending() <= 1, `${section.id}: at most one pending timer while mounted`);
        if (section.id === 'robots') { // menu open: conditional shell keydown listener
          documentTarget.add('keydown', onMenuKey);
          sample();
          documentTarget.remove('keydown', onMenuKey);
        }
        await clock.advance(section.intervalMs * 2);
        documentTarget.dispatch('visibilitychange'); // visible again: one immediate run
        await clock.settle();
        sample();
        stop(); // section unmount (tab switch)
        await clock.settle();
        assert.equal(clock.pending(), 0, `${section.id}: unmount must clear the pending timer`);
        assert.equal(documentTarget.count(), 0, `${section.id}: unmount must remove every document listener`);
        assert.equal(windowTarget.count('popstate'), 1, 'shell popstate listener survives section cycles');
      }
      cycleDurationMs += performance.now() - cycleStart;
    }
    const runsAtEnd = [...runs.values()].reduce((a, b) => a + b, 0);
    for (const section of NAV_SECTIONS) {
      assert.ok((runs.get(section.id) ?? 0) >= cycles * 3, `${section.id}: polling must run in every cycle`);
    }
    windowTarget.remove('popstate', onPop); // shell unmount
    await clock.advance(180_000);
    const runsAfterIdle = [...runs.values()].reduce((a, b) => a + b, 0);
    assert.equal(runsAfterIdle, runsAtEnd, 'no orphan polling may survive navigation');
    assert.equal(clock.pending(), 0);
    assert.equal(documentTarget.count(), 0);
    assert.equal(windowTarget.count(), 0);
    const heapDeltaMiB = Number(((process.memoryUsage().heapUsed - heapStart) / 1048576).toFixed(2));
    return {
      durations: { cycleMs: cycleDurationMs / cycles },
      checksum: `sections=${NAV_SECTIONS.length} cycles=${cycles} peakTimers=${peakTimers} finalListeners=0 finalTimers=0 leakFree=true`,
      counts: {
        sections: NAV_SECTIONS.length, cycles, runs: runsAtEnd,
        peakTimers, peakDocumentListeners, finalListeners: 0, finalTimers: 0,
      },
      heapDeltaMiB,
    };
  } finally {
    clock.restore();
    if (realDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document: unknown }).document = realDocument;
  }
}
