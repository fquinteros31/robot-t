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
import { Runtime } from '../server/runtime';
import { createProfileContext } from '../server/profile-context';
import { migrateProfileIdentity } from '../server/profile-identity';
import { markVpsLivePolicyPending } from '../server/vps';
import {
  assertEntriesAllowed,
  effectiveAdmission,
  entriesPaused,
  isAdmissionBlockedError,
  isEntryPauseError,
  resumeEntries,
  setEntryPause,
  setInstallationAccredited,
  setInstallationBlocked,
  setPolicyConfirmationPending,
} from '../server/entry-pause';
import { ProductionStartupGate, type ProductionReadinessReport } from '../server/production-config';
import type { Gateway } from '../server/binance';
import type { Credentials } from '../server/security';
import type { Bot, BotConfig, RobotPreset } from '../shared/types';
import { localApi } from './helpers/local-api';

const FIXED_NOW = Date.parse('2026-12-27T12:00:00Z');
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const waitFor = async (check: () => boolean, turns = 80) => {
  for (let index = 0; index < turns && !check(); index++) await turn();
};

const baseConfig: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 100, reservePercent: 0,
  entryTrailingPercent: .5, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};

function preset(overrides: Partial<RobotPreset> = {}): RobotPreset {
  const now = new Date(FIXED_NOW).toISOString();
  return {
    id: randomUUID(), environment: 'demo', sortOrder: 1, createdAt: now, updatedAt: now,
    config: { ...baseConfig }, ...overrides,
  };
}

function completed(id: string): Bot {
  return { id, status: 'ENTRY_PENDING' } as Bot;
}

const okReport: ProductionReadinessReport = {
  ok: true, checks: [], failures: 0, checkedAt: new Date(FIXED_NOW).toISOString(), lockedUntilReady: true,
};
const failedReport: ProductionReadinessReport = {
  ok: false, checks: [{ name: 'tls', ok: false, message: 'TLS inválido' }], failures: 1,
  checkedAt: new Date(FIXED_NOW).toISOString(), lockedUntilReady: true,
};

type EvidenceKind = 'accredited' | 'absent' | 'expired' | 'failed';

function applyEvidence(store: Store, kind: EvidenceKind): void {
  if (kind === 'accredited') {
    setInstallationAccredited(store, {
      checkedAt: new Date(FIXED_NOW - 60_000).toISOString(),
      expiresAt: new Date(FIXED_NOW + 7 * 24 * 60 * 60_000).toISOString(),
      source: 'installation-verifier', now: FIXED_NOW,
    });
  } else if (kind === 'absent') {
    setInstallationBlocked(store, { reason: 'Falta la evidencia de la instalación.', source: 'startup-lock', now: FIXED_NOW });
  } else if (kind === 'expired') {
    setInstallationAccredited(store, {
      checkedAt: new Date(FIXED_NOW - 30 * 24 * 60 * 60_000).toISOString(),
      expiresAt: new Date(FIXED_NOW - 60_000).toISOString(),
      source: 'installation-verifier', now: FIXED_NOW - 30 * 24 * 60 * 60_000,
    });
  } else {
    setInstallationBlocked(store, { reason: 'La instalación no está acreditada: TLS inválido', source: 'startup-lock', now: FIXED_NOW });
  }
}

test('admission matrix: evidence x manual pause x new/existing profile', () => {
  const kinds: EvidenceKind[] = ['accredited', 'absent', 'expired', 'failed'];
  for (const kind of kinds) {
    for (const manual of [false, true]) {
      for (const profileKind of ['new', 'existing'] as const) {
        const store = new Store(':memory:');
        try {
          applyEvidence(store, kind);
          if (manual) setEntryPause(store, true, { reason: 'Pausa del propietario', by: 'owner', now: FIXED_NOW });
          if (profileKind === 'new') {
            // Alta de perfil: la política aprobada aún no se confirmó en este perfil.
            setPolicyConfirmationPending(store, { reason: 'Confirma la política vigente.', now: FIXED_NOW });
          }
          const expectAdmitted = kind === 'accredited' && !manual && profileKind === 'existing';
          const admission = effectiveAdmission(store, FIXED_NOW);
          assert.equal(admission.admitted, expectAdmitted, `${kind}/manual=${manual}/${profileKind}`);
          assert.equal(admission.manualPaused, manual);
          assert.equal(admission.policyPending, profileKind === 'new');
          assert.equal(admission.installationBlocked, kind !== 'accredited');
          if (expectAdmitted) assert.doesNotThrow(() => assertEntriesAllowed(store, FIXED_NOW));
          else {
            assert.throws(() => assertEntriesAllowed(store, FIXED_NOW), (error: unknown) => {
              if (kind !== 'accredited') return isAdmissionBlockedError(error) && error.code === 'INSTALLATION_BLOCKED';
              if (profileKind === 'new') return isAdmissionBlockedError(error) && error.code === 'POLICY_CONFIRMATION_PENDING';
              return isEntryPauseError(error) && error.code === 'ENTRY_PAUSED';
            });
          }

          // Reanudar levanta pausa manual y política, nunca la instalación.
          const afterResume = resumeEntries(store, { by: 'owner', now: FIXED_NOW });
          assert.equal(afterResume.manualPaused, false);
          assert.equal(afterResume.policyPending, false);
          assert.equal(afterResume.installationBlocked, kind !== 'accredited');
          assert.equal(afterResume.admitted, kind === 'accredited', `resume ${kind}/manual=${manual}/${profileKind}`);
        } finally { store.close(); }
      }
    }
  }
});

test('startup gate failure keeps installation blocked after direct resume; success never lifts manual pause', async () => {
  const store = new Store(':memory:');
  try {
    let resumed = 0;
    const failedGate = new ProductionStartupGate({
      store, runtime: { resumeAdmissions: () => { resumed++; } }, activationQueue: { resume: () => { resumed++; } },
      evaluate: () => failedReport, now: () => FIXED_NOW,
    });
    assert.equal(entriesPaused(store, FIXED_NOW), true, 'bloqueado antes de comprobar');
    await failedGate.start();
    assert.equal(failedGate.isLocked, true);
    const afterResume = resumeEntries(store, { by: 'owner', now: FIXED_NOW });
    assert.equal(afterResume.installationBlocked, true);
    assert.equal(afterResume.admitted, false);
    assert.equal(resumed, 0);

    const manualStore = new Store(':memory:');
    try {
      setEntryPause(manualStore, true, { reason: 'Pausa del propietario', by: 'owner', now: FIXED_NOW });
      const okGate = new ProductionStartupGate({
        store: manualStore, runtime: { resumeAdmissions: () => { resumed++; } }, activationQueue: { resume: () => { resumed++; } },
        evaluate: () => ({ ...okReport, evidenceExpiresAt: new Date(FIXED_NOW + 7 * 24 * 60 * 60_000).toISOString() }), now: () => FIXED_NOW,
      });
      await okGate.start();
      assert.equal(entriesPaused(manualStore, FIXED_NOW), true, 'el chequeo correcto no levanta la pausa manual');
      assert.equal(resumed, 0);
      assert.equal(resumeEntries(manualStore, { by: 'owner', now: FIXED_NOW }).admitted, true);
    } finally { manualStore.close(); }
  } finally { store.close(); }
});

test('queued work waits while installation is blocked and dispatches once after accreditation plus resume', async () => {
  const store = new Store(':memory:');
  let runs = 0;
  const queue = new ActivationQueue(store, async (_preset, id) => { runs++; return completed(id); });
  try {
    applyEvidence(store, 'accredited');
    queue.enqueue([preset()]);
    setInstallationBlocked(store, { reason: 'Evidencia vencida en caliente', source: 'startup-lock', now: FIXED_NOW });
    queue.start();
    queue.resume();
    await turn(); await turn(); await turn();
    assert.equal(runs, 0, 'la cola no despacha con la instalación bloqueada');
    assert.equal(queue.list()[0].status, 'queued');
    assert.throws(() => queue.enqueue([preset()]), (error: unknown) => isAdmissionBlockedError(error) && error.code === 'INSTALLATION_BLOCKED');

    setInstallationAccredited(store, { checkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: 'installation-verifier' });
    resumeEntries(store, { by: 'owner', now: FIXED_NOW });
    queue.resume();
    await waitFor(() => runs === 1);
    assert.equal(runs, 1);
    assert.equal(queue.list()[0].status, 'completed');
  } finally { queue.stop(); store.close(); }
});

test('live position protection and reconciliation continue while installation is blocked; repetition waits', async () => {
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

    setInstallationBlocked(store, { reason: 'Sin acreditación vigente', source: 'startup-lock', now: FIXED_NOW });
    await engine.reconcile();
    assert.equal((await gateway.orderById(loopPreset.config.symbol, stopOrderId))?.status, 'NEW', 'el stop no se cancela por el bloqueo');
    assert.equal(store.bot(bot.id).status, 'MONITORING_ONLY');

    await gateway.inject(stopClientId, 'sell');
    await engine.reconcile();
    assert.equal(store.bot(bot.id).status, 'COMPLETED', 'la salida protegida se concilia pese al bloqueo');
    await turn(); await turn();
    assert.equal(store.bots().length, 1, 'la repetición no envía una entrada nueva bloqueada');

    setInstallationAccredited(store, { checkedAt: new Date(Date.now()).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: 'installation-verifier' });
    await engine.runLoopRestarts();
    assert.equal(store.bots().length, 2, 'tras acreditar, la repetición continúa');
  } finally { store.close(); }
});

test('scheduled entry due while installation is blocked sends nothing until accredited', async () => {
  const store = new Store(':memory:');
  const gateway = new Demo(store);
  let now = Date.now();
  const engine = new Engine(store, gateway, () => now);
  try {
    store.set('demo-price-BTCUSDT', '64250');
    const due = Date.parse('2026-10-21T13:30:00Z');
    now = due - 60_000;
    const { chileToUtc } = await import('../shared/schedule');
    const scheduled = await engine.create({ ...baseConfig, scheduledLocal: '2026-10-21T10:30:00' }, randomUUID());
    assert.equal(scheduled.status, 'SCHEDULED');
    assert.equal(Date.parse(chileToUtc('2026-10-21T10:30:00')), due);
    setInstallationBlocked(store, { reason: 'Bloqueo de instalación', source: 'startup-lock' });
    now = due;
    await engine.runScheduled();
    assert.equal(store.bot(scheduled.id).status, 'SCHEDULED');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 0);
    setInstallationAccredited(store, { checkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), source: 'installation-verifier' });
    await engine.runScheduled();
    assert.equal(store.bot(scheduled.id).status, 'ENTRY_PENDING');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n), 1);
  } finally { store.close(); }
});

const fakeVault = {
  encrypt: (value: Credentials) => Buffer.from(JSON.stringify(value)).toString('base64'),
  decrypt: (value: string) => JSON.parse(Buffer.from(value, 'base64').toString()) as Credentials,
  encryptText: (value: string) => Buffer.from(value, 'base64').toString(),
  decryptText: (value: string) => Buffer.from(value, 'base64').toString(),
};
function demoFactory(store: Store) {
  return (credentials: Credentials): Gateway => {
    const demo = new Demo(store);
    return {
      environment: credentials.environment, streamStatus: 'fixture',
      account: demo.account.bind(demo), symbols: demo.symbols.bind(demo), ticker: demo.ticker.bind(demo),
      apiRestrictions: async () => ({ enableReading: true, enableSpotAndMarginTrading: true }),
      order: demo.order.bind(demo), fills: demo.fills.bind(demo), cancel: demo.cancel.bind(demo), place: demo.place.bind(demo),
      start: () => {}, stop: () => {},
    } as Gateway;
  };
}

test('new profile context starts blocked by pending policy and failed installation; neither a GET nor creation relaxes it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'installation-gate-profile-'));
  const contexts: Awaited<ReturnType<typeof createProfileContext>>[] = [];
  try {
    const create = (evaluate: () => ProductionReadinessReport, name: string) => createProfileContext({
      profileId: randomUUID(), allowedOrigins: ['http://127.0.0.1'],
      openStore: () => { const s = new Store(':memory:'); migrateProfileIdentity(s, { profileName: name }); return s; },
      configureStore: s => { markVpsLivePolicyPending(s, 'live-v1'); },
      createRuntime: s => new Runtime(s, fakeVault, demoFactory(s)),
      credentialGateway: demoFactory(new Store(':memory:')),
      backupDirectory: directory, optimizationDirectory: join(directory, 'optimization'),
      request: async () => { throw new Error('external disabled'); },
      backgroundTasks: false,
      startupGate: { evaluate },
    });

    const failed = await create(() => failedReport, 'Nuevo');
    contexts.push(failed);
    assert.equal(entriesPaused(failed.store), true);
    assert.equal(entriesPaused(failed.store), true, 'leer el contexto no relaja el bloqueo');
    assert.equal(resumeEntries(failed.store, { by: 'owner' }).admitted, false, 'reanudar no acredita la instalación fallida');
    assert.equal(entriesPaused(failed.store), true);

    const okButPolicy = await create(() => ({ ...okReport, checkedAt: new Date().toISOString(), evidenceExpiresAt: new Date(Date.now() + 86_400_000).toISOString() }), 'NuevoOk');
    contexts.push(okButPolicy);
    assert.equal(entriesPaused(okButPolicy.store), true, 'la política pendiente del perfil nuevo sigue bloqueando tras acreditar');
    assert.equal(resumeEntries(okButPolicy.store, { by: 'owner' }).admitted, true);
    assert.equal(entriesPaused(okButPolicy.store), false);
  } finally {
    for (const context of contexts) { await context.stop().catch(() => {}); context.close(); }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('API: GET settings does not relax an installation block and direct resume cannot clear it', async () => {
  const api = await localApi({
    startupGate: { evaluate: () => ({ ...failedReport, checkedAt: new Date().toISOString() }) },
    prepareStore: store => {
      store.set('demo-price-BTCUSDT', '64250');
      setEntryPause(store, true, { reason: 'Pausa previa', by: 'owner' });
    },
  });
  try {
    const session = await api.call('/session');
    const auth = { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    const before = await api.call('/emergency', 'GET', undefined, auth);
    assert.equal(before.status, 200);
    assert.equal(before.body.installationBlocked, true);
    assert.equal(before.body.admitted, false);
    assert.equal(before.body.manualPaused, true);
    assert.ok(!('by' in before.body), 'el actor interno no se expone');

    const settings = await api.call('/settings', 'GET', undefined, auth);
    assert.equal(settings.status, 200);
    const afterSettings = await api.call('/emergency', 'GET', undefined, auth);
    assert.equal(afterSettings.body.installationBlocked, true, 'el GET de configuración no relaja el bloqueo');

    const resumed = await api.call('/emergency/resume', 'POST', {}, auth);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.manualPaused, false);
    assert.equal(resumed.body.installationBlocked, true, 'resume no elimina el bloqueo de instalación');
    assert.equal(resumed.body.admitted, false);
    assert.equal(resumed.body.queueResumed, false);

    const system = await api.call('/system', 'GET', undefined, auth);
    assert.equal(system.body.installation.status, 'blocked');
    assert.equal(system.body.installation.admitted, false);
    assert.ok(system.body.installation.reason, 'solo motivo seguro');
    assert.ok(!JSON.stringify(system.body.installation).includes('/etc/'), 'sin rutas privadas');

    const created = await api.call('/bots', 'POST', { requestId: randomUUID(), config: baseConfig, environment: 'demo' }, auth);
    assert.equal(created.status, 423);
    assert.equal(created.body.code, 'INSTALLATION_BLOCKED');
    assert.equal(api.store.bots().length, 0);

    const second = await api.call('/emergency/resume', 'POST', {}, auth);
    assert.equal(second.body.installationBlocked, true, 'un segundo resume tampoco acredita');
  } finally { await api.close(); }
});

test('API: accredited installation still respects manual pause until explicit resume', async () => {
  const api = await localApi({
    startupGate: { evaluate: () => ({ ...okReport, checkedAt: new Date().toISOString(), evidenceExpiresAt: new Date(Date.now() + 86_400_000).toISOString(), evidenceSource: 'installation-verifier' }) },
    prepareStore: store => {
      store.set('demo-price-BTCUSDT', '64250');
      setEntryPause(store, true, { reason: 'Pausa del propietario', by: 'owner' });
    },
  });
  try {
    const session = await api.call('/session');
    const auth = { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    const blocked = await api.call('/bots', 'POST', { requestId: randomUUID(), config: baseConfig, environment: 'demo' }, auth);
    assert.equal(blocked.status, 423);
    assert.equal(blocked.body.code, 'ENTRY_PAUSED');
    assert.equal(api.store.bots().length, 0);

    const resumed = await api.call('/emergency/resume', 'POST', {}, auth);
    assert.equal(resumed.body.paused, false);
    assert.equal(resumed.body.admitted, true);

    const created = await api.call('/bots', 'POST', { requestId: randomUUID(), config: baseConfig, environment: 'demo' }, auth);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(api.store.bots().length, 1);
  } finally { await api.close(); }
});
