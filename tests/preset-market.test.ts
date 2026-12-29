import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVersionedMarket, mergePresetMarket, versionedMarketPath, type PresetMarketRow } from '../src/preset-market';
import type { RobotPresetView } from '../shared/types';

function row(overrides: Partial<RobotPresetView> = {}): RobotPresetView {
  const { config, ...rest } = overrides;
  return {
    id: 'preset-1',
    sortOrder: 7,
    environment: 'demo',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    revision: 3,
    changes: {},
    config: {
      symbol: 'SOLUSDT', capitalMode: 'amount', capital: 80, reservePercent: 0,
      entryTrailingPercent: 0.4, activationMode: 'none', activationValue: 0,
      exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
      ...config,
    },
    ...rest,
  } as RobotPresetView;
}

test('M04 matching identity copies only market fields', () => {
  const operational = row({ probabilityError: undefined });
  const market = row({
    changes: { session: '1.2' },
    marketOpeningTime: '10:30',
    marketError: 'Actualizando mercado',
    probabilityError: 'Consultando historial',
    // Operational fields on the market row must never win.
    sortOrder: 99,
    canPlay: false,
  } as Partial<RobotPresetView>);
  (market as RobotPresetView).probability = {
    moneda: 'SOLUSDT', fecha_sesion: '2026-01-02', probabilidad: 70, clasificacion: 'NORMAL',
    retorno_1d: 1, retorno_3d: 2, racha_roja: 0, movimiento_fuerte_5d: false, calculatedAt: '2026-01-02T00:00:00.000Z',
  };
  const [merged] = mergePresetMarket([operational], [market]);
  assert.deepEqual(merged.changes, { session: '1.2' });
  assert.equal(merged.marketOpeningTime, '10:30');
  assert.equal(merged.marketError, 'Actualizando mercado');
  assert.equal(merged.probability?.probabilidad, 70);
  assert.equal(merged.sortOrder, 7, 'operational order wins');
  assert.equal(merged.canPlay, undefined, 'market must not override operational permissions');
});

test('M04 changed symbol, environment, loop or revision discards market complement', () => {
  const operational = row();
  const stale = [
    row({ config: { ...operational.config, symbol: 'ETHUSDT' }, changes: { session: '9' } }),
    row({ environment: 'testnet', changes: { session: '9' } }),
    row({ config: { ...operational.config, loop: true }, changes: { session: '9' } }),
    row({ revision: 4, changes: { session: '9' } }),
  ];
  for (const candidate of stale) {
    const [merged] = mergePresetMarket([operational], [candidate]);
    assert.deepEqual(merged.changes, {});
    assert.equal(merged.probability, undefined);
    assert.equal(merged.marketError, undefined);
  }
});

test('M04 without comparable revision falls back to updatedAt', () => {
  const operational = row({ revision: undefined });
  const sameMoment = row({ revision: undefined, changes: { session: '0.5' } });
  const [merged] = mergePresetMarket([operational], [sameMoment]);
  assert.deepEqual(merged.changes, { session: '0.5' });
  const [discarded] = mergePresetMarket([operational], [row({ revision: undefined, updatedAt: '2026-01-03T00:00:00.000Z', changes: { session: '0.5' } })]);
  assert.deepEqual(discarded.changes, {});
});

test('M35 projection rows merge by identity without operational fields', () => {
  const operational = row();
  const projection: PresetMarketRow = {
    id: 'preset-1', environment: 'demo', revision: 3, updatedAt: operational.updatedAt,
    config: { symbol: 'SOLUSDT' }, changes: { session: '2.5' }, marketOpeningTime: '10:30',
  };
  const [merged] = mergePresetMarket([operational], [projection]);
  assert.deepEqual(merged.changes, { session: '2.5' });
  assert.equal(merged.marketOpeningTime, '10:30');
  assert.equal(merged.sortOrder, 7, 'operational row still wins');
  const [discarded] = mergePresetMarket([operational], [{ ...projection, config: { symbol: 'ETHUSDT' } }]);
  assert.deepEqual(discarded.changes, {});
});

test('M35 versioned market read: keep only same profile+version, replace with rows, reload unknown without rows', () => {
  const held = { profile: 'profile-a', version: 'v1' };
  assert.deepEqual(applyVersionedMarket(held, 'profile-a', { version: 'v1' }), { action: 'keep', held });
  assert.deepEqual(applyVersionedMarket(held, 'profile-a', { version: 'v2' }), { action: 'reload', held: undefined });
  assert.deepEqual(applyVersionedMarket(held, 'profile-b', { version: 'v1' }), { action: 'reload', held: undefined });
  assert.deepEqual(applyVersionedMarket(undefined, 'profile-a', { version: 'v9' }), { action: 'reload', held: undefined });
  // Present rows (even empty) replace and rebind the held version to this profile.
  assert.deepEqual(applyVersionedMarket(held, 'profile-b', { version: 'v3', presets: [] }), {
    action: 'replace', held: { profile: 'profile-b', version: 'v3' }, rows: [],
  });
  const rows = [{ id: 'preset-1' }];
  assert.deepEqual(applyVersionedMarket(held, 'profile-a', { version: 'v2', presets: rows }), {
    action: 'replace', held: { profile: 'profile-a', version: 'v2' }, rows,
  });
  assert.deepEqual(applyVersionedMarket(held, 'profile-a', { presets: [] }), { action: 'reload', held: undefined });
  assert.deepEqual(applyVersionedMarket(held, 'profile-a', null), { action: 'reload', held: undefined });
  assert.deepEqual(applyVersionedMarket(held, 'profile-a', { version: 'v2', presets: 'x' }), { action: 'reload', held: undefined });
});

test('M35 versioned market path sends since only for the held profile', () => {
  assert.equal(versionedMarketPath(undefined, 'profile-a'), '/presets?view=market');
  assert.equal(versionedMarketPath({ profile: 'profile-b', version: 'v1' }, 'profile-a'), '/presets?view=market');
  assert.equal(versionedMarketPath({ profile: 'profile-a', version: 'v 1' }, 'profile-a'), '/presets?view=market&since=v%201');
});

test('market reads accept legacy arrays and clear the held version', () => {
  const held = { profile: 'profile-a', version: 'v1' };
  const rows = [row({ changes: { session: '1.2' } })];
  const decision = applyVersionedMarket(held, held.profile, rows);
  assert.deepEqual(decision, { action: 'replace', held: undefined, rows });
  assert.equal(versionedMarketPath(decision.held, held.profile), '/presets?view=market');
  assert.deepEqual(applyVersionedMarket(held, held.profile, []), { action: 'replace', held: undefined, rows: [] });
  assert.deepEqual(applyVersionedMarket(held, held.profile, [null]), { action: 'reload', held: undefined });
});

test('M04 market-only rows never resurrect deleted operational rows', () => {
  const operational = row();
  const orphan = row({ id: 'preset-2', changes: { session: '3' } });
  const merged = mergePresetMarket([operational], [orphan, row({ changes: { session: '1' } })]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'preset-1');
});
