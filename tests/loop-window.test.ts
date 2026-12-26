import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { simulateBacktestDay } from '../server/backtest';
import { configSchema } from '../server/rules';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,loop:true,loopEntryTimeoutSeconds:300,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
async function fixture(overrides:Partial<BotConfig>={}){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-02T13:30:00Z');const engine=new Engine(store,gateway,()=>now),presetId=randomUUID(),date=new Date(now).toISOString(),c={...config,...overrides};
 store.savePreset({id:presetId,sortOrder:1,environment:'demo',config:c,loopEnabled:true,createdAt:date,updatedAt:date});const first=await engine.create(c,randomUUID(),presetId);
 return {store,gateway,engine,presetId,first,clock:()=>now,advance:(ms:number)=>{now+=ms;},settle:async()=>{await new Promise<void>(resolve=>setImmediate(resolve));await engine.exclusive(async()=>{});}};
}
test('a submitted BUY survives five minutes and the loop restarts only after its sale',async()=>{
 const f=await fixture();try{
  let cancels=0;f.gateway.cancel=async()=>{cancels++;throw new Error('Unexpected cancellation');};
  f.advance(600_000);await f.engine.runPursuits();await f.engine.reconcile();await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(f.first.id).entryOrder?.status,'NEW');assert.equal(cancels,0);
  await f.gateway.inject(f.first.entryClientId,'filled');await f.engine.reconcile();const bought=f.store.bot(f.first.id);assert.equal(bought.exitOrder?.side,'SELL');
  f.advance(600_000);await f.engine.runPursuits();await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(bought.id).exitOrder?.clientOrderId,bought.exitOrder?.clientOrderId);
  await f.gateway.inject(bought.exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.store.bots().length,2);assert.equal(f.store.bot(bought.id).status,'COMPLETED');assert.equal(cancels,0);
 }finally{f.store.close();}
});
for(const activationMode of ['percent','price'] as const)test(`submitted BUY awaiting ${activationMode} activation survives its old attempt deadline`,async()=>{
 const f=await fixture({activationMode,activationValue:activationMode==='price'?70000:1});try{
  const target=f.first.entryParams?.stopPrice;f.advance(600_000);await f.engine.runPursuits();const restarted=new Engine(f.store,f.gateway,f.clock);await restarted.reconcile();await restarted.runLoopRestarts();
  assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(f.first.id).entryParams?.stopPrice,target);assert.equal(f.store.bot(f.first.id).entryOrder?.status,'NEW');
 }finally{f.store.close();}
});
test('uncertain submitted BUY never becomes another attempt when its old deadline passes',async()=>{
 const f=await fixture();try{
  const bot=f.store.bot(f.first.id);bot.entryOrder=undefined;bot.status='ERROR';f.store.save(bot);f.gateway.order=async()=>undefined;Object.assign(f.gateway,{confirmEntryAbsent:async()=>true});
  for(let i=0;i<4;i++){f.advance(300_000);await f.engine.reconcile();await f.engine.runPursuits();await f.engine.runLoopRestarts();}
  assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(bot.id).entrySubmitted,true);assert.equal(f.store.bot(bot.id).status,'ERROR');assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n,1);
 }finally{f.store.close();}
});
test('legacy timeout cancellation flags cannot cancel an active submitted BUY after upgrade',async()=>{
 const f=await fixture();try{
  const bot=f.store.bot(f.first.id);bot.pursuitCancelRequested=true;bot.entryCancelReason='loop-timeout';f.store.save(bot);let cancelled=false;f.gateway.cancel=async()=>{cancelled=true;throw new Error('Do not cancel');};
  f.advance(600_000);await f.engine.reconcile();assert.equal(cancelled,false);assert.equal(f.store.bot(bot.id).entryOrder?.status,'NEW');assert.equal(f.store.bot(bot.id).pursuitCancelRequested,false);assert.equal(f.store.bot(bot.id).entryCancelReason,undefined);
 }finally{f.store.close();}
});
test('an old confirmed cancellation does not automatically submit a replacement on upgrade',async()=>{
 const f=await fixture();try{
  const order=await f.gateway.cancel('BTCUSDT',f.first.entryClientId),bot=f.store.bot(f.first.id);bot.entryOrder=order;bot.status='CANCELLED';bot.tradingDisabled=true;bot.entryCancelReason='loop-timeout';f.store.save(bot);
  await new Engine(f.store,f.gateway,f.clock).runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
 }finally{f.store.close();}
});
test('manual stop and general deadline still cancel pending orders',async()=>{
 for(const manual of [false,true]){const f=await fixture({cancelAfterMinutes:1});try{
  if(manual)await f.engine.cancel(f.first.id);else{f.advance(60_000);await f.engine.runPursuits();}
  assert.equal(f.store.bot(f.first.id).status,'CANCELLED');assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.store.bots().length,1);
 }finally{f.store.close();}}
});
test('historical attempt deadline only resets a wait before submission, never an active trailing order',()=>{
 const start=Date.parse('2026-10-02T13:30:00Z'),row=(second:number,price=100)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999});
 const waiting=simulateBacktestDay({...config,loopEntryTimeoutSeconds:30,loopActivationDropPercent:-4},[row(0),row(30),row(31)],'2026-10-02',start,start+32_000);assert.equal(waiting.events.filter(e=>e.kind==='timeout').length,1);assert.equal(waiting.trades.length,0);
 const active=simulateBacktestDay({...config,loopActivationDropPercent:-4},[row(0),row(240,96),row(300,96),row(360,97),row(400,94)],'2026-10-02',start,start+401_000);
 assert.equal(active.events.some(e=>e.kind==='timeout'),false);assert.equal(active.trades.length,1);assert.equal(active.trades[0].entryTime,start+360_000);assert.equal(active.trades[0].status,'completed');
 const direct=simulateBacktestDay(config,[row(0),row(600),row(601,102)],'2026-10-02',start,start+602_000);assert.equal(direct.events.some(e=>e.kind==='timeout'),false);assert.equal(direct.trades.length,1);
});
test('wait deadline remains optional and exclusive to repetition',()=>{
 assert.equal(configSchema.parse(config).loopEntryTimeoutSeconds,300);assert.equal(configSchema.parse({...config,loopEntryTimeoutSeconds:undefined}).loopEntryTimeoutSeconds,undefined);
 for(const invalid of [{loop:false},{loopEntryTimeoutSeconds:0},{loopEntryTimeoutSeconds:.5},{loopEntryTimeoutSeconds:86401}])assert.throws(()=>configSchema.parse({...config,...invalid}));
});
