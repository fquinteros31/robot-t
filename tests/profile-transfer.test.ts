import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { migrateProfileIdentity, personalAccountFor } from '../server/profile-identity';
import { entriesPaused, entryPauseState, setEntryPause } from '../server/entry-pause';
import {
  ProductionStartupGate,
  evaluateProductionReadiness,
  parseProductionConfig,
  type ProductionInstallationEvidence,
  type ProductionReadinessReport,
} from '../server/production-config';
import { runSimulatedTransferRehearsal } from '../server/profile-transfer-rehearsal';
import {
  ProfileTransferError,
  decryptProfileTransfer,
  exportProfileTransfer,
  importProfileTransfer,
  prepareSourceForTransfer,
  rollbackAfterOperation,
  type ProfileTransferCipher,
  type ProfileTransferPayload,
} from '../server/profile-transfer';
import { AuthService, type GoogleIdentity, type OidcProvider } from '../server/auth';
import { localApi } from './helpers/local-api';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import type { BotConfig } from '../shared/types';

const now = Date.parse('2026-12-27T12:00:00Z');
const fakeVaultCipher: ProfileTransferCipher = {
  encryptText(value: string) { return Buffer.from(JSON.stringify(value), 'utf8').toString('base64'); },
  decryptText(value: string) { return JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as string; },
};
const demoConfig: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 50, reservePercent: 0,
  entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};

test('production example config has no secrets and readiness validates domain, TLS, permissions, provider, limits and network', async () => {
  const example = JSON.parse(await readFile('config/production.example.json', 'utf8')) as Record<string, unknown>;
  const envExample = await readFile('config/production.env.example', 'utf8');
  assert.doesNotMatch(JSON.stringify(example), /"(?:apiKey|apiSecret|clientSecret|botToken|password|controlToken|masterKey)"\s*:/i);
  for (const line of envExample.split(/\r?\n/).filter(line => line && !line.startsWith('#'))) {
    assert.match(line, /^SPOT_(?:GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|VAULT_KEY_PROVIDER_TOKEN|CONTROL_TOKEN)=$/);
  }
  const config = parseProductionConfig(example);
  assert.equal(config.installation, 'vps');
  assert.equal(config.network.bindAddress, '127.0.0.1');
  assert.equal(config.limits.maxOrderUsdt, 1000);

  for (const mutation of [
    { ...example, publicOrigin: 'http://panel.example.test' },
    { ...example, publicOrigin: 'https://localhost' },
    { ...example, network: { ...(example.network as object), publicPort: 3002 } },
    { ...example, network: { ...(example.network as object), bindAddress: '0.0.0.0' } },
    { ...example, google: { ...(example.google as object), redirectUri: 'https://panel.example.test/wrong' } },
    { ...example, apiSecret: 'not-allowed-in-config' },
    { ...example, limits: { maxOrderUsdt: 6000, maxExposureUsdt: 5000 } },
  ]) {
    assert.throws(() => parseProductionConfig(mutation), undefined);
  }

  const fakeEnv = { SPOT_GOOGLE_CLIENT_ID: 'fake-client', SPOT_GOOGLE_CLIENT_SECRET: 'fake-secret', SPOT_VAULT_KEY_PROVIDER_TOKEN: 'fake-provider-token', SPOT_CONTROL_TOKEN: 'fake-control-token' };
  const evidence: ProductionInstallationEvidence = {
    env: fakeEnv,
    provenance: { source: 'installation-verifier', checkedAt: new Date(now).toISOString(), maxAgeMs: 7 * 24 * 60 * 60_000, result: 'pass' },
    tls: { hostname: config.publicOrigin ? new URL(config.publicOrigin).hostname : '', valid: true, protocol: 'https', notAfter: '2027-06-01T00:00:00Z', certificateReadable: true, terminatedByProxy: true, privateKeyAccessibleToWeb: false },
    keyProvider: { reference: config.keyProvider.reference, available: true, readWriteVerified: true },
    permissions: { dataDirectoryOwnerOnly: true, logsDirectoryOwnerOnly: true, configFileOwnerOnly: true, dataDirectoryWritable: true, logsDirectoryWritable: true, users: [{ user: 'robot-t', ownerOnly: true, writable: true }, { user: 'robot-t-engine', ownerOnly: true, writable: true }] },
    isolation: { separateOperatingSystemUsers: true, separateDataDirectories: true, webCannotReadPrivateKey: true },
    singleInstance: { lockHeld: true, verifiedAt: new Date(now).toISOString() },
    backupRestore: { restorable: true, verifiedAt: new Date(now).toISOString(), profiles: 1 },
    policy: { maxOrderUsdt: 1000, maxExposureUsdt: 5000 },
    network: { listeningAddresses: ['127.0.0.1'], publicPortHttps: true, devServerPortsClosed: true, proxyLoopbackOnly: true },
  };
  const report = evaluateProductionReadiness({ config, evidence, now: () => now });
  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 12);
  assert.equal(report.evidenceSource, 'installation-verifier');
  assert.ok(report.evidenceExpiresAt && Date.parse(report.evidenceExpiresAt) > now);
  assert.equal(report.lockedUntilReady, true);
  assert.equal(JSON.stringify(report).includes('fake-secret'), false);
  assert.equal(JSON.stringify(report).includes('fake-provider-token'), false);

  const failures: Array<[string, Partial<ProductionInstallationEvidence>]> = [
    ['tls', { tls: { ...evidence.tls!, notAfter: '2026-01-01T00:00:00Z' } }],
    ['tls', { tls: { ...evidence.tls!, hostname: 'other.example.test' } }],
    ['secrets', { env: { ...fakeEnv, SPOT_GOOGLE_CLIENT_SECRET: '' } }],
    ['permissions', { permissions: { ...evidence.permissions!, dataDirectoryOwnerOnly: false } }],
    ['key-provider', { keyProvider: { ...evidence.keyProvider!, readWriteVerified: false } }],
    ['limits', { policy: { maxOrderUsdt: 1000, maxExposureUsdt: 10000 } }],
    ['network', { network: { ...evidence.network!, listeningAddresses: ['0.0.0.0'] } }],
    ['network', { network: { ...evidence.network!, devServerPortsClosed: false } }],
    ['tls', { tls: { ...evidence.tls!, privateKeyAccessibleToWeb: true } }],
    ['tls', { tls: { ...evidence.tls!, terminatedByProxy: false } }],
    ['permissions', { permissions: { ...evidence.permissions!, users: [] } }],
    ['permissions', { permissions: { ...evidence.permissions!, users: [{ user: 'robot-t', ownerOnly: false, writable: true }] } }],
    ['provenance', { provenance: { ...evidence.provenance!, source: 'web' } }],
    ['provenance', { provenance: { ...evidence.provenance!, synthetic: true } }],
    ['provenance', { provenance: { ...evidence.provenance!, result: 'fail' } }],
    ['provenance', { provenance: { ...evidence.provenance!, checkedAt: new Date(now - 30 * 24 * 60 * 60_000).toISOString() } }],
    ['provenance', { provenance: undefined }],
    ['isolation', { isolation: { ...evidence.isolation!, webCannotReadPrivateKey: false } }],
    ['isolation', { isolation: undefined }],
    ['single-instance', { singleInstance: { lockHeld: false } }],
    ['single-instance', { singleInstance: undefined }],
    ['backup-restore', { backupRestore: { ...evidence.backupRestore!, restorable: false } }],
    ['backup-restore', { backupRestore: undefined }],
    ['backup-restore', { backupRestore: { ...evidence.backupRestore!, verifiedAt: new Date(now - 365 * 24 * 60 * 60_000).toISOString() } }],
  ];
  for (const [expected, patch] of failures) {
    const failed = evaluateProductionReadiness({ config, evidence: { ...evidence, ...patch }, now: () => now });
    assert.equal(failed.ok, false, expected);
    assert.ok(failed.checks.some(check => check.name === expected && !check.ok), expected);
  }
});

test('startup gate locks entries immediately and only unlocks after successful installation checks', async () => {
  const store = new Store(':memory:');
  try {
    let runtimeResumed = 0, queueResumed = 0;
    const okReport: ProductionReadinessReport = { ok: true, checks: [], failures: 0, checkedAt: new Date(now).toISOString(), lockedUntilReady: true };
    const failedReport: ProductionReadinessReport = { ok: false, checks: [{ name: 'tls', ok: false, message: 'TLS inválido' }], failures: 1, checkedAt: new Date(now).toISOString(), lockedUntilReady: true };
    let resolveCheck!: (report: ProductionReadinessReport) => void;
    const pending = new Promise<ProductionReadinessReport>(resolve => { resolveCheck = resolve; });
    const gate = new ProductionStartupGate({
      store, runtime: { resumeAdmissions: () => { runtimeResumed++; } }, activationQueue: { resume: () => { queueResumed++; } },
      evaluate: () => pending, now: () => now,
    });
    assert.equal(entriesPaused(store), true, 'engine starts locked before checks finish');
    assert.equal(gate.isLocked, true);
    const starting = gate.start();
    assert.equal(entriesPaused(store), true);
    resolveCheck(okReport);
    const report = await starting;
    assert.equal(report.ok, true);
    assert.equal(gate.isLocked, false);
    assert.equal(entriesPaused(store), false);
    assert.equal(runtimeResumed, 1);
    assert.equal(queueResumed, 1);

    const failedGate = new ProductionStartupGate({
      store, runtime: { resumeAdmissions: () => { runtimeResumed++; } }, activationQueue: { resume: () => { queueResumed++; } },
      evaluate: () => failedReport, now: () => now,
    });
    await failedGate.start();
    assert.equal(failedGate.isLocked, true);
    assert.equal(entriesPaused(store), true);

    // An operator pause made while checks are running must not be silently cleared.
    const operatorStore = new Store(':memory:');
    try {
      let resolveOperator!: (report: ProductionReadinessReport) => void;
      const operatorGate = new ProductionStartupGate({
        store: operatorStore, runtime: { resumeAdmissions: () => { runtimeResumed++; } }, activationQueue: { resume: () => { queueResumed++; } },
        evaluate: () => new Promise<ProductionReadinessReport>(resolve => { resolveOperator = resolve; }), now: () => now,
      });
      const running = operatorGate.start();
      setEntryPause(operatorStore, true, { reason: 'Pausa del propietario', by: 'owner', now });
      resolveOperator(okReport);
      await running;
      assert.equal(entryPauseState(operatorStore).by, 'owner');
      assert.equal(entriesPaused(operatorStore), true);
      assert.equal(operatorGate.isLocked, true);
    } finally { operatorStore.close(); }
  } finally { store.close(); }
});

test('simulated transfer rehearsal satisfies all five steps, rejects unsafe copies and rolls back before and after operating', async () => {
  const report = await runSimulatedTransferRehearsal({ now });
  assert.equal(report.ok, true);
  assert.deepEqual(report.steps.map(step => step.step), [1, 2, 3, 4, 5]);
  assert.ok(report.steps.every(step => step.ok));
  assert.equal(report.transfer.counts.bots, 1);
  assert.equal(report.transfer.counts.orders, 2);
  assert.equal(report.transfer.counts.fills, 2);
  assert.equal(report.transfer.counts.trades, 1);
  assert.equal(report.transfer.counts.manualFills, 2);
  assert.equal(report.transfer.excluded.credentials, true);
  assert.equal(report.transfer.excluded.telegram, true);
  assert.equal(report.transfer.excluded.proposals, 1);
  assert.equal(report.transfer.excluded.pendingApprovals, 1);
  assert.equal(report.transfer.excluded.unattributedBots, 1);
  assert.deepEqual(report.rejections, [
    { case: 'tampered', rejected: true, code: 'TRANSFER_TAMPERED' },
    { case: 'different-account', rejected: true, code: 'ACCOUNT_MISMATCH' },
    { case: 'future-version', rejected: true, code: 'TRANSFER_VERSION_UNSUPPORTED' },
    { case: 'source-operating', rejected: true, code: 'SOURCE_STILL_OPERATING' },
  ]);
  assert.equal(report.rollbacks.beforeOperation.ok, true);
  assert.equal(report.rollbacks.beforeOperation.destinationLocked, true);
  assert.equal(report.rollbacks.beforeOperation.destinationStopped, true);
  assert.equal(report.rollbacks.beforeOperation.sourceResumed, true);
  assert.equal(report.rollbacks.afterOperation.ok, true);
  assert.equal(report.rollbacks.afterOperation.destinationLocked, true);
  assert.equal(report.rollbacks.afterOperation.destinationStopped, true);
  assert.equal(report.rollbacks.afterOperation.credentialVerified, true);
  assert.equal(report.rollbacks.afterOperation.sourceResumed, true);
  assert.ok(report.rollbacks.afterOperation.reconciledBots >= 2);
  assert.ok(report.rollbacks.afterOperation.reconciledOrders >= 3);
  assert.equal(Object.values(report.security).some(Boolean), false);
  const serialized = JSON.stringify(report);
  for (const secret of ['RehearsalApiKeyOnly', 'RehearsalApiSecretOnly', '123456789:rrrr', '-100123456789']) {
    assert.equal(serialized.includes(secret), false, `report leaked ${secret}`);
  }
  const cli = await import('node:child_process');
  assert.equal(typeof cli.spawn, 'function');
});

test('source with pending work cannot be quiesced for transfer and rollback keeps both engines locked when source credentials fail', async () => {
  const source = new Store(':memory:');
  const destination = new Store(':memory:');
  try {
    migrateProfileIdentity(source);
    setEntryPause(source, false);
    source.set('activation-queue', [{ id: randomUUID(), presetId: randomUUID(), symbol: 'BTCUSDT', environment: 'demo', status: 'queued', createdAt: new Date(now).toISOString() }]);
    await assert.rejects(() => prepareSourceForTransfer(source, { stopEngine: () => {}, now }), error => error instanceof ProfileTransferError && error.code === 'SOURCE_PENDING_WORK');
    assert.equal(entriesPaused(source), true, 'locked entries remain locked after rejecting unsafe transfer preparation');

    source.set('activation-queue', []);
    const prepared = await prepareSourceForTransfer(source, { stopEngine: () => {}, now });
    assert.ok(prepared.quiescedAt);
    const exported = exportProfileTransfer(source, { cipher: fakeVaultCipher, unsealText: value => value, now });
    const payload = decryptProfileTransfer(exported.package, fakeVaultCipher);
    importProfileTransfer(destination, exported.package, { cipher: fakeVaultCipher, sealText: value => value, now });
    const operations = { stopped: false };
    await assert.rejects(() => rollbackAfterOperation({
      source, destination, payload: payload as ProfileTransferPayload,
      stopDestination: () => { operations.stopped = true; },
      verifySourceCredentials: () => false, now,
    }), error => error instanceof ProfileTransferError && error.code === 'SOURCE_CREDENTIALS_INVALID');
    assert.equal(operations.stopped, true);
    assert.equal(entriesPaused(destination), true);
    assert.equal(entriesPaused(source), true);
  } finally { source.close(); destination.close(); }
});

test('expired remote session blocks web access while already authorized protective work continues', async () => {
  const identity: GoogleIdentity = { issuer: 'https://accounts.google.com', sub: 'owner-transfer-sub', email: 'owner@example.test', emailVerified: true };
  const provider: OidcProvider = {
    authorizationUrl: ({ state }) => `https://accounts.google.test/authorize?state=${encodeURIComponent(state)}`,
    exchangeCode: async ({ callbackUrl, state }) => {
      const url = new URL(callbackUrl);
      if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) throw new Error('bad callback');
      return identity;
    },
  };
  let clock = now;
  let auth: AuthService | undefined;
  const api = await localApi({
    accessMode: 'local-google',
    createAuth: origin => {
      auth = new AuthService({
        mode: 'local-google', path: ':memory:', origin, redirectUri: `${origin}/auth/google/callback`,
        issuer: 'https://accounts.google.com', provider, now: () => clock, idleMs: 60_000, maxAgeMs: 10 * 60_000,
      });
      return auth;
    },
  });
  try {
    assert.ok(auth);
    const enrollment = auth.createEnrollment();
    const started = await api.call(`/auth/google/start?enrollment=${encodeURIComponent(enrollment.code)}`);
    assert.equal(started.status, 302);
    const state = new URL(started.location!).searchParams.get('state')!;
    const callback = await api.call(`/auth/google/callback?${new URLSearchParams({ code: 'owner-code', state })}`);
    assert.equal(callback.status, 303);
    const cookie = callback.cookie!;
    const session = await api.call('/session', 'GET', undefined, { Cookie: cookie });
    assert.equal(session.status, 200);
    const headers = { Cookie: cookie, 'X-CSRF-Token': session.body.csrf as string, 'X-Spot-Context': session.body.contextVersion as string };
    const authorized = await api.call('/environment', 'POST', { environment: 'demo' }, headers);
    assert.equal(authorized.status, 200, 'authorized operation works before expiry');

    // Create protective work while the session is valid; it must continue after the web session expires.
    const engine = new Engine(api.store, new Demo(api.store));
    const bot = await engine.create(demoConfig, randomUUID());
    await engine.reconcile();
    clock += 61_000;
    const expiredSession = await api.call('/session', 'GET', undefined, { Cookie: cookie });
    assert.equal(expiredSession.status, 401);
    assert.equal(expiredSession.body.code, 'AUTH_REQUIRED');
    const denied = await api.call('/environment', 'POST', { environment: 'demo' }, headers);
    assert.equal(denied.status, 401);
    const running = api.store.bot(bot.id);
    assert.equal(running.status, 'ENTRY_PENDING');
    const demo = engine.gateway as Demo;
    await demo.inject(bot.entryClientId, 'filled');
    await engine.reconcile();
    const protectedBot = api.store.bot(bot.id);
    assert.equal(protectedBot.status, 'MONITORING_ONLY');
    assert.equal(protectedBot.exitOrder?.side, 'SELL');
    await demo.inject(protectedBot.exitClientId, 'sell');
    await engine.reconcile();
    assert.equal(api.store.bot(bot.id).status, 'COMPLETED', 'session expiry does not cancel protection or reconciliation');
  } finally {
    await api.close();
    auth?.close();
  }
});
