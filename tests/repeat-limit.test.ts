import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { BinanceError } from '../server/binance';
import { simulateBacktestDay } from '../server/backtest';
import { newestRunFirst, presetIdentity } from '../shared/robot-kind';
import { presetsInGroup } from '../shared/presets';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:1,activationMode:'none',activationValue:0,loop:true,loopMaxBuys:2,loopEntryTimeoutSeconds:30,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
async function fixture(overrides:Partial<BotConfig>={}){const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-08T13:30:00Z');let engine=new Engine(store,gateway,()=>now);const c={...config,...overrides},presetId=randomUUID(),date=new Date(now).toISOString();store.savePreset({id:presetId,sortOrder:1,environment:'demo',config:c,loopEnabled:true,createdAt:date,updatedAt:date});await engine.create(c,randomUUID(),presetId);return {store,gateway,get engine(){return engine;},presetId,advance:(ms:number)=>{now+=ms;},restart:()=>{engine=new Engine(store,gateway,()=>now);},latest:()=>store.bots().sort(newestRunFirst)[0],settle:async()=>{await new Promise<void>(resolve=>setImmediate(resolve));await engine.exclusive(async()=>{});}};}

async function completeCycle(f:Awaited<ReturnType<typeof fixture>>){const bot=f.latest();await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();await f.gateway.inject(bot.exitClientId,'sell');await f.engine.reconcile();await f.settle();return f.store.bot(bot.id);}

test('repeat waits after each completed sale, preserves count and stops at the third purchase',async()=>{
  const f=await fixture({loopMaxBuys:3,loopBuyWaitMinutes:2});try{
    for(let count=1;count<=3;count++){
      const completed=await completeCycle(f);assert.equal(completed.loopBuyCount,count);assert.equal(f.store.bots().length,count);
      if(count<3){assert.ok(completed.loopRestartAt);f.advance(119_999);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,count);
        f.advance(1);await Promise.all([f.engine.runLoopRestarts(),f.engine.runLoopRestarts(),f.engine.runLoopRestarts()]);await f.settle();assert.equal(f.store.bots().length,count+1);assert.equal(f.latest().loopBuyCount,count);
      }else{assert.equal(completed.loopRestartAt,undefined);f.advance(120_000);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,3);assert.equal(f.store.preset(f.presetId).loopEnabled,false);}
    }
  }finally{f.store.close();}
});

test('service restart keeps the persisted cooldown and does not restart its clock',async()=>{
  const f=await fixture({loopBuyWaitMinutes:1.5});try{
    const completed=await completeCycle(f);f.advance(30_000);f.restart();await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);
    assert.equal(f.store.bot(completed.id).loopRestartAt,completed.loopRestartAt);
    f.advance(60_000);await f.engine.runLoopRestarts();await f.settle();assert.equal(f.store.bots().length,2);
  }finally{f.store.close();}
});

test('stop during cooldown prevents the next buy',async()=>{
  const f=await fixture({loopBuyWaitMinutes:2});try{
    const completed=await completeCycle(f);assert.equal(f.engine.hasActive(),true);await f.engine.cancel(completed.id);
    f.advance(120_000);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
  }finally{f.store.close();}
});

test('general cancellation deadline includes the cooldown and forbids a late next buy',async()=>{
  const f=await fixture({loopBuyWaitMinutes:2,cancelAfterMinutes:1});try{
    await completeCycle(f);f.advance(60_000);await f.engine.runLoopRestarts();assert.equal(f.store.preset(f.presetId).loopEnabled,false);
    f.advance(60_000);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);
  }finally{f.store.close();}
});

test('an expired drop wait restarts immediately without applying the post-sale cooldown',async()=>{
  const f=await fixture({loopBuyWaitMinutes:5,loopActivationDropPercent:-4});try{
    f.advance(30_000);await f.engine.runPursuits();await f.settle();assert.equal(f.store.bots().length,2);assert.equal(f.latest().loopBuyCount,0);assert.equal(f.latest().loopRestartAt,undefined);
  }finally{f.store.close();}
});

test('purchase cooldown accepts decimal minutes only for repetition',()=>{
  assert.equal(configSchema.parse({...config,loopBuyWaitMinutes:1.5}).loopBuyWaitMinutes,1.5);
  assert.equal(configSchema.safeParse({...config,loopBuyWaitMinutes:-1}).success,false);
  assert.equal(configSchema.safeParse({...config,loop:false,loopMaxBuys:undefined,loopEntryTimeoutSeconds:undefined,loopBuyWaitMinutes:0}).success,false);
});

test('late reconciliation measures cooldown from the final SELL fill, not the delayed confirmation',async()=>{
  const f=await fixture({loopBuyWaitMinutes:2});try{
    const fills=f.gateway.fills.bind(f.gateway),soldAt=Date.parse(f.latest().startedAt!)+30_000;
    f.gateway.fills=async(symbol,id)=>(await fills(symbol,id)).map(fill=>({...fill,time:soldAt}));f.advance(180_000);
    const completed=await completeCycle(f);assert.equal(Date.parse(completed.loopRestartAt!),soldAt+120_000);assert.equal(f.store.bots().length,2);
  }finally{f.store.close();}
});

test('a concurrent restart never creates a second BUY or disables the winning repetition',async()=>{
  const f=await fixture({loopBuyWaitMinutes:2});try{
    await completeCycle(f);f.advance(120_000);const account=f.gateway.account.bind(f.gateway);let release!:()=>void,first=true;
    f.gateway.account=async()=>{if(first){first=false;await new Promise<void>(resolve=>{release=resolve;});}return account();};
    const manual=f.engine.create({...config,loopBuyWaitMinutes:2},randomUUID(),f.presetId);await new Promise<void>(resolve=>setImmediate(resolve));
    const automatic=f.engine.runLoopRestarts();await new Promise<void>(resolve=>setImmediate(resolve));release();await manual;await automatic;
    assert.equal(f.store.bots().length,2);assert.equal(f.store.preset(f.presetId).loopEnabled,true);
  }finally{f.store.close();}
});

for(const code of [-1001,-1021,-1003])test(`transient ${code} during repeat preparation retries without disabling or duplicating BUY`,async()=>{
 const f=await fixture({loopBuyWaitMinutes:1});try{
  await completeCycle(f);f.advance(60_000);const original=f.gateway.account.bind(f.gateway);let reads=0;
  f.gateway.account=async()=>{reads++;throw new BinanceError(code);};await f.engine.runLoopRestarts();const retry=f.store.preset(f.presetId);
  assert.equal(retry.loopEnabled,true);assert.ok(retry.loopRetryAt);assert.equal(retry.loopRetryCount,1);assert.equal(f.store.bots().length,1);
  f.advance(4999);await f.engine.runLoopRestarts();assert.equal(reads,1);f.gateway.account=original;f.advance(1);await f.engine.runLoopRestarts();
  assert.equal(f.store.bots().length,2);assert.equal(f.latest().loopBuyCount,1);assert.equal(f.store.preset(f.presetId).loopRetryAt,undefined);assert.equal(f.store.preset(f.presetId).loopError,undefined);
 }finally{f.store.close();}
});

test('stopping a connection retry prevents every subsequent repeat attempt',async()=>{
 const f=await fixture({loopBuyWaitMinutes:1});try{const completed=await completeCycle(f);f.advance(60_000);f.gateway.account=async()=>{throw new BinanceError(-1001);};await f.engine.runLoopRestarts();await f.engine.cancel(completed.id);f.advance(120_000);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.preset(f.presetId).loopEnabled,false);}finally{f.store.close();}
});

for(const limit of [1,2,3])test(`repeat limit ${limit} stops new buys and retains final SELL`,async()=>{
  const f=await fixture({loopMaxBuys:limit});try{for(let count=1;count<=limit;count++){const bot=f.latest();await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();await f.engine.reconcile();const bought=f.store.bot(bot.id);assert.equal(bought.loopBuyCount,count);assert.equal(bought.loopPurchaseCounted,true);assert.equal(bought.status,'MONITORING_ONLY');assert.equal(f.store.preset(f.presetId).loopEnabled,count<limit);const sell=bought.exitOrder;await f.engine.runPursuits();assert.deepEqual(f.store.bot(bot.id).exitOrder,sell);await f.gateway.inject(bot.exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.store.bots().length,count<limit?count+1:limit);}assert.equal(f.latest().loopLimitReached,true);}finally{f.store.close();}
});

test('cancelled windows do not consume purchase count; restart keeps count',async()=>{
  const f=await fixture();try{for(let i=0;i<2;i++){f.advance(30_000);await f.engine.runPursuits();await f.settle();assert.equal(f.latest().loopBuyCount,0);}const first=f.latest();await f.gateway.inject(first.entryClientId,'filled');await f.engine.reconcile();assert.equal(f.store.bot(first.id).loopBuyCount,1);await f.gateway.inject(first.exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.latest().loopBuyCount,1);f.restart();await f.engine.reconcile();const second=f.latest();await f.gateway.inject(second.entryClientId,'filled');await f.engine.reconcile();assert.equal(f.latest().loopBuyCount,2);assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.latest().loopSessionId,first.loopSessionId);}finally{f.store.close();}
});

test('partial purchase consumes exactly one slot and retains its protection',async()=>{
  const f=await fixture({loopMaxBuys:1});try{const bot=f.latest();await f.gateway.inject(bot.entryClientId,'partial');await f.engine.reconcile();assert.equal(f.latest().loopBuyCount,1);assert.equal(f.store.preset(f.presetId).loopEnabled,false);f.restart();await f.engine.reconcile();assert.equal(f.latest().loopBuyCount,1);await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();assert.equal(f.latest().loopBuyCount,1);assert.equal(f.latest().exitOrder?.side,'SELL');await f.gateway.inject(bot.exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});

test('fresh Play starts a new session; deleting earlier history cannot reset the active count',async()=>{
  const f=await fixture();try{const first=f.latest();await f.gateway.inject(first.entryClientId,'filled');await f.engine.reconcile();await f.gateway.inject(first.exitClientId,'sell');await f.engine.reconcile();await f.settle();f.store.deleteHistory(first.id);const second=f.latest();assert.equal(second.loopBuyCount,1);await f.gateway.inject(second.entryClientId,'filled');await f.engine.reconcile();await f.gateway.inject(second.exitClientId,'sell');await f.engine.reconcile();await f.settle();assert.equal(f.latest().loopBuyCount,2);const preset=f.store.preset(f.presetId);preset.loopEnabled=true;f.store.savePreset(preset);f.advance(1);const next=await f.engine.create(preset.config,randomUUID(),preset.id);assert.equal(next.loopBuyCount,0);assert.notEqual(next.loopSessionId,second.loopSessionId);}finally{f.store.close();}
});

test('normal and repetition identities and groups coexist for the same pair and start',async()=>{
  const f=await fixture();try{const normal={...f.store.preset(f.presetId),id:randomUUID(),config:{...config,loop:undefined,loopMaxBuys:undefined,loopEntryTimeoutSeconds:undefined}};f.store.savePreset(normal);assert.equal(presetIdentity(normal.config),'BTCUSDT|INMEDIATO');assert.equal(presetIdentity(config),'BTCUSDT|INMEDIATO|REPETICION');assert.equal(presetsInGroup(f.store.presets(),'immediate').length,1);assert.equal(presetsInGroup(f.store.presets(),'repeat').length,1);}finally{f.store.close();}
});

test('historical repetition stops at the purchase limit and finishes last protection',()=>{
  const start=Date.parse('2026-10-08T13:30:00Z');const row=(second:number,price:number)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999});
  const result=simulateBacktestDay(config,[row(0,100),row(1,102),row(2,99),row(3,101),row(4,98),row(5,101),row(6,98)],'2026-10-08',start,start+7_000);assert.equal(result.trades.length,2);assert.equal(result.trades[1].status,'completed');
  const open=simulateBacktestDay({...config,loopMaxBuys:1},[row(0,100),row(1,102),row(2,105)],'2026-10-08',start,start+3_000);assert.equal(open.trades.length,1);assert.equal(open.status,'open');
});

test('historical repetition ignores rebounds during cooldown and resumes with a fresh reference',()=>{
  const start=Date.parse('2026-10-08T13:30:00Z');const row=(second:number,price:number)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999});
  const rows=[row(0,100),row(1,102),row(2,99),row(3,101),row(4,98),row(5,101),row(40,120),row(62,100),row(63,102),row(64,99)];
  const result=simulateBacktestDay({...config,loopBuyWaitMinutes:1},rows,'2026-10-08',start,start+65_000);
  assert.equal(result.trades.length,2);assert.equal(result.trades[1].entryTime,start+63_000);assert.equal(result.trades[1].status,'completed');
  assert.ok(result.trades[1].entryTime-result.trades[0].exitTime!>=60_000);
  const expired=simulateBacktestDay({...config,loopBuyWaitMinutes:1,cancelAfterMinutes:1},rows,'2026-10-08',start,start+65_000);assert.equal(expired.trades.length,1);
});

test('purchase cap is an optional positive integer exclusive to repetition',()=>{
  assert.equal(configSchema.parse(config).loopMaxBuys,2);assert.equal(configSchema.parse({...config,loopMaxBuys:undefined}).loopMaxBuys,undefined);
  for(const loopMaxBuys of [0,-1,.5,1000001])assert.throws(()=>configSchema.parse({...config,loopMaxBuys}));assert.throws(()=>configSchema.parse({...config,loop:false,loopEntryTimeoutSeconds:undefined}));
});

for(const activationMode of ['percent','price'] as const){
 test(`repeat supports ${activationMode} Activation Price on each purchase without resetting pending orders`,async()=>{
  const f=await fixture({activationMode,activationValue:activationMode==='price'?70000:1});
  try{
   assert.equal(configSchema.parse(f.latest().config).activationMode,activationMode);
   assert.ok(Number(f.latest().entryParams?.stopPrice)>0);
   f.gateway.ticker=async()=>'60000';
   await completeCycle(f);
   assert.equal(f.store.bots().length,2);
   assert.equal(f.latest().entryParams?.stopPrice,activationMode==='price'?'70000':'60600');
   f.gateway.ticker=async()=>'61000';f.advance(30_000);await f.engine.runPursuits();await f.settle();
   assert.equal(f.latest().entryParams?.stopPrice,activationMode==='price'?'70000':'60600');
   assert.equal(f.latest().config.loop,true);
  }finally{f.store.close();}
 });
 test(`zero ${activationMode} disables Activation Price for repetition`,()=>{
  assert.equal(configSchema.parse({...config,activationMode,activationValue:0}).activationMode,'none');
  assert.throws(()=>configSchema.parse({...config,activationMode,activationValue:-1}));
 });
}

test('historical repeat waits for Activation Price again after selling',()=>{
 const start=Date.parse('2026-10-08T13:30:00Z');
 const rows=[100,101,102,104,100,101,102,104,100].map((price,i)=>({time:start+i*1000,open:price,high:price,low:price,close:price,closeTime:start+i*1000+999}));
 const result=simulateBacktestDay({...config,activationMode:'percent',activationValue:2},rows,'2026-10-08',start,start+9000);
 assert.equal(result.trades.length,2);
 assert.equal(result.events.filter(event=>event.kind==='activation').length,2);
 assert.ok(result.trades[1].entryTime>=start+7000);
});
