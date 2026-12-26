import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { simulateBacktestDay } from '../server/backtest';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopMaxBuys:2,loopEntryTimeoutSeconds:60,loopActivationDropPercent:-5,cancelDropPercent:1};

test('repetition CSV accepts both signs for the same drop',()=>{
  const now=new Date().toISOString();
  const csv=exportPresetsCsv([{id:randomUUID(),sortOrder:1,environment:'demo',config,createdAt:now,updatedAt:now}]);
  const rows=csv.split('\r\n').map(row=>row.split(','));
  const drop=rows[0].indexOf('"activar_despues_caida_pct"');
  assert.equal(rows[1][drop],'"5"');
  rows[1][drop]='"-5"';
  assert.equal(importPresetsCsv(rows.map(row=>row.join(',')).join('\r\n'))[0].config.loopActivationDropPercent,-5);
});
async function fixture(extra:Partial<BotConfig>={}){
  const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-10T13:30:00Z');const engine=new Engine(store,gateway,()=>now),id=randomUUID(),at=new Date(now).toISOString(),c={...config,...extra};
  const fills=gateway.fills.bind(gateway);gateway.fills=async(symbol,orderId)=>(await fills(symbol,orderId)).map(fill=>({...fill,time:now}));
  store.savePreset({id,sortOrder:1,environment:'demo',config:c,loopEnabled:true,createdAt:at,updatedAt:at});const first=await engine.create(c,randomUUID(),id);
  return {store,gateway,engine,id,first,price:(value:string)=>store.set('demo-price-BTCUSDT',value),advance:(ms:number)=>{now+=ms;},clock:()=>now,settle:async()=>{await new Promise<void>(r=>setImmediate(r));await engine.exclusive(async()=>{});}};
}
test('waits without a BUY and preserves the submitted trailing beyond the original wait deadline',async()=>{
  const f=await fixture();try{
    assert.equal(f.first.status,'WAITING_DROP');assert.equal(f.first.entrySubmitted,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
    f.price('62000');f.advance(10_000);await f.engine.runPursuits();assert.equal(f.store.bot(f.first.id).status,'WAITING_DROP');
    f.price('61000');f.advance(10_000);await f.engine.runPursuits();const bot=f.store.bot(f.first.id);assert.equal(bot.status,'ENTRY_PENDING');assert.equal(bot.entryOrder?.side,'BUY');assert.equal(bot.cancellationReferencePrice,'61000');assert.equal(bot.startedAt,f.first.startedAt);assert.equal(bot.entryAttemptStartedAt,new Date(f.clock()).toISOString());assert.equal(bot.entryParams?.trailingDelta,'200');assert.equal(bot.loopBuyCount,0);
    assert.equal(f.store.bots().length,1);f.advance(40_000);await f.engine.runPursuits();await f.settle();assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.bots().length,1);f.advance(300_000);await f.engine.reconcile();assert.equal(f.store.bot(bot.id).entryOrder?.status,'NEW');assert.equal(f.store.bots().length,1);
  }finally{f.store.close();}
});
test('time window restarts waiting drop with fresh reference without orders or purchase count',async()=>{
  const f=await fixture();try{f.price('62000');f.advance(60_000);await f.engine.runPursuits();await f.settle();const next=f.store.bots().find(b=>b.id!==f.first.id)!;assert.equal(next.status,'WAITING_DROP');assert.equal(next.dropReferencePrice,'62000');assert.equal(next.loopBuyCount,0);assert.equal(next.generalStartedAt,f.first.generalStartedAt);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);}finally{f.store.close();}
});
test('scheduled repetition starts its drop wait at the scheduled time without prematurely sending a BUY',async()=>{
  const f=await fixture({scheduledLocal:'2026-10-10T10:30:10'});try{assert.equal(f.first.status,'SCHEDULED');f.advance(10_000);await f.engine.runScheduled();const waiting=f.store.bot(f.first.id);assert.equal(waiting.status,'WAITING_DROP');assert.equal(waiting.generalStartedAt,new Date(f.clock()).toISOString());assert.equal(waiting.entrySubmitted,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);f.price('61000');await f.engine.runPursuits();assert.equal(f.store.bot(f.first.id).status,'ENTRY_PENDING');}finally{f.store.close();}
});
test('selling starts another drop wait after cooldown; final purchase preserves SELL and stops new attempts',async()=>{
  const f=await fixture({loopBuyWaitMinutes:1});try{
    f.price('61000');await f.engine.runPursuits();await f.gateway.inject(f.first.entryClientId,'filled');await f.engine.reconcile();const first=f.store.bot(f.first.id);assert.equal(first.loopBuyCount,1);await f.gateway.inject(first.exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.store.bots().length,1);
    f.advance(60_000);await f.engine.runLoopRestarts();const next=f.store.bots().find(b=>b.id!==first.id)!;assert.equal(next.status,'WAITING_DROP');assert.equal(next.loopBuyCount,1);assert.equal(next.dropReferencePrice,'61000');f.price('57900');await f.engine.runPursuits();await f.gateway.inject(next.entryClientId,'filled');await f.engine.reconcile();assert.equal(f.store.preset(f.id).loopEnabled,false);assert.equal(f.store.bot(next.id).exitOrder?.side,'SELL');assert.equal(f.store.bot(next.id).loopBuyCount,2);
  }finally{f.store.close();}
});
test('service recovery keeps reference, while stop during activation validation prevents any BUY',async()=>{
  const f=await fixture();try{
    f.price('62000');const recovered=new Engine(f.store,f.gateway,f.clock);await recovered.runPursuits();assert.equal(f.store.bot(f.first.id).dropReferencePrice,'64250');
    let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;}),symbolInfo=f.gateway.symbolInfo.bind(f.gateway);
    f.gateway.symbolInfo=async(symbol)=>{entered();await new Promise<void>(r=>{release=r;});return symbolInfo(symbol);};f.price('61000');const activation=recovered.runPursuits();await ready;recovered.requestStop(f.first.id);assert.equal(f.store.bot(f.first.id).status,'CANCELLED');release();await activation;
    assert.equal(f.store.bot(f.first.id).status,'CANCELLED');assert.equal(f.store.preset(f.id).loopEnabled,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.store.close();}
});
test('general expiry and validation beyond attempt window cannot start a BUY',async()=>{
  const f=await fixture({cancelAfterMinutes:1});try{f.price('61000');const symbolInfo=f.gateway.symbolInfo.bind(f.gateway);f.gateway.symbolInfo=async(symbol)=>{f.advance(60_000);return symbolInfo(symbol);};await f.engine.runPursuits();assert.equal(f.store.bot(f.first.id).status,'CANCELLED');assert.equal(f.store.preset(f.id).loopEnabled,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);}finally{f.store.close();}
});
test('negative drop setting roundtrips CSV, old CSV remains accepted, and normal robots reject it',()=>{
  const store=new Store(':memory:');try{const at=new Date().toISOString(),preset={id:randomUUID(),sortOrder:1,environment:'demo' as const,config,createdAt:at,updatedAt:at};const csv=exportPresetsCsv([preset]);assert.equal(importPresetsCsv(csv)[0].config.loopActivationDropPercent,-5);const rows=csv.split('\r\n').map(r=>r.split(','));const index=rows[0].findIndex(v=>v==='"activar_despues_caida_pct"');for(const row of rows)row.splice(index,1);assert.equal(importPresetsCsv(rows.map(r=>r.join(',')).join('\r\n'))[0].config.loopActivationDropPercent,undefined);for(const value of [0,5,-100,-101])assert.throws(()=>configSchema.parse({...config,loopActivationDropPercent:value}));assert.throws(()=>configSchema.parse({...config,loop:false}));assert.equal(configSchema.parse(config).loopActivationDropPercent,-5);}finally{store.close();}
});
test('historical simulation waits for drop on each attempt, then trailing; shared window prevents late activation',()=>{
  const start=Date.parse('2026-10-10T13:30:00Z'),row=(second:number,price:number)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999});
  const result=simulateBacktestDay({...config,entryTrailingPercent:1,exitMode:'stop'},[row(0,100),row(1,101),row(10,95),row(11,96),row(12,94),row(13,95),row(20,89),row(21,90)],'2026-10-10',start,start+22_000);
  assert.equal(result.trades.length,2);assert.equal(result.trades[0].entryTime,start+11_000);assert.equal(result.trades[1].entryTime,start+21_000);assert.equal(result.events.filter(e=>e.kind==='activation').length,2);
  const expired=simulateBacktestDay(config,[row(0,100),row(60,95),row(61,97)],'2026-10-10',start,start+62_000);assert.equal(expired.trades.length,0);
});

 test('repeat applies percentage Activation Price after the optional drop wait',async()=>{
  const f=await fixture({activationMode:'percent',activationValue:1});try{
   assert.equal(f.first.status,'WAITING_DROP');
   f.price('61000');await f.engine.runPursuits();
   assert.equal(f.store.bot(f.first.id).entryParams?.stopPrice,'61610');
  }finally{f.store.close();}
 });
 test('historical repeat requires Activation Price after the optional drop',()=>{
  const start=Date.parse('2026-10-10T13:30:00Z');
  const rows=[100,95,96,97].map((price,i)=>({time:start+i*1000,open:price,high:price,low:price,close:price,closeTime:start+i*1000+999}));
  const result=simulateBacktestDay({...config,entryTrailingPercent:1,activationMode:'percent',activationValue:1},rows,'2026-10-10',start,start+4000);
  assert.equal(result.trades.length,1);assert.equal(result.trades[0].entryTime,start+3000);
 });
