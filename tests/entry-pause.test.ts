import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { ActivationQueue } from '../server/activation-queue';
import { AfterSaleStarts } from '../server/after-sale';
import { entriesPaused, entryPauseState, EntryPauseError, isEntryPauseError, setEntryPause } from '../server/entry-pause';
import { chileToUtc } from '../shared/schedule';
import type { Bot, BotConfig, RobotPreset } from '../shared/types';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
};
const waitFor = async (check: () => boolean, turns = 80) => {
  for (let index = 0; index < turns && !check(); index++) await turn();
};

const baseConfig: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 100, reservePercent: 0,
  entryTrailingPercent: .5, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};

function preset(overrides: Partial<RobotPreset> = {}): RobotPreset {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), environment: 'demo', sortOrder: 1, createdAt: now, updatedAt: now,
    config: { ...baseConfig }, ...overrides,
  };
}

function completed(id: string): Bot {
  return { id, status: 'ENTRY_PENDING' } as Bot;
}

test('paused entries block queue acceptance, dispatch and resume only after the explicit flag is cleared', async () => {
  const store = new Store(':memory:');
  const queue = new ActivationQueue(store, async (_preset, id) => {
    runs++;
    return completed(id);
  });
  let runs = 0;
  try {
    setEntryPause(store, true, { reason: 'Mantenimiento de entradas', by: 'owner' });
    assert.equal(entriesPaused(store), true);
    assert.deepEqual(entryPauseState(store), { ...entryPauseState(store), paused: true, reason: 'Mantenimiento de entradas', by: 'owner' });
    const candidate = preset();
    assert.throws(() => queue.reserve('operation', 1), error => isEntryPauseError(error));
    assert.throws(() => queue.enqueue([candidate]), error => isEntryPauseError(error));
    assert.throws(() => queue.enqueue([candidate, preset({ config: { ...baseConfig, symbol: 'ETHUSDT' }, id: randomUUID() })]), error => isEntryPauseError(error));
    assert.equal(queue.list().length, 0);

    setEntryPause(store, false, { by: 'owner' });
    queue.enqueue([candidate]);
    queue.start();
    await waitFor(() => runs === 1);
    assert.equal(runs, 1);
    assert.equal(queue.list()[0].status, 'completed');

    // A fresh queue reads the persisted pause state and does not start pending work.
    const waiting = preset({ config: { ...baseConfig, symbol: 'ETHUSDT' } });
    const beforePause = new ActivationQueue(store, async (_preset, id) => {
      runs++;
      return completed(id);
    });
    beforePause.enqueue([waiting]);
    setEntryPause(store, true, { reason: 'Pausa persistida', by: 'owner' });
    const restarted = new ActivationQueue(store, async (_preset, id) => {
      runs++;
      return completed(id);
    });
    restarted.start();
    await turn(); await turn();
    assert.equal(runs, 1, 'queued work must not dispatch while paused');
    assert.equal(restarted.list().find(job => job.presetId === waiting.id)?.status, 'queued');
    restarted.resume();
    await turn(); await turn();
    assert.equal(runs, 1, 'resume without clearing the persisted pause must not dispatch');
    setEntryPause(store, false, { by: 'owner' });
    restarted.resume();
    await waitFor(() => runs === 2);
    assert.equal(runs, 2);
    assert.equal(restarted.list().find(job => job.presetId === waiting.id)?.status, 'completed');
    restarted.stop();
  } finally {
    queue.stop();
    store.close();
  }
});

test('pause persists across a store restart and defers an activation paused during validation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'entry-pause-'));
  const path = join(directory, 'state.sqlite');
  try {
    const firstStore = new Store(path);
    const pausedPreset = preset();
    try {
      const queue = new ActivationQueue(firstStore, async (_preset, id) => completed(id));
      queue.enqueue([pausedPreset]);
      setEntryPause(firstStore, true, { reason: 'Reinicio programado', by: 'owner' });
    } finally {
      firstStore.close();
    }

    const reopened = new Store(path);
    try {
      assert.equal(entryPauseState(reopened).paused, true);
      assert.equal(entryPauseState(reopened).reason, 'Reinicio programado');
      let runs = 0;
      const queue = new ActivationQueue(reopened, async (_preset, id) => {
        runs++;
        return completed(id);
      });
      queue.start();
      await turn(); await turn();
      assert.equal(runs, 0);
      assert.equal(queue.list().find(job => job.presetId === pausedPreset.id)?.status, 'queued');
      setEntryPause(reopened, false, { by: 'owner' });
      queue.resume();
      await waitFor(() => runs === 1);
      assert.equal(runs, 1);
      queue.stop();
    } finally {
      reopened.close();
    }

    const store = new Store(':memory:');
    let attempts = 0;
    const started = gate();
    const validation = gate();
    const queue = new ActivationQueue(store, async (_preset, id) => {
      attempts++;
      if (attempts === 1) {
        started.release();
        await validation.promise;
        throw new EntryPauseError();
      }
      return completed(id);
    });
    try {
      queue.enqueue([preset()]);
      queue.start();
      await started.promise;
      setEntryPause(store, true, { reason: 'Pausa durante validación', by: 'owner' });
      validation.release();
      await waitFor(() => queue.list()[0]?.status === 'queued');
      assert.equal(queue.list()[0].status, 'queued');
      assert.equal(attempts, 1);
      queue.resume();
      await turn(); await turn();
      assert.equal(attempts, 1, 'paused validation must not start a retry');
      setEntryPause(store, false, { by: 'owner' });
      queue.resume();
      await waitFor(() => queue.list()[0]?.status === 'completed');
      assert.equal(attempts, 2);
      assert.equal(queue.list()[0].status, 'completed');
    } finally {
      queue.stop();
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function afterSaleFixture() {
  const store = new Store(':memory:');
  const gateway = new Demo(store);
  const engine = new Engine(store, gateway);
  const symbol = 'SOLUSDT';
  store.set('demo-price-' + symbol, '100');
  const buy = await gateway.place({ symbol, side: 'BUY', type: 'MARKET', quantity: '1', newClientOrderId: 'manual' });
  await gateway.inject(buy.clientOrderId, 'filled');
  const position = await engine.addManualProtection({
    symbol, buyOrderId: buy.orderId, initialStop: '98',
    profile: { id: randomUUID(), name: 'Perfil', tiers: [{ rise: 1, mode: 'stop', gain: .4 }, ...Array(24).fill(null)] },
  });
  const repeatPreset = preset({
    environment: 'demo',
    config: { ...baseConfig, symbol, capital: 50, loop: true, loopMaxBuys: 2 },
  });
  store.savePreset(repeatPreset);
  let starts = 0;
  const run = async (current: RobotPreset, id: string) => {
    const existing = store.bots().find(bot => bot.id === id);
    if (existing) return existing;
    starts++;
    const fresh = store.preset(current.id);
    fresh.loopEnabled = true;
    store.savePreset(fresh);
    return engine.create(current.config, id, current.id);
  };
  const queue = new ActivationQueue(store, run);
  const service = new AfterSaleStarts(store, queue);
  return { store, gateway, engine, position, repeatPreset, queue, service, run, starts: () => starts };
}

test('a persisted pause blocks arming and after-sale dispatch while keeping the protective stop intact', async () => {
  const f = await afterSaleFixture();
  const { store, gateway, engine, position, repeatPreset, queue, service } = f;
  try {
    setEntryPause(store, true, { reason: 'Pausa de prueba', by: 'owner' });
    assert.throws(() => service.arm(position.id, repeatPreset.id), error => isEntryPauseError(error));
    await assert.rejects(() => service.armConfigured(repeatPreset.id), error => isEntryPauseError(error));
    assert.equal(store.preset(repeatPreset.id).afterSale, undefined);
    const protectedPosition = await service.protectAndArm(position.environment, position.config.symbol, repeatPreset.id, async () => position);
    assert.equal(protectedPosition.id, position.id);
    assert.match(protectedPosition.repeatAfterSaleError ?? '', /pausadas/i);
    assert.equal(store.preset(repeatPreset.id).afterSale, undefined);
    assert.equal((await gateway.orderById(position.config.symbol, position.exitOrder!.orderId))?.status, 'NEW', 'the stop must not be cancelled by the pause');

    setEntryPause(store, false, { by: 'owner' });
    service.arm(position.id, repeatPreset.id);
    setEntryPause(store, true, { reason: 'Pausa tras vender', by: 'owner' });
    queue.start();
    await gateway.inject(position.exitClientId, 'sell');
    await engine.reconcile();
    assert.equal(store.bot(position.id).status, 'COMPLETED');
    service.tick();
    await turn(); await turn();
    assert.equal(queue.list().length, 0);
    assert.equal(f.starts(), 0);
    assert.ok(store.preset(repeatPreset.id).afterSale, 'the waiting repeat must remain armed while paused');

    // Restarting the queue and service while paused still refuses to enqueue or dispatch.
    const restartedQueue = new ActivationQueue(store, f.run);
    const restartedService = new AfterSaleStarts(store, restartedQueue);
    restartedQueue.start();
    restartedService.tick();
    await turn(); await turn();
    assert.equal(restartedQueue.list().length, 0);
    assert.equal(f.starts(), 0);

    setEntryPause(store, false, { by: 'owner' });
    restartedService.tick();
    restartedQueue.resume();
    await waitFor(() => f.starts() === 1 && store.bots().some(bot => bot.presetId === repeatPreset.id));
    assert.equal(f.starts(), 1);
    assert.equal(store.preset(repeatPreset.id).afterSale, undefined);
    restartedQueue.stop();
  } finally {
    queue.stop();
    store.close();
  }
});

test('pause during validation or dispatch prevents orders and explicit resume sends exactly once', async () => {
  const store = new Store(':memory:');
  const gateway = new Demo(store);
  let now = Date.parse('2026-10-21T13:25:00Z');
  const engine = new Engine(store, gateway, () => now);
  try {
    store.set('demo-price-BTCUSDT', '64250');
    // Pausing while account validation is in flight aborts create before any bot or order exists.
    const hold = gate();
    const account = gateway.account.bind(gateway);
    let accountCalls = 0;
    gateway.account = async () => {
      accountCalls++;
      if (accountCalls === 1) await hold.promise;
      return account();
    };
    const creating = engine.create({ ...baseConfig }, randomUUID());
    await waitFor(() => accountCalls === 1);
    setEntryPause(store, true, { reason: 'Pausa en validación', by: 'owner' });
    hold.release();
    await assert.rejects(() => creating, error => isEntryPauseError(error));
    assert.equal(store.bots().length, 0);
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 0);

    setEntryPause(store, false, { by: 'owner' });
    const created = await engine.create({ ...baseConfig }, randomUUID());
    assert.equal(created.status, 'ENTRY_PENDING');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 1);

    // A delayed entry waits while paused and is sent on the explicit resume.
    const delayed = await engine.create({ ...baseConfig, startDelaySeconds: 1 }, randomUUID());
    assert.equal(delayed.status, 'WAITING_START');
    now += 2_000;
    setEntryPause(store, true, { reason: 'Pausa antes de enviar', by: 'owner' });
    await engine.runPursuits();
    assert.equal(store.bot(delayed.id).status, 'WAITING_START');
    assert.equal(store.bot(delayed.id).entrySubmitted, false);
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 1);
    setEntryPause(store, false, { by: 'owner' });
    await engine.runPursuits();
    assert.equal(store.bot(delayed.id).status, 'ENTRY_PENDING');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 2);
  } finally {
    store.close();
  }
});

test('scheduled validation paused in flight waits for explicit resume without creating an entry', async () => {
  const due = Date.parse(chileToUtc('2026-10-21T10:30:00'));
  const store = new Store(':memory:');
  const gateway = new Demo(store);
  let now = due - 60_000;
  const engine = new Engine(store, gateway, () => now);
  try {
    store.set('demo-price-BTCUSDT', '64250');
    const scheduled = await engine.create({ ...baseConfig, scheduledLocal: '2026-10-21T10:30:00' }, randomUUID());
    assert.equal(scheduled.status, 'SCHEDULED');
    const hold = gate();
    const account = gateway.account.bind(gateway);
    let calls = 0;
    gateway.account = async () => {
      calls++;
      if (calls === 1) await hold.promise;
      return account();
    };
    now = due;
    const running = engine.runScheduled();
    await waitFor(() => calls === 1);
    setEntryPause(store, true, { reason: 'Pausa programada', by: 'owner' });
    hold.release();
    await running;
    assert.equal(store.bot(scheduled.id).status, 'SCHEDULED');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 0);

    // Restart simulation: a new engine sees the persisted pause and still sends nothing.
    const restarted = new Engine(store, gateway, () => now);
    await restarted.runScheduled();
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 0);
    assert.equal(store.bot(scheduled.id).status, 'SCHEDULED');

    setEntryPause(store, false, { by: 'owner' });
    await restarted.runScheduled();
    assert.equal(store.bot(scheduled.id).status, 'ENTRY_PENDING');
    assert.equal(store.bot(scheduled.id).entryOrder?.side, 'BUY');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 1);
  } finally {
    store.close();
  }
});

test('pause stops loop repetition but reconciliation and completed exits continue while paused', async () => {
  const store = new Store(':memory:');
  const gateway = new Demo(store);
  const engine = new Engine(store, gateway);
  const loopPreset = preset({
    config: { ...baseConfig, loop: true, loopMaxBuys: 2, entryTrailingPercent: 1 },
    loopEnabled: true,
  });
  store.savePreset(loopPreset);
  try {
    store.set('demo-price-BTCUSDT', '64250');
    const bot = await engine.create(loopPreset.config, randomUUID(), loopPreset.id);
    await gateway.inject(bot.entryClientId, 'filled');
    await engine.reconcile();
    const protectedBot = store.bot(bot.id);
    assert.equal(protectedBot.status, 'MONITORING_ONLY');
    const stopOrderId = protectedBot.exitOrder!.orderId;
    const stopClientId = protectedBot.exitClientId;

    let cancels = 0;
    const cancel = gateway.cancel.bind(gateway);
    gateway.cancel = async (...args) => { cancels++; return cancel(...args); };
    setEntryPause(store, true, { reason: 'Pausa con posición abierta', by: 'owner' });
    await engine.reconcile();
    assert.equal(Number(cancels), 0);
    assert.equal((await gateway.orderById(loopPreset.config.symbol, stopOrderId))?.status, 'NEW');
    assert.equal(store.bot(bot.id).status, 'MONITORING_ONLY');

    // The protective exit remains monitored and can complete while entries are paused.
    await gateway.inject(stopClientId, 'sell');
    await engine.reconcile();
    assert.equal(store.bot(bot.id).status, 'COMPLETED');
    await turn(); await turn();
    assert.equal(store.bots().length, 1, 'a completed loop must not start another entry while paused');
    assert.equal(store.preset(loopPreset.id).loopEnabled, true);

    const restarted = new Engine(store, gateway);
    await restarted.runLoopRestarts();
    assert.equal(store.bots().length, 1);
    setEntryPause(store, false, { by: 'owner' });
    await restarted.runLoopRestarts();
    assert.equal(store.bots().length, 2);
    assert.equal(store.bots().filter(candidate => candidate.presetId === loopPreset.id).length, 2);
  } finally {
    store.close();
  }
});
