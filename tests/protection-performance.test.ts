import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { BinanceError } from '../server/binance';
import type { Bot, BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
function fixture(){const store=new Store(':memory:'),gateway=new Demo(store);return {store,gateway,engine:new Engine(store,gateway)};}

test('fixed stop is sent even when the quote endpoint is unavailable',async()=>{
  const {store,gateway,engine}=fixture();
  try{
    const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');
    let quoteReads=0;gateway.ticker=async()=>{quoteReads++;throw new BinanceError(-1001);};
    const place=gateway.place.bind(gateway);let exits=0;
    gateway.place=async params=>{assert.equal(quoteReads,0);exits++;return place(params);};
    await engine.reconcile();
    assert.equal(exits,1);assert.equal(store.bot(bot.id).exitOrder?.type,'STOP_LOSS');
    assert.equal(store.bot(bot.id).tradingDisabled,true);
  }finally{store.close();}
});

test('restart resumes protection from a confirmed filled purchase without another BUY lookup',async()=>{
  const {store,gateway,engine}=fixture();
  try{
    const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');
    const fills=gateway.fills.bind(gateway);gateway.fills=async()=>{throw new BinanceError(-1001);};
    await engine.reconcile();const pending=store.bot(bot.id);
    assert.equal(pending.status,'EXIT_CREATING');assert.match(pending.error!,/SIN PROTECCI/);
    assert.equal(pending.entryOrder?.status,'FILLED');assert.ok(pending.entryConfirmedAt);
    gateway.fills=fills;const order=gateway.order.bind(gateway);
    gateway.order=async(symbol,id)=>{assert.notEqual(id,bot.entryClientId);return order(symbol,id);};
    await new Engine(store,gateway).reconcile();
    assert.equal(store.bot(bot.id).exitOrder?.side,'SELL');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
  }finally{store.close();}
});

test('stream events received during a batch move every affected robot ahead of ordinary checks',async()=>{
  const {store,gateway,engine}=fixture();
  let release=()=>{};
  try{
    const bots=[];for(let i=0;i<4;i++)bots.push(await engine.create(config,randomUUID()));
    const order=gateway.order.bind(gateway),seen:string[]=[];
    let entered=()=>{};const ready=new Promise<void>(resolve=>{entered=resolve;});
    const held=new Promise<void>(resolve=>{release=resolve;});
    gateway.order=async(symbol,id)=>{seen.push(id);if(seen.length===1){entered();await held;}return order(symbol,id);};
    const checking=engine.reconcile();await ready;
    await engine.reconcile(bots[2].entryClientId);await engine.reconcile(bots[3].entryClientId);
    release();await checking;
    // Drain the scheduled recovery pass before closing SQLite.
    await new Promise(resolve=>setImmediate(resolve));await engine.exclusive(async()=>{});
    assert.deepEqual(seen.slice(0,4),[bots[0],bots[2],bots[3],bots[1]].map(bot=>bot.entryClientId));
  }finally{release();store.close();}
});

test('a known unprotected purchase is processed before a previously protected position',async()=>{
  const {store,gateway,engine}=fixture();
  try{
    const protectedBot=await engine.create(config,randomUUID());await gateway.inject(protectedBot.entryClientId,'filled');await engine.reconcile();
    const pending=await engine.create({...config,symbol:'ETHUSDT'},randomUUID());await gateway.inject(pending.entryClientId,'filled');
    const confirmed=store.bot(pending.id);confirmed.entryOrder=await gateway.order('ETHUSDT',pending.entryClientId);confirmed.entryConfirmedAt=new Date().toISOString();confirmed.status='ENTRY_FILLED';store.save(confirmed);
    const order=gateway.order.bind(gateway);
    gateway.order=async(symbol,id)=>{if(id===protectedBot.exitClientId)assert.ok(store.bot(pending.id).exitOrder);return order(symbol,id);};
    await engine.reconcile();assert.ok(store.bot(pending.id).exitOrder);
  }finally{store.close();}
});

// M09: with the profile already at the 100000 cap, a few single inserts must cost
// O(inserted), not O(cap): pruneHistory must not recount the whole profile on every
// insert. Measured before the fix (2026-12-29, this machine, file DB): 50 single
// inserts at the cap issued 50 full COUNT(*) recounts over 100000 rows in 5865ms;
// after the fix the known per-profile count is maintained transactionally (triggers,
// like the M36 revision), so the same 50 inserts issue 0 recounts (3827ms, the rest
// being the per-call COMMIT fsync, unchanged) and only the age probe plus one
// oldest-row deletion per insert. The cap stays exact and seq continues.
test('M09 few inserts at the 100000 cap do no full recount per insert', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'spot-m09-perf-'));
  const path = join(directory, 'state.sqlite');
  const bot = { id: 'bot-perf-cap', environment: 'demo', config: { symbol: 'BTCUSDT' } } as Bot;
  const profileId = 'prof-perf-cap';
  const base = Date.now();
  const tierEvent = (orderId: number, at: number) => ({ kind: 'tier' as const, at, data: { kind: 'tier' as const, tierIndex: 0, orderId, stopPrice: '99', fallback: false } });
  let store: Store | undefined;
  try {
    store = new Store(path);
    // Fill the profile exactly to the cap in one bulk write, then restart.
    store.protectionActivity.recordHistorical(bot, Array.from({ length: 100_000 }, (_, i) => tierEvent(i, base + i * 1000)), profileId, base);
    assert.equal((store.db.prepare('SELECT COUNT(*) AS n FROM protection_history_events WHERE profile_id=?').get(profileId) as { n: number }).n, 100_000);
    store.close(); store = undefined;
    store = new Store(path);

    let recounts = 0, statements = 0;
    const originalPrepare = store.db.prepare.bind(store.db);
    (store.db as { prepare: unknown }).prepare = (...args: unknown[]) => {
      const sql = String(args[0]);
      statements++;
      if (sql.startsWith('SELECT COUNT(*)') && sql.includes('FROM protection_history_events WHERE profile_id=?')) recounts++;
      return (originalPrepare as (...a: unknown[]) => unknown)(...args);
    };
    const few = 50;
    const startedAt = Date.now();
    for (let i = 0; i < few; i++) {
      store.protectionActivity.recordHistorical(bot, [tierEvent(100_000 + i, base + 100_000_000 + i * 1000)], profileId, base + 100_000_000 + i * 1000);
    }
    const elapsedMs = Date.now() - startedAt;
    t.diagnostic(`M09 at-cap cost: ${few} single inserts -> ${recounts} full recount(s), ${statements} prepared statement(s), ${elapsedMs}ms`);
    assert.equal(recounts, 0, 'no COUNT(*) over the whole profile per insert at the cap');
    assert.ok(statements <= few * 20, `${few} inserts at the cap prepared ${statements} statements (expected O(inserted), got ${statements})`);

    // The cap is still exact, the oldest rows were the ones pruned, and seq continues.
    const count = (originalPrepare('SELECT COUNT(*) AS n FROM protection_history_events WHERE profile_id=?').get(profileId) as { n: number }).n;
    assert.equal(count, 100_000);
    const oldestOrder = (originalPrepare('SELECT MIN(order_id) AS n FROM protection_history_events WHERE profile_id=?').get(profileId) as { n: number }).n;
    assert.equal(oldestOrder, few, 'exactly the first `few` oldest rows were pruned, one per insert');
    const newestSeq = (originalPrepare('SELECT seq AS n FROM protection_history_events WHERE profile_id=? AND order_id=?').get(profileId, 100_000 + few - 1) as { n: number }).n;
    assert.equal(newestSeq, 100_000 + few, 'seq per profile continues without duplicates burning numbers');
    const read = store.protectionActivity.history([profileId], { environment: 'demo', symbol: 'BTCUSDT', size: 1 }, base + 200_000_000);
    assert.equal(read.count, 100_000);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
