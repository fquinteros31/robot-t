import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Engine } from '../server/engine';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { simulateBacktestDay } from '../server/backtest';
import { configSchema } from '../server/rules';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import type { BotConfig, OpenGuardMode } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,startDelaySeconds:30,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
const pursuit={entryTrailingPercent:.5,activationMode:'none' as const,activationValue:0,exitMode:'stop' as const,exitPercent:1};
async function fixture(extra:Partial<BotConfig>={}){const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-28T13:30:00Z');store.set('demo-price-BTCUSDT','100');const engine=new Engine(store,gateway,()=>now),bot=await engine.create({...config,...extra},randomUUID());return {store,gateway,engine,bot,clock:()=>now,advance:(ms:number)=>{now+=ms;},quote:(p:string)=>store.set('demo-price-BTCUSDT',p)};}
for(const kind of ['rise','drop'] as const)for(const mode of ['touch','at-start'] as OpenGuardMode[])test(`${kind} ${mode}: a recovered crossing ${mode==='touch'?'cancels':'allows'} the main entry`,async()=>{
 const fields=kind==='rise'?{cancelRisePercent:2,cancelRiseMode:mode}:{cancelOpenDropPercent:2,cancelOpenDropMode:mode};const f=await fixture(fields);try{f.advance(10000);f.quote(kind==='rise'?'102.5':'97.5');await f.engine.runPursuits();f.advance(20000);f.quote(kind==='rise'?'101.5':'98.5');await f.engine.runPursuits();const b=f.store.bot(f.bot.id);assert.equal(b.entrySubmitted,mode==='at-start');assert.equal(b.status,mode==='touch'?'CANCELLED':'ENTRY_PENDING');}finally{f.store.close();}
});
for(const kind of ['rise','drop'] as const)test(`${kind}: equality at dispatch cancels and survives restart`,async()=>{const f=await fixture(kind==='rise'?{cancelRisePercent:2,cancelRiseMode:'at-start'}:{cancelOpenDropPercent:2,cancelOpenDropMode:'at-start'});try{f.advance(30000);f.quote(kind==='rise'?'102':'98');await new Engine(f.store,f.gateway,f.clock).runPursuits();assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);}finally{f.store.close();}});
test('at-start revalidates after access checks and never cancels a later pending BUY',async()=>{
 const f=await fixture({cancelRisePercent:2,cancelRiseMode:'at-start'});try{f.advance(30000);await f.engine.runPursuits();f.quote('103');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).entryOrder?.status,'NEW');}finally{f.store.close();}
 const g=await fixture({cancelRisePercent:2,cancelRiseMode:'at-start'});try{g.advance(30000);const account=g.gateway.account.bind(g.gateway);g.gateway.account=async()=>{g.quote('103');return account();};await g.engine.runPursuits();assert.equal(g.store.bot(g.bot.id).entrySubmitted,false);assert.equal(g.store.bot(g.bot.id).status,'CANCELLED');}finally{g.store.close();}
});
test('pursuit starts before the principal delay and ignores both main open guards',async()=>{
 const f=await fixture({cancelDropPercent:4,pursuit,cancelRisePercent:2,cancelOpenDropPercent:2});try{f.advance(10000);f.quote('95');await f.engine.runPursuits();let b=f.store.bot(f.bot.id);assert.equal(b.pursuitUsed,true);assert.ok(b.entryClientId.startsWith('rp'));assert.equal(b.entryParams?.trailingDelta,'50');assert.equal(b.entrySubmitted,true);f.advance(20000);f.quote('104');await f.engine.runPursuits();assert.equal(f.store.bot(b.id).entryOrder?.status,'NEW');assert.equal(f.store.db.prepare("SELECT COUNT(*) n FROM demo_orders WHERE json_extract(data,'$.side')='BUY'").get()!.n,1);}finally{f.store.close();}
});
test('a main guard leaves pursuit armed and it still triggers before the original delay',async()=>{
 const f=await fixture({pursuit,cancelDropPercent:4,cancelRisePercent:2});try{f.advance(5000);f.quote('103');await f.engine.runPursuits();let b=f.store.bot(f.bot.id);assert.equal(b.mainEntryCancelled,true);assert.equal(b.status,'WAITING_DROP');assert.equal(b.entrySubmitted,false);f.advance(5000);f.quote('95');await f.engine.runPursuits();b=f.store.bot(b.id);assert.equal(b.pursuitUsed,true);assert.equal(b.entryOrder?.side,'BUY');assert.ok(f.clock()<Date.parse(b.entrySendAfter!));}finally{f.store.close();}
});
test('a cancelled pending main BUY is confirmed before pursuit and fills keep their protection',async()=>{
 const f=await fixture({pursuit,cancelDropPercent:4,cancelRisePercent:2});try{f.advance(30000);await f.engine.runPursuits();const first=f.store.bot(f.bot.id).entryClientId;f.quote('103');await f.engine.runPursuits();assert.equal((await f.gateway.order('BTCUSDT',first))?.status,'CANCELED');assert.equal(f.store.bot(f.bot.id).status,'WAITING_DROP');f.quote('95');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).pursuitUsed,true);}finally{f.store.close();}
 const g=await fixture({pursuit,cancelDropPercent:4,cancelRisePercent:2});try{g.advance(30000);await g.engine.runPursuits();g.gateway.cancel=async()=>{await g.gateway.inject(g.bot.entryClientId,'filled');throw new Error('fill during cancellation');};g.quote('103');await g.engine.runPursuits();assert.equal(g.store.bot(g.bot.id).exitOrder?.side,'SELL');assert.equal(g.store.bot(g.bot.id).pursuitUsed,undefined);}finally{g.store.close();}
});
test('touch cancellation is durable while awaiting pursuit, and stop prevents it',async()=>{
 const f=await fixture({pursuit,cancelDropPercent:4,cancelRisePercent:2});try{f.quote('103');await f.engine.runPursuits();f.quote('101');f.advance(40000);await new Engine(f.store,f.gateway,f.clock).runPursuits();assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);assert.equal(f.store.bot(f.bot.id).mainEntryCancelled,true);await f.engine.cancel(f.bot.id);f.quote('95');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);}finally{f.store.close();}
});
test('only pursuit ignores the principal delay',async()=>{const f=await fixture({pursuitOnly:true,pursuit,cancelDropPercent:4});try{assert.equal(f.bot.status,'WAITING_DROP');f.quote('95');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).pursuitUsed,true);}finally{f.store.close();}});
test('simulator distinguishes recovered crossings and immediate independent pursuit',()=>{
 const start=Date.parse('2026-10-28T13:30:00Z'),rows=(prices:number[])=>prices.map((p,i)=>({time:start+i*10000,closeTime:start+i*10000+9999,open:p,high:p,low:p,close:p}));
 for(const mode of ['touch','at-start'] as const){const day=simulateBacktestDay({...config,cancelRisePercent:2,cancelRiseMode:mode},rows([100,102.5,101.5,101.5,103,99]),'2026-10-28',start,start+60000);assert.equal(day.trades.length,mode==='touch'?0:1);}
 const early=simulateBacktestDay({...config,pursuit,cancelDropPercent:4,cancelOpenDropPercent:2},rows([100,95,96,94]),'2026-10-28',start,start+40000);assert.equal(early.trades.length,1);assert.equal(early.trades[0].pursuitUsed,true);assert.ok(early.trades[0].entryTime<start+30000);
});
test('CSV round trips new modes, validates dependencies, and omits removed opportunity columns',()=>{
 const c={...config,cancelRisePercent:2,cancelRiseMode:'at-start' as const,cancelOpenDropPercent:3,cancelOpenDropMode:'touch' as const,pursuit,cancelDropPercent:4};const csv=exportPresetsCsv([{id:'fixture',environment:'demo',sortOrder:1,config:c,createdAt:'',updatedAt:''}]);const read=importPresetsCsv(csv)[0].config;assert.equal(read.cancelRiseMode,'at-start');assert.equal(read.cancelOpenDropMode,'touch');assert.equal(read.cancelOpenDropPercent,3);assert.equal(csv.includes('segunda_oportunidad'),false);assert.equal(configSchema.safeParse({...c,startDelaySeconds:0}).success,false);assert.equal(configSchema.safeParse({...c,cancelRiseMode:'bad'}).success,false);
});
