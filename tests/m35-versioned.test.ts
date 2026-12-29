import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { configSchema } from '../server/rules';
import { stopProtectionPositionView } from '../server/preset-state';
import { STOP_PROTECTION_TIER_COUNT, stopProtectionProfileSchema, type ProtectionTier } from '../shared/stop-protection';
import type { Bot, RobotPreset } from '../shared/types';
import { localApi } from './helpers/local-api';

const baseConfig = configSchema.parse({
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 50, entryTrailingPercent: 1,
  activationMode: 'none', activationValue: 0, exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
});
const tier1: ProtectionTier = { rise: 1, mode: 'stop', gain: .4, fallback: { mode: 'trailing', percent: .5 } };
const positionProfile = stopProtectionProfileSchema.parse({
  id: randomUUID(), name: 'Normal',
  tiers: [tier1, ...Array(STOP_PROTECTION_TIER_COUNT - 1).fill(null)],
});

function protectedBot(overrides: Partial<Bot> = {}): Bot {
  const now = '2026-10-09T13:00:00Z';
  const exitOrder: Bot['exitOrder'] = {
    symbol: 'BTCUSDT', orderId: 42, clientOrderId: 'sell-1', side: 'SELL', type: 'STOP_LOSS', status: 'NEW',
    origQty: '1', executedQty: '0', cummulativeQuoteQty: '0', stopPrice: '97',
  };
  return {
    id: randomUUID(), environment: 'demo',
    config: { ...baseConfig, stopProtection: positionProfile },
    status: 'MONITORING_ONLY', capitalReserved: '50',
    entryClientId: 'buy-1', exitClientId: 'sell-1', entrySubmitted: true, exitSubmitted: true,
    tradingDisabled: true, manualPosition: true, manualSaleWatch: false,
    buyCost: '100', sellableQty: '1', averageBuyPrice: '100', price: '101', priceUpdatedAt: now,
    entryOrder: { ...exitOrder, orderId: 7, clientOrderId: 'buy-1', side: 'BUY', type: 'MARKET', stopPrice: undefined },
    exitOrder, exitOrderHistory: [{ ...exitOrder, orderId: 41, executedQty: '0.25' }],
    exitParams: { quantity: '1', trailingDelta: '50' },
    stopProtection: { reached: 0, applied: 0, fallback: false, peakPrice: '102', manualStopTier: 0 },
    createdAt: now, updatedAt: now,
    // Internal/unused-by-the-page fields: the versioned DTO must drop these.
    entryParams: { quantity: '1' }, preparation: { status: 'ready', message: 'ok' },
    realizedPnl: '3', realizedPercent: '3', feesComplete: true,
    loopBuyCount: 2, loopCumulativePnlPercent: '1.5', loopCumulativePnlUsdt: '2.5',
    ...overrides,
  } as Bot;
}

test('M35 versioned positions: legacy array, short-circuit, price change, attribution, deletion and query validation', async () => {
  const api = await localApi();
  try {
    const session = await api.call('/session');
    const auth = { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    const get = (path: string) => api.call(path, 'GET', undefined, auth);
    const bot = protectedBot();
    api.store.save(bot);

    // Legacy response without view stays the bare full array.
    const legacy = await get('/stop-protection/positions');
    assert.equal(legacy.status, 200);
    assert.ok(Array.isArray(legacy.body));
    assert.equal(legacy.body.length, 1);
    assert.equal(legacy.body[0].entryParams.quantity, '1', 'legacy keeps full rows');

    // Versioned full response carries the trimmed DTO with every field the page uses.
    const full = await get('/stop-protection/positions?view=versioned');
    assert.equal(full.status, 200);
    assert.equal(typeof full.body.version, 'string');
    assert.equal(full.body.positions.length, 1);
    const dto = full.body.positions[0];
    assert.equal(dto.price, '101');
    assert.equal(dto.sellableQty, '1');
    assert.equal(dto.exitOrderHistory[0].executedQty, '0.25', 'basis calculation field kept');
    assert.equal(dto.stopProtection.reached, 0);
    assert.equal(dto.config.stopProtection.tiers[0].gain, .4);
    assert.deepEqual(dto.exitParams, { trailingDelta: '50' });
    assert.equal(dto.entryParams, undefined);
    assert.equal(dto.preparation, undefined);
    assert.equal(dto.realizedPnl, undefined);
    const fullBytes = Buffer.byteLength(JSON.stringify(full.body));

    // Same version -> {version} only, far smaller than the full payload.
    const unchanged = await get('/stop-protection/positions?view=versioned&since=' + encodeURIComponent(full.body.version));
    assert.equal(unchanged.status, 200);
    assert.deepEqual(Object.keys(unchanged.body), ['version']);
    assert.equal(unchanged.body.version, full.body.version);
    assert.ok(Buffer.byteLength(JSON.stringify(unchanged.body)) < fullBytes / 4);

    // Unknown since -> full response with the current version.
    const unknown = await get('/stop-protection/positions?view=versioned&since=bogus');
    assert.equal(unknown.body.version, full.body.version);
    assert.equal(unknown.body.positions.length, 1);

    // A live price round saves the bot, bumps botRevision and changes the version.
    api.store.save({ ...bot, price: '102' });
    const afterPrice = await get('/stop-protection/positions?view=versioned&since=' + encodeURIComponent(full.body.version));
    assert.notEqual(afterPrice.body.version, full.body.version);
    assert.equal(afterPrice.body.positions[0].price, '102');

    // Attribution change alone (no bot row write) also rotates the version.
    const beforeAttribution = afterPrice.body.version;
    api.store.attributeBot(bot.id, 'demo');
    const afterAttribution = await get('/stop-protection/positions?view=versioned&since=' + encodeURIComponent(beforeAttribution));
    assert.notEqual(afterAttribution.body.version, beforeAttribution);
    assert.equal(afterAttribution.body.positions.length, 1);

    // Deleting the row yields a valid empty list under a new version.
    const current = afterAttribution.body.version;
    api.store.db.prepare('DELETE FROM bots WHERE id=?').run(bot.id);
    const emptied = await get('/stop-protection/positions?view=versioned&since=' + encodeURIComponent(current));
    assert.notEqual(emptied.body.version, current);
    assert.deepEqual(emptied.body.positions, []);

    // Query validation.
    assert.equal((await get('/stop-protection/positions?view=other')).status, 400);
    assert.equal((await get('/stop-protection/positions?since=x')).status, 400);
    assert.equal((await get('/stop-protection/positions?view=versioned&extra=1')).status, 400);
    assert.equal((await get('/stop-protection/positions?view=versioned&since=')).status, 400);
    assert.equal((await get('/stop-protection/positions?view=versioned&since=a&since=b')).status, 400);
  } finally { await api.close(); }
});

test('M35 same bot revision in two instances (profiles) yields different versions; restart invalidates', async () => {
  const first = await localApi();
  const second = await localApi();
  try {
    const bot = protectedBot();
    first.store.save({ ...bot });
    second.store.save({ ...bot });
    assert.equal(first.store.botRevision(), second.store.botRevision(), 'identical revision counters in both stores');
    const sessionOf = async (api: typeof first) => {
      const session = await api.call('/session');
      return { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    };
    const authFirst = await sessionOf(first);
    const authSecond = await sessionOf(second);
    const v1 = (await first.call('/stop-protection/positions?view=versioned', 'GET', undefined, authFirst)).body;
    const v2 = (await second.call('/stop-protection/positions?view=versioned', 'GET', undefined, authSecond)).body;
    assert.notEqual(v1.version, v2.version, 'instance-bound version differs across profiles');
    // Cross-instance since never short-circuits.
    const crossed = await second.call('/stop-protection/positions?view=versioned&since=' + encodeURIComponent(v1.version), 'GET', undefined, authSecond);
    assert.ok(Array.isArray(crossed.body.positions));
    assert.equal(crossed.body.version, v2.version);
  } finally {
    await first.close();
    await second.close();
  }
});

test('M35 stop-protection DTO keeps only fields used by edition, calculations and sale resolution', () => {
  const bot = protectedBot();
  const dto = stopProtectionPositionView(bot) as unknown as Record<string, unknown>;
  for (const field of ['id', 'environment', 'config', 'status', 'tradingDisabled', 'manualPosition', 'manualSaleWatch', 'buyCost', 'sellableQty', 'averageBuyPrice', 'price', 'priceUpdatedAt', 'entryOrder', 'exitOrder', 'exitOrderHistory', 'stopProtection', 'loopCumulativePnlPercent', 'loopCumulativePnlUsdt']) {
    assert.ok(field in dto, `${field} must be kept`);
  }
  for (const field of ['entryParams', 'preparation', 'realizedPnl', 'realizedPercent', 'feesComplete', 'loopBuyCount', 'entryClientId', 'exitClientId', 'capitalReserved']) {
    assert.equal(field in dto, false, `${field} must be dropped`);
  }
});

function seededPreset(id: string, sortOrder: number, symbol: string, loop = false): RobotPreset {
  const now = '2026-10-09T13:00:00Z';
  return {
    id, sortOrder, environment: 'demo', revision: 1, createdAt: now, updatedAt: now,
    config: { ...baseConfig, symbol, loop: loop || undefined },
  } as RobotPreset;
}

test('M35 market projection: legacy intact, exact M04 keys, no history recompute, version separated from bots, concurrent activation', async () => {
  const api = await localApi();
  try {
    const session = await api.call('/session');
    const auth = { cookie: session.cookie!, 'x-csrf-token': session.body.csrf };
    const get = (path: string) => api.call(path, 'GET', undefined, auth);
    const [idA, idB, idLoop] = [randomUUID(), randomUUID(), randomUUID()];
    api.store.savePreset(seededPreset(idA, 1, 'BTCUSDT'));
    api.store.savePreset(seededPreset(idB, 2, 'ETHUSDT'));
    api.store.savePreset(seededPreset(idLoop, 3, 'BTCUSDT', true));
    // A little history so the legacy full response carries summaries to duplicate.
    const done = protectedBot({ presetId: idA, status: 'COMPLETED', finishedAt: '2026-10-09T13:00:00Z' });
    api.store.save(done);

    const legacy = await get('/presets');
    assert.equal(legacy.status, 200);
    assert.ok(Array.isArray(legacy.body));
    assert.equal(legacy.body.length, 3);
    assert.equal(legacy.body[0].config.capital, 50, 'legacy rows keep operational config');
    assert.ok('changes' in legacy.body[0]);

    // Warm the shared market snapshots so pending placeholders settle before
    // capturing the version used for the separation assertions below.
    await get('/presets?view=market');
    await get('/presets?view=market');

    // The projection must not recompute run summaries (already served by /presets/state).
    let summaryCalls = 0;
    const original = api.store.presetRunSummaries.bind(api.store);
    api.store.presetRunSummaries = (...args: Parameters<typeof original>) => { summaryCalls++; return original(...args); };
    try {
      const projected = await get('/presets?view=market');
      assert.equal(projected.status, 200, JSON.stringify(projected.body));
      assert.equal(summaryCalls, 0, 'market projection does not recompute history');
      assert.equal(typeof projected.body.version, 'string');
      const rows = projected.body.presets;
      assert.equal(rows.length, 3);
      const allowed = new Set(['id', 'environment', 'revision', 'updatedAt', 'config', 'changes', 'marketOpeningTime', 'probability', 'probabilityError', 'marketError']);
      for (const row of rows) {
        for (const key of Object.keys(row)) assert.ok(allowed.has(key), `unexpected market key ${key}`);
        assert.deepEqual(Object.keys(row.config).filter(k => k !== 'symbol' && k !== 'loop'), []);
      }
      const loopRow = rows.find((row: { id: string }) => row.id === idLoop);
      assert.deepEqual(loopRow.config, { symbol: 'BTCUSDT', loop: true });
      assert.deepEqual(loopRow.changes, {});
      assert.equal('probability' in loopRow, false);
      assert.ok(Buffer.byteLength(JSON.stringify(projected.body)) < Buffer.byteLength(JSON.stringify(legacy.body)), 'projection is smaller than the legacy full response');

      // Same market version -> {version} only.
      const unchanged = await get('/presets?view=market&since=' + encodeURIComponent(projected.body.version));
      assert.deepEqual(Object.keys(unchanged.body), ['version']);
      assert.equal(unchanged.body.version, projected.body.version);

      // Bots revision changes do not rotate the market version (separate versions).
      const marketVersion = projected.body.version;
      api.store.save({ ...done, price: '55' });
      const afterBotSave = await get('/presets?view=market&since=' + encodeURIComponent(marketVersion));
      assert.equal(afterBotSave.body.version, marketVersion);
      assert.equal(afterBotSave.body.presets, undefined);

      // Identity change (symbol + revision) rotates the market version.
      const presetA = api.store.preset(idA);
      api.store.db.prepare('UPDATE robot_presets SET data=? WHERE id=?')
        .run(JSON.stringify({ ...presetA, revision: 2, config: { ...presetA.config, symbol: 'SOLUSDT' } }), idA);
      const afterIdentity = await get('/presets?view=market&since=' + encodeURIComponent(marketVersion));
      assert.notEqual(afterIdentity.body.version, marketVersion);
      assert.equal(afterIdentity.body.presets.find((row: { id: string }) => row.id === idA).config.symbol, 'SOLUSDT');
    } finally {
      api.store.presetRunSummaries = original;
    }

    // Query validation on /presets.
    assert.equal((await get('/presets?view=other')).status, 400);
    assert.equal((await get('/presets?since=x')).status, 400);
    assert.equal((await get('/presets?view=market&extra=1')).status, 400);

    // Concurrent versioned polls do not block a demo activation.
    const stateNow = (await get('/presets/state')).body;
    const polls = Array.from({ length: 10 }, () => get('/presets/state?since=' + encodeURIComponent(stateNow.version)));
    const marketPolls = Array.from({ length: 10 }, () => get('/presets?view=market'));
    const [pollResults, marketResults, activation] = await Promise.all([
      Promise.all(polls), Promise.all(marketPolls),
      api.call('/activations', 'POST', { ids: [idA] }, auth),
    ]);
    assert.ok(pollResults.every(r => r.status === 200));
    assert.ok(marketResults.every(r => r.status === 200));
    assert.equal(activation.status, 202, JSON.stringify(activation.body));
    await setImmediate();
    assert.equal(api.store.bot(api.service.activationQueue.list()[0].id).entryOrder?.side, 'BUY');
  } finally { await api.close(); }
});
