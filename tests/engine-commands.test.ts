import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../server/store';
import { Runtime } from '../server/runtime';
import { BinanceError } from '../server/binance';
import { ActivationQueue } from '../server/activation-queue';
import { ActivationOperations } from '../server/activation-operations';
import { AfterSaleStarts } from '../server/after-sale';
import { ActionApproval, approvalRequestDigest, type WebAuthnAdapter } from '../server/action-approval';
import { entriesPaused } from '../server/entry-pause';
import {
  assessRollbackReadiness, authorizeEngineCommand, createEngineActivationRunner,
  createEngineCommandHandlers, activationEnqueueApprovalParams, credentialApiKeyFingerprint,
  credentialsRotateApprovalParams, entryResumeApprovalParams, prepareRollback, protectionCreateApprovalParams,
} from '../server/engine-commands';
import { STOP_PROFILES_KEY } from '../shared/stop-protection';
import { PrivateEngineProcess } from '../server/engine-process';
import {
  ENGINE_COMMAND_PURPOSE, EngineCommandError, PrivateEngineClient, PrivateEngineWorker,
  type EngineScope,
} from '../server/worker-access';
import type { Credentials } from '../server/security';
import type { Bot, BotConfig, RobotPreset } from '../shared/types';

const config: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 50, reservePercent: 0,
  entryTrailingPercent: .5, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};
const scope: EngineScope = { profileId: 'personal', environment: 'demo', accountId: 'account-demo', credentialVersion: 1 };
const secret = 'engine-channel-secret-0123456789abcdef';
const actor = { userId: 'owner', sessionId: 'session-1', verified: true as const };

const memoryVault = {
  encrypt: (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64'),
  decrypt: (value: string) => JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as Credentials,
  encryptText: (value: string) => Buffer.from(value, 'utf8').toString('base64'),
  decryptText: (value: string) => Buffer.from(value, 'base64').toString('utf8'),
};

function preset(environment: RobotPreset['environment'] = 'demo'): RobotPreset {
  const now = new Date().toISOString();
  return { id: randomUUID(), sortOrder: 1, environment, config: { ...config }, createdAt: now, updatedAt: now };
}

function makeStack(options: {
  store?: Store; startQueue?: boolean;
  runner?: (preset: RobotPreset, requestId: string, deadline?: string) => Promise<Bot>;
  runtimeOverride?: Runtime;
  scopeOverride?: EngineScope;
} = {}) {
  const store = options.store ?? new Store(':memory:');
  const activeScope = options.scopeOverride ?? scope;
  const runtime = options.runtimeOverride ?? new Runtime(store, memoryVault, () => { throw new Error('no gateway in test'); });
  let queue!: ActivationQueue;
  const runner = options.runner ?? createEngineActivationRunner({ store, runtime, queue: () => queue });
  queue = new ActivationQueue(store, runner);
  if (options.startQueue !== false) queue.start();
  const operations = new ActivationOperations(store, queue);
  const afterSaleStarts = new AfterSaleStarts(store, queue, undefined, undefined,
    environment => runtime.profileFor?.(environment));
  const handlers = createEngineCommandHandlers({ store, runtime, scope: activeScope, activationQueue: queue, activationOperations: operations, afterSaleStarts });
  const worker = new PrivateEngineWorker({ secret, scope: activeScope, handlers, authorize: command => authorizeEngineCommand(command, activeScope) });
  const client = new PrivateEngineClient({ secret, transport: raw => worker.handle(raw) });
  return {
    store, runtime, queue, operations, afterSaleStarts, client, activeScope,
    async close() { queue.stop(); try { runtime.stop(); } catch { /* not started */ } store.close(); },
  };
}

const pauseCommand = (operationId: string, expectedVersion: number, reason = 'ensayo') => ({
  type: 'engine.entry.pause' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryPause,
  operationId, expectedVersion, reason,
});

/** Persists a confirmed passkey approval bound to an exact canonical payload. */
function insertConfirmedApproval(store: Store, input: {
  action: string; params: unknown;
  context: { userId: string; profileId: string; accountId: string; environment: string; credentialVersion: number };
}): string {
  new ActionApproval({ store, webauthn: {} as unknown as WebAuthnAdapter });
  const approvalId = randomUUID();
  const at = Date.now();
  const digest = approvalRequestDigest([input.action, input.params, input.params]);
  store.db.prepare(`INSERT INTO passkeys(credential_id,user_id,profile_id,label,public_key,counter,transports,device_type,backed_up,created_at,last_used_at,revoked_at)
    SELECT 'cred-' || ?,?,?,?,?,0,'[]','singleDevice',0,?,NULL,NULL
    WHERE NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id=? AND profile_id=?)`)
    .run(approvalId.slice(0, 8), input.context.userId, input.context.profileId, 'Llave', 'aabb', at, input.context.userId, input.context.profileId);
  store.db.prepare(`INSERT INTO action_approvals(approval_id,session_id,user_id,profile_id,account_id,environment,credential_version,
    action,digest,snapshot,summary,challenge,origin,rp_id,status,attempts,created_at,expires_at,confirmed_at,receipt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'confirmed',0,?,?,?,?)`)
    .run(approvalId, 'session-1', input.context.userId, input.context.profileId, input.context.accountId,
      input.context.environment, input.context.credentialVersion, input.action, digest,
      JSON.stringify(input.params), '{}', 'challenge', 'https://panel.example', 'panel.example', at, at + 120_000, at, '{}');
  return approvalId;
}

test('M46 family 1: pause persists its intention, version-checks and resolves by id', async () => {
  const stack = makeStack({ startQueue: false });
  try {
    const state0 = await stack.client.send({
      type: 'engine.entry.state', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryState,
    }) as { paused: boolean; version: number };
    assert.deepEqual([state0.paused, state0.version], [false, 0]);

    const badOp = randomUUID();
    const conflict = await stack.client.send(pauseCommand(badOp, 5)).then(() => undefined, error => error as EngineCommandError);
    assert.equal(conflict?.code, 'VERSION_CONFLICT');
    assert.equal(entriesPaused(stack.store), false);
    const failedQuery = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: badOp,
    }) as { state: string; code?: string };
    assert.equal(failedQuery.state, 'failed');
    assert.equal(failedQuery.code, 'VERSION_CONFLICT');

    const opId = randomUUID();
    const applied = await stack.client.send(pauseCommand(opId, 0)) as { state: string; paused: boolean; version: number; replayed?: boolean };
    assert.equal(applied.state, 'applied');
    assert.equal(applied.paused, true);
    assert.equal(applied.version, 1);
    assert.equal(entriesPaused(stack.store), true, 'legacy readers (engine gates) see the same pause');

    const replay = await stack.client.send(pauseCommand(opId, 0)) as { state: string; version: number; replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(replay.version, 1, 'replay does not re-apply the effect');

    const tampered = await stack.client.send(pauseCommand(opId, 0, 'otro motivo')).then(() => undefined, error => error as EngineCommandError);
    assert.equal(tampered?.code, 'OPERATION_CONFLICT', 'same id with different content never executes');

    const state = await stack.client.send({
      type: 'engine.entry.state', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryState, operationId: opId,
    }) as { paused: boolean; version: number; operation: { state: string } };
    assert.equal(state.paused, true);
    assert.equal(state.operation.state, 'applied');

    const missing = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: randomUUID(),
    }) as { state: string };
    assert.equal(missing.state, 'not-found');

    // Unverified actors and foreign purposes never reach the handler.
    await assert.rejects(() => stack.client.send({ ...pauseCommand(randomUUID(), 1), actor: { userId: 'owner' } }), () => true);
    await assert.rejects(() => stack.client.send({ ...pauseCommand(randomUUID(), 1), purpose: ENGINE_COMMAND_PURPOSE.activationEnqueue }), () => true);
  } finally { await stack.close(); }
});

test('M46 family 2: activation enqueue survives a lost buy response without duplicating the purchase', async () => {
  const store = new Store(':memory:');
  let crashOnce = true;
  let buys = 0;
  const stack = makeStack({
    store,
    runner: async (presetRow, requestId) => {
      const recovered = store.findBot(requestId);
      if (recovered) return recovered;
      const bot = await stackRuntime(stack).get('demo').create(presetRow.config, requestId, presetRow.id);
      buys++;
      if (crashOnce) { crashOnce = false; throw new BinanceError(-1007, true); }
      return bot;
    },
  });
  function stackRuntime(current: typeof stack) { return current.runtime; }
  try {
    const row = preset();
    store.savePreset(row);
    const operationId = randomUUID();
    const command = {
      type: 'engine.activation.enqueue' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationEnqueue,
      operationId, presetIds: [row.id], expectedRevisions: { [row.id]: 0 },
    };
    const accepted = await stack.client.send(command) as { state: string; jobs: Array<{ id: string }> };
    assert.equal(accepted.state, 'applied');
    assert.equal(accepted.jobs.length, 1);
    // The runner created the bot (buy sent to Demo) and then lost the response.
    for (let i = 0; i < 100 && !store.bots().length; i++) await delay(20);
    assert.equal(store.bots().length, 1);
    assert.equal(buys, 1);
    const demoBuys = Number((store.db.prepare("SELECT COUNT(*) AS n FROM demo_orders WHERE json_extract(params,'$.side')='BUY'").get() as { n: number }).n);
    assert.equal(demoBuys, 1);
    const queried = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId,
    }) as { state: string };
    assert.equal(queried.state, 'applied', 'query resolves the operation from persisted evidence');
    const replay = await stack.client.send(command) as { state: string; replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(store.bots().length, 1, 'replay creates no second bot');
    assert.equal(buys, 1, 'replay sends no second purchase');
  } finally { await stack.close(); }
});

test('M46 family 2: cancel requires a queued job and close-missing is idempotent', async () => {
  const stack = makeStack({ startQueue: false });
  try {
    const row = preset();
    stack.store.savePreset(row);
    const enqueueOp = randomUUID();
    const enqueued = await stack.client.send({
      type: 'engine.activation.enqueue', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationEnqueue,
      operationId: enqueueOp, presetIds: [row.id], expectedRevisions: { [row.id]: 0 },
    }) as { jobs: Array<{ id: string; status: string }> };
    assert.equal(enqueued.jobs[0].status, 'queued');
    const cancelOp = randomUUID();
    const cancelled = await stack.client.send({
      type: 'engine.activation.cancel', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationCancel,
      operationId: cancelOp, activationId: enqueued.jobs[0].id, expectedStatus: 'queued' as const,
    }) as { state: string; job: { status: string } };
    assert.equal(cancelled.state, 'applied');
    assert.equal(cancelled.job.status, 'cancelled');
    const replay = await stack.client.send({
      type: 'engine.activation.cancel', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationCancel,
      operationId: cancelOp, activationId: enqueued.jobs[0].id, expectedStatus: 'queued' as const,
    }) as { replayed?: boolean };
    assert.equal(replay.replayed, true);

    const missingId = randomUUID();
    const closed = await stack.client.send({
      type: 'engine.activation.close-missing', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationCloseMissing,
      operationId: missingId,
    }) as { state: string };
    assert.equal(closed.state, 'applied');
    const record = stack.store.db.prepare('SELECT digest FROM activation_operations WHERE id=?').get(missingId) as { digest: string };
    assert.equal(record.digest, 'closed');
  } finally { await stack.close(); }
});

test('M46 family 3: protection rearm marks uncertain after a lost SELL response and never repeats it', async () => {
  const store = new Store(':memory:');
  const now = new Date().toISOString();
  const bot: Bot = {
    id: randomUUID(), environment: 'demo', config: { ...config }, status: 'MONITORING_ONLY',
    capitalReserved: '50', entryClientId: 'rb-buy', exitClientId: 'rs-old',
    entrySubmitted: true, exitSubmitted: true, tradingDisabled: false,
    createdAt: now, updatedAt: now,
    stopProtection: { reached: 0, applied: 0, fallback: false },
  };
  store.save(bot);
  let reprotectCalls = 0;
  const fakeRuntime = {
    botEngine: () => ({
      pauseProtection: async () => {
        const fresh = store.bot(bot.id);
        fresh.stopProtection = { ...fresh.stopProtection!, userPaused: true, paused: 'Seguimiento pausado.' };
        store.save(fresh);
        return fresh;
      },
      reprotect: async () => {
        reprotectCalls++;
        const fresh = store.bot(bot.id);
        fresh.exitClientId = 'rs-new';
        fresh.stopProtection = { ...fresh.stopProtection!, userPaused: false, paused: undefined };
        store.save(fresh);
        throw new BinanceError(-1007, true);
      },
    }),
    profileFor: () => undefined,
    get: () => { throw new Error('unused'); },
  } as unknown as Runtime;
  const stack = makeStack({ store, startQueue: false, runtimeOverride: fakeRuntime });
  try {
    const pauseOp = randomUUID();
    const paused = await stack.client.send({
      type: 'engine.protection.pause', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.protectionPause,
      operationId: pauseOp, botId: bot.id,
    }) as { state: string; paused: boolean };
    assert.equal(paused.state, 'applied');
    assert.equal(store.bot(bot.id).stopProtection?.userPaused, true);

    const reprotectOp = randomUUID();
    const command = {
      type: 'engine.bot.reprotect' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.botReprotect,
      operationId: reprotectOp, botId: bot.id,
    };
    const uncertain = await stack.client.send(command) as { state: string; code?: string };
    assert.equal(uncertain.state, 'uncertain', 'a transient loss after the effect is reported as uncertain, not success');
    assert.equal(reprotectCalls, 1);
    const queried = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: reprotectOp,
    }) as { state: string; recovered?: boolean; exitClientId?: string };
    assert.equal(queried.state, 'applied');
    assert.equal(queried.recovered, true);
    assert.equal(queried.exitClientId, 'rs-new');
    const replay = await stack.client.send(command) as { state: string; replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(reprotectCalls, 1, 'the SELL is never placed twice');
  } finally { await stack.close(); }
});

test('M46 Real activation binds approval to the exact content, not a web boolean', async () => {
  const realScope: EngineScope = { profileId: 'personal', environment: 'real', accountId: 'account-real', credentialVersion: 2 };
  const store = new Store(':memory:');
  const stack = makeStack({ store, startQueue: false, scopeOverride: realScope });
  try {
    const stub = {} as unknown as WebAuthnAdapter;
    new ActionApproval({ store, webauthn: stub });
    const row = preset('real');
    store.savePreset(row);
    const operationId = randomUUID();
    const command = {
      type: 'engine.activation.enqueue' as const, scope: realScope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationEnqueue,
      operationId, presetIds: [row.id], expectedRevisions: { [row.id]: 0 },
    };
    const noApproval = await stack.client.send(command).then(() => undefined, error => error as EngineCommandError);
    assert.equal(noApproval?.code, 'APPROVAL_REQUIRED');

    // A corrected attempt is a new intention; the approval binds to its id.
    const goodId = randomUUID();
    const goodCommand = { ...command, operationId: goodId };
    const params = activationEnqueueApprovalParams(goodCommand);
    const digest = approvalRequestDigest(['engine.activation.enqueue', params, params]);
    const approvalId = randomUUID();
    const at = Date.now();
    store.db.prepare(`INSERT INTO passkeys(credential_id,user_id,profile_id,label,public_key,counter,transports,device_type,backed_up,created_at,last_used_at,revoked_at)
      VALUES('cred-1','owner','personal','Llave','aabb',0,'[]','singleDevice',0,?,NULL,NULL)`).run(at);
    store.db.prepare(`INSERT INTO action_approvals(approval_id,session_id,user_id,profile_id,account_id,environment,credential_version,
      action,digest,snapshot,summary,challenge,origin,rp_id,status,attempts,created_at,expires_at,confirmed_at,receipt)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'confirmed',0,?,?,?,?)`)
      .run(approvalId, 'session-1', 'owner', 'personal', 'account-real', 'real', 2, 'engine.activation.enqueue',
        digest, JSON.stringify(params), '{}', 'challenge', 'https://panel.example', 'panel.example', at, at + 120_000, at, '{}');

    const tampered = await stack.client.send({ ...command, operationId: randomUUID(), presetIds: [row.id, randomUUID()] })
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(tampered?.code, 'APPROVAL_REQUIRED', 'an approval for other content does not authorize this command');

    const approved = await stack.client.send({ ...goodCommand, approvalId }) as { state: string; jobs: unknown[] };
    assert.equal(approved.state, 'applied');
    assert.equal(approved.jobs.length, 1);
  } finally { await stack.close(); }
});

test('M46 rollback readiness requires credited ownership, compatibility and no uncertain work', async () => {
  const clean = makeStack({ startQueue: false });
  try {
    assert.equal(assessRollbackReadiness(clean.store, { lockOwned: true }).ok, true);
    assert.equal(assessRollbackReadiness(clean.store, { lockOwned: false }).ok, false);
    const now = new Date().toISOString();
    clean.store.save({
      id: randomUUID(), environment: 'demo', config, status: 'ENTRY_PENDING', capitalReserved: '50',
      entryClientId: 'rb-x', exitClientId: 'rs-x', entrySubmitted: true, exitSubmitted: false,
      tradingDisabled: false, createdAt: now, updatedAt: now,
    });
    const blocked = prepareRollback(clean.store, { lockOwned: true });
    assert.equal(blocked.ok, false);
    assert.match(blocked.reasons.join(' '), /sin recibo acreditado/);
    assert.equal(entriesPaused(clean.store), true, 'unaccredited rollback keeps entries paused');
  } finally { await clean.close(); }
});

const resumeCommand = (operationId: string, expectedVersion: number, approvalId?: string, commandScope: EngineScope = scope) => ({
  type: 'engine.entry.resume' as const, scope: commandScope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryResume,
  operationId, expectedVersion, ...(approvalId ? { approvalId } : {}),
});

test('M46 follow-up: entry resume round-trips the pause version and replays without re-applying', async () => {
  const stack = makeStack({ startQueue: false });
  try {
    const paused = await stack.client.send(pauseCommand(randomUUID(), 0)) as { state: string; version: number };
    assert.equal(paused.state, 'applied');
    const resumeOp = randomUUID();
    const resumed = await stack.client.send(resumeCommand(resumeOp, 1)) as { state: string; paused: boolean; version: number };
    assert.equal(resumed.state, 'applied');
    assert.equal(resumed.paused, false);
    assert.equal(resumed.version, 2);
    assert.equal(entriesPaused(stack.store), false);
    const replay = await stack.client.send(resumeCommand(resumeOp, 1)) as { state: string; version: number; replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(replay.version, 2, 'replay does not bump the pause version again');
    const queried = await stack.client.send({
      type: 'engine.entry.state', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryState, operationId: resumeOp,
    }) as { paused: boolean; operation: { state: string } };
    assert.equal(queried.paused, false);
    assert.equal(queried.operation.state, 'applied');
    const stale = await stack.client.send(resumeCommand(randomUUID(), 9)).then(() => undefined, error => error as EngineCommandError);
    assert.equal(stale?.code, 'VERSION_CONFLICT');
    const tampered = await stack.client.send(resumeCommand(resumeOp, 0)).then(() => undefined, error => error as EngineCommandError);
    assert.equal(tampered?.code, 'OPERATION_CONFLICT');
  } finally { await stack.close(); }
});

test('M46 follow-up: entry resume in Real requires approval bound to the exact version', async () => {
  const realScope: EngineScope = { profileId: 'personal', environment: 'real', accountId: 'account-real', credentialVersion: 2 };
  const stack = makeStack({ startQueue: false, scopeOverride: realScope });
  try {
    const paused = await stack.client.send({
      type: 'engine.entry.pause', scope: realScope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryPause,
      operationId: randomUUID(), expectedVersion: 0,
    }) as { state: string; version: number };
    assert.equal(paused.version, 1);
    const denied = await stack.client.send(resumeCommand(randomUUID(), 1, undefined, realScope))
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(denied?.code, 'APPROVAL_REQUIRED');
    const opId = randomUUID();
    const approvalId = insertConfirmedApproval(stack.store, {
      action: 'engine.entry.resume',
      params: entryResumeApprovalParams({ operationId: opId, expectedVersion: 1 }),
      context: { userId: 'owner', profileId: 'personal', accountId: 'account-real', environment: 'real', credentialVersion: 2 },
    });
    const resumed = await stack.client.send(resumeCommand(opId, 1, approvalId, realScope)) as { state: string; paused: boolean; version: number };
    assert.equal(resumed.state, 'applied');
    assert.equal(resumed.paused, false);
    assert.equal(resumed.version, 2);
  } finally { await stack.close(); }
});

function protectionCreateStack(crashFirstBuy?: number) {
  const store = new Store(':memory:');
  const profileId = randomUUID();
  store.set(STOP_PROFILES_KEY, [{ id: profileId, name: 'Ensayo', tiers: Array(25).fill(null) }]);
  let createCalls = 0;
  const fakeRuntime = {
    get: () => ({
      addManualProtection: async (input: { symbol: string; buyOrderId: number }) => {
        createCalls++;
        const nowIso = new Date().toISOString();
        const bot: Bot = {
          id: randomUUID(), environment: scope.environment, manualPosition: true,
          config: { ...config, symbol: input.symbol }, status: 'MONITORING_ONLY', capitalReserved: '0',
          entryClientId: 'rb-buy', exitClientId: 'rs-new', entrySubmitted: true, exitSubmitted: false,
          tradingDisabled: true, buyCost: '100', createdAt: nowIso, updatedAt: nowIso,
          entryOrder: {
            symbol: input.symbol, orderId: input.buyOrderId, clientOrderId: 'rb-buy', side: 'BUY',
            type: 'LIMIT', status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '100',
          },
          stopProtection: { reached: 0, applied: 0, fallback: false },
        };
        store.save(bot);
        if (crashFirstBuy === input.buyOrderId) throw new BinanceError(-1007, true);
        return bot;
      },
    }),
    botEngine: () => ({}),
    profileFor: () => undefined,
    stop: () => {},
  } as unknown as Runtime;
  return { store, fakeRuntime, profileId, calls: () => createCalls };
}

test('M46 follow-up: protection.create applies once, survives a lost response and never duplicates', async () => {
  const fixture = protectionCreateStack(42002);
  const stack = makeStack({ store: fixture.store, startQueue: false, runtimeOverride: fixture.fakeRuntime });
  try {
    const command = (operationId: string, buyOrderId: number) => ({
      type: 'engine.protection.create' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.protectionCreate,
      operationId, symbol: 'BTCUSDT', buyOrderId, profileId: fixture.profileId,
    });
    const opId = randomUUID();
    const created = await stack.client.send(command(opId, 42001)) as { state: string; botId: string };
    assert.equal(created.state, 'applied');
    assert.ok(created.botId);
    assert.equal(fixture.calls(), 1);
    const replay = await stack.client.send(command(opId, 42001)) as { state: string; replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(fixture.calls(), 1, 'replay does not create a second protection');

    const crashOp = randomUUID();
    const uncertain = await stack.client.send(command(crashOp, 42002)) as { state: string };
    assert.equal(uncertain.state, 'uncertain');
    assert.equal(fixture.calls(), 2);
    const queried = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: crashOp,
    }) as { state: string; recovered?: boolean; botId: string };
    assert.equal(queried.state, 'applied');
    assert.equal(queried.recovered, true);
    const afterReplay = await stack.client.send(command(crashOp, 42002)) as { replayed?: boolean };
    assert.equal(afterReplay.replayed, true);
    assert.equal(fixture.calls(), 2, 'the lost-response protection is never created twice');

    const badProfile = await stack.client.send({ ...command(randomUUID(), 42003), profileId: randomUUID() })
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(badProfile?.code, 'COMMAND_FAILED');
    assert.equal(fixture.calls(), 2);
    const tampered = await stack.client.send(command(opId, 42999)).then(() => undefined, error => error as EngineCommandError);
    assert.equal(tampered?.code, 'OPERATION_CONFLICT');
  } finally { await stack.close(); }
});

test('M46 follow-up: protection.create in Real requires approval bound to the exact buy', async () => {
  const realScope: EngineScope = { profileId: 'personal', environment: 'real', accountId: 'account-real', credentialVersion: 2 };
  const fixture = protectionCreateStack();
  const stack = makeStack({ store: fixture.store, startQueue: false, scopeOverride: realScope, runtimeOverride: fixture.fakeRuntime });
  try {
    const base = {
      type: 'engine.protection.create' as const, scope: realScope, actor, purpose: ENGINE_COMMAND_PURPOSE.protectionCreate,
      symbol: 'BTCUSDT', buyOrderId: 43001, profileId: fixture.profileId,
    };
    const denied = await stack.client.send({ ...base, operationId: randomUUID() })
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(denied?.code, 'APPROVAL_REQUIRED');
    assert.equal(fixture.calls(), 0);
    const opId = randomUUID();
    const approvalId = insertConfirmedApproval(fixture.store, {
      action: 'engine.protection.create',
      params: protectionCreateApprovalParams({ operationId: opId, symbol: 'BTCUSDT', buyOrderId: 43001, profileId: fixture.profileId }),
      context: { userId: 'owner', profileId: 'personal', accountId: 'account-real', environment: 'real', credentialVersion: 2 },
    });
    const created = await stack.client.send({ ...base, operationId: opId, approvalId }) as { state: string };
    assert.equal(created.state, 'applied');
    assert.equal(fixture.calls(), 1);
  } finally { await stack.close(); }
});

test('M46 follow-up: protection.resume recovers from a lost response without resuming twice', async () => {
  const store = new Store(':memory:');
  const nowIso = new Date().toISOString();
  const seedBot = (environment: Bot['environment'], userPaused: boolean): Bot => ({
    id: randomUUID(), environment, config: { ...config }, status: 'MONITORING_ONLY', capitalReserved: '50',
    entryClientId: 'rb-buy', exitClientId: 'rs-old', entrySubmitted: true, exitSubmitted: true,
    tradingDisabled: false, createdAt: nowIso, updatedAt: nowIso,
    stopProtection: { reached: 0, applied: 0, fallback: false, userPaused, paused: userPaused ? 'Seguimiento pausado.' : undefined },
  });
  const happy = seedBot('demo', true);
  const crashing = seedBot('demo', true);
  const foreign = seedBot('real', true);
  store.save(happy); store.save(crashing); store.save(foreign);
  let calls = 0;
  let crashNext = false;
  const fakeRuntime = {
    botEngine: () => ({
      resumeProtection: async (id: string) => {
        calls++;
        const bot = store.bot(id);
        bot.exitClientId = 'rs-resumed';
        bot.stopProtection = { ...bot.stopProtection!, userPaused: false, paused: undefined, resumedAfterStop: true };
        store.save(bot);
        if (crashNext) { crashNext = false; throw new BinanceError(-1007, true); }
        return bot;
      },
    }),
    profileFor: () => undefined,
    get: () => { throw new Error('unused'); },
    stop: () => {},
  } as unknown as Runtime;
  const stack = makeStack({ store, startQueue: false, runtimeOverride: fakeRuntime });
  try {
    const command = (operationId: string, botId: string) => ({
      type: 'engine.protection.resume' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.protectionResume,
      operationId, botId,
    });
    const opId = randomUUID();
    const resumed = await stack.client.send(command(opId, happy.id)) as { state: string; paused: boolean };
    assert.equal(resumed.state, 'applied');
    assert.equal(resumed.paused, false);
    assert.equal(store.bot(happy.id).stopProtection?.userPaused, false);
    const replay = await stack.client.send(command(opId, happy.id)) as { replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(calls, 1);

    crashNext = true;
    const crashOp = randomUUID();
    const uncertain = await stack.client.send(command(crashOp, crashing.id)) as { state: string };
    assert.equal(uncertain.state, 'uncertain');
    assert.equal(calls, 2);
    const queried = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: crashOp,
    }) as { state: string; recovered?: boolean };
    assert.equal(queried.state, 'applied');
    assert.equal(queried.recovered, true);
    await stack.client.send(command(crashOp, crashing.id));
    assert.equal(calls, 2, 'recovery never resumes the protection twice');

    const outOfScope = await stack.client.send(command(randomUUID(), foreign.id))
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(outOfScope?.code, 'OUT_OF_SCOPE');
    assert.equal(calls, 2);
  } finally { await stack.close(); }
});

test('M46 follow-up: preset.write creates, updates with expected revision and recovers without double-bumping', async () => {
  const stack = makeStack({ startQueue: false });
  try {
    const presetId = randomUUID();
    const write = (operationId: string, expectedRevision: number, capital: number) => ({
      type: 'engine.preset.write' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.presetWrite,
      operationId, presetId, expectedRevision, config: { ...config, capital },
    });
    const createOp = randomUUID();
    const created = await stack.client.send(write(createOp, 0, 75)) as { state: string; created: boolean; revision: number };
    assert.equal(created.state, 'applied');
    assert.equal(created.created, true);
    assert.equal(created.revision, 0);
    assert.equal(stack.store.preset(presetId).config.capital, 75);
    const replay = await stack.client.send(write(createOp, 0, 75)) as { replayed?: boolean; revision: number };
    assert.equal(replay.replayed, true);
    assert.equal(replay.revision, 0);

    const updateOp = randomUUID();
    const updated = await stack.client.send(write(updateOp, 0, 90)) as { state: string; created: boolean; revision: number };
    assert.equal(updated.created, false);
    assert.equal(updated.revision, 1);
    assert.equal(stack.store.preset(presetId).config.capital, 90);

    const stale = await stack.client.send(write(randomUUID(), 0, 91)).then(() => undefined, error => error as EngineCommandError);
    assert.equal(stale?.code, 'VERSION_CONFLICT');
    assert.equal(stack.store.preset(presetId).config.capital, 90);
    const tampered = await stack.client.send(write(updateOp, 0, 92)).then(() => undefined, error => error as EngineCommandError);
    assert.equal(tampered?.code, 'OPERATION_CONFLICT');

    // Crash after the update commits but before the acknowledgement.
    const originalUpdate = stack.store.updatePreset.bind(stack.store);
    let crashUpdate = true;
    (stack.store as { updatePreset: Store['updatePreset'] }).updatePreset = (id, mutate, opts) => {
      const saved = originalUpdate(id, mutate, opts);
      if (crashUpdate) { crashUpdate = false; throw new BinanceError(-1007, true); }
      return saved;
    };
    const crashOp = randomUUID();
    const uncertain = await stack.client.send(write(crashOp, 1, 100)) as { state: string };
    (stack.store as { updatePreset: Store['updatePreset'] }).updatePreset = originalUpdate;
    assert.equal(uncertain.state, 'uncertain');
    assert.equal(stack.store.preset(presetId).revision, 2);
    const queried = await stack.client.send({
      type: 'engine.operation.query', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: crashOp,
    }) as { state: string; recovered?: boolean; revision: number };
    assert.equal(queried.state, 'applied');
    assert.equal(queried.recovered, true);
    assert.equal(queried.revision, 2);
    const afterReplay = await stack.client.send(write(crashOp, 1, 100)) as { replayed?: boolean };
    assert.equal(afterReplay.replayed, true);
    assert.equal(stack.store.preset(presetId).revision, 2, 'recovery never bumps the revision twice');

    const foreign = preset('real');
    stack.store.savePreset(foreign);
    const outOfScope = await stack.client.send({
      type: 'engine.preset.write', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.presetWrite,
      operationId: randomUUID(), presetId: foreign.id, expectedRevision: 0, config: { ...config },
    }).then(() => undefined, error => error as EngineCommandError);
    assert.equal(outOfScope?.code, 'OUT_OF_SCOPE');
  } finally { await stack.close(); }
});

test('M46 follow-up: credentials.rotate never persists secrets, binds them by digest and recovers without re-saving', async () => {
  const testnetScope: EngineScope = { profileId: 'personal', environment: 'testnet', accountId: 'account-testnet', credentialVersion: 3 };
  const store = new Store(':memory:');
  let savedCreds: Credentials | undefined;
  let saveCalls = 0;
  let crashSave = false;
  const fakeRuntime = {
    save: async (creds: Credentials) => {
      saveCalls++;
      savedCreds = creds;
      if (crashSave) { crashSave = false; throw new BinanceError(-1007, true); }
    },
    credentials: () => savedCreds,
    profileFor: () => undefined,
    botEngine: () => ({}),
    get: () => ({}),
    stop: () => {},
  } as unknown as Runtime;
  const stack = makeStack({ store, startQueue: false, scopeOverride: testnetScope, runtimeOverride: fakeRuntime });
  const apiKey = 'TESTKEY0123456789ABCDEF';
  const apiSecret = 'test-secret-value-0123456789';
  const rotate = (operationId: string, approvalId: string, secretValue = apiSecret) => ({
    type: 'credentials.rotate' as const, scope: testnetScope, actor, purpose: ENGINE_COMMAND_PURPOSE.credentialsRotate,
    operationId, expectedVersion: 3, approvalId, apiKey, apiSecret: secretValue,
  });
  const approve = (operationId: string) => insertConfirmedApproval(store, {
    action: 'credentials.rotate',
    params: credentialsRotateApprovalParams({
      operationId, environment: 'testnet', expectedVersion: 3,
      apiKeyFingerprint: credentialApiKeyFingerprint(apiKey),
    }),
    context: { userId: 'owner', profileId: 'personal', accountId: 'account-testnet', environment: 'testnet', credentialVersion: 3 },
  });
  try {
    const denied = await stack.client.send(rotate(randomUUID(), randomUUID()))
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(denied?.code, 'APPROVAL_REQUIRED');
    assert.equal(saveCalls, 0);

    const opId = randomUUID();
    const approvalId = approve(opId);
    const rotated = await stack.client.send(rotate(opId, approvalId)) as { state: string; rotated: boolean; environment: string };
    assert.equal(rotated.state, 'applied');
    assert.equal(rotated.environment, 'testnet');
    assert.equal(saveCalls, 1);
    assert.equal(savedCreds?.apiSecret, apiSecret);
    const row = store.db.prepare('SELECT payload,result FROM engine_command_operations WHERE operation_id=?')
      .get(opId) as { payload: string; result: string };
    assert.ok(!row.payload.includes(apiKey), 'journal payload carries no apiKey');
    assert.ok(!row.payload.includes(apiSecret), 'journal payload carries no apiSecret');
    assert.ok(!row.result.includes(apiSecret), 'journal result carries no secret');

    const replay = await stack.client.send(rotate(opId, approvalId)) as { replayed?: boolean };
    assert.equal(replay.replayed, true);
    assert.equal(saveCalls, 1, 'replay never re-saves credentials');
    const tampered = await stack.client.send(rotate(opId, approvalId, 'other-secret-value-0123456'))
      .then(() => undefined, error => error as EngineCommandError);
    assert.equal(tampered?.code, 'OPERATION_CONFLICT', 'a different secret under the same operation id conflicts by digest');
    assert.equal(saveCalls, 1);

    crashSave = true;
    const crashOp = randomUUID();
    const crashApproval = approve(crashOp);
    const uncertain = await stack.client.send(rotate(crashOp, crashApproval)) as { state: string };
    assert.equal(uncertain.state, 'uncertain');
    assert.ok(!JSON.stringify(uncertain).includes(apiSecret), 'uncertain response carries no secret');
    assert.equal(saveCalls, 2);
    const queried = await stack.client.send({
      type: 'engine.operation.query', scope: testnetScope, actor, purpose: ENGINE_COMMAND_PURPOSE.operationQuery, operationId: crashOp,
    }) as { state: string; recovered?: boolean };
    assert.equal(queried.state, 'applied');
    assert.equal(queried.recovered, true);
    await stack.client.send(rotate(crashOp, crashApproval));
    assert.equal(saveCalls, 2, 'recovery never saves twice');
  } finally { await stack.close(); }

  // Demo has no Binance credentials to rotate.
  let demoSaves = 0;
  const demoStack = makeStack({
    startQueue: false,
    runtimeOverride: {
      save: async () => { demoSaves++; }, credentials: () => undefined,
      profileFor: () => undefined, botEngine: () => ({}), get: () => ({}), stop: () => {},
    } as unknown as Runtime,
  });
  try {
    const rejected = await demoStack.client.send({
      type: 'credentials.rotate', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.credentialsRotate,
      operationId: randomUUID(), expectedVersion: 0, approvalId: randomUUID(), apiKey, apiSecret,
    }).then(() => undefined, error => error as EngineCommandError);
    assert.equal(rejected?.code, 'COMMAND_FAILED');
    assert.equal(demoSaves, 0);
  } finally { await demoStack.close(); }
});

test('M46 forked engine: second process fails, commands survive a web restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'robot-t-engine-'));
  const row = preset();
  const seed = new Store(join(dir, 'spot.sqlite'));
  seed.savePreset({ ...row, sortOrder: 1 });
  seed.close();
  const engine1 = new PrivateEngineProcess({ secret, scope, dataDirectory: dir, startupTimeoutMs: 60_000 });
  const client1 = new PrivateEngineClient({ secret, transport: raw => engine1.send(raw) });
  const pauseOp = randomUUID();
  const enqueueOp = randomUUID();
  const enqueueCommand = {
    type: 'engine.activation.enqueue' as const, scope, actor, purpose: ENGINE_COMMAND_PURPOSE.activationEnqueue,
    operationId: enqueueOp, presetIds: [row.id], expectedRevisions: { [row.id]: 0 },
  };
  try {
    const status = await client1.send({ type: 'engine.status', scope, actor: { userId: 'owner' } }) as { ready: boolean };
    assert.equal(status.ready, true);
    const engine2 = new PrivateEngineProcess({ secret, scope, dataDirectory: dir, startupTimeoutMs: 60_000 });
    const client2 = new PrivateEngineClient({ secret, transport: raw => engine2.send(raw) });
    await assert.rejects(
      () => client2.send({ type: 'engine.status', scope, actor: { userId: 'owner' } }),
      /Motor no disponible|instancia|terminó inesperadamente|desconectó|no inició/i,
    );
    assert.equal(engine2.isClosed, true, 'the refused second engine never becomes ready');
    await engine2.close();

    const enqueued = await client1.send(enqueueCommand) as { state: string; jobs: Array<{ id: string }> };
    assert.equal(enqueued.state, 'applied');
    for (let i = 0; i < 100; i++) {
      const probe = await client1.send({ type: 'engine.status', scope, actor: { userId: 'owner' } }) as { activeBots: number };
      if (probe.activeBots >= 1) break;
      await delay(100);
    }
    const paused = await client1.send(pauseCommand(pauseOp, 0)) as { state: string; version: number };
    assert.equal(paused.state, 'applied');
  } finally { await engine1.close(); }

  // "Web restart": a brand new client/process pair over the same install
  // recovers both operations by id. The enqueue effect is resolved from the
  // persisted receipt instead of sending a second purchase.
  const engine3 = new PrivateEngineProcess({ secret, scope, dataDirectory: dir, startupTimeoutMs: 60_000 });
  const client3 = new PrivateEngineClient({ secret, transport: raw => engine3.send(raw) });
  try {
    const state = await client3.send({
      type: 'engine.entry.state', scope, actor, purpose: ENGINE_COMMAND_PURPOSE.entryState, operationId: pauseOp,
    }) as { paused: boolean; operation: { state: string } };
    assert.equal(state.paused, true);
    assert.equal(state.operation.state, 'applied');
    const replay = await client3.send(enqueueCommand) as { state: string };
    assert.equal(replay.state, 'applied');
  } finally { await engine3.close(); }

  const check = new Store(join(dir, 'spot.sqlite'));
  try {
    const buys = Number((check.db.prepare("SELECT COUNT(*) AS n FROM demo_orders WHERE json_extract(params,'$.side')='BUY'").get() as { n: number }).n);
    assert.equal(buys, 1, 'exactly one simulated purchase across restarts and replays');
  } finally {
    check.close();
    await rm(dir, { recursive: true, force: true });
  }
});
