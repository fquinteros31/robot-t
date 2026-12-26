import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { simulateBacktestDay } from '../server/backtest';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,startDelaySeconds:30,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
async function fixture(overrides:Partial<BotConfig>={}){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-05T13:29:00Z');const engine=new Engine(store,gateway,()=>now);store.set('demo-price-BTCUSDT','60000');
 const bot=await engine.create({...config,...overrides},randomUUID());
 return {store,gateway,engine,bot,clock:()=>now,advance:(ms:number)=>{now+=ms;},quote:(p:string)=>store.set('demo-price-BTCUSDT',p)};
}
test('delay survives restart, sends once, and anchors percent activation to original open',async()=>{
 const f=await fixture({activationMode:'percent',activationValue:2});try{
  assert.equal(f.bot.status,'WAITING_START');assert.equal(f.bot.entrySubmitted,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n,0);
  f.advance(29000);f.quote('60300');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);
  f.advance(1000);const recovered=new Engine(f.store,f.gateway,f.clock);await recovered.runPursuits();await recovered.runPursuits();
  const b=f.store.bot(f.bot.id);assert.equal(b.openingPrice,'60000');assert.equal(b.cancellationReferencePrice,'60000');assert.equal(b.entryOrder?.stopPrice,'61200');assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n,1);
 }finally{f.store.close();}
});
test('zero delay sends immediately and a crossed activation begins trailing at submission',async()=>{
 const f=await fixture({startDelaySeconds:0});try{assert.equal(f.store.bot(f.bot.id).entryOrder?.side,'BUY');}finally{f.store.close();}
 const g=await fixture({activationMode:'percent',activationValue:1});try{g.advance(30000);g.quote('61200');await g.engine.runPursuits();assert.equal(g.store.bot(g.bot.id).entrySubmitted,true);assert.equal(g.store.bot(g.bot.id).entryParams?.stopPrice,undefined);}finally{g.store.close();}
});
for(const path of ['delay','scheduled','repeat-drop'] as const)test(`fixed amount fallback reads the balance at submission for ${path}`,async()=>{
 const overrides:Partial<BotConfig>=path==='scheduled'?{scheduledLocal:'2026-10-05T10:30:00',startDelaySeconds:undefined}:
   path==='repeat-drop'?{loop:true,loopActivationDropPercent:-2,startDelaySeconds:undefined}:{};
 const f=await fixture({...overrides,capital:450,capitalFallbackPercent:97});
 try{
  const account=f.gateway.account.bind(f.gateway);
  f.gateway.account=async()=>{
    const snapshot=await account();
    snapshot.balances.find(balance=>balance.asset==='USDT')!.free='400';
    return snapshot;
  };
  assert.equal(f.bot.capitalReserved,'450');
  f.advance(60_000);
  if(path==='scheduled')await f.engine.runScheduled();
  else{
    if(path==='repeat-drop')f.quote('58000');
    await f.engine.runPursuits();
  }
  const bot=f.store.bot(f.bot.id);
  assert.equal(bot.capitalReserved,'388');
  assert.equal(bot.entryOrder?.side,'BUY');
  assert.equal((await f.gateway.openOrders(bot.config.symbol)).length,1);
 }finally{f.store.close();}
});
test('legacy zero-wait rise values cannot cancel an existing pending BUY or simulation',async()=>{
 const f=await fixture({startDelaySeconds:0,cancelRisePercent:3});try{f.quote('61800');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).entryOrder?.status,'NEW');assert.notEqual(f.store.bot(f.bot.id).status,'CANCELLED');}finally{f.store.close();}
 const start=Date.parse('2026-10-05T13:30:00Z'),rows=[100,104,106].map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p}));const day=simulateBacktestDay({...config,startDelaySeconds:0,cancelRisePercent:3},rows,'2026-10-05',start,start+3000);assert.equal(day.events.some(event=>event.label.includes('subida desde el open')),false);assert.equal(day.trades.length,1);
});
test('scheduled delay fixes the scheduled second open and elapsed wait, not the later validation quote',async()=>{
 const f=await fixture({scheduledLocal:'2026-10-05T10:30:00'});try{
  let reads=0;Object.assign(f.gateway,{openingPrice:async(_symbol:string,at:number)=>{reads++;assert.equal(at,Date.parse('2026-10-05T13:30:00Z'));return '60000';}});
  f.advance(70000);f.quote('60600');await f.engine.runScheduled();let b=f.store.bot(f.bot.id);assert.equal(b.openingPrice,'60000');assert.equal(b.startedAt,'2026-10-05T13:30:00.000Z');assert.equal(b.entrySendAfter,'2026-10-05T13:30:30.000Z');assert.equal(b.entrySubmitted,false);assert.equal(reads,1);
  f.advance(20000);await f.engine.runPursuits();b=f.store.bot(b.id);assert.equal(b.entrySubmitted,true);assert.equal(b.cancellationReferencePrice,'60000');
 }finally{f.store.close();}
});
test('strong rise cancels during delay and never creates a pursuit',async()=>{
 const f=await fixture({cancelRisePercent:3,cancelDropPercent:4,pursuit:{entryTrailingPercent:1,exitMode:'stop',exitPercent:2}});try{
  f.quote('61800');await f.engine.runPursuits();f.advance(30000);await f.engine.runPursuits();const b=f.store.bot(f.bot.id);assert.equal(b.status,'WAITING_DROP');assert.equal(b.mainEntryCancelReason,'rise');assert.equal(b.entrySubmitted,false);assert.equal(b.pursuitUsed,undefined);
 }finally{f.store.close();}
});
test('strong rise cancels pending BUY but a partial/full purchase retains protection',async()=>{
 const f=await fixture({cancelRisePercent:3});try{f.advance(30000);await f.engine.runPursuits();f.quote('61800');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).entryCancelReason,'rise');}finally{f.store.close();}
 for(const event of ['partial','filled'] as const){const g=await fixture({cancelRisePercent:3});try{g.advance(30000);await g.engine.runPursuits();await g.gateway.inject(g.bot.entryClientId,event);g.quote('61800');await g.engine.runPursuits();await g.engine.reconcile();const b=g.store.bot(g.bot.id);assert.notEqual(b.status,'CANCELLED');if(event==='filled')assert.equal(b.exitOrder?.side,'SELL');else assert.equal(b.entryOrder?.status,'PARTIALLY_FILLED');}finally{g.store.close();}}
});
test('drop during delay arms only pursuit, including rebound before dispatch',async()=>{
 const f=await fixture({pursuitOnly:true,cancelDropPercent:4,pursuit:{entryTrailingPercent:1,exitMode:'stop',exitPercent:2}});try{
  f.quote('57600');await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).entrySubmitted,true);f.advance(30000);f.quote('59000');await f.engine.runPursuits();const b=f.store.bot(f.bot.id);assert.equal(b.pursuitUsed,true);assert.ok(b.entryClientId.startsWith('rp'));assert.equal(b.dropReferencePrice,'60000');assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n,1);
 }finally{f.store.close();}
});
test('drop without pursuit, stop, and general deadline prevent a delayed BUY',async()=>{
 for(const action of ['drop','stop','deadline']){const f=await fixture({cancelOpenDropPercent:4,cancelAfterMinutes:action==='deadline'?1:undefined,startDelaySeconds:120});try{
  if(action==='drop'){f.quote('57600');await f.engine.runPursuits();}else if(action==='stop')await f.engine.cancel(f.bot.id);else{f.advance(60000);await f.engine.runPursuits();}
  assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);
 }finally{f.store.close();}}
});
test('lost delayed POST is never replayed',async()=>{
 const f=await fixture();try{let sent=0;f.gateway.place=async()=>{sent++;throw new Error('uncertain response');};f.advance(30000);await f.engine.runPursuits();for(let i=0;i<3;i++)await new Engine(f.store,f.gateway,f.clock).reconcile();assert.equal(sent,1);assert.equal(f.store.bot(f.bot.id).entrySubmitted,true);}finally{f.store.close();}
});
test('ten delayed robots dispatch independently of a stalled first quote',async()=>{
 const f=await fixture();let release:(value:string)=>void=()=>{};let running:Promise<void>|undefined;
 try{
  for(let i=1;i<10;i++)await f.engine.create(config,randomUUID());f.advance(30000);
  const original=f.gateway.ticker.bind(f.gateway);let reads=0;
  f.gateway.ticker=async symbol=>{if(++reads===1)return new Promise<string>(resolve=>{release=resolve;});return original(symbol);};
  running=f.engine.runPursuits();await new Promise(resolve=>setTimeout(resolve,60));
  assert.equal(f.store.bots().filter(b=>b.entrySubmitted).length,9);release('60000');await running;assert.equal(f.store.bots().filter(b=>b.entrySubmitted).length,10);
 }finally{release('60000');await running;f.store.close();}
});
test('stop during pursuit validation prevents an unsent delayed purchase',async()=>{
 const f=await fixture({cancelDropPercent:4,pursuit:{entryTrailingPercent:1,exitMode:'stop',exitPercent:2}});
 try{f.quote('57600');const original=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{f.engine.requestStop(f.bot.id);return original();};await f.engine.runPursuits();assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).entrySubmitted,false);}finally{f.store.close();}
});
test('schema and CSV preserve zero delay and reject repetition or rise without opening option',()=>{
 assert.equal(configSchema.safeParse({...config,startDelaySeconds:0,cancelRisePercent:3}).success,false);assert.equal(configSchema.safeParse({...config,startDelaySeconds:0,cancelRisePercent:undefined}).success,true);
 for(const c of [{...config,startDelaySeconds:-1},{...config,startDelaySeconds:.5},{...config,loop:true},{...config,startDelaySeconds:undefined,cancelRisePercent:3}])assert.equal(configSchema.safeParse(c).success,false);
 const csv=exportPresetsCsv([{id:'fixture',sortOrder:1,environment:'demo',config:{...config,startDelaySeconds:30,cancelRisePercent:3},createdAt:'',updatedAt:''}]);const imported=importPresetsCsv(csv)[0].config;assert.equal(imported.startDelaySeconds,30);assert.equal(imported.cancelRisePercent,3);
});
test('simulator waits before trailing and cancels observed rise from original open',()=>{
 const start=Date.parse('2026-10-05T13:30:00Z');const rows=[60000,60600,60000,60000,60600,59000].map((p,i)=>({time:start+i*10000,closeTime:start+i*10000+9999,open:p,high:p,low:p,close:p}));
 const result=simulateBacktestDay(config,rows,'2026-10-05',start,start+60000);assert.equal(result.trades.length,1);assert.ok(result.trades[0].entryTime>=start+40000);
 const cancelled=simulateBacktestDay({...config,cancelRisePercent:1},rows,'2026-10-05',start,start+60000);assert.equal(cancelled.trades.length,0);assert.ok(cancelled.events.some(e=>e.label.includes('subida desde el open')));
});
