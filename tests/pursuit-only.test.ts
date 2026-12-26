import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo, demoSymbols } from '../server/demo';
import { Engine } from '../server/engine';
import { BinanceError } from '../server/binance';
import { configSchema } from '../server/rules';
import { configMarketErrors } from '../shared/market-limits';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { simulateBacktestDay, type Candle } from '../server/backtest';
import { chileToUtc } from '../shared/schedule';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:0.01,activationMode:'price',activationValue:1,exitMode:'trailing',exitPercent:0.01,sellPercent:100,partialConfirmed:false,cancelDropPercent:3,cancelAfterMinutes:120,pursuitOnly:true,pursuit:{entryTrailingPercent:1,activationMode:'percent',activationValue:0.2,exitMode:'stop',exitPercent:2}};
function fixture(){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse(chileToUtc('2026-10-23T10:00:00'));
 store.set('demo-price-BTCUSDT','100');
 return {store,gateway,engine:new Engine(store,gateway,()=>now),now:()=>now,advance:(ms:number)=>{now+=ms;},price:(value:string)=>store.set('demo-price-BTCUSDT',value),count:()=>Number(store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n)};
}
test('only pursuit omits invalid primary parameters, waits for threshold and protects with its own exit',async()=>{
 const f=fixture();try{
  assert.deepEqual(configMarketErrors(config,demoSymbols[0]),[]);
  const bot=await f.engine.create(config,randomUUID());assert.equal(bot.status,'WAITING_DROP');assert.equal(f.count(),0);assert.equal(bot.entryParams,undefined);
  f.price('110');await f.engine.runPursuits();f.price('97.01');await f.engine.reconcile();assert.equal(f.count(),0);
  f.price('97');await Promise.all([f.engine.runPursuits(),f.engine.runPursuits()]);
  const started=f.store.bot(bot.id);assert.equal(f.count(),1);assert.equal(started.pursuitUsed,true);assert.equal(started.firstEntryOrder,undefined);assert.match(started.entryClientId,/^rp/);assert.equal(started.entryParams?.trailingDelta,'100');assert.equal(started.entryParams?.stopPrice,'97.2');
  await f.gateway.inject(started.entryClientId,'filled');await f.engine.reconcile();assert.equal(f.count(),2);assert.equal(f.store.bot(bot.id).exitParams?.stopPrice,'95.06');
 }finally{f.store.close();}
});
test('scheduled only pursuit fixes reference at due time and persists its wait across restart',async()=>{
 const f=fixture();try{
  const bot=await f.engine.create({...config,scheduledLocal:'2026-10-23T10:01:00'},randomUUID());f.price('80');await f.engine.runScheduled();assert.equal(f.count(),0);
  f.advance(60_000);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).dropReferencePrice,'80');assert.equal(f.store.bot(bot.id).status,'WAITING_DROP');assert.equal(f.count(),0);
  f.advance(1000);const restarted=new Engine(f.store,f.gateway,f.now);f.price('77.61');await restarted.reconcile();assert.equal(f.count(),0);f.price('77.6');await restarted.runPursuits();assert.equal(f.count(),1);assert.equal(f.store.bot(bot.id).dropReferencePrice,'80');
 }finally{f.store.close();}
});
test('stop and general deadline cancel the wait without any exchange order',async()=>{
 for(const stop of [true,false]){const f=fixture();try{
  const bot=await f.engine.create({...config,cancelAfterMinutes:1},randomUUID());if(stop)await f.engine.cancel(bot.id);else f.advance(60_000);
  f.price('90');await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).status,'CANCELLED');assert.equal(f.count(),0);
 }finally{f.store.close();}}
});
test('a recovered price or stop during access validation prevents the pursuit submission',async()=>{
 for(const stop of [true,false]){const f=fixture();try{
  const bot=await f.engine.create(config,randomUUID()),account=f.gateway.account.bind(f.gateway);
  f.gateway.account=async()=>{if(stop)f.engine.requestStop(bot.id);else f.price('99');return account();};
  f.price('97');await f.engine.runPursuits();assert.equal(f.count(),0);assert.equal(f.store.bot(bot.id).status,stop?'CANCELLED':'WAITING_DROP');
 }finally{f.store.close();}}
});
test('a lost pursuit reply is reconciled after restart without a second BUY',async()=>{
 const f=fixture();try{
  const bot=await f.engine.create(config,randomUUID()),place=f.gateway.place.bind(f.gateway);
  f.gateway.place=async params=>{await place(params);throw new BinanceError(-1001,true);};f.price('97');await f.engine.runPursuits();assert.equal(f.count(),1);
  await new Engine(f.store,f.gateway,f.now).reconcile();assert.equal(f.count(),1);assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');
 }finally{f.store.close();}
});
test('only pursuit rejects missing drop, missing pursuit, loop and second opportunity',()=>{
 for(const patch of [{cancelDropPercent:undefined},{pursuit:undefined},{loop:true}])assert.equal(configSchema.safeParse({...config,...patch}).success,false);
 assert.equal(configSchema.parse({...config,secondOpportunity:config.pursuit}).secondOpportunity,undefined);
 assert.equal(configSchema.parse(config).pursuitOnly,true);
});
test('CSV preserves only pursuit and accepts older files without the new column',()=>{
 const now=new Date().toISOString(),preset={id:randomUUID(),sortOrder:1,environment:'demo' as const,config,createdAt:now,updatedAt:now};
 const csv=exportPresetsCsv([preset]);assert.equal(importPresetsCsv(csv)[0].config.pursuitOnly,true);
 const rows=csv.split('\r\n').map(row=>row.split(',')),index=rows[0].indexOf('"solo_persecucion"');assert.ok(index>=0);for(const row of rows)row.splice(index,1);
 assert.equal(importPresetsCsv(rows.map(row=>row.join(',')).join('\r\n'))[0].config.pursuitOnly,undefined);
});
test('backtest never buys the primary rebound and only buys after the configured drop',()=>{
 const start=Date.parse(chileToUtc('2026-10-23T10:00:00'));
 const rows:Candle[]=[{time:start,closeTime:start+999,open:100,low:99,high:110,close:105},{time:start+1000,closeTime:start+1999,open:97,low:96,high:100,close:99},{time:start+2000,closeTime:start+2999,open:99,low:98,high:100,close:99.5}];
 const untouched=simulateBacktestDay(config,rows.slice(0,1),'2026-10-23',start,start+3000);assert.equal(untouched.trades.length,0);
 const triggered=simulateBacktestDay(config,rows,'2026-10-23',start,start+3000);assert.equal(triggered.trades.length,1);assert.equal(triggered.trades[0].pursuitUsed,true);assert.ok(triggered.trades[0].entryTime>=start+1000);
});
