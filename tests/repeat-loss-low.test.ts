import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { FixedLowHistory } from '../server/low-history';
import { nearLowStart } from '../shared/near-low';
import { configSchema } from '../server/rules';
import { simulateBacktestDay, fetchLowWarmup } from '../server/backtest';
import { newestRunFirst } from '../shared/robot-kind';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { availableOptimizationFields, withOptimizationValue } from '../shared/backtest-optimization';
import { optimizationPlan } from '../server/backtest-optimization';
import type { BotConfig } from '../shared/types';
const start=Date.parse('2026-10-08T13:30:00Z');
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,loop:true,loopMaxBuys:10,loopMaxLossPercent:3,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
async function fixture(patch:Partial<BotConfig>={}){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=start,engine=new Engine(store,gateway,()=>now);const c={...config,...patch},presetId=randomUUID(),date=new Date(now).toISOString();store.set('demo-price-BTCUSDT','100');store.savePreset({id:presetId,config:c,sortOrder:1,environment:'demo',loopEnabled:true,createdAt:date,updatedAt:date});await engine.create(c,randomUUID(),presetId);
 const f={store,gateway,presetId,get engine(){return engine;},clock:()=>now,advance:(ms:number)=>now+=ms,restart:()=>{engine=new Engine(store,gateway,()=>now);},latest:()=>store.bots().sort(newestRunFirst)[0],settle:async()=>{await new Promise<void>(r=>setImmediate(r));await engine.exclusive(async()=>{});},cycle:async(exit='99.59')=>{const b=f.latest();now+=1000;store.set('demo-price-BTCUSDT','100');await gateway.inject(b.entryClientId,'filled');await engine.reconcile();now+=1000;store.set('demo-price-BTCUSDT',exit);await gateway.inject(store.bot(b.id).exitClientId,'sell');await engine.reconcile();await f.settle();return store.bot(b.id);}};return f;
}
test('five closed losses stop repetition before its ten-buy limit',async()=>{
 const f=await fixture();try{for(let i=1;i<=5;i++){const b=await f.cycle();assert.equal(b.loopBuyCount,i);if(i<5){assert.equal(f.store.preset(f.presetId).loopEnabled,true);assert.equal(f.store.bots().length,i+1);}else{assert.equal(b.loopLossStopped,true);assert.ok(Number(b.loopCumulativePnlPercent)<=-3);assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.store.bots().length,5);}}await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,5);}finally{f.store.close();}
});
test('profits offset losses in the net session total',async()=>{
 const f=await fixture({loopMaxLossPercent:1.5});try{await f.cycle('102');const second=await f.cycle('98');assert.ok(Number(second.loopCumulativePnlPercent)>-1.5);assert.equal(f.store.preset(f.presetId).loopEnabled,true);const third=await f.cycle('98');assert.equal(third.loopLossStopped,true);assert.equal(f.store.bots().length,3);}finally{f.store.close();}
});
test('the unrounded net result drives the limit even when each displayed result rounds to zero',async()=>{
 const f=await fixture({loopMaxLossPercent:.01});try{for(let i=0;i<3;i++){const b=await f.cycle('100.196');assert.equal(Math.abs(Number(b.realizedPercent)),0);}assert.equal(f.store.bots().length,3);assert.equal(f.latest().loopLossStopped,true);assert.ok(Number(f.latest().loopCumulativePnlPercent)<=-.01);}finally{f.store.close();}
});
test('service restart and cooldown preserve the accumulated loss',async()=>{
 const f=await fixture({loopBuyWaitMinutes:1,loopMaxLossPercent:1});try{const first=await f.cycle();const total=first.loopCumulativePnlPercent;f.restart();f.advance(60000);await f.engine.runLoopRestarts();await f.settle();assert.equal(f.latest().loopCumulativePnlPercent,total);const second=await f.cycle();assert.equal(second.loopLossStopped,true);assert.equal(f.store.bots().length,2);}finally{f.store.close();}
});
test('a new Play resets both the session loss and purchase counter',async()=>{
 const f=await fixture({loopMaxLossPercent:.1});try{await f.cycle();assert.equal(f.latest().loopLossStopped,true);const preset=f.store.preset(f.presetId);preset.loopEnabled=true;f.store.savePreset(preset);f.advance(1000);await f.engine.create(preset.config,randomUUID(),preset.id);assert.equal(f.latest().loopCumulativePnlPercent,'0');assert.equal(f.latest().loopBuyCount,0);assert.equal(f.latest().loopLossStopped,undefined);}finally{f.store.close();}
});
test('an active position keeps its protected SELL while the session loss waits for a closed result',async()=>{
 const f=await fixture({loopMaxLossPercent:.1});try{const b=f.latest();await f.gateway.inject(b.entryClientId,'filled');await f.engine.reconcile();f.store.set('demo-price-BTCUSDT','90');f.advance(1000);await f.engine.runPursuits();assert.equal(f.store.bot(b.id).exitOrder?.status,'NEW');assert.equal(f.store.bot(b.id).loopLossStopped,undefined);assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});
test('repeated reconciliation does not count a completed result twice',async()=>{
 const f=await fixture({loopBuyWaitMinutes:1});try{const b=await f.cycle();for(let i=0;i<3;i++)await f.engine.reconcile();assert.equal(f.store.bot(b.id).loopCumulativePnlPercent,b.loopCumulativePnlPercent);}finally{f.store.close();}
});
test('unvalued fee assets stop the next entry while retaining the completed sale',async()=>{
 const f=await fixture();try{const fills=f.gateway.fills.bind(f.gateway);f.gateway.fills=async(symbol,id)=>{const values=await fills(symbol,id),sell=f.store.bot(f.latest().id).exitOrder;return id===sell?.orderId?values.map(v=>({...v,commissionAsset:'UNKNOWN',commission:'0.001'})):values;};const b=await f.cycle('101');assert.equal(b.status,'COMPLETED');assert.equal(b.feesComplete,false);assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});
test('valued third-asset fees are included in the loss decision',async()=>{
 const f=await fixture({loopMaxLossPercent:.5});try{const fills=f.gateway.fills.bind(f.gateway),ticker=f.gateway.ticker.bind(f.gateway);f.gateway.ticker=async symbol=>symbol==='BNBUSDT'?'600':ticker(symbol);f.gateway.fills=async(symbol,id)=>{const values=await fills(symbol,id),sell=f.store.bot(f.latest().id).exitOrder;return id===sell?.orderId?values.map(v=>({...v,commissionAsset:'BNB',commission:'0.001'})):values;};const b=await f.cycle('100');assert.equal(b.feesComplete,true);assert.equal(b.loopLossStopped,true);assert.ok(Number(b.loopCumulativePnlPercent)<-.5);assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});
test('legacy closed cycles are restored before enforcing a newly enabled session limit',async()=>{
 const f=await fixture({loopMaxLossPercent:undefined});try{await f.cycle();await f.cycle();for(const b of f.store.bots()){b.loopCumulativePnlPercent=undefined;b.loopCountedPnlPercent=undefined;f.store.save(b);}const preset=f.store.preset(f.presetId);preset.config.loopMaxLossPercent=1;f.store.savePreset(preset);f.restart();const third=await f.cycle();assert.ok(Number(third.loopCumulativePnlPercent)<-1);assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.store.bots().length,3);}finally{f.store.close();}
});
test('fixed-date minimum reads complete hours and partial edges and only appends new data',async()=>{
 let calls=0;const intervals:string[]=[];const history=new FixedLowHistory(async(_s,from,to,interval)=>{calls++;intervals.push(interval);const step=interval==='1h'?3600000:interval==='1m'?60000:1000;return Array.from({length:(to-from)/step},(_,i)=>({time:from+i*step,low:from<start-3600000?'90':'100'}));});
 const from=start-3*86400000-13000;assert.equal(await history.read('BTCUSDT',from,start),'90');assert.ok(intervals.includes('1h'));assert.ok(intervals.includes('1m'));assert.ok(intervals.includes('1s'));assert.ok(calls<10);const before=calls;assert.equal(await history.read('BTCUSDT',from,start+1000),'90');assert.equal(calls,before+1);
});
test('fixed-date minimum includes later new lows and rejects missing historical intervals',async()=>{
 const history=new FixedLowHistory(async(_s,from,to,interval)=>{const step=interval==='1h'?3600000:interval==='1m'?60000:1000;return Array.from({length:(to-from)/step},(_,i)=>({time:from+i*step,low:from>=start?'80':'100'}));});assert.equal(await history.read('BTCUSDT',start-60000,start),'100');assert.equal(await history.read('BTCUSDT',start-60000,start+1000),'80');await assert.rejects(new FixedLowHistory(async()=>[]).read('BTCUSDT',start-60000,start),/Historial incompleto/);
});
test('hours and a Chile start datetime have different window semantics',()=>{
 assert.equal(nearLowStart({lookbackMinutes:90,distancePercent:2,waitSeconds:0},start),start-90*60000);const fixed={lookbackMinutes:60,distancePercent:2,waitSeconds:0,mode:'since' as const,sinceLocal:'2026-10-08T09:30:00'};assert.equal(nearLowStart(fixed,start),start-3600000);assert.equal(nearLowStart(fixed,start+3600000),start-3600000);
});
test('a manual minimum is the initial reference and a lower session candle survives service restart',async()=>{
 const nearLow={mode:'manual' as const,initialPrice:'97',lookbackMinutes:60,distancePercent:2};
 const f=await fixture({nearLow});
 try{
  assert.equal(f.latest().nearLowState?.low,'97');
  assert.equal(f.latest().status,'WAITING_DROP');
  f.store.set('demo-lows-BTCUSDT',[{time:start,low:'93'}]);
  f.advance(1000);f.store.set('demo-price-BTCUSDT','97');f.restart();
  await f.engine.runPursuits();
  assert.equal(f.latest().nearLowState?.low,'93');
  assert.equal(f.latest().status,'WAITING_DROP');
  f.store.set('demo-price-BTCUSDT','94');
  await f.engine.runPursuits();
  assert.equal(f.latest().status,'ENTRY_PENDING');
  assert.equal(f.latest().nearLowState?.low,'93');
  assert.equal(f.latest().config.nearLow?.initialPrice,'97');
 }finally{f.store.close();}
});
const candle=(time:number,p:number)=>({time,closeTime:time+999,open:p,high:p,low:p,close:p});
test('manual minimum round-trips through CSV and simulations need no warmup',async()=>{
 const nearLow={mode:'manual' as const,initialPrice:'97.00',lookbackMinutes:60,distancePercent:1};
 const c={...config,nearLow},now=new Date().toISOString();
 const csv=exportPresetsCsv([{id:'fixture',config:c,environment:'demo',sortOrder:1,createdAt:now,updatedAt:now}]);
 assert.deepEqual(configSchema.parse(importPresetsCsv(csv)[0].config).nearLow,nearLow);
 assert.equal(configSchema.safeParse({...c,nearLow:{...nearLow,initialPrice:undefined}}).success,false);
 assert.deepEqual(await fetchLowWarmup(c,start,async()=>{throw new Error('Unexpected warmup request');}),[]);
 const result=simulateBacktestDay(c,[100,99,96,97].map((p,i)=>candle(start+i*1000,p)),'2026-10-08',start,start+4000);
 assert.equal(result.events.find(event=>event.label.includes('Cercanía al mínimo alcanzada'))?.price,96);
});
test('simulation stops after cumulative losses before reaching the maximum buys',()=>{
 const prices=[100,101,99,100,98,99,97,98,96,97,95],rows=prices.map((p,i)=>candle(start+i*1000,p)),day=simulateBacktestDay(config,rows,'2026-10-08',start,start+prices.length*1000);assert.equal(day.trades.length,2);assert.ok(day.events.some(e=>e.label.includes('pérdida acumulada')));const unrestricted=simulateBacktestDay({...config,loopMaxLossPercent:undefined},rows,'2026-10-08',start,start+prices.length*1000);assert.ok(unrestricted.trades.length>2);
});
test('optimizer costs count towards the simulated loss limit',()=>{
 const rows=[100,101,101,102,102,103,103,104].map((p,i)=>candle(start+i*1000,p));const c={...config,exitMode:'trailing' as const,exitPercent:.1,loopMaxLossPercent:.5};const lossRows=[100,101,100.8,101.4,101.2,101.8,101.6].map((p,i)=>candle(start+i*1000,p));const day=simulateBacktestDay(c,lossRows,'2026-10-08',start,start+7000,[],.3);assert.equal(day.trades.length,1);assert.ok(day.events.some(e=>e.label.includes('pérdida acumulada')));assert.ok(rows.length);
});
test('fixed-date historical warmup uses closed aggregate candles without looking ahead',async()=>{
 const c={...config,nearLow:{lookbackMinutes:60,distancePercent:2,waitSeconds:300,mode:'since' as const,sinceLocal:'2026-10-07T10:30:00'}},calls:string[]=[];const request:typeof fetch=async input=>{const q=new URL(String(input)).searchParams,from=Number(q.get('startTime')),to=Number(q.get('endTime')),interval=q.get('interval')!,step=interval==='1h'?3600000:interval==='1m'?60000:1000;calls.push(interval);return Response.json(Array.from({length:Math.min(1000,(to+1-from)/step)},(_,i)=>[from+i*step,'100','100','100','100','1',from+(i+1)*step-1]));};const prior=await fetchLowWarmup(c,start,request);assert.ok(prior.every(p=>p.closeTime<start));assert.ok(calls.includes('1h'));const day=simulateBacktestDay(c,[104,101,102].map((p,i)=>candle(start+i*1000,p)),'2026-10-08',start,start+3000,prior);assert.ok(day.events.some(e=>e.label.includes('Cercanía al mínimo alcanzada')));
});
test('repeat CSV and optimizer retain loss, window and fixed-date settings; normals discard legacy near-low',()=>{
 const c={...config,nearLow:{lookbackMinutes:60,distancePercent:2,waitSeconds:300,mode:'since' as const,sinceLocal:'2026-10-07T10:30:00'}},now=new Date().toISOString(),csv=exportPresetsCsv([{id:'fixture',config:c,environment:'demo',sortOrder:1,createdAt:now,updatedAt:now}]);const read=configSchema.parse(importPresetsCsv(csv)[0].config);assert.deepEqual(read.nearLow,c.nearLow);assert.equal(read.loopMaxLossPercent,3);assert.equal(configSchema.safeParse({...config,loop:false}).success,false);assert.equal(configSchema.parse({...config,loop:false,loopMaxBuys:undefined,loopMaxLossPercent:undefined,nearLow:c.nearLow}).nearLow,undefined);
 const fields=availableOptimizationFields(c);assert.ok(fields.includes('loopMaxLossPercent'));assert.ok(!fields.includes('nearLowLookbackHours'));const rolling={...c,nearLow:{...c.nearLow,mode:'rolling' as const}};assert.equal(withOptimizationValue(rolling,'nearLowLookbackHours',1.5).nearLow?.lookbackMinutes,90);assert.ok(availableOptimizationFields(rolling).includes('nearLowLookbackHours'));
 const plan=optimizationPlan({config:rolling,dateFrom:'2026-10-08',dateTo:'2026-10-08',startTime:'10:30:00',endTime:'10:31:00',includeWeekends:true,variations:{loopMaxLossPercent:[1,3]},exitModes:['stop'],costPerSidePercent:.1,validationPercent:0,minCompletedTrades:0,criterion:'profit'});assert.equal(plan.configs.length,2);
});
