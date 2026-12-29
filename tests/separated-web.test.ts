import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Runtime } from '../server/runtime';
import type { Gateway } from '../server/binance';
import type { Credentials } from '../server/security';
import { configSchema } from '../server/rules';
import { stopProtectionProfileSchema, STOP_PROTECTION_TIER_COUNT } from '../shared/stop-protection';
import type { Bot, RobotPreset } from '../shared/types';
import {
  PrivateEngineClient,
  PrivateEngineWorker,
  type EngineCommand,
  type EngineScope,
} from '../server/worker-access';
import { createEngineReadHandlers } from '../server/engine-read-handlers';
import {
  authorizeEngineCommand, createEngineActivationRunner, createEngineCommandHandlers,
  updatePolicyWithVerifiedApproval,
} from '../server/engine-commands';
import { ActivationQueue } from '../server/activation-queue';
import { ActivationOperations } from '../server/activation-operations';
import { AfterSaleStarts } from '../server/after-sale';
import { entriesPaused } from '../server/entry-pause';
import { readTradingPolicy } from '../server/trading-policy';
import { localApi } from './helpers/local-api';

const fakeVault = {
  encrypt: (value: Credentials) => Buffer.from(JSON.stringify(value)).toString('base64'),
  decrypt: (value: string) => JSON.parse(Buffer.from(value, 'base64').toString()) as Credentials,
  encryptText: (value: string) => Buffer.from(value).toString('base64'),
  decryptText: (value: string) => Buffer.from(value, 'base64').toString(),
};
const baseConfig = configSchema.parse({
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 200, reservePercent: 0,
  entryTrailingPercent: 0.5, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
});
const positionProfile = stopProtectionProfileSchema.parse({
  id: randomUUID(), name: 'Normal',
  tiers: [{ rise: 1, mode: 'stop', gain: 0.4, fallback: { mode: 'trailing', percent: 0.5 } }, ...Array(STOP_PROTECTION_TIER_COUNT - 1).fill(null)],
});
const SECRET = 'separated-engine-secret-0123456789';
const SHARED_BOT_ID = '00000000-0000-4000-8000-000000000001';

function protectedBot(id: string, price: string, overrides: Partial<Bot> = {}): Bot {
  const now = '2026-12-27T11:00:00.000Z';
  return {
    id, environment: 'demo',
    config: { ...baseConfig, stopProtection: positionProfile },
    status: 'MONITORING_ONLY', capitalReserved: '200',
    entryClientId: 'buy-1', exitClientId: 'sell-1', entrySubmitted: true, exitSubmitted: true,
    tradingDisabled: true, manualPosition: true,
    buyCost: '100', sellableQty: '1', averageBuyPrice: '100', price, priceUpdatedAt: now,
    createdAt: now, updatedAt: now,
    stopProtection: { reached: 0, applied: 0, fallback: false },
    exitOrder: {
      symbol: 'BTCUSDT', orderId: 77, clientOrderId: 'sell-1', side: 'SELL', type: 'STOP_LOSS',
      status: 'NEW', origQty: '1', executedQty: '0', cummulativeQuoteQty: '0',
    },
    ...overrides,
  } as Bot;
}

function presetRow(id: string, overrides: Partial<RobotPreset> = {}): RobotPreset {
  const now = '2026-12-27T10:00:00.000Z';
  return {
    id, sortOrder: 1, environment: 'demo', revision: 0,
    createdAt: now, updatedAt: now,
    config: { ...baseConfig },
    ...overrides,
  };
}

interface FakeEngine {
  store: Store;
  runtime: Runtime;
  queue: ActivationQueue;
  scope: EngineScope;
  client: PrivateEngineClient;
  commands: EngineCommand[];
  calls(): number;
  resetCalls(): void;
  setHandler(handler: (raw: string, command: EngineCommand) => Promise<string>): void;
  close(): void;
}

function makeEngine(profileId: string): FakeEngine {
  const store = new Store(':memory:');
  const scope: EngineScope = { profileId, environment: 'demo', accountId: `account-${profileId}`, credentialVersion: 3 };
  const gatewayFactory = (credentials: Credentials): Gateway => {
    const demo = new Demo(store);
    return {
      environment: credentials.environment, streamStatus: 'fixture',
      account: demo.account.bind(demo), symbols: demo.symbols.bind(demo), ticker: demo.ticker.bind(demo),
      apiRestrictions: async () => ({ enableReading: true, enableSpotAndMarginTrading: true }),
      order: demo.order.bind(demo), fills: demo.fills.bind(demo), cancel: demo.cancel.bind(demo), place: demo.place.bind(demo),
      start: () => {}, stop: () => {},
    } as Gateway;
  };
  const runtime = new Runtime(store, fakeVault, gatewayFactory);
  let queue!: ActivationQueue;
  queue = new ActivationQueue(store, createEngineActivationRunner({ store, runtime, queue: () => queue }));
  const operations = new ActivationOperations(store, queue);
  const afterSaleStarts = new AfterSaleStarts(store, queue, undefined, undefined, environment => runtime.profileFor(environment));
  const worker = new PrivateEngineWorker({
    secret: SECRET,
    scope,
    authorize: command => authorizeEngineCommand(command, scope),
    handlers: {
      ...createEngineReadHandlers({ store, runtime, scope }),
      ...createEngineCommandHandlers({ store, runtime, scope, activationQueue: queue, activationOperations: operations, afterSaleStarts }),
      status: () => ({ ready: true, environment: scope.environment, profileId: scope.profileId }),
      createEntry: async command => runtime.get(command.scope.environment).create(command.config, command.requestId, command.presetId),
      cancelBot: async command => runtime.botEngine(command.botId).cancel(command.botId),
      reconcile: async command => { await runtime.get(command.scope.environment).reconcile(command.botId); return { reconciled: true }; },
      updatePolicy: async command => updatePolicyWithVerifiedApproval(store, command),
    },
  });
  const commands: EngineCommand[] = [];
  let handler: (raw: string, command: EngineCommand) => Promise<string> = raw => worker.handle(raw);
  const client = new PrivateEngineClient({
    secret: SECRET,
    transport: async raw => {
      let command: EngineCommand | undefined;
      try { command = (JSON.parse(raw) as { command: EngineCommand }).command; } catch { /* counted below anyway */ }
      if (command) commands.push(command);
      return handler(raw, command as EngineCommand);
    },
  });
  const engine: FakeEngine = {
    store, runtime, queue, scope, client, commands,
    calls: () => commands.length,
    resetCalls: () => { commands.length = 0; },
    setHandler: next => { handler = next; },
    close: () => { queue.stop(); try { runtime.stop(); } catch { /* not started */ } store.close(); },
  };
  workersByEngine.set(engine, worker);
  return engine;
}

async function separatedWeb(engine: FakeEngine, credentialVersion?: () => number) {
  return localApi({
    separatedMode: true,
    privateEngineClient: engine.client,
    resolveEngineScope: environment => ({
      ...engine.scope,
      environment,
      credentialVersion: credentialVersion ? credentialVersion() : engine.scope.credentialVersion,
    }),
  });
}

async function sessionAuth(api: Awaited<ReturnType<typeof localApi>>) {
  const session = await api.call('/session');
  assert.equal(session.status, 200);
  assert.ok(session.cookie);
  return { cookie: session.cookie!, 'x-csrf-token': session.body.csrf as string };
}

test('separated web: local mode stays intact without the option', async () => {
  const api = await localApi();
  try {
    api.store.save(protectedBot(SHARED_BOT_ID, '999'));
    const auth = await sessionAuth(api);
    const positions = await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, auth);
    assert.equal(positions.status, 200);
    assert.equal(positions.body.positions[0].price, '999', 'local serves the embedded store');
    assert.equal((await api.call('/dashboard', 'GET', undefined, auth)).status, 200);
    assert.equal((await api.call('/history?environment=demo&result=all', 'GET', undefined, auth)).status, 200);
  } finally { await api.close(); }
});

test('separated web: SPOT_SEPARATED_WEB activates the guard without breaking web routes', async () => {
  const engine = makeEngine('profile-env');
  process.env.SPOT_SEPARATED_WEB = '1';
  let api: Awaited<ReturnType<typeof localApi>> | undefined;
  try {
    api = await localApi({ privateEngineClient: engine.client, resolveEngineScope: environment => ({ ...engine.scope, environment }) });
    const auth = await sessionAuth(api);
    const blocked = await api.call('/history?environment=demo&result=all', 'GET', undefined, auth);
    assert.equal(blocked.status, 503);
    assert.equal(blocked.body.code, 'ROUTE_NOT_MIGRATED');
    assert.equal(engine.calls(), 0);
  } finally {
    delete process.env.SPOT_SEPARATED_WEB;
    await api?.close();
    engine.close();
  }
});

test('separated web: unmigrated routes fail closed without touching store or engine client', async () => {
  const engine = makeEngine('profile-block');
  const api = await separatedWeb(engine);
  try {
    engine.store.save(protectedBot(SHARED_BOT_ID, '101'));
    api.store.save(protectedBot(SHARED_BOT_ID, '999'));
    const auth = await sessionAuth(api);
    const operationalReads = { liveBots: 0, presets: 0, preset: 0, bot: 0, events: 0, viewSnapshot: 0 };
    for (const name of Object.keys(operationalReads) as (keyof typeof operationalReads)[]) {
      const original = (api.store as unknown as Record<string, (...args: unknown[]) => unknown>)[name].bind(api.store);
      (api.store as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { operationalReads[name]++; return original(...args); };
    }
    engine.resetCalls();
    const history = await api.call('/history?environment=demo&result=all', 'GET', undefined, auth);
    assert.equal(history.status, 503);
    assert.equal(history.body.code, 'ROUTE_NOT_MIGRATED');
    assert.equal(history.body.operation, 'engine.read.history');
    const dashboard = await api.call('/dashboard', 'GET', undefined, auth);
    assert.equal(dashboard.status, 503);
    assert.equal(dashboard.body.code, 'ROUTE_NOT_MIGRATED');
    const credentials = await api.call('/settings', 'PUT', {
      apiKey: 'LocalFakeKey00000001', apiSecret: 'LocalFakeSecret00000001', environment: 'testnet',
    }, auth);
    assert.equal(credentials.status, 503);
    assert.equal(credentials.body.code, 'ROUTE_NOT_MIGRATED');
    assert.equal(engine.calls(), 0, 'blocked routes never reach the private client');
    assert.deepEqual(operationalReads, { liveBots: 0, presets: 0, preset: 0, bot: 0, events: 0, viewSnapshot: 0 });
  } finally { await api.close(); engine.close(); }
});

test('separated web: invalid session or CSRF never reaches the private client', async () => {
  const engine = makeEngine('profile-auth');
  const api = await separatedWeb(engine);
  try {
    assert.equal((await api.call('/stop-protection/positions?view=versioned')).status, 401);
    assert.equal((await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, { cookie: 'spot_session=invalid-session' })).status, 401);
    assert.equal(engine.calls(), 0);
    const auth = await sessionAuth(api);
    engine.resetCalls();
    const forged = await api.call('/emergency/pause', 'POST', { reason: 'ensayo' }, { cookie: auth.cookie, 'x-csrf-token': 'forged' });
    assert.equal(forged.status, 403);
    assert.equal(engine.calls(), 0);
  } finally { await api.close(); engine.close(); }
});

test('separated web: migrated reads and pause delegate to the engine, never to the web store', async () => {
  const engine = makeEngine('profile-reads');
  const api = await separatedWeb(engine);
  try {
    engine.store.save(protectedBot(SHARED_BOT_ID, '101'));
    api.store.save(protectedBot(SHARED_BOT_ID, '999'));
    engine.store.savePreset(presetRow(randomUUID()));
    engine.store.set('activation-queue', [
      { id: randomUUID(), presetId: randomUUID(), symbol: 'BTCUSDT', environment: 'demo', status: 'queued', createdAt: '2026-12-27T11:30:00.000Z', preset: { config: baseConfig } },
    ]);
    const auth = await sessionAuth(api);
    const positions = await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, auth);
    assert.equal(positions.status, 200, JSON.stringify(positions.body));
    assert.equal(positions.body.positions[0].price, '101', 'engine data wins over the web decoy');
    assert.equal(positions.body.positions[0].id, SHARED_BOT_ID);
    assert.ok(positions.body.version);
    const unchanged = await api.call(`/stop-protection/positions?view=versioned&since=${positions.body.version}`, 'GET', undefined, auth);
    assert.deepEqual(unchanged.body, { version: positions.body.version });

    const settings = await api.call('/settings', 'GET', undefined, auth);
    assert.equal(settings.status, 200, JSON.stringify(settings.body));
    assert.equal(settings.body.environment, 'demo');
    assert.ok(Array.isArray(settings.body.profiles));
    assert.ok(!JSON.stringify(settings.body).includes('LocalFakeSecret'));

    const activations = await api.call('/activations', 'GET', undefined, auth);
    assert.equal(activations.status, 200);
    assert.equal(activations.body.length, 1);
    assert.equal(activations.body[0].symbol, 'BTCUSDT');
    assert.equal('preset' in activations.body[0], false);

    const emergency = await api.call('/emergency', 'GET', undefined, auth);
    assert.equal(emergency.status, 200);
    assert.deepEqual([emergency.body.paused, emergency.body.version], [false, 0]);

    const paused = await api.call('/emergency/pause', 'POST', { reason: 'ensayo separado' }, auth);
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    assert.deepEqual([paused.body.paused, paused.body.version], [true, 1]);
    assert.equal(entriesPaused(engine.store), true, 'pause landed in the engine store');
    assert.equal(entriesPaused(api.store), false, 'web embedded store was not paused');

    const resumed = await api.call('/emergency/resume', 'POST', {}, auth);
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.deepEqual([resumed.body.paused, resumed.body.version], [false, 2]);
    assert.equal(entriesPaused(engine.store), false);

    const policy = await api.call('/trading-policy', 'PUT', { maxOrderUsdt: 9_000, maxExposureUsdt: 40_000 }, auth);
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    assert.equal(readTradingPolicy(engine.store).maxOrderUsdt, 9_000);
    assert.equal(readTradingPolicy(api.store).maxOrderUsdt, 10_000, 'web policy untouched');

    const pauseCommand = engine.commands.find(command => command.type === 'engine.entry.pause') as Extract<EngineCommand, { type: 'engine.entry.pause' }> | undefined;
    assert.ok(pauseCommand);
    assert.equal(pauseCommand.actor.verified, true);
    assert.equal(pauseCommand.scope.profileId, 'profile-reads');
    assert.equal(pauseCommand.scope.credentialVersion, 3);
  } finally { await api.close(); engine.close(); }
});

test('separated web: activation, preset write, protection pause and direct bot delegate without web effects', async () => {
  const engine = makeEngine('profile-mutations');
  const api = await separatedWeb(engine);
  try {
    const presetId = randomUUID();
    engine.store.savePreset(presetRow(presetId));
    api.store.savePreset(presetRow(presetId, { config: { ...baseConfig, capital: 111 } }));
    engine.store.save(protectedBot(SHARED_BOT_ID, '101'));
    api.store.save(protectedBot(SHARED_BOT_ID, '999'));
    const auth = await sessionAuth(api);

    const written = await api.call(`/presets/${presetId}`, 'PUT', {
      revision: 0, sortOrder: 1, environment: 'demo', config: { ...baseConfig, capital: 75 },
    }, auth);
    assert.equal(written.status, 200, JSON.stringify(written.body));
    assert.equal(written.body.revision, 1);
    assert.equal(engine.store.preset(presetId).config.capital, 75);
    assert.equal(api.store.preset(presetId).config.capital, 111, 'web preset unchanged');

    const operationId = randomUUID();
    const activated = await api.call('/activations', 'POST', { ids: [presetId], operationId }, auth);
    assert.equal(activated.status, 202, JSON.stringify(activated.body));
    assert.equal(activated.body.operationId, operationId);
    assert.equal(activated.body.rows[0].state, 'queued');
    const jobId = activated.body.rows[0].activationId as string;
    assert.equal(engine.queue.list().length, 1);
    assert.equal(api.service.activationQueue.list().length, 0, 'no web queue effect');

    const cancelled = await api.call(`/activations/${jobId}/cancel`, 'POST', {}, auth);
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.status, 'cancelled');
    assert.equal(engine.queue.list()[0].status, 'cancelled');

    const protectionPaused = await api.call(`/stop-protection/positions/${SHARED_BOT_ID}/pause`, 'POST', {}, auth);
    assert.equal(protectionPaused.status, 200, JSON.stringify(protectionPaused.body));
    assert.equal(protectionPaused.body.id, SHARED_BOT_ID);
    assert.equal(protectionPaused.body.paused, true);
    assert.equal(engine.store.bot(SHARED_BOT_ID).stopProtection?.userPaused, true);
    assert.notEqual(api.store.bot(SHARED_BOT_ID).stopProtection?.userPaused, true, 'web bot untouched');

    const requestId = randomUUID();
    const created = await api.call('/bots', 'POST', { requestId, config: baseConfig, environment: 'demo' }, auth);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(engine.store.findBot(requestId)?.id, requestId, 'bot exists only in the engine');
    assert.equal(api.store.findBot(requestId), undefined);
  } finally { await api.close(); engine.close(); }
});

test('separated web: after-sale arm/cancel delegate to the engine', async () => {
  const engine = makeEngine('profile-after-sale');
  const api = await separatedWeb(engine);
  try {
    const presetId = randomUUID();
    const positionId = randomUUID();
    engine.store.savePreset(presetRow(presetId, { config: { ...baseConfig, loop: true } }));
    engine.store.save(protectedBot(positionId, '100'));
    const auth = await sessionAuth(api);
    const armed = await api.call(`/presets/${presetId}/after-sale`, 'POST', { positionId }, auth);
    assert.equal(armed.status, 202, JSON.stringify(armed.body));
    assert.equal(engine.store.preset(presetId).afterSale?.positionId, positionId);
    const cancelled = await api.call(`/presets/${presetId}/after-sale/cancel`, 'POST', {}, auth);
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(engine.store.preset(presetId).afterSale, undefined);
  } finally { await api.close(); engine.close(); }
});

test('separated web: channel failure, invalid answer and rotation never fall back to embedded data', async () => {
  const engine = makeEngine('profile-failure');
  let credentialVersion = 3;
  const api = await separatedWeb(engine, () => credentialVersion);
  try {
    engine.store.save(protectedBot(SHARED_BOT_ID, '101'));
    api.store.save(protectedBot(SHARED_BOT_ID, '999'));
    const auth = await sessionAuth(api);
    const fresh = await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, auth);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.positions[0].price, '101');

    const down = async (): Promise<string> => { throw new Error('channel down'); };
    engine.setHandler(down);
    const stale = await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, auth);
    assert.equal(stale.status, 200, JSON.stringify(stale.body));
    assert.equal(stale.body.stale, true);
    assert.ok(stale.body.fetchedAt);
    assert.equal(stale.body.positions[0].price, '101', 'previous engine data with its time, never the web decoy');

    engine.setHandler(async (_raw, command) => {
      if (command.type === 'engine.read.queue') return 'this is not json';
      throw new Error('channel down');
    });
    const invalid = await api.call('/activations', 'GET', undefined, auth);
    assert.equal(invalid.status, 502);
    assert.equal(invalid.body.code, 'ENGINE_PROTOCOL_ERROR');

    engine.setHandler(down);
    const operationId = randomUUID();
    const failedPause = await api.call('/emergency/pause', 'POST', { reason: 'reintento', operationId, expectedVersion: 0 }, auth);
    assert.equal(failedPause.status, 503);
    assert.equal(failedPause.body.code, 'ENGINE_UNAVAILABLE');
    assert.equal(entriesPaused(engine.store), false);
    assert.equal(entriesPaused(api.store), false);
    engine.setHandler(raw => {
      // Solo el worker del motor responde este fixture.
      return engineClientWorker(engine, raw);
    });
    const retried = await api.call('/emergency/pause', 'POST', { reason: 'reintento', operationId, expectedVersion: 0 }, auth);
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.version, 1);
    const replayed = await api.call('/emergency/pause', 'POST', { reason: 'reintento', operationId, expectedVersion: 0 }, auth);
    assert.equal(replayed.status, 200, JSON.stringify(replayed.body));
    assert.equal(replayed.body.version, 1, 'replay does not apply the pause twice');

    credentialVersion = 4;
    engine.setHandler(raw => engineClientWorker(engine, raw));
    const rotated = await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, auth);
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    assert.equal(rotated.body.stale, true, 'late answer from the old credential version is discarded to stale');
    assert.equal(rotated.body.positions[0].price, '101');
  } finally { await api.close(); engine.close(); }
});

// El worker vive dentro de makeEngine; este acceso guarda la referencia del
// último motor creado para reponer el transporte sano tras simular la caída.
const workersByEngine = new WeakMap<FakeEngine, PrivateEngineWorker>();
function engineClientWorker(engine: FakeEngine, raw: string): Promise<string> {
  const worker = workersByEngine.get(engine);
  assert.ok(worker, 'fake engine worker registered');
  return worker.handle(raw);
}

test('separated web: two profiles with the same bot id stay isolated', async () => {
  const engineA = makeEngine('profile-a');
  const engineB = makeEngine('profile-b');
  const webA = await separatedWeb(engineA);
  const webB = await separatedWeb(engineB);
  try {
    engineA.store.save(protectedBot(SHARED_BOT_ID, '101'));
    engineB.store.save(protectedBot(SHARED_BOT_ID, '202'));
    const authA = await sessionAuth(webA);
    const authB = await sessionAuth(webB);
    const readA = await webA.call('/stop-protection/positions?view=versioned', 'GET', undefined, authA);
    const readB = await webB.call('/stop-protection/positions?view=versioned', 'GET', undefined, authB);
    assert.equal(readA.body.positions[0].price, '101');
    assert.equal(readB.body.positions[0].price, '202');
    assert.ok(engineA.commands.every(command => command.scope.profileId === 'profile-a'));
    assert.ok(engineB.commands.every(command => command.scope.profileId === 'profile-b'));
  } finally {
    await webA.close();
    await webB.close();
    engineA.close();
    engineB.close();
  }
});

test('separated web: a missing client blocks migrated routes with ENGINE_UNAVAILABLE', async () => {
  const api = await localApi({ separatedMode: true });
  try {
    const auth = await sessionAuth(api);
    const read = await api.call('/stop-protection/positions?view=versioned', 'GET', undefined, auth);
    assert.equal(read.status, 503);
    assert.equal(read.body.code, 'ENGINE_UNAVAILABLE');
    assert.equal((await api.call('/session', 'GET', undefined, auth)).status, 200, 'web routes still work');
  } finally { await api.close(); }
});
