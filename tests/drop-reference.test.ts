import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { simulateBacktestDay } from '../server/backtest';
import { updateDropWindow } from '../shared/drop-window';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { availableOptimizationFields } from '../shared/backtest-optimization';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,loop:true,loopActivationDropPercent:-5,loopEntryTimeoutSeconds:60,loopDropReference:'rolling-high',loopDropWindowMinutes:5,loopMaxBuys:2,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
async function fixture(extra:Partial<BotConfig>={}){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-05T13:30:00Z');store.set('demo-price-BTCUSDT','60000');
 const engine=new Engine(store,gateway,()=>now),presetId=randomUUID(),date=new Date(now).toISOString(),c={...config,...extra};store.savePreset({id:presetId,environment:'demo',sortOrder:1,config:c,loopEnabled:true,createdAt:date,updatedAt:date});const bot=await engine.create(c,randomUUID(),presetId);
 return {store,gateway,engine,bot,presetId,clock:()=>now,advance:(ms:number)=>{now+=ms;},quote:(value:string)=>store.set('demo-price-BTCUSDT',value),settle:async()=>{await new Promise<void>(resolve=>setImmediate(resolve));await engine.exclusive(async()=>{});}};
}
test('rolling maximum sends after a 5% drop from a 10% rise while attempt reference does not',async()=>{
 for(const mode of ['rolling-high','attempt'] as const){const f=await fixture({loopDropReference:mode,loopEntryTimeoutSeconds:300});try{
  f.advance(10000);f.quote('66000');await f.engine.runPursuits();f.advance(10000);f.quote('62700');await f.engine.runPursuits();const b=f.store.bot(f.bot.id);assert.equal(b.entrySubmitted,mode==='rolling-high');assert.equal(b.dropReferencePrice,mode==='rolling-high'?'66000':'60000');if(b.entrySubmitted)assert.equal(b.entryOrder?.status,'NEW');
 }finally{f.store.close();}}
});
test('rolling mode never resets its wait because of the legacy attempt timer',async()=>{
 const f=await fixture();try{f.advance(61000);f.quote('66000');await f.engine.runPursuits();await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(f.bot.id).status,'WAITING_DROP');f.advance(1000);f.quote('62700');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).entrySubmitted,true);}finally{f.store.close();}
});
test('maximum expires as the window moves without resetting the bot',async()=>{
 const f=await fixture();try{f.advance(10000);f.quote('66000');await f.engine.runPursuits();f.advance(300001);f.quote('62700');await f.engine.runPursuits();const b=f.store.bot(f.bot.id);assert.equal(b.status,'WAITING_DROP');assert.equal(b.entrySubmitted,false);assert.equal(b.dropReferencePrice,'62700');assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});
test('saved rolling observations survive engine restart and stale peaks still expire',async()=>{
 for(const elapsed of [10000,300001]){const f=await fixture();try{f.advance(10000);f.quote('66000');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).dropWindow?.[0].price,66000);f.advance(elapsed);f.quote('62700');await new Engine(f.store,f.gateway,f.clock).runPursuits();assert.equal(f.store.bot(f.bot.id).entrySubmitted,elapsed===10000);}finally{f.store.close();}}
});
test('expiry during access validation rechecks the rolling threshold and prevents a late BUY',async()=>{
 const f=await fixture();try{f.advance(10000);f.quote('66000');await f.engine.runPursuits();f.advance(299999);f.quote('62700');const account=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{f.advance(2);return account();};await f.engine.runPursuits();const b=f.store.bot(f.bot.id);assert.equal(b.entrySubmitted,false);assert.equal(b.dropReferencePrice,'62700');assert.equal(b.status,'WAITING_DROP');}finally{f.store.close();}
});
test('rolling entry waits for purchase and sale, then begins a fresh window',async()=>{
 const f=await fixture();try{
  f.quote('66000');await f.engine.runPursuits();f.quote('62700');await f.engine.runPursuits();let b=f.store.bot(f.bot.id);assert.equal(b.entrySubmitted,true);
  f.advance(600000);await f.engine.runPursuits();await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);assert.equal(f.store.bot(b.id).entryOrder?.status,'NEW');
  await f.gateway.inject(b.entryClientId,'filled');await f.engine.reconcile();b=f.store.bot(b.id);assert.equal(b.exitOrder?.side,'SELL');await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);
  await f.gateway.inject(b.exitClientId,'sell');await f.engine.reconcile();await f.settle();const next=f.store.bots().find(other=>other.id!==b.id)!;assert.equal(next.status,'WAITING_DROP');assert.equal(next.dropReferencePrice,'62700');assert.equal(next.dropWindow,undefined);assert.equal(next.config.loopDropReference,'rolling-high');
 }finally{f.store.close();}
});
test('manual stop and general deadline also stop rolling waits',async()=>{
 for(const manual of [true,false]){const f=await fixture({cancelAfterMinutes:1});try{if(manual)await f.engine.cancel(f.bot.id);else{f.advance(60000);await f.engine.runPursuits();}assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);}finally{f.store.close();}}
});
test('historical simulation distinguishes both modes and forgets expired peaks',()=>{
 const start=Date.parse('2026-10-05T13:30:00Z');const rows=[100,110,104.5,106,100].map((price,i)=>({time:start+i*10000,closeTime:start+i*10000+9999,open:price,high:price,low:price,close:price}));
 const high=simulateBacktestDay(config,rows,'2026-10-05',start,start+50000);assert.equal(high.trades.length,1);assert.equal(high.trades[0].status,'completed');assert.ok(high.events.some(e=>e.label.includes('máximo de ventana móvil')));
 const initial=simulateBacktestDay({...config,loopDropReference:'attempt'},rows,'2026-10-05',start,start+50000);assert.equal(initial.trades.length,0);
 const short=simulateBacktestDay({...config,loopDropWindowMinutes:1/60},rows.map(row=>({...row,closeTime:row.time})),'2026-10-05',start,start+50000);assert.equal(short.trades.length,0);
});
test('schema and CSV preserve both modes, accept old CSV and limit optimization fields to the chosen reference',()=>{
 for(const mode of ['attempt','rolling-high'] as const){const c={...config,loopDropReference:mode};assert.equal(configSchema.parse(c).loopDropReference,mode);const csv=exportPresetsCsv([{id:'fixture',environment:'demo',sortOrder:1,config:c,createdAt:'',updatedAt:''}],'repeat');const imported=importPresetsCsv(csv)[0].config;assert.equal(imported.loopDropReference,mode);assert.equal(imported.loopDropWindowMinutes,5);const fields=availableOptimizationFields(c);assert.equal(fields.includes('loopDropWindowMinutes'),mode==='rolling-high');assert.equal(fields.includes('loopEntryTimeoutSeconds'),mode==='attempt');}
 for(const extra of [{loopDropReference:'unknown'},{loopDropWindowMinutes:0},{loop:false}])assert.equal(configSchema.safeParse({...config,...extra}).success,false);
});
test('rolling queue handles inclusive boundary, higher replacements and complete expiry',()=>{
 const points:{time:number;price:number}[]=[];assert.equal(updateDropWindow(points,0,100,300000),100);assert.equal(updateDropWindow(points,1000,110,300000),110);assert.equal(updateDropWindow(points,301000,104.5,300000),110);assert.equal(updateDropWindow(points,301001,105,300000),105);assert.equal(points.length,1);
});
