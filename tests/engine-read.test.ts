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
  ENGINE_READ_PURPOSE,
  ENGINE_READ_PURPOSE_BY_TYPE,
  EngineCommandError,
  PrivateEngineClient,
  PrivateEngineWorker,
  type EngineScope,
} from '../server/worker-access';
import { createEngineReadHandlers } from '../server/engine-read-handlers';
import { CachedEngineReader, EngineUnavailableError } from '../server/engine-read';

const fakeVault = {
  encrypt: (value: Credentials) => Buffer.from(JSON.stringify(value)).toString('base64'),
  decrypt: (value: string) => JSON.parse(Buffer.from(value, 'base64').toString()) as Credentials,
  encryptText: (value: string) => Buffer.from(value).toString('base64'),
  decryptText: (value: string) => Buffer.from(value, 'base64').toString(),
};
const actor = { userId: 'owner', sessionId: 'session-1', verified: true as const };
const baseConfig = configSchema.parse({
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 200, reservePercent: 0,
  entryTrailingPercent: 0.5, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
});
const positionProfile = stopProtectionProfileSchema.parse({
  id: randomUUID(), name: 'Normal',
  tiers: [{ rise: 1, mode: 'stop', gain: 0.4, fallback: { mode: 'trailing', percent: 0.5 } }, ...Array(STOP_PROTECTION_TIER_COUNT - 1).fill(null)],
});

function protectedBot(id: string, overrides: Partial<Bot> = {}): Bot {
  const now = '2026-12-27T11:00:00.000Z';
  return {
    id, environment: 'demo',
    config: { ...baseConfig, stopProtection: positionProfile },
    status: 'MONITORING_ONLY', capitalReserved: '200',
    entryClientId: 'buy-1', exitClientId: 'sell-1', entrySubmitted: true, exitSubmitted: true,
    tradingDisabled: true, manualPosition: true,
    buyCost: '100', sellableQty: '1', averageBuyPrice: '100', price: '101', priceUpdatedAt: now,
    entryParams: { quantity: '1' }, preparation: { status: 'ready', message: 'ok' },
    createdAt: now, updatedAt: now,
    ...overrides,
  } as Bot;
}

interface Installation {
  store: Store;
  runtime: Runtime;
  scope: EngineScope;
  secret: string;
  worker: PrivateEngineWorker;
  reader: CachedEngineReader;
  setScope(scope: EngineScope): void;
  setTransport(transport: (raw: string) => Promise<string>): void;
}

function installation(name: string): Installation {
  const store = new Store(':memory:');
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
  const scope: EngineScope = { profileId: name, environment: 'demo', accountId: `account-${name}`, credentialVersion: 3 };
  const secret = `engine-secret-${name}-0123456789abcdef`;
  let currentScope = scope;
  let transport: (raw: string) => Promise<string> = async raw => worker.handle(raw);
  const worker = new PrivateEngineWorker({
    secret,
    scope,
    authorize: command => {
      if (command.scope.profileId !== scope.profileId || command.scope.environment !== scope.environment ||
        command.scope.accountId !== scope.accountId || command.scope.credentialVersion !== scope.credentialVersion) return false;
      if (!command.type.startsWith('engine.read.')) return true;
      const read = command as Extract<typeof command, { type: `engine.read.${string}` }>;
      return read.actor.verified === true && read.purpose === ENGINE_READ_PURPOSE_BY_TYPE[read.type];
    },
    handlers: createEngineReadHandlers({ store, runtime, scope }),
  });
  const client = new PrivateEngineClient({ secret, transport: raw => transport(raw) });
  const reader = new CachedEngineReader(client, () => currentScope, () => Date.parse('2026-12-27T12:00:00.000Z'));
  return {
    store, runtime, scope, secret, worker, reader,
    setScope: next => { currentScope = next; },
    setTransport: next => { transport = next; },
  };
}

const sharedBotId = '00000000-0000-4000-8000-000000000001';

test('M45 two independent synthetic installations answer reads with their own data and server-resolved scope', async () => {
  const a = installation('install-a');
  const b = installation('install-b');
  try {
    a.store.save(protectedBot(sharedBotId, { price: '101', buyCost: '100' }));
    b.store.save(protectedBot(sharedBotId, { price: '202', buyCost: '200' }));
    const preset = (id: string, environment: RobotPreset['environment'], symbol: string): RobotPreset => ({
      id, sortOrder: 1, environment, revision: 1,
      createdAt: '2026-12-27T10:00:00.000Z', updatedAt: '2026-12-27T10:00:00.000Z',
      config: { ...baseConfig, symbol },
    });
    a.store.savePreset(preset(randomUUID(), 'demo', 'BTCUSDT'));
    a.store.savePreset(preset(randomUUID(), 'real', 'ETHUSDT'));
    a.store.set('activation-queue', [
      { id: randomUUID(), presetId: randomUUID(), symbol: 'BTCUSDT', environment: 'demo', status: 'queued', createdAt: '2026-12-27T11:30:00.000Z', preset: { config: baseConfig } },
      { id: randomUUID(), presetId: randomUUID(), symbol: 'ETHUSDT', environment: 'real', status: 'queued', createdAt: '2026-12-27T11:31:00.000Z' },
    ]);

    const [readA, readB] = await Promise.all([a.reader.readPositions({ actor }), b.reader.readPositions({ actor })]);
    assert.equal(readA.stale, false);
    assert.equal(readA.data.positions[0].price, '101');
    assert.equal(readB.data.positions[0].price, '202');
    assert.equal(readA.data.positions[0].id, sharedBotId);
    assert.equal(readB.data.positions[0].id, sharedBotId);
    assert.deepEqual(readA.data.scope, a.scope);
    assert.deepEqual(readB.data.scope, b.scope);
    assert.equal(readA.data.purpose, ENGINE_READ_PURPOSE.positions);
    assert.equal(readA.data.actorUserId, 'owner');
    assert.equal(readA.data.positions[0].entryParams, undefined, 'internal entry params never leave the engine');
    assert.equal(readA.data.positions[0].preparation, undefined);

    const dashA = await a.reader.readDashboard({ actor });
    assert.equal(dashA.data.environment, 'demo');
    assert.equal(typeof dashA.data.reserved, 'string');
    assert.equal('bots' in dashA.data, false, 'panel summary does not embed the bots array');

    const queueA = await a.reader.readQueue({ actor });
    assert.equal(queueA.data.total, 1, 'only Demo-scope jobs are returned');
    assert.equal(queueA.data.jobs[0].symbol, 'BTCUSDT');
    assert.equal('preset' in queueA.data.jobs[0], false, 'embedded preset stripped from queue jobs');

    const configA = await a.reader.readConfiguration({ actor });
    assert.equal(configA.data.total, 1, 'only Demo-scope presets are returned');
    assert.equal(configA.data.presets[0].config.symbol, 'BTCUSDT');
    for (const profile of configA.data.settings.profiles) {
      assert.deepEqual(Object.keys(profile).sort(), ['activeBots', 'configured', 'environment']);
    }

    // Cross-installation scope is rejected by the receiving engine.
    const crossClient = new PrivateEngineClient({ secret: a.secret, transport: raw => a.worker.handle(raw) });
    const cross = await crossClient.send({
      type: 'engine.read.positions', scope: b.scope, actor,
      purpose: ENGINE_READ_PURPOSE.positions, correlationId: randomUUID(),
    }).then(() => undefined, error => error as EngineCommandError);
    assert.equal(cross?.code, 'OUT_OF_SCOPE');
  } finally {
    a.runtime.stop(); a.store.close();
    b.runtime.stop(); b.store.close();
  }
});

test('M45 positions pagination is bounded and rejects foreign cursors', async () => {
  const inst = installation('install-page');
  try {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    ids.forEach((id, index) => inst.store.save(protectedBot(id, { createdAt: `2026-12-27T11:0${index}:00.000Z`, updatedAt: '2026-12-27T11:00:00.000Z' })));
    const page1 = await inst.reader.readPositions({ actor, limit: 2 });
    assert.equal(page1.data.positions.length, 2);
    assert.equal(page1.data.total, 3);
    assert.ok(page1.data.nextCursor);
    const page2 = await inst.reader.readPositions({ actor, limit: 2, cursor: page1.data.nextCursor! });
    assert.equal(page2.data.positions.length, 1);
    assert.equal(page2.data.nextCursor, null);
    assert.deepEqual(
      [...page1.data.positions.map(p => p.id), ...page2.data.positions.map(p => p.id)].sort(),
      [...ids].sort(),
    );
    const foreign = await inst.reader.readPositions({ actor, cursor: randomUUID() })
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(foreign?.code, 'INVALID_CURSOR');
  } finally {
    inst.runtime.stop(); inst.store.close();
  }
});

test('M45 transport failure serves previous data flagged stale, or Motor no disponible without cache', async () => {
  const inst = installation('install-stale');
  try {
    inst.store.save(protectedBot(sharedBotId));
    const fresh = await inst.reader.readPositions({ actor });
    assert.equal(fresh.stale, false);
    inst.setTransport(async () => { throw new Error('channel down'); });
    const stale = await inst.reader.readPositions({ actor });
    assert.equal(stale.stale, true);
    assert.equal(stale.error, 'Motor no disponible');
    assert.equal(stale.fetchedAt, fresh.fetchedAt);
    assert.equal(stale.data.positions[0].id, sharedBotId, 'previous data keeps its timestamp and does not claim closure');

    const uncached = installation('install-uncached');
    try {
      uncached.setTransport(async () => { throw new Error('channel down'); });
      const error = await uncached.reader.readPositions({ actor }).then(() => undefined, failure => failure as EngineUnavailableError);
      assert.ok(error instanceof EngineUnavailableError);
      assert.equal(error.message, 'Motor no disponible');
    } finally {
      uncached.runtime.stop(); uncached.store.close();
    }
  } finally {
    inst.runtime.stop(); inst.store.close();
  }
});

test('M45 credential rotation during a read discards the late answer', async () => {
  const inst = installation('install-rotate');
  try {
    inst.store.save(protectedBot(sharedBotId, { price: '101' }));
    const first = await inst.reader.readPositions({ actor });
    assert.equal(first.data.scope.credentialVersion, 3);

    let release!: () => void;
    const gate = new Promise<void>(resolveGate => { release = resolveGate; });
    const worker = inst.worker;
    let latePriceApplied = false;
    inst.setTransport(async raw => {
      await gate;
      inst.store.save(protectedBot(sharedBotId, { price: '555' }));
      latePriceApplied = true;
      return worker.handle(raw);
    });
    const pending = inst.reader.readPositions({ actor });
    inst.setScope({ ...inst.scope, credentialVersion: 4 });
    release();
    const outcome = await pending;
    assert.equal(latePriceApplied, true, 'the late answer really arrived after rotation');
    assert.equal(outcome.stale, true);
    assert.equal(outcome.data.scope.credentialVersion, 3, 'answer belongs to the previous credential version');
    assert.equal(outcome.data.positions[0].price, '101', 'late price from the old version is discarded');
    assert.equal(outcome.fetchedAt, first.fetchedAt);
  } finally {
    inst.runtime.stop(); inst.store.close();
  }
});

test('M45 pending call limit fails fast instead of queueing unboundedly', async () => {
  let release!: (raw: string) => void;
  const gate = new Promise<string>(resolveGate => { release = resolveGate; });
  const seen: string[] = [];
  const client = new PrivateEngineClient({
    secret: 'engine-secret-pending-0123456789',
    transport: raw => { seen.push(raw); return gate; },
    maxPendingCalls: 1,
  });
  const first = client.send({ type: 'engine.status', scope: { profileId: 'p', environment: 'demo', accountId: 'a', credentialVersion: 0 }, actor: { userId: 'owner' } })
    .then(() => undefined, error => error as EngineCommandError);
  const overflow = await client.send({ type: 'engine.status', scope: { profileId: 'p', environment: 'demo', accountId: 'a', credentialVersion: 0 }, actor: { userId: 'owner' } })
    .then(() => undefined, error => error as EngineCommandError);
  assert.equal(overflow?.code, 'TOO_MANY_PENDING_CALLS');
  assert.match(overflow?.message ?? '', /Motor no disponible/);
  assert.equal(seen.length, 1, 'the excess call never reaches the transport');
  const envelope = JSON.parse(seen[0]) as { id: string };
  release(JSON.stringify({ id: envelope.id, ok: true, result: { ready: true } }));
  assert.equal(await first, undefined);
});
