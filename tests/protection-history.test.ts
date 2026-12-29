import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('M07 cursor pagination crosses a timestamp tie at the page boundary without repeats or gaps', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'bot-page', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const base = Date.parse('2026-01-02T15:00:00Z');
    const tieAt = base + 199_000;
    const events = [
      ...Array.from({ length: 199 }, (_, i) => ({ kind: 'price' as const, at: base + i * 1000, data: { kind: 'price' as const, level: String(i), direction: 'up' as const, price: '10' } })),
      ...Array.from({ length: 6 }, (_, i) => ({ kind: 'price' as const, at: tieAt, data: { kind: 'price' as const, level: `tie-${i}`, direction: 'up' as const, price: '10' } })),
    ];
    activity.recordHistorical(bot, events, 'prof-page');
    const query = { environment: 'demo' as const, symbol: 'SOLUSDT', size: 200 };
    const first = activity.history(['prof-page'], query);
    assert.equal(first.count, 205);
    assert.equal(first.entries.length, 200);
    assert.ok(first.next);
    // The cursor sits inside the tie group (same `at` for rows 200..205).
    assert.equal(first.next.split(':')[0], String(tieAt));
    const second = activity.history(['prof-page'], { ...query, cursor: first.next });
    assert.equal(second.entries.length, 5);
    assert.equal(second.next, undefined);
    const ids = [...first.entries, ...second.entries].map(entry => entry.id);
    assert.equal(new Set(ids).size, 205, 'no entry repeats across pages');
    assert.ok(second.entries.every(entry => entry.at === tieAt), 'the rest of the tie group lands on page 2');
  } finally { store.close(); }
});

test('M08 markersByDay aggregates tier/reached/sale independent of cursor and profile', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'bot-mark', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const day1 = Date.parse('2026-01-02T15:00:00Z'); // 2026-01-02 en Chile
    const day2 = Date.parse('2026-01-03T15:00:00Z'); // 2026-01-03 en Chile
    activity.recordHistorical(bot, [
      { kind: 'price', at: day1, data: { kind: 'price', level: '5', direction: 'up', price: '10' } },
      { kind: 'tier', at: day1 + 1000, data: { kind: 'tier', tierIndex: 0, orderId: 9, stopPrice: '10.5', fallback: false } },
      { kind: 'reached', at: day2, data: { kind: 'reached', tierIndex: 0, peakPrice: '11', buyPrice: '10', observedVia: 'live' } },
      { kind: 'sale', at: day2 + 1000, data: { kind: 'sale', orderId: 10, trailing: false, market: false } },
    ], 'prof-mark');
    const query = { environment: 'demo' as const, symbol: 'SOLUSDT', size: 2, markers: true };
    const first = activity.history(['prof-mark'], query);
    assert.deepEqual(first.markersByDay, [
      { day: '2026-01-02', count: 1 },
      { day: '2026-01-03', count: 2 },
    ]);
    const second = activity.history(['prof-mark'], { ...query, cursor: first.next });
    assert.deepEqual(second.markersByDay, first.markersByDay, 'aggregate does not depend on the page');
    const ranged = activity.history(['prof-mark'], { ...query, from: '2026-01-03', to: '2026-01-03' });
    assert.deepEqual(ranged.markersByDay, [{ day: '2026-01-03', count: 2 }]);
    const unrequested = activity.history(['prof-mark'], { environment: 'demo', symbol: 'SOLUSDT', size: 2 });
    assert.equal(unrequested.markersByDay, undefined, 'aggregate is opt-in for compatibility');
    const otherProfile = activity.history(['prof-other'], query);
    assert.deepEqual(otherProfile.markersByDay, []);
  } finally { store.close(); }
});

test('M09 seq is scoped by profile and duplicates do not burn sequence numbers', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'shared-bot', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const event = (at: number, level: string) => ({ kind: 'price' as const, at, data: { kind: 'price' as const, level, direction: 'up' as const, price: '10' } });
    activity.recordHistorical(bot, [event(1000, '1')], 'prof-a');
    activity.recordHistorical(bot, [event(1000, '1')], 'prof-b');
    activity.recordHistorical(bot, [event(1000, '1')], 'prof-a'); // duplicate emission
    activity.recordHistorical(bot, [event(2000, '2')], 'prof-a');
    activity.recordHistorical(bot, [event(2000, '2')], 'prof-b');
    const a = activity.history(['prof-a'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 });
    const b = activity.history(['prof-b'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 });
    assert.deepEqual(a.entries.map(entry => entry.seq), [1, 2]);
    assert.deepEqual(b.entries.map(entry => entry.seq), [1, 2]);
  } finally { store.close(); }
});

test('M09 a failed direct recordHistorical rolls back inserts and the cap counter', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'bot-rb', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.throws(() => activity.recordHistorical(bot, [
      { kind: 'price', at: 1000, data: { kind: 'price', level: '1', direction: 'up', price: '10' } },
      { kind: 'tier', at: 2000, data: { kind: 'tier', tierIndex: 0, orderId: 9, fallback: false, circular } as never },
    ], 'prof-rb'));
    assert.equal(activity.history(['prof-rb'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 }).count, 0);
  } finally { store.close(); }
});

test('M09 exact 180-day boundary is kept and history(now) filters with the same reference', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'bot-age', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const now = Date.parse('2026-07-01T15:00:00Z');
    const day = 86_400_000;
    const event = (at: number, level: string) => ({ kind: 'price' as const, at, data: { kind: 'price' as const, level, direction: 'up' as const, price: '10' } });
    activity.recordHistorical(bot, [event(now - 180 * day - 1000, 'old')], 'prof-age9', now - 180 * day - 1000);
    activity.recordHistorical(bot, [event(now - 180 * day, 'edge')], 'prof-age9', now - 180 * day);
    activity.recordHistorical(bot, [event(now, 'new')], 'prof-age9', now); // triggers prune at cutoff = now-180d
    const read = activity.history(['prof-age9'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 }, now);
    assert.deepEqual(read.entries.map(entry => entry.kind === 'price' ? entry.level : ''), ['edge', 'new'], 'received exactly at cutoff is kept (strict <)');
    const future = activity.history(['prof-age9'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 }, now + 181 * day);
    assert.equal(future.count, 0);
    assert.equal(future.coverage.truncated, true);
  } finally { store.close(); }
});

test('M09 cap never exceeds 100000 across restarts with blocks under 100', () => {
  const directory = mkdtempSync(join(tmpdir(), 'spot-m09-'));
  const path = join(directory, 'state.sqlite');
  const bot = { id: 'bot-cap9', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
  const base = Date.now();
  const event = (i: number) => ({ kind: 'tier' as const, at: base + i * 1000, data: { kind: 'tier' as const, tierIndex: 0, orderId: 5000 + i, stopPrice: '99', fallback: false } });
  try {
    let store = new Store(path);
    store.protectionActivity.recordHistorical(bot, Array.from({ length: 99_990 }, (_, i) => event(i)), 'prof-cap9', base);
    assert.equal(store.protectionActivity.history(['prof-cap9'], { environment: 'demo', symbol: 'SOLUSDT', size: 1 }, base).count, 99_990);
    store.close();
    for (let round = 0; round < 3; round++) {
      store = new Store(path);
      const start = 99_990 + round * 5;
      store.protectionActivity.recordHistorical(bot, Array.from({ length: 5 }, (_, i) => event(start + i)), 'prof-cap9', base + 99_990_000 + round * 10_000);
      const count = store.protectionActivity.history(['prof-cap9'], { environment: 'demo', symbol: 'SOLUSDT', size: 1 }, base + 100_000_000).count;
      assert.ok(count <= 100_000, `round ${round}: count ${count} must never exceed the cap after commit`);
      store.close();
    }
    store = new Store(path);
    assert.equal(store.protectionActivity.history(['prof-cap9'], { environment: 'demo', symbol: 'SOLUSDT', size: 1 }, base + 100_000_000).count, 100_000);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// M09: the known per-profile count that pruneHistory trusts (instead of COUNT(*)
// per insert) is seeded once per open for DBs predating the count triggers, kept
// exact by direct-SQL writers (profile transfer), and rolled back with failed writes.
test('M09 known count is seeded for legacy DBs and tracks direct-SQL writers and rollback', () => {
  const directory = mkdtempSync(join(tmpdir(), 'spot-m09-count-'));
  const path = join(directory, 'state.sqlite');
  const bot = { id: 'bot-count9', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
  const event = (i: number) => ({ kind: 'price' as const, at: 1_000_000 + i * 1000, data: { kind: 'price' as const, level: String(i), direction: 'up' as const, price: '10' } });
  const countKey = 'protection_history_count:prof-count9';
  let store: Store | undefined;
  const knownCount = () => {
    const row = store!.db.prepare('SELECT value FROM settings WHERE key=?').get(countKey) as { value: string } | undefined;
    return row ? Number(JSON.parse(String(row.value))) : undefined;
  };
  try {
    store = new Store(path);
    store.protectionActivity.recordHistorical(bot, [event(0), event(1)], 'prof-count9', 1_000_000);
    assert.equal(knownCount(), 2);
    store.close(); store = undefined;
    // Simulate a DB written before the count triggers existed: no triggers, no keys.
    store = new Store(path);
    store.db.exec(`DROP TRIGGER IF EXISTS protection_history_count_ins; DROP TRIGGER IF EXISTS protection_history_count_del; DROP TRIGGER IF EXISTS protection_history_count_upd; DELETE FROM settings WHERE key LIKE 'protection_history_count:%'`);
    store.close(); store = undefined;
    store = new Store(path); // construction must reseed the count exactly once
    assert.equal(knownCount(), 2, 'legacy profile count is seeded on open');
    // A direct-SQL writer (profile-transfer style insert) keeps the counter exact.
    store.db.prepare(`INSERT INTO protection_history_events(profile_id,environment,symbol,bot_id,seq,at,received_at,day,kind,tier_index,order_id,dedupe_key,data) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run('prof-count9', 'demo', 'SOLUSDT', 'bot-count9', 3, 1_002_000, 1_000_000, '1969-12-31', 'price', null, null, 'price:bot-count9:1002000:direct:up', JSON.stringify({ kind: 'price', level: 'direct', direction: 'up', price: '10' }));
    assert.equal(knownCount(), 3, 'direct-SQL insert increments the known count');
    // A failed recordHistorical rolls back inserts and the counter together.
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.throws(() => store!.protectionActivity.recordHistorical(bot, [
      { kind: 'price', at: 1_003_000, data: { kind: 'price', level: '3', direction: 'up', price: '10' } },
      { kind: 'tier', at: 1_004_000, data: { kind: 'tier', tierIndex: 0, orderId: 9, fallback: false, circular } as never },
    ], 'prof-count9', 1_000_000));
    assert.equal(knownCount(), 3, 'rollback restores the known count');
    const read = store.protectionActivity.history(['prof-count9'], { environment: 'demo', symbol: 'SOLUSDT', size: 50 }, 1_000_000);
    assert.equal(read.count, 3);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('M36b consecutive tier-history pages do not repeat the global count; revision, scope and retention-age changes recalculate', () => {
  const store = new Store(':memory:');
  try {
    const activity = store.protectionActivity;
    const bot = { id: 'bot-m36b', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const base = Date.parse('2026-01-02T15:00:00Z');
    const price = (i: number) => ({ kind: 'price' as const, at: base + i * 1000, data: { kind: 'price' as const, level: String(i), direction: 'up' as const, price: '10' } });
    const tier = (i: number) => ({ kind: 'tier' as const, at: base + i * 1000, data: { kind: 'tier' as const, tierIndex: 0, orderId: 900 + i, stopPrice: '99', fallback: false } });
    activity.recordHistorical(bot, [price(0), price(1), tier(2), price(3), tier(4)], 'prof-m36', base);

    let globalCounts = 0;
    const originalPrepare = store.db.prepare.bind(store.db);
    (store.db as { prepare: unknown }).prepare = (...args: unknown[]) => {
      if (String(args[0]).includes('COUNT(*)') && String(args[0]).includes('protection_history_events')) globalCounts++;
      return (originalPrepare as (...a: unknown[]) => unknown)(...args);
    };
    const query = { environment: 'demo' as const, symbol: 'SOLUSDT', size: 2, markers: true };
    const first = activity.history(['prof-m36'], query, base + 10_000);
    assert.equal(first.count, 5);
    assert.deepEqual(first.markersByDay, [{ day: '2026-01-02', count: 2 }]);
    assert.equal(first.entries.length, 2);
    assert.ok(globalCounts > 0, 'the first page computes the global aggregates');
    const afterFirst = globalCounts;

    const second = activity.history(['prof-m36'], { ...query, cursor: first.next }, base + 20_000);
    assert.equal(globalCounts, afterFirst, 'a consecutive page with the same revision and scope does not repeat the global COUNT/markers');
    assert.equal(second.count, 5, 'the memoized count is reported on later pages');
    assert.deepEqual(second.markersByDay, first.markersByDay);
    assert.equal(second.entries.length, 2);
    const third = activity.history(['prof-m36'], { ...query, cursor: second.next }, base + 30_000);
    assert.equal(globalCounts, afterFirst, 'further pages also reuse the memoized aggregates');
    const pagedIds = [...first.entries, ...second.entries, ...third.entries].map(entry => entry.id);
    assert.equal(pagedIds.length, 5);
    assert.equal(new Set(pagedIds).size, 5, 'cursor reproducibility is preserved: no repeats across memoized pages');
    assert.equal(new Set([first.next, second.next].filter(Boolean)).size, 2);

    // A different scope (symbol, then profile) is a different memo entry and recalculates.
    const otherSymbol = activity.history(['prof-m36'], { ...query, symbol: 'BTCUSDT' }, base + 40_000);
    assert.equal(otherSymbol.count, 0);
    assert.ok(globalCounts > afterFirst, 'changing the symbol scope recalculates');
    const afterSymbol = globalCounts;
    const otherProfile = activity.history(['prof-other'], query, base + 40_000);
    assert.equal(otherProfile.count, 0, 'another profile still sees none of prof-m36 events');
    assert.ok(globalCounts > afterSymbol, 'changing the profile scope recalculates');

    // A data revision change (new historical event) recalculates the same scope.
    activity.recordHistorical(bot, [price(5)], 'prof-m36', base + 50_000);
    const afterRevision = globalCounts;
    const revised = activity.history(['prof-m36'], query, base + 60_000);
    assert.equal(revised.count, 6, 'the new event is counted after the revision change');
    assert.ok(globalCounts > afterRevision, 'a revision change recalculates instead of serving the stale memo');
    const afterRevised = globalCounts;
    const revisedSecond = activity.history(['prof-m36'], { ...query, cursor: revised.next }, base + 70_000);
    assert.equal(globalCounts, afterRevised, 'pages of the new revision are memoized again');
    assert.equal(revisedSecond.count, 6);

    // Retention-age expiry: seeded rows age out of the 180-day window without any write.
    const agedBot = { id: 'bot-age-m36', environment: 'demo', config: { symbol: 'SOLUSDT' } } as Bot;
    const day = 86_400_000, ageQuery = { environment: 'demo' as const, symbol: 'SOLUSDT', size: 50 };
    activity.recordHistorical(agedBot, [price(0)], 'prof-age-m36', base);
    activity.recordHistorical(agedBot, [{ ...price(1), at: base + 1000 }], 'prof-age-m36', base + 10 * day);
    const fresh = activity.history(['prof-age-m36'], ageQuery, base + 179 * day);
    assert.equal(fresh.count, 2);
    const afterFresh = globalCounts;
    const boundary = activity.history(['prof-age-m36'], ageQuery, base + 180 * day);
    assert.equal(boundary.count, 2, 'a row received exactly at the cutoff is still counted');
    assert.equal(globalCounts, afterFresh, 'the memo is still valid at the exact expiry instant');
    const aged = activity.history(['prof-age-m36'], ageQuery, base + 180 * day + 1);
    assert.equal(aged.count, 1, 'past the known age-expiry instant the aged-out row is recalculated away');
    assert.ok(globalCounts > afterFresh, 'crossing the retention-age expiry recalculates');
    assert.equal(aged.coverage.truncated, true);
    const backInTime = activity.history(['prof-age-m36'], ageQuery, base + 179 * day);
    assert.equal(backInTime.count, 2, 'a read with an earlier now than the memo computation recalculates instead of reusing it');
  } finally { store.close(); }
});
