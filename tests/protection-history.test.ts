import assert from 'node:assert/strict';
import test from 'node:test';
import { ProtectionOrders } from '../server/protection-orders';
import { protectionReachedEvent } from '../server/protection-activity';
import { Store } from '../server/store';
import type { Bot } from '../shared/types';

// B13.1 regression: the brief global activity list (20 entries) is a notification window,
// not the historical record. A SOL event recorded first must be evicted from the brief
// list by 21 later BTC events of the same profile.
test('brief activity list keeps only the last 20 global alerts (SOL evicted by 21 BTC events)', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const botFor = (symbol: string): Bot => ({ id: `bot-${symbol}`, environment: 'demo', config: { symbol } } as Bot);
    activity.record(botFor('SOLUSDT'), [{ kind: 'price', at: 1_000, price: '10', direction: 'up', level: '5' }], 'prof-a');
    for (let i = 0; i < 21; i++) {
      activity.record(botFor('BTCUSDT'), [{ kind: 'price', at: 2_000 + i * 1000, price: '20', direction: 'up', level: String(i + 1) }], 'prof-a');
    }
    const brief = activity.snapshot(['prof-a']);
    assert.equal(brief.entries.length, 20);
    assert.equal(brief.entries.some(entry => entry.symbol === 'SOLUSDT'), false, 'SOL event is evicted from the brief list');
    assert.ok(brief.entries.every(entry => entry.symbol === 'BTCUSDT'));
    assert.equal(brief.entries[0].kind === 'price' ? brief.entries[0].level : undefined, '21');
  } finally { store.close(); }
});

// B13.3 (D03: 180 days / 100,000 per profile): the second, historical query is independent
// of the brief list, so the SOL event survives 21 later BTC events and pages by cursor.
test('historical query still finds the SOL event after 21 BTC events and paginates by cursor', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const botFor = (symbol: string): Bot => ({ id: `bot-${symbol}`, environment: 'demo', config: { symbol } } as Bot);
    activity.record(botFor('SOLUSDT'), [{ kind: 'price', at: 1_000_000, price: '10', direction: 'up', level: '5' }], 'prof-a');
    activity.record(botFor('SOLUSDT'), [{ kind: 'price', at: 2_000_000, price: '11', direction: 'up', level: '10' }], 'prof-a');
    activity.record(botFor('SOLUSDT'), [{ kind: 'tier', at: 3_000_000, tier: 1, orderId: 9, stopPrice: '10.5', fallback: false }], 'prof-a');
    for (let i = 0; i < 21; i++) {
      activity.record(botFor('BTCUSDT'), [{ kind: 'price', at: 4_000_000 + i * 1000, price: '20', direction: 'up', level: String(i + 1) }], 'prof-a');
    }
    assert.equal(activity.snapshot(['prof-a']).entries.some(entry => entry.symbol === 'SOLUSDT'), false);
    const first = activity.history(['prof-a'], { environment: 'demo', symbol: 'SOLUSDT', size: 2 });
    assert.equal(first.count, 3);
    assert.deepEqual(first.entries.map(entry => entry.kind), ['price', 'price']);
    assert.equal(first.coverage.oldestAt, 1_000_000);
    assert.equal(first.coverage.truncated, false);
    assert.ok(first.next);
    const second = activity.history(['prof-a'], { environment: 'demo', symbol: 'SOLUSDT', size: 2, cursor: first.next });
    assert.deepEqual(second.entries.map(entry => entry.kind), ['tier']);
    assert.equal(second.next, undefined);
    const otherProfile = activity.history(['prof-b'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 });
    assert.equal(otherProfile.count, 0, 'another profile must not see prof-a events (legacy unattributed rows are empty here)');
    const byDay = activity.history(['prof-a'], { environment: 'demo', symbol: 'SOLUSDT', from: '1969-12-31', to: '1969-12-31', size: 50 });
    assert.equal(byDay.count, 3, 'Chilean day filter uses the stored day column');
  } finally { store.close(); }
});

// Data actually available at each emission point (B13.1/B13.2 inventory):
// - reaching a tier (recordPeak) only accredits the observed peak: peak price/time,
//   reached index and the buy price are known; there is no order and no activity entry yet.
// - confirming the exit order (store.save with STOP_PROTECTION_EXIT_CONFIRMED) is where the
//   tier entry is born, with the new order id/parameters; remaining quantity and the tier
//   action are not part of the movement today.
test('reaching a tier records no activity; confirming the order records tier fields', () => {
  const store = new Store(':memory:');
  try {
    const bot = {
      id: 'pos-1', environment: 'demo', status: 'MONITORING_ONLY',
      config: {
        symbol: 'SOLUSDT', capitalMode: 'amount', capital: 100, reservePercent: 0,
        entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
        exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
        stopProtection: { id: 'plan-1', name: 'Plan', tiers: [{ rise: 2, mode: 'stop', gain: 1 }, { rise: 5, mode: 'stop', gain: 2 }] },
      },
      stopProtection: { reached: -1, applied: -1, fallback: false },
      averageBuyPrice: '100', buyCost: '100', sellableQty: '1', price: '103',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as Bot;
    const orders = new ProtectionOrders(store, () => undefined as never, () => Date.now());
    assert.equal(orders.recordPeak(bot, '103', Date.parse('2026-01-01T01:00:00.000Z'), 'live'), true);
    assert.equal(bot.stopProtection?.reached, 0);
    assert.equal(bot.stopProtection?.peakPrice, '103');
    assert.equal(store.protectionActivity.snapshot().entries.length, 0, 'reaching a level emits no brief activity entry today');

    bot.exitOrder = {
      symbol: 'SOLUSDT', orderId: 55, clientOrderId: 'sell-55', status: 'NEW', side: 'SELL', type: 'STOP_LOSS',
      stopPrice: '99', trailingDelta: 100, origQty: '1', executedQty: '0', cummulativeQuoteQty: '0', time: Date.parse('2026-01-01T01:00:00.000Z'),
    } as Bot['exitOrder'];
    bot.exitConfirmedAt = '2026-01-01T01:00:01.000Z';
    bot.stopProtection!.applied = 0;
    store.save(bot, 'STOP_PROTECTION_EXIT_CONFIRMED', undefined, [], 'prof-a');
    const entries = store.protectionActivity.snapshot(['prof-a']).entries;
    assert.equal(entries.length, 1);
    assert.deepEqual(
      { kind: entries[0].kind, tier: entries[0].kind === 'tier' ? entries[0].tier : undefined, orderId: entries[0].kind === 'tier' ? entries[0].orderId : undefined, stopPrice: entries[0].kind === 'tier' ? entries[0].stopPrice : undefined, symbol: entries[0].symbol, environment: entries[0].environment },
      { kind: 'tier', tier: 1, orderId: 55, stopPrice: '99', symbol: 'SOLUSDT', environment: 'demo' },
    );
  } finally { store.close(); }
});

test('reached, paused and resumed historical events persist once, in order, without brief entries', () => {
  const store = new Store(':memory:');
  try {
    const at = Date.parse('2026-01-01T01:00:00.000Z');
    const bot = {
      id: 'pos-2', environment: 'demo', status: 'MONITORING_ONLY',
      config: {
        symbol: 'SOLUSDT', capitalMode: 'amount', capital: 100, reservePercent: 0,
        entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
        exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
        stopProtection: { id: 'plan-1', name: 'Plan', tiers: [{ rise: 2, mode: 'stop', gain: 1 }] },
      },
      stopProtection: { reached: -1, applied: -1, fallback: false },
      averageBuyPrice: '100', buyCost: '100', sellableQty: '1',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    } as unknown as Bot;
    const orders = new ProtectionOrders(store, () => undefined as never, () => Date.now());
    assert.equal(orders.recordPeak(bot, '103', at, 'live'), true);
    const reached = protectionReachedEvent(bot, 'live')!;
    store.save(bot, 'STOP_TIER_REACHED', undefined, [], 'prof-a', [reached]);
    store.save(bot, 'STOP_TIER_REACHED', undefined, [], 'prof-a', [reached]); // replay must dedupe
    store.save(bot, 'STOP_PROTECTION_PAUSED_BY_USER', undefined, [], 'prof-a', [{ kind: 'paused', at: at + 1000, data: { kind: 'paused', reason: 'user' } }]);
    store.save(bot, undefined, undefined, [], 'prof-a', [{ kind: 'resumed', at: at + 2000, data: { kind: 'resumed' } }]);
    const read = store.protectionActivity.history(['prof-a'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 });
    assert.deepEqual(read.entries.map(entry => entry.kind), ['reached', 'paused', 'resumed']);
    const [reachedEntry] = read.entries;
    assert.equal(reachedEntry.kind, 'reached');
    if (reachedEntry.kind === 'reached') {
      assert.equal(reachedEntry.observedVia, 'live');
      assert.equal(reachedEntry.peakPrice, '103');
      assert.equal(reachedEntry.tierIndex, 0);
    }
    assert.equal(store.protectionActivity.snapshot().entries.length, 0, 'historical-only kinds never enter the brief list');
  } finally { store.close(); }
});

test('historical retention prunes by received age and by per-profile count (D03: 180 days / 100k)', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'bot-ret', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const now = Date.now();
    const event = (at: number, level: string) => ({ kind: 'price' as const, at, data: { kind: 'price' as const, level, direction: 'up' as const, price: '10' } });
    activity.recordHistorical(bot, [event(now, '5')], 'prof-age', now);
    activity.recordHistorical(bot, [event(now, '5')], 'prof-age', now); // duplicate emission
    assert.equal(activity.history(['prof-age'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 }).count, 1, 'duplicate emission is idempotent');
    activity.recordHistorical(bot, [event(now - 181 * 86_400_000, '6')], 'prof-age', now - 181 * 86_400_000);
    activity.recordHistorical(bot, [event(now, '7')], 'prof-age', now);
    const aged = activity.history(['prof-age'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 });
    assert.equal(aged.count, 2, 'the event received 181 days ago is pruned');
    assert.equal(aged.coverage.truncated, true);

    const base = now;
    const bulk = Array.from({ length: 100_001 }, (_, i) => event(base + i * 1000, String(i)));
    activity.recordHistorical(bot, bulk, 'prof-cap', now);
    const capped = activity.history(['prof-cap'], { environment: 'demo', symbol: 'SOLUSDT', size: 1 });
    assert.equal(capped.count, 100_000);
    assert.equal(capped.coverage.oldestAt, base + 1000);
    assert.equal(capped.coverage.truncated, true);
  } finally { store.close(); }
});
