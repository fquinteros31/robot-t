import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { simulateBacktestDay } from '../server/backtest';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,loop:true,loopActivationDropPercent:-5,loopEntryTimeoutSeconds:60,loopMaxBuys:3,loopStopRisePercent:8,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
async function fixture(extra:Partial<BotConfig>={}){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-05T13:30:00Z');store.set('demo-price-BTCUSDT','60000');const engine=new Engine(store,gateway,()=>now),presetId=randomUUID(),date=new Date(now).toISOString(),c={...config,...extra};
 const fills=gateway.fills.bind(gateway);gateway.fills=async(symbol,id)=>(await fills(symbol,id)).map(fill=>({...fill,time:now}));
 store.savePreset({id:presetId,sortOrder:1,environment:'demo',config:c,loopEnabled:true,createdAt:date,updatedAt:date});const first=await engine.create(c,randomUUID(),presetId);
 return {store,gateway,engine,presetId,first,config:c,clock:()=>now,advance:(ms:number)=>{now+=ms;},quote:(price:string)=>store.set('demo-price-BTCUSDT',price),settle:async()=>{await new Promise<void>(resolve=>setImmediate(resolve));await engine.exclusive(async()=>{});}};
}
test('session rise stops both drop modes and a later fall never resumes them',async()=>{
 for(const mode of ['attempt','rolling-high'] as const){const f=await fixture({loopDropReference:mode});try{
  assert.equal(f.first.loopSessionStartPrice,'60000');f.quote('64800');await f.engine.runPursuits();let b=f.store.bot(f.first.id);assert.equal(b.status,'CANCELLED');assert.equal(b.loopRiseStopped,true);assert.equal(b.entrySubmitted,false);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
  f.quote('57000');await f.engine.runPursuits();await f.engine.runLoopRestarts();b=f.store.bot(b.id);assert.equal(b.loopRiseStopped,true);assert.equal(f.store.bots().length,1);assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n,0);
 }finally{f.store.close();}}
});
test('exact decimal limit: just below does not stop, equality stops once, and a later fall never resumes',async()=>{
 const f=await fixture({loopStopRisePercent:5});try{
  assert.equal(f.first.loopSessionStartPrice,'60000');
  f.quote('62999.9999');await f.engine.runPursuits();assert.equal(f.store.bot(f.first.id).loopRiseStopped,undefined);assert.equal(f.store.preset(f.presetId).loopEnabled,true);
  const stoppedAt=new Date(f.clock()).toISOString();
  f.quote('63000');await f.engine.runPursuits();const b=f.store.bot(f.first.id);
  assert.equal(b.loopRiseStopped,true);assert.equal(b.loopRiseStoppedAt,stoppedAt);assert.match(b.error!,/subida de 5% desde el precio inicial de sesión 60000/);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
  f.quote('60000');await f.engine.runPursuits();await f.engine.runLoopRestarts();
  assert.equal(f.store.bot(b.id).loopRiseStopped,true);assert.equal(f.store.bot(b.id).loopRiseStoppedAt,stoppedAt);assert.equal(f.store.bots().length,1);
 }finally{f.store.close();}
});
test('timeout attempts and server restart preserve the first session price',async()=>{
 const f=await fixture();try{f.quote('63000');f.advance(60000);await f.engine.runPursuits();await f.settle();const next=f.store.bots().find(bot=>bot.id!==f.first.id)!;assert.equal(next.dropReferencePrice,'63000');assert.equal(next.loopSessionStartPrice,'60000');f.quote('64800');await new Engine(f.store,f.gateway,f.clock).runPursuits();assert.equal(f.store.bot(next.id).loopRiseStopped,true);assert.equal(f.store.preset(f.presetId).loopEnabled,false);}finally{f.store.close();}
});
test('pending BUY is cancelled safely, including when drop activation is disabled',async()=>{
 const f=await fixture({loopActivationDropPercent:undefined});try{assert.equal(f.first.entryOrder?.status,'NEW');f.quote('64800');await f.engine.runPursuits();const b=f.store.bot(f.first.id);assert.equal(b.loopRiseStopped,true);assert.equal(b.entryOrder?.status,'CANCELED');assert.equal(b.status,'CANCELLED');assert.equal(f.store.preset(f.presetId).loopEnabled,false);}finally{f.store.close();}
});
test('partial and complete purchases retain protection after the rise limit',async()=>{
 for(const event of ['partial','filled'] as const){const f=await fixture({loopActivationDropPercent:undefined});try{
  await f.gateway.inject(f.first.entryClientId,event);f.quote('64800');await f.engine.runPursuits();const b=f.store.bot(f.first.id);assert.equal(b.loopRiseStopped,true);assert.ok(Number(b.buyQty)>0);assert.equal(b.exitOrder?.side,'SELL');assert.equal(b.exitOrder?.status,'NEW');assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(b.entryOrder?.status,event==='partial'?'CANCELED':'FILLED');
 }finally{f.store.close();}}
});
test('existing SELL is preserved and its completion cannot start another cycle',async()=>{
 const f=await fixture({loopActivationDropPercent:undefined});try{await f.gateway.inject(f.first.entryClientId,'filled');await f.engine.reconcile();const before=f.store.bot(f.first.id),sell=before.exitClientId;let sellCancels=0;const cancel=f.gateway.cancel.bind(f.gateway);f.gateway.cancel=async(symbol,id)=>{if(id===sell)sellCancels++;return cancel(symbol,id);};f.quote('64800');await f.engine.runPursuits();assert.equal(f.store.bot(before.id).exitClientId,sell);assert.equal(sellCancels,0);await f.gateway.inject(sell,'sell');await f.engine.reconcile();await f.settle();await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(before.id).status,'COMPLETED');assert.equal(f.store.bot(before.id).loopRiseStopped,true);}finally{f.store.close();}
});
test('rise during cooldown latches even if price falls before the next attempt',async()=>{
 const f=await fixture({loopActivationDropPercent:undefined,loopBuyWaitMinutes:5});try{await f.gateway.inject(f.first.entryClientId,'filled');await f.engine.reconcile();await f.gateway.inject(f.store.bot(f.first.id).exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.store.bots().length,1);f.quote('64800');f.advance(10000);await f.engine.runLoopRestarts();assert.equal(f.store.bot(f.first.id).loopRiseStopped,true);f.quote('60000');f.advance(300000);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.preset(f.presetId).loopEnabled,false);}finally{f.store.close();}
});
test('successful cycle carries the first reference to the next cycle',async()=>{
 const f=await fixture({loopActivationDropPercent:undefined});try{await f.gateway.inject(f.first.entryClientId,'filled');await f.engine.reconcile();f.quote('63000');await f.gateway.inject(f.store.bot(f.first.id).exitClientId,'sell');await f.engine.reconcile();await f.settle();const next=f.store.bots().find(bot=>bot.id!==f.first.id)!;assert.equal(next.loopSessionStartPrice,'60000');f.quote('64800');await f.engine.runPursuits();assert.equal(f.store.bot(next.id).loopRiseStopped,true);}finally{f.store.close();}
});
test('new Play creates a fresh session reference after a stop',async()=>{
 const f=await fixture();try{f.quote('64800');await f.engine.runPursuits();const preset=f.store.preset(f.presetId);preset.loopEnabled=true;f.store.savePreset(preset);f.quote('62000');const next=await f.engine.create(f.config,randomUUID(),f.presetId);assert.equal(next.loopSessionStartPrice,'62000');assert.equal(next.loopRiseStopped,undefined);f.quote('64800');await f.engine.runPursuits();assert.equal(f.store.bot(next.id).status,'WAITING_DROP');}finally{f.store.close();}
});
test('scheduled session anchors to its scheduled open and can stop before the first BUY',async()=>{
 const f=await fixture({scheduledLocal:'2026-10-05T10:30:10'});try{assert.equal(f.first.loopSessionStartPrice,undefined);Object.assign(f.gateway,{openingPrice:async(_symbol:string,time:number)=>{assert.equal(time,Date.parse('2026-10-05T13:30:10Z'));return '60000';}});f.advance(10000);f.quote('64800');await f.engine.runScheduled();const b=f.store.bot(f.first.id);assert.equal(b.loopSessionStartPrice,'60000');assert.equal(b.loopRiseStopped,true);assert.equal(b.entrySubmitted,false);}finally{f.store.close();}
});
test('rise during drop validation prevents the outgoing BUY',async()=>{
 const f=await fixture();try{f.quote('57000');const account=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{f.quote('64800');return account();};await f.engine.runPursuits();assert.equal(f.store.bot(f.first.id).loopRiseStopped,true);assert.equal(f.store.bot(f.first.id).entrySubmitted,false);}finally{f.store.close();}
});
test('lost cancellation and simultaneous fill protect the confirmed purchase',async()=>{
 const f=await fixture({loopActivationDropPercent:undefined});try{f.gateway.cancel=async()=>{await f.gateway.inject(f.first.entryClientId,'filled');throw new Error('uncertain cancel');};f.quote('64800');await f.engine.runPursuits();const b=f.store.bot(f.first.id);assert.equal(b.loopRiseStopped,true);assert.equal(b.entryOrder?.status,'FILLED');assert.equal(b.exitOrder?.side,'SELL');assert.equal(f.store.preset(f.presetId).loopEnabled,false);}finally{f.store.close();}
});
test('uncertain submitted entry is never replayed after the session stop',async()=>{
 const f=await fixture({loopActivationDropPercent:undefined});try{const b=f.store.bot(f.first.id);b.entryOrder=undefined;f.store.save(b);f.gateway.order=async()=>undefined;let posts=0;f.gateway.place=async()=>{posts++;throw new Error('no replay');};f.quote('64800');await f.engine.runPursuits();f.gateway.ticker=async()=>{throw new Error('A latched stop needs no new quote');};await new Engine(f.store,f.gateway,f.clock).runPursuits();assert.equal(f.store.bot(b.id).loopRiseStopped,true);assert.equal(posts,0);assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});
test('disabled protection preserves existing behavior and schema/CSV retain optional percent',async()=>{
 const f=await fixture({loopStopRisePercent:undefined});try{f.quote('70000');await f.engine.runPursuits();assert.equal(f.store.bot(f.first.id).status,'WAITING_DROP');assert.equal(f.store.bot(f.first.id).loopRiseStopped,undefined);}finally{f.store.close();}
 for(const value of [0,-1,Infinity])assert.equal(configSchema.safeParse({...config,loopStopRisePercent:value}).success,false);assert.equal(configSchema.safeParse({...config,loop:false}).success,false);
 const csv=exportPresetsCsv([{id:'fixture',environment:'demo',sortOrder:1,config,createdAt:'',updatedAt:''}],'repeat');assert.equal(importPresetsCsv(csv)[0].config.loopStopRisePercent,8);
});
test('simulator latches rise before entry, during a position and during cooldown',()=>{
 const start=Date.parse('2026-10-05T13:30:00Z'),make=(prices:number[])=>prices.map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p}));
 const stopped=simulateBacktestDay({...config,loopDropReference:'rolling-high'},make([100,110,104,106,100]),'2026-10-05',start,start+5000);assert.equal(stopped.trades.length,0);assert.ok(stopped.events.some(e=>e.label.includes('inicio de sesión')));
 const bought=simulateBacktestDay({...config,loopActivationDropPercent:undefined},make([100,99,100,110,100,99,101]),'2026-10-05',start,start+7000);assert.equal(bought.trades.length,1);assert.equal(bought.trades[0].status,'completed');
 const cooled=simulateBacktestDay({...config,loopActivationDropPercent:undefined,loopBuyWaitMinutes:.01},make([100,99,100,97,110,99,100]),'2026-10-05',start,start+7000);assert.equal(cooled.trades.length,1);assert.equal(cooled.trades[0].status,'completed');
});
test('optimizer varies the session threshold and simulates it independently',async()=>{
 const plan=optimizationPlan({config:{...config,loopDropReference:'rolling-high'},dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:05',includeWeekends:false,variations:{loopStopRisePercent:[8,20]},exitModes:['trailing'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'});
 const result=await runOptimization(plan,new AbortController().signal,()=>{},async input=>{const at=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json([100,110,104,106,100].map((p,i)=>[at+i*1000,String(p),String(p),String(p),String(p),'1',at+i*1000+999]));});
 assert.equal(result.candidates.length,2);assert.equal(result.candidates.find(c=>c.config.loopStopRisePercent===8)!.training.completedTrades,0);assert.equal(result.candidates.find(c=>c.config.loopStopRisePercent===20)!.training.completedTrades,1);
});
