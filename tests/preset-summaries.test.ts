import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, type PresetSummaryRequest } from '../server/store';
import { presetStateViews } from '../server/preset-state';
import { migrateProfileIdentity } from '../server/profile-identity';
import type { Bot, Environment, RobotPreset } from '../shared/types';

// M34 characterization: these cases pin the CURRENT behaviour of
// latestPresetRun / presetRunHistory / presetStateViews before the batch
// optimization. The batch operation must reproduce them object by object,
// including the existing divergence: latestRun + recentResults filter by
// environment, while lastRun + lastExecutionAt do not.

const config = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 50, reservePercent: 0,
  entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
  exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
} as RobotPreset['config'];

function preset(id: string, environment: Environment = 'demo'): RobotPreset {
  return {
    id, sortOrder: 1, environment, config,
    createdAt: '2026-10-09T10:00:00.000Z', updatedAt: '2026-10-09T10:00:00.000Z',
  };
}

function bot(id: string, extra: Record<string, unknown> = {}): Bot {
  return {
    id, presetId: 'p', environment: 'demo', config,
    status: 'COMPLETED', entryClientId: `buy-${id}`, exitClientId: `sell-${id}`,
    entrySubmitted: true, exitSubmitted: true, tradingDisabled: false,
    capitalReserved: '50', createdAt: '2026-10-09T11:00:00.000Z',
    updatedAt: '2026-10-09T11:00:00.000Z', ...extra,
  } as Bot;
}

test('M34 characterization: environment divergence between latest/results and lastRun/lastExecutionAt', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p', 'demo'));
    // In-environment completed run.
    store.save(bot('demo-run', {
      createdAt: '2026-10-09T11:00:00.000Z', startedAt: '2026-10-09T11:05:00.000Z',
      finishedAt: '2026-10-09T12:00:00.000Z', realizedPercent: '2', realizedPnl: '4',
    }));
    // Other-environment run is newer by every clock. It must win lastRun and
    // lastExecutionAt (no environment filter there) but must NOT become
    // latestRun nor enter recentResults (environment filter there).
    store.save(bot('real-run', {
      environment: 'real', createdAt: '2026-10-09T13:00:00.000Z',
      startedAt: '2026-10-09T13:05:00.000Z', finishedAt: '2026-10-09T14:00:00.000Z',
      realizedPercent: '9', realizedPnl: '90',
    }));
    const view = presetStateViews(store)[0];
    assert.equal(view.latestRun?.id, 'demo-run');
    assert.equal(view.lastRun?.id, 'real-run');
    assert.equal(view.lastExecutionAt, '2026-10-09T13:05:00.000Z');
    assert.deepEqual(view.recentResults?.map(result => result.id), ['demo-run']);
  } finally { store.close(); }
});

test('M34 characterization: rowid breaks created ties for latest and last (earliest rowid wins)', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p'));
    store.save(bot('first-inserted', { createdAt: '2026-10-09T11:00:00.000Z' }));
    store.save(bot('second-inserted', { createdAt: '2026-10-09T11:00:00.000Z' }));
    const view = presetStateViews(store)[0];
    assert.equal(view.latestRun?.id, 'first-inserted');
    assert.equal(view.lastRun?.id, 'first-inserted');
    // A higher loopIteration breaks the same createdAt tie before rowid.
    store.save(bot('iterated', { createdAt: '2026-10-09T11:00:00.000Z', loopIteration: 3 }));
    const after = presetStateViews(store)[0];
    assert.equal(after.latestRun?.id, 'iterated');
    assert.equal(after.lastRun?.id, 'iterated');
  } finally { store.close(); }
});

test('M34 characterization: lastExecutionAt derives starts and breaks ties by earliest rowid', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p'));
    // No startedAt and not submitted: never a start.
    store.save(bot('omitted', { status: 'SCHEDULE_MISSED', entrySubmitted: false, createdAt: '2026-10-09T09:00:00.000Z' }));
    // Empty startedAt falls back to createdAt when submitted.
    store.save(bot('fallback-start', { startedAt: '', createdAt: '2026-10-09T12:00:00.000Z', finishedAt: '2026-10-09T12:30:00.000Z' }));
    assert.equal(presetStateViews(store)[0].lastExecutionAt, '2026-10-09T12:00:00.000Z');
    // Same derived start time: earliest rowid wins, and '' is not returned.
    store.save(bot('explicit-same-start', { startedAt: '2026-10-09T12:00:00.000Z', createdAt: '2026-10-09T08:00:00.000Z' }));
    const view = presetStateViews(store)[0];
    assert.equal(view.lastExecutionAt, '2026-10-09T12:00:00.000Z');
    // The stored value is the raw started expression of the winning row
    // (fallback-start wins by rowid, its raw value is createdAt).
    store.save(bot('later-start', { startedAt: '2026-10-09T12:00:00.500Z', createdAt: '2026-10-09T07:00:00.000Z' }));
    assert.equal(presetStateViews(store)[0].lastExecutionAt, '2026-10-09T12:00:00.500Z');
  } finally { store.close(); }
});

test('M34 characterization: recentResults skips invalid percents, keeps 3 valid, falls back to updatedAt', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p'));
    for (let i = 0; i < 4; i++) {
      store.save(bot(`valid-${i}`, {
        createdAt: `2026-10-09T11:0${i}:00.000Z`, updatedAt: `2026-10-09T12:0${i}:00.000Z`,
        finishedAt: `2026-10-09T12:0${i}:00.000Z`, realizedPercent: String(i + 1), realizedPnl: String(i + 1),
      }));
    }
    // Newest by closure but invalid percent: skipped, does not consume a slot.
    store.save(bot('invalid-newest', {
      createdAt: '2026-10-09T11:09:00.000Z', finishedAt: '2026-10-09T12:09:00.000Z',
      realizedPercent: 'not-a-number', realizedPnl: '99',
    }));
    // Valid but without finishedAt: closure falls back to updatedAt; null pnl/fees become undefined.
    // Direct insert: store.save would overwrite updatedAt with the current time.
    const noFinished = bot('valid-no-finished', {
      createdAt: '2026-10-09T11:08:00.000Z', updatedAt: '2026-10-09T12:08:00.000Z',
      realizedPercent: 7, feesComplete: undefined,
    });
    delete (noFinished as { realizedPnl?: string }).realizedPnl;
    store.db.prepare('INSERT INTO bots VALUES(?,?)').run(noFinished.id, JSON.stringify(noFinished));
    const results = presetStateViews(store)[0].recentResults!;
    assert.deepEqual(results.map(result => result.id), ['valid-no-finished', 'valid-3', 'valid-2']);
    assert.equal(results[0].realizedPercent, '7');
    assert.equal(results[0].realizedPnl, undefined);
    assert.equal(results[0].feesComplete, undefined);
    assert.equal(results[0].finishedAt, '2026-10-09T12:08:00.000Z');
  } finally { store.close(); }
});

test('M34 characterization: recentResults order is closure, then created, then iteration, then rowid', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p'));
    const closed = '2026-10-09T12:00:00.000Z';
    store.save(bot('tie-first', { createdAt: '2026-10-09T11:00:00.000Z', finishedAt: closed, realizedPercent: '1' }));
    store.save(bot('tie-second', { createdAt: '2026-10-09T11:00:00.000Z', finishedAt: closed, realizedPercent: '2' }));
    store.save(bot('tie-newer-created', { createdAt: '2026-10-09T11:30:00.000Z', finishedAt: closed, realizedPercent: '3' }));
    const results = presetStateViews(store)[0].recentResults!;
    assert.deepEqual(results.map(result => result.id), ['tie-newer-created', 'tie-first', 'tie-second']);
  } finally { store.close(); }
});

test('M34 characterization: legacy visibility admits unattributed and own, excludes foreign attribution', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p'));
    store.save(bot('unattributed', { createdAt: '2026-10-09T11:00:00.000Z', finishedAt: '2026-10-09T12:00:00.000Z', realizedPercent: '1' }));
    store.save(bot('own', { createdAt: '2026-10-09T11:10:00.000Z', finishedAt: '2026-10-09T12:10:00.000Z', realizedPercent: '2' }));
    store.save(bot('foreign', { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: '3' }));
    store.attributeBot('own', 'profile-a');
    store.attributeBot('foreign', 'profile-b');
    const forA = presetStateViews(store, [], undefined, () => 'profile-a')[0];
    assert.equal(forA.latestRun?.id, 'own');
    assert.equal(forA.lastRun?.id, 'own');
    assert.deepEqual(forA.recentResults?.map(result => result.id), ['own', 'unattributed']);
    // No resolver (undefined profile) admits every attribution.
    const all = presetStateViews(store)[0];
    assert.equal(all.latestRun?.id, 'foreign');
    assert.deepEqual(all.recentResults?.map(result => result.id), ['foreign', 'own', 'unattributed']);
  } finally { store.close(); }
});

test('M34 characterization: profile-identity mode requires exact scope and hides legacy rows', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p'));
    store.save(bot('own', { createdAt: '2026-10-09T11:00:00.000Z', finishedAt: '2026-10-09T12:00:00.000Z', realizedPercent: '1' }));
    store.save(bot('foreign', { createdAt: '2026-10-09T11:10:00.000Z', finishedAt: '2026-10-09T12:10:00.000Z', realizedPercent: '2' }));
    store.save(bot('legacy', { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: '3' }));
    store.attributeBot('own', 'scope-a');
    store.attributeBot('foreign', 'scope-b');
    const migrated = migrateProfileIdentity(store, { legacyScopes: { demo: 'scope-a' } });
    assert.equal(migrated.accounts.find(account => account.environment === 'demo')?.ledgerScope, 'scope-a');
    // The second profile's scope must also be a known ledger scope.
    store.db.prepare('INSERT OR IGNORE INTO trading_accounts(account_id,profile_id,environment,ledger_scope,credential_version) VALUES(?,?,?,?,?)')
      .run('account-b', migrated.profile.profileId, 'testnet', 'scope-b', 0);

    const forA = presetStateViews(store, [], undefined, () => 'scope-a')[0];
    assert.equal(forA.latestRun?.id, 'own');
    assert.equal(forA.lastRun?.id, 'own');
    assert.deepEqual(forA.recentResults?.map(result => result.id), ['own']);

    const unknown = presetStateViews(store, [], undefined, () => 'unknown-scope')[0];
    assert.equal(unknown.latestRun, undefined);
    assert.equal(unknown.lastRun, undefined);
    assert.equal(unknown.lastExecutionAt, undefined);
    assert.deepEqual(unknown.recentResults, []);
  } finally { store.close(); }
});

// ---- M34 parity: batch summaries vs the legacy single-preset methods ----

function legacySummary(store: Store, request: PresetSummaryRequest) {
  return {
    latestRun: store.latestPresetRun(request.presetId, request.environment, request.profileId),
    ...store.presetRunHistory(request.presetId, request.environment, request.profileId),
  };
}

function assertBatchParity(store: Store, requests: PresetSummaryRequest[]) {
  const batch = store.presetRunSummaries(requests);
  assert.equal(batch.length, requests.length);
  requests.forEach((request, index) => {
    assert.deepEqual(batch[index], legacySummary(store, request), `summary ${index} (${request.presetId}/${request.environment}/${request.profileId ?? 'none'})`);
  });
  return batch;
}

test('M34 parity: batch matches legacy methods object by object (ties, invalid, precise, cross-env)', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p', 'demo'));
    store.savePreset(preset('q', 'real'));
    for (let i = 0; i < 4; i++) {
      store.save(bot(`p-valid-${i}`, {
        createdAt: `2026-10-09T11:0${i}:00.000Z`, finishedAt: `2026-10-09T12:0${i}:00.000Z`,
        startedAt: `2026-10-09T11:0${i}:30.000Z`, realizedPercent: String(i - 1), realizedPnl: String(i - 1),
      }));
    }
    store.save(bot('p-invalid', {
      createdAt: '2026-10-09T11:09:00.000Z', finishedAt: '2026-10-09T12:09:00.000Z',
      startedAt: '2026-10-09T11:09:30.000Z', realizedPercent: 'bad', realizedPnl: '9',
    }));
    store.save(bot('p-precise', {
      createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z',
      realizedPercent: 0.12345678901234568, realizedPnl: 1.5,
    }));
    store.save(bot('p-tie-a', { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: '5' }));
    store.save(bot('p-tie-b', { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: '6' }));
    store.save(bot('p-other-env', {
      environment: 'real', presetId: 'p', createdAt: '2026-10-09T13:00:00.000Z',
      startedAt: '2026-10-09T13:05:00.000Z', finishedAt: '2026-10-09T14:00:00.000Z', realizedPercent: '9',
    }));
    store.save(bot('p-foreign', {
      createdAt: '2026-10-09T15:00:00.000Z', finishedAt: '2026-10-09T16:00:00.000Z',
      startedAt: '2026-10-09T15:05:00.000Z', realizedPercent: '99',
    }));
    store.save({ ...bot('q-run'), id: 'q-run', presetId: 'q', environment: 'real', realizedPercent: '3', finishedAt: '2026-10-09T12:00:00.000Z' });
    store.attributeBot('p-foreign', 'profile-b');
    store.attributeBot('p-valid-0', 'profile-a');

    const requests: PresetSummaryRequest[] = [
      { presetId: 'p', environment: 'demo', profileId: 'profile-a' },
      { presetId: 'p', environment: 'demo', profileId: 'profile-b' },
      { presetId: 'p', environment: 'demo' },
      { presetId: 'p', environment: 'real', profileId: 'profile-a' },
      { presetId: 'p', environment: 'demo', profileId: 'profile-a' },
      { presetId: 'q', environment: 'real', profileId: 'profile-a' },
      { presetId: 'missing', environment: 'demo', profileId: 'profile-a' },
    ];
    assertBatchParity(store, requests);
    assert.deepEqual(store.presetRunSummaries([]), []);
  } finally { store.close(); }
});

test('M34 parity: batch matches legacy methods in profile-identity mode', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p', 'demo'));
    store.save(bot('own', { createdAt: '2026-10-09T11:00:00.000Z', finishedAt: '2026-10-09T12:00:00.000Z', realizedPercent: '1' }));
    store.save(bot('own-cross-env', {
      environment: 'real', createdAt: '2026-10-09T13:00:00.000Z', startedAt: '2026-10-09T13:05:00.000Z',
      finishedAt: '2026-10-09T14:00:00.000Z', realizedPercent: '9',
    }));
    store.save(bot('foreign', { createdAt: '2026-10-09T11:10:00.000Z', finishedAt: '2026-10-09T12:10:00.000Z', realizedPercent: '2' }));
    store.save(bot('legacy', { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: '3' }));
    store.attributeBot('own', 'scope-a');
    store.attributeBot('own-cross-env', 'scope-a');
    store.attributeBot('foreign', 'scope-b');
    const migrated = migrateProfileIdentity(store, { legacyScopes: { demo: 'scope-a' } });
    store.db.prepare('INSERT OR IGNORE INTO trading_accounts(account_id,profile_id,environment,ledger_scope,credential_version) VALUES(?,?,?,?,?)')
      .run('account-b', migrated.profile.profileId, 'testnet', 'scope-b', 0);

    assertBatchParity(store, [
      { presetId: 'p', environment: 'demo', profileId: 'scope-a' },
      { presetId: 'p', environment: 'demo', profileId: 'scope-b' },
      { presetId: 'p', environment: 'demo', profileId: 'unknown-scope' },
      { presetId: 'p', environment: 'demo' },
      { presetId: 'p', environment: 'real', profileId: 'scope-a' },
    ]);
  } finally { store.close(); }
});

// ---- M34 counting: prepares/executions collapse vs the legacy per-preset path ----

function countQueries<T>(store: Store, run: () => T) {
  const counts = { prepare: 0, exec: 0, rows: 0 };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = store.db;
  const original = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    counts.prepare++;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const statement: any = original(sql);
    for (const name of ['get', 'all'] as const) {
      const originalMethod = statement[name].bind(statement);
      statement[name] = (...args: unknown[]) => {
        counts.exec++;
        const result = originalMethod(...args);
        counts.rows += name === 'all' ? (result as unknown[]).length : result === undefined ? 0 : 1;
        return result;
      };
    }
    const originalIterate = statement.iterate.bind(statement);
    statement.iterate = (...args: unknown[]) => {
      counts.exec++;
      const generated = originalIterate(...args);
      return {
        [Symbol.iterator]() {
          const iterator = generated[Symbol.iterator]();
          return {
            next() { const next = iterator.next(); if (!next.done) counts.rows++; return next; },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            return(value?: any) { return iterator.return ? iterator.return(value) : { done: true, value: undefined }; },
          };
        },
      };
    };
    return statement;
  };
  try {
    return { counts, result: run() };
  } finally {
    db.prepare = original;
  }
}

test('M34 counting: batch prepares and executes a small fraction of the legacy queries', () => {
  const store = new Store(':memory:');
  try {
    const envs: Environment[] = ['demo', 'testnet', 'real'];
    const presets: RobotPreset[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bots: any[] = [];
    for (let i = 0; i < 250; i++) {
      const environment = envs[i % 3];
      presets.push(preset(`p${i}`, environment));
      const base = (id: string, extra: Record<string, unknown> = {}) => ({
        id, presetId: `p${i}`, environment, config, status: 'COMPLETED',
        entryClientId: `b-${id}`, exitClientId: `s-${id}`, entrySubmitted: true, exitSubmitted: true,
        tradingDisabled: false, capitalReserved: '50',
        createdAt: '2026-10-09T11:00:00.000Z', updatedAt: '2026-10-09T11:00:00.000Z', ...extra,
      });
      for (let k = 0; k < 3; k++) {
        bots.push(base(`b${i}-valid${k}`, { finishedAt: `2026-10-09T12:0${k}:00.000Z`, realizedPercent: String(k) }));
      }
      bots.push(base(`b${i}-invalid`, { finishedAt: '2026-10-09T12:09:00.000Z', realizedPercent: 'bad' }));
    }
    store.savePresets(presets);
    store.transaction(() => {
      const insert = store.db.prepare('INSERT INTO bots VALUES(?,?)');
      for (const row of bots) insert.run(row.id, JSON.stringify(row));
    });

    const requests = presets.map((item): PresetSummaryRequest => ({ presetId: item.id, environment: item.environment }));
    const legacy = countQueries(store, () => requests.map(request => legacySummary(store, request)));
    const batch = countQueries(store, () => store.presetRunSummaries(requests));
    assert.deepEqual(batch.result, legacy.result);
    assert.ok(batch.counts.prepare <= 40, `batch prepares ${batch.counts.prepare} vs legacy ${legacy.counts.prepare}`);
    assert.ok(batch.counts.exec < legacy.counts.exec / 4, `batch execs ${batch.counts.exec} vs legacy ${legacy.counts.exec}`);
    assert.ok(batch.counts.prepare < legacy.counts.prepare / 4, `batch prepares ${batch.counts.prepare} vs legacy ${legacy.counts.prepare}`);
  } finally { store.close(); }
});

// ---- M34 case: 500 configurations, repeated ids across two profile bases ----

test('M34 case: 500 presets with repeated ids across two profile bases match legacy per preset', () => {
  const envs: Environment[] = ['demo', 'testnet', 'real'];
  const seed = (ownProfile: string, foreignProfile: string, offset: number) => {
    const store = new Store(':memory:');
    const presets: RobotPreset[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bots: any[] = [];
    const attributions: Array<[string, string]> = [];
    for (let i = 0; i < 500; i++) {
      const environment = envs[i % 3];
      presets.push(preset(`p${i}`, environment));
      const base = (id: string, extra: Record<string, unknown> = {}) => ({
        id, presetId: `p${i}`, environment, config, status: 'COMPLETED',
        entryClientId: `b-${id}`, exitClientId: `s-${id}`, entrySubmitted: true, exitSubmitted: true,
        tradingDisabled: false, capitalReserved: '50',
        createdAt: '2026-10-09T11:00:00.000Z', updatedAt: '2026-10-09T11:00:00.000Z', ...extra,
      });
      const own = (row: (typeof bots)[number]) => { bots.push(row); attributions.push([row.id, ownProfile]); };
      for (let k = 0; k < 4; k++) {
        own(base(`b${i}-valid${k}`, {
          createdAt: `2026-10-09T11:0${k}:00.000Z`, finishedAt: `2026-10-09T12:0${k}:00.000Z`,
          startedAt: `2026-10-09T11:0${k}:30.000Z`, realizedPercent: String(k - 1 + offset), realizedPnl: String(k),
        }));
      }
      own(base(`b${i}-invalid`, {
        createdAt: '2026-10-09T11:09:00.000Z', finishedAt: '2026-10-09T12:09:00.000Z',
        startedAt: '2026-10-09T11:09:30.000Z', realizedPercent: 'bad', realizedPnl: '9',
      }));
      own(base(`b${i}-tie-a`, { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: String(5 + offset) }));
      own(base(`b${i}-tie-b`, { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', realizedPercent: String(6 + offset) }));
      if (i % 10 === 0) {
        own(base(`b${i}-iterated`, { createdAt: '2026-10-09T11:20:00.000Z', finishedAt: '2026-10-09T12:20:00.000Z', loopIteration: 7, realizedPercent: String(7 + offset) }));
      }
      const otherEnvironment = environment === 'demo' ? 'real' : 'demo';
      own(base(`b${i}-other-env`, {
        environment: otherEnvironment, createdAt: '2026-10-09T13:00:00.000Z',
        startedAt: '2026-10-09T13:05:00.000Z', finishedAt: '2026-10-09T14:00:00.000Z', realizedPercent: String(9 + offset),
      }));
      bots.push(base(`b${i}-unattributed`, {
        createdAt: '2026-10-09T10:30:00.000Z', finishedAt: '2026-10-09T11:30:00.000Z', realizedPercent: String(50 + offset),
      }));
      const foreign = base(`b${i}-foreign`, {
        createdAt: '2026-10-09T15:00:00.000Z', finishedAt: '2026-10-09T16:00:00.000Z',
        startedAt: '2026-10-09T15:05:00.000Z', realizedPercent: '999',
      });
      bots.push(foreign);
      attributions.push([foreign.id, foreignProfile]);
    }
    store.savePresets(presets);
    store.transaction(() => {
      const insertBot = store.db.prepare('INSERT INTO bots VALUES(?,?)');
      for (const row of bots) insertBot.run(row.id, JSON.stringify(row));
      const insertAttribution = store.db.prepare('INSERT OR IGNORE INTO bot_profiles VALUES(?,?)');
      for (const [botId, profileId] of attributions) insertAttribution.run(botId, profileId);
    });
    return { store, presets };
  };

  const baseA = seed('profile-a', 'profile-b', 0);
  const baseB = seed('profile-b', 'profile-a', 100);
  try {
    for (const { store, presets } of [baseA, baseB]) {
      const ownProfile = store === baseA.store ? 'profile-a' : 'profile-b';
      const views = presetStateViews(store, [], undefined, () => ownProfile);
      assert.equal(views.length, 500);
      for (const view of views) {
        const request = presets.find(item => item.id === view.id)!;
        const expected = legacySummary(store, { presetId: view.id, environment: request.environment, profileId: ownProfile });
        assert.deepEqual(
          { latestRun: view.latestRun, lastRun: view.lastRun, lastExecutionAt: view.lastExecutionAt, recentResults: view.recentResults },
          expected,
          `preset ${view.id}`,
        );
        assert.ok(!view.latestRun?.id.includes('foreign') && !view.lastRun?.id.includes('foreign'), `foreign leak at ${view.id}`);
        assert.ok(!view.recentResults?.some(result => result.id.includes('foreign') || result.realizedPercent === '999'), `foreign result leak at ${view.id}`);
      }
    }
    // Repeated ids do not leak across bases: the same preset id resolves to
    // each base's own runs.
    const inA = presetStateViews(baseA.store, [], undefined, () => 'profile-a')[0];
    const inB = presetStateViews(baseB.store, [], undefined, () => 'profile-b')[0];
    assert.equal(inA.latestRun?.id, 'b0-iterated');
    assert.equal(inB.latestRun?.id, 'b0-iterated');
    assert.notEqual(inA.recentResults![0].realizedPercent, inB.recentResults![0].realizedPercent);
  } finally {
    baseA.store.close();
    baseB.store.close();
  }
});

// ---- M34 evidence: query plans of the batch operation + measured before/after ----
//
// Measured 2026-12-29 (Node 22, SQLite 3.50.4, in-memory store, 500 presets
// with cross-environment runs, ties and an invalid result; 15 iterations,
// same process for before/after; absolute times vary under parallel load):
//   before (legacy latestPresetRun + presetRunHistory per preset):
//     prepares=3000 execs=3000 rowsReturned=3500 mean=1103.97ms p95=1933.20ms
//   after (presetRunSummaries batch):
//     prepares=47 execs=47 mean=309.33ms p95=476.65ms
//     presetStateViews full: prepares=49 mean=391.57ms p95=780.33ms
// Variant comparison in earlier same-process runs: ROW_NUMBER() window
// partitions (22 execs, ~449ms) planned the results scan over
// bot_daily_closed plus a temp B-tree, and prepared statements reused per
// preset (~155ms) still executed 2000 queries; the VALUES-fragment variant
// below (correlated LIMIT 1 + LIMIT-bounded rowid resolution) was kept.

test('M34 EXPLAIN: batch queries use per-preset indexes and never full-scan bots', () => {
  const store = new Store(':memory:');
  try {
    store.savePreset(preset('p', 'demo'));
    store.save(bot('valid', {
      createdAt: '2026-10-09T11:00:00.000Z', finishedAt: '2026-10-09T12:00:00.000Z',
      startedAt: '2026-10-09T11:05:00.000Z', realizedPercent: '2', realizedPnl: '4',
    }));
    store.save(bot('invalid', {
      createdAt: '2026-10-09T11:09:00.000Z', finishedAt: '2026-10-09T12:09:00.000Z',
      realizedPercent: 'bad', realizedPnl: '9',
    }));
    store.save(bot('other-env', {
      environment: 'real', createdAt: '2026-10-09T13:00:00.000Z',
      startedAt: '2026-10-09T13:05:00.000Z', finishedAt: '2026-10-09T14:00:00.000Z', realizedPercent: '9',
    }));

    // Capture the actual SQL + bound args the batch operation emits, then
    // EXPLAIN those statements verbatim instead of duplicating SQL here.
    type Captured = { sql: string; args: Array<string | number> };
    const captured: Captured[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db: any = store.db;
    const original = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const statement: any = original(sql);
      const originalAll = statement.all.bind(statement);
      statement.all = (...args: Array<string | number>) => {
        captured.push({ sql, args: [...args] });
        return originalAll(...args);
      };
      return statement;
    };
    let summaries: ReturnType<Store['presetRunSummaries']>;
    try {
      summaries = store.presetRunSummaries([{ presetId: 'p', environment: 'demo', profileId: 'profile-a' }]);
    } finally {
      db.prepare = original;
    }
    // latestRun is the newest in-environment run regardless of its percent;
    // the invalid percent is only skipped when building recentResults.
    assert.equal(summaries[0].latestRun?.id, 'invalid');
    assert.deepEqual(summaries[0].recentResults.map(result => result.id), ['valid']);

    const explain = (query: Captured) =>
      (store.db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.args) as Array<{ detail: string }>)
        .map(row => String(row.detail))
        .join('\n');
    const batch = captured.filter(query => query.sql.includes('WITH ids(pid) AS (VALUES'));
    const cases: Array<{ label: string; query: Captured | undefined; index: RegExp }> = [
      {
        label: 'latestRun',
        query: batch.find(query => query.sql.includes('AS data') && query.sql.includes("json_extract(data,'$.environment')=?")),
        index: /SEARCH bots USING INDEX bot_preset_environment_latest/,
      },
      {
        label: 'lastRun',
        query: batch.find(query => query.sql.includes('AS data') && query.sql.includes("IN ('COMPLETED','CANCELLED'")),
        index: /SEARCH bots USING INDEX bot_preset_inactive/,
      },
      {
        label: 'lastExecutionAt',
        query: batch.find(query => query.sql.includes('AS started')),
        index: /SEARCH bots USING INDEX bot_preset_started/,
      },
      {
        label: 'recentResults rowids',
        query: batch.find(query => query.sql.includes('group_concat(rid')),
        index: /SEARCH bots USING INDEX bot_preset_results/,
      },
      {
        label: 'recentResults scalars',
        query: captured.find(query => query.sql.includes('WHERE rowid IN')),
        index: /SEARCH bots USING INTEGER PRIMARY KEY/,
      },
    ];
    for (const { label, query, index } of cases) {
      assert.ok(query, `${label}: batch statement captured`);
      const plan = explain(query);
      assert.match(plan, index, `${label} plan should use its per-preset index:\n${plan}`);
      // A bare `SCAN bots` would walk the whole history; scans of the VALUES
      // fragment or subquery co-routines are expected and allowed.
      assert.equal(/^SCAN bots$/m.test(plan), false, `${label} plan must not full-scan bots:\n${plan}`);
    }
  } finally { store.close(); }
});
