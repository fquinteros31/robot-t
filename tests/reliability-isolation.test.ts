import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { withReadBudget, ReadBudgetError } from '../server/read-budget';
import { BinanceError } from '../server/binance';
import { chileToUtc } from '../shared/schedule';
import type { Bot, BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
const due=Date.parse(chileToUtc('2026-10-21T10:30:00'));
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const gate=()=>{let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};};
function fixture(){const store=new Store(':memory:'),gateway=new Demo(store);let now=due-60_000;const engine=new Engine(store,gateway,()=>now);return {store,gateway,engine,time:(value:number)=>{now=value;}};}

test('64 scheduled entries continue around one stalled POST with no duplicate entry intents',async()=>{
 const f=fixture(),hold=gate(),place=f.gateway.place.bind(f.gateway);let calls=0,active=0,max=0,running:Promise<void>|undefined;
 f.gateway.place=async params=>{calls++;active++;max=Math.max(max,active);try{if(calls===1)await hold.promise;return await place(params);}finally{active--;}};
 try{
  for(let i=0;i<64;i++)await f.engine.create({...config,scheduledLocal:'2026-10-21T10:30:00'},randomUUID());
  f.time(due);running=f.engine.runScheduled();for(let i=0;i<30&&calls<64;i++)await turn();
  assert.equal(calls,64);assert.equal(f.store.bots().filter(b=>b.status==='ENTRY_PENDING').length,63);assert.ok(max<=8);
  hold.release();await running;await f.engine.runScheduled();assert.equal(calls,64);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,64);
 }finally{hold.release();await running;f.store.close();}
});

test('an unrelated stalled order monitor cannot delay protection of a new scheduled purchase',async()=>{
 const f=fixture(),hold=gate();let checking:Promise<void>|undefined;
 try{
  const old=await f.engine.create(config,randomUUID());await f.gateway.inject(old.entryClientId,'filled');await f.engine.reconcile();
  const fresh=await f.engine.create({...config,symbol:'ETHUSDT',scheduledLocal:'2026-10-21T10:30:00'},randomUUID());
  const order=f.gateway.order.bind(f.gateway),place=f.gateway.place.bind(f.gateway);
  f.gateway.order=async(symbol,id,...args)=>{if(id===f.store.bot(old.id).exitClientId)await hold.promise;return order(symbol,id,...args);};
  f.gateway.place=async params=>{const accepted=await place(params);if(params.side==='BUY'&&params.symbol==='ETHUSDT'){await f.gateway.inject(params.newClientOrderId,'filled');return (await order(params.symbol,params.newClientOrderId))!;}return accepted;};
  checking=f.engine.reconcile();await turn();f.time(due);await f.engine.runScheduled();
  assert.equal(f.store.bot(fresh.id).exitOrder?.side,'SELL');assert.equal(f.store.bot(fresh.id).tradingDisabled,true);
 }finally{hold.release();await checking;f.store.close();}
});

test('stopping during a scheduled POST preserves the stop flag and does not block another robot',async()=>{
 const f=fixture(),hold=gate(),place=f.gateway.place.bind(f.gateway);let running:Promise<void>|undefined,stopping:Promise<unknown>|undefined;
 f.gateway.place=async params=>{if(params.symbol==='BTCUSDT'&&params.side==='BUY')await hold.promise;return place(params);};
 try{
  const first=await f.engine.create({...config,scheduledLocal:'2026-10-21T10:30:00'},randomUUID()),second=await f.engine.create({...config,symbol:'ETHUSDT',scheduledLocal:'2026-10-21T10:30:00'},randomUUID());
  f.time(due);running=f.engine.runScheduled();await turn();stopping=f.engine.cancel(first.id);await turn();
  assert.equal(f.store.bot(second.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(first.id).userStopRequested,true);
  hold.release();await running;await stopping;assert.equal(f.store.bot(first.id).status,'CANCELLED');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
 }finally{hold.release();await running;await stopping;f.store.close();}
});

test('preflight exposes ready/error per symbol and submits no order before due time',async()=>{
 const f=fixture(),ticker=f.gateway.ticker.bind(f.gateway);
 f.gateway.ticker=async symbol=>{if(symbol==='BTCUSDT')throw new BinanceError(-1001);return ticker(symbol);};
 try{
  const first=await f.engine.create({...config,scheduledLocal:'2026-10-21T10:30:00'},randomUUID()),second=await f.engine.create({...config,symbol:'ETHUSDT',scheduledLocal:'2026-10-21T10:30:00'},randomUUID());
  f.engine.prepareScheduled();await turn();await turn();f.engine.prepareScheduled();
  assert.equal(f.store.bot(first.id).preparation?.status,'error');assert.equal(f.store.bot(second.id).preparation?.status,'ready');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
 }finally{f.store.close();}
});

test('live snapshots exclude completed history and refresh after direct local writes',()=>{
 const store=new Store(':memory:');const record={id:'active',environment:'demo',status:'ENTRY_PENDING',config,entrySubmitted:true,tradingDisabled:false} as Bot;
 try{
  store.db.prepare('INSERT INTO bots VALUES(?,?)').run(record.id,JSON.stringify(record));
  for(let i=0;i<1000;i++)store.db.prepare('INSERT INTO bots VALUES(?,?)').run(`old-${i}`,JSON.stringify({...record,id:`old-${i}`,status:'COMPLETED',error:'x'.repeat(1000)}));
  const first=store.liveBots();assert.equal(first.length,1);first[0].status='ERROR';assert.equal(store.liveBots()[0].status,'ENTRY_PENDING');
  store.db.prepare('UPDATE bots SET data=? WHERE id=?').run(JSON.stringify({...record,status:'CANCELLED'}),record.id);assert.equal(store.liveBots().length,0);assert.equal(store.bots().length,1001);
 }finally{store.close();}
});

test('a read budget bounds a hung prerequisite without waiting for an unresponsive loader',async()=>{
 await assert.rejects(withReadBudget(15,()=>new Promise<void>(()=>{})),ReadBudgetError);
 assert.equal(await withReadBudget(100,async()=>42),42);
});

test('live revision ignores secondary writes and invalidates on bot writes and rollbacks',()=>{
 const store=new Store(':memory:');
 const record={id:'pending',environment:'demo',status:'COMPLETED',config,secondOpportunityPending:true} as Bot;
 try{
  const revision=()=>Number(store.db.prepare('SELECT revision FROM bot_revision WHERE id=1').get()!.revision);
  const before=revision();store.set('background-cache',{value:1});assert.equal(revision(),before);
  store.db.prepare('INSERT INTO bots VALUES(?,?)').run(record.id,JSON.stringify(record));assert.ok(revision()>before);
  assert.equal(store.liveBots().length,0);assert.equal(store.secondOpportunityBots()[0].id,record.id);
  const saved=revision();assert.throws(()=>store.transaction(()=>{store.db.prepare('DELETE FROM bots WHERE id=?').run(record.id);throw new Error('rollback');}));
  assert.equal(revision(),saved);assert.equal(store.secondOpportunityBots().length,1);
  store.db.prepare('UPDATE bots SET data=? WHERE id=?').run(JSON.stringify({...record,status:'ENTRY_PENDING',secondOpportunityPending:false}),record.id);
  assert.equal(store.liveBots().length,1);assert.equal(store.secondOpportunityBots().length,0);
 }finally{store.close();}
});
