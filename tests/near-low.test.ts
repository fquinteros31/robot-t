import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { LowHistory, FixedLowHistory } from '../server/low-history';
import { nearLowPrice, RollingLow } from '../shared/near-low';
import { configSchema } from '../server/rules';
import { tradingPriority } from '../server/trading-priority';
import { canCancelRise } from '../shared/config-dependencies';
import { ReadBudgetError } from '../server/read-budget';
import { simulateBacktestDay, runBacktest } from '../server/backtest';
import { BacktestHistoryCache } from '../server/backtest-history-cache';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import { availableOptimizationFields, withOptimizationValue } from '../shared/backtest-optimization';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { optimizationResultsCsv } from '../shared/optimization-export';
import type { BotConfig, LowPricePoint } from '../shared/types';

const start=Date.parse('2026-10-05T13:30:00Z');
const config:BotConfig={loop:true,symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:2,sellPercent:100,partialConfirmed:false,nearLow:{lookbackMinutes:1,distancePercent:2,waitSeconds:300}};
const deep={entryTrailingPercent:1,activationMode:'none' as const,activationValue:0,exitMode:'stop' as const,exitPercent:3};
async function fixture(patch:Partial<BotConfig>={},price='104',low:(time:number)=>string=()=> '100'){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=start;store.set('demo-price-BTCUSDT',price);let loads=0;
 gateway.lowPrices=async(_symbol,from,to,interval='1s')=>{
  loads++;
  const step=interval==='1h'?3600_000:interval==='1m'?60_000:1000;
  return Array.from({length:(to-from)/step},(_,i)=>{
   const time=from+i*step;
   let value=low(time);
   for(let at=time+1000;at<time+step;at+=1000){const point=low(at);if(Number(point)<Number(value))value=point;}
   return {time,low:value};
  });
 };
 let engine=new Engine(store,gateway,()=>now);const bot=await engine.create({...config,...patch},randomUUID());
 return {store,gateway,bot,engine:()=>engine,current:()=>store.bot(bot.id),clock:()=>now,loads:()=>loads,restart:()=>{engine=new Engine(store,gateway,()=>now);},advance:(ms:number)=>now+=ms,quote:(p:string)=>store.set('demo-price-BTCUSDT',p),tick:async(p:string,ms=1000)=>{store.set('demo-price-BTCUSDT',p);now+=ms;await engine.runPursuits();},orders:()=>store.db.prepare('SELECT data FROM demo_orders').all().map(row=>JSON.parse(String(row.data)))};
}
test('near-low percentage is a maximum above the low, including equality and zero',()=>{
 assert.equal(nearLowPrice('102','100',2),true);assert.equal(nearLowPrice('102.00001','100',2),false);assert.equal(nearLowPrice('100','100',0),true);assert.equal(nearLowPrice('100.01','100',0),false);
});
test('unlimited proximity keeps listening for hours and survives restart before a later match',async()=>{
 const f=await fixture({nearLow:{...config.nearLow!,waitSeconds:undefined}});try{await f.tick('104',2*3600000);assert.equal(f.current().status,'WAITING_DROP');assert.equal(f.orders().length,0);f.restart();await f.tick('101');assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.orders().length,1);}finally{f.store.close();}
});
test('manual stop and an enabled general deadline still terminate unlimited proximity waiting',async()=>{
 for(const general of [false,true]){const f=await fixture({nearLow:{...config.nearLow!,waitSeconds:undefined},cancelAfterMinutes:general?1:undefined});try{if(general)await f.tick('104',61000);else{f.engine().requestStop(f.bot.id);await f.engine().reconcile();}assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().length,0);}finally{f.store.close();}}
});
test('unlimited proximity tolerates missing history without sending unvalidated orders',async()=>{
 const f=await fixture({nearLow:{...config.nearLow!,waitSeconds:undefined}});try{const read=f.gateway.lowPrices.bind(f.gateway);f.gateway.lowPrices=async()=>[];await f.tick('101',3600000);assert.equal(f.current().status,'WAITING_DROP');assert.equal(f.orders().length,0);f.gateway.lowPrices=read;await f.tick('101');assert.equal(f.current().entryOrder?.status,'NEW');}finally{f.store.close();}
});
test('simulation and CSV support an omitted proximity timeout without treating it as zero',()=>{
 const c={...config,nearLow:{lookbackMinutes:60,distancePercent:2}},prior=Array.from({length:3600},(_,i)=>candle(start-3600000+i*1000,100)),rows=Array.from({length:610},(_,i)=>candle(start+i*1000,i<600?104:i<602?101:i<604?102.1:99));const day=simulateBacktestDay(c,rows,'2026-10-05',start,start+610000,prior);assert.equal(day.events.find(e=>e.label.includes('Cercanía al mínimo alcanzada'))?.time,start+600000);assert.equal(day.trades.length,1);
 const at=new Date().toISOString(),csv=exportPresetsCsv([{id:'fixture',config:c,environment:'demo',sortOrder:1,createdAt:at,updatedAt:at}]);assert.equal(configSchema.parse(importPresetsCsv(csv)[0].config).nearLow?.waitSeconds,undefined);assert.ok(!availableOptimizationFields(c).includes('nearLowWaitSeconds'));
});
test('a five-minute maximum permits immediate submission when already close',async()=>{
 const f=await fixture({},'101');try{assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.current().entryOrder?.executedQty,'0');assert.equal(f.current().nearLowState?.acceptedAt,new Date(start).toISOString());assert.equal(f.clock(),start);}finally{f.store.close();}
});
test('a five-minute maximum submits at minute two as soon as proximity is met',async()=>{
 const f=await fixture();try{assert.equal(f.current().status,'WAITING_DROP');assert.equal(f.orders().length,0);await f.tick('102',120000);assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.current().entryStrategy,'main');assert.equal(f.current().nearLowState?.acceptedAt,new Date(start+120000).toISOString());assert.equal(f.orders().length,1);}finally{f.store.close();}
});
test('zero wait evaluates at startup and cancels an out-of-zone main without an order',async()=>{
 const f=await fixture({nearLow:{...config.nearLow!,waitSeconds:0}});try{assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().length,0);await f.tick('100');assert.equal(f.orders().length,0);}finally{f.store.close();}
});
test('timeout cancels without later submission and never resets the original clock',async()=>{
 const f=await fixture();try{const at=f.current().nearLowState!.startedAt;await f.tick('104',299000);assert.equal(f.current().status,'WAITING_DROP');await f.tick('104',1000);assert.equal(f.current().status,'CANCELLED');assert.equal(f.current().nearLowState!.startedAt,at);await f.tick('100');assert.equal(f.orders().length,0);}finally{f.store.close();}
});
test('new lows tighten the allowed zone instead of using the initial minimum',async()=>{
 const f=await fixture({},'104',time=>time>=start+2000?'90':'100');try{await f.tick('101',5000);assert.equal(f.current().entrySubmitted,false);assert.equal(f.current().nearLowState?.low,'90');await f.tick('91');assert.equal(f.current().entryOrder?.status,'NEW');}finally{f.store.close();}
});
test('a fixed Chile date retains an old low and includes later new lows before repeat entry',async()=>{
 const nearLow={...config.nearLow!,mode:'since' as const,sinceLocal:'2026-10-05T09:30:00'};
 const fixed=await fixture({nearLow},'104',time=>time===start-60000?'80':'100');try{await fixed.tick('101',5000);assert.equal(fixed.current().nearLowState?.low,'80');assert.equal(fixed.current().entrySubmitted,false);}finally{fixed.store.close();}
 const f=await fixture({nearLow});try{f.gateway.lowPrices=async(_s,from,to,interval='1s')=>{const step=interval==='1h'?3600000:interval==='1m'?60000:1000;return Array.from({length:(to-from)/step},(_,i)=>({time:from+i*step,low:from+i*step>=start+1000?'90':'100'}));};await f.tick('101',5000);assert.equal(f.current().entrySubmitted,false);assert.equal(f.current().nearLowState?.low,'90');await f.tick('91');assert.equal(f.current().entryOrder?.status,'NEW');}finally{f.store.close();}
});
test('an old low leaves the rolling window, allowing entry before the maximum wait',async()=>{
 const f=await fixture({},'104',time=>time===start-60000?'80':'100');try{assert.equal(f.current().nearLowState?.low,'80');await f.tick('101',1000);assert.equal(f.current().nearLowState?.low,'100');assert.equal(f.current().entryOrder?.status,'NEW');}finally{f.store.close();}
});
test('restart preserves the maximum wait and cannot authorize a late in-zone entry',async()=>{
 const f=await fixture();try{f.advance(300001);f.restart();await f.tick('100',0);assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().length,0);}finally{f.store.close();}
});
test('a price jump during final validation prevents submitting outside the zone',async()=>{
 const f=await fixture();try{const account=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{f.quote('104');return account();};await f.tick('101');assert.equal(f.orders().length,0);assert.equal(f.current().status,'WAITING_DROP');}finally{f.store.close();}
});
test('expiration during final validation prevents late submission even if the price is close',async()=>{
 const f=await fixture();try{const account=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{f.advance(300001);return account();};await f.tick('101');assert.equal(f.orders().length,0);assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
});
test('stop during a historical read is honored before any main BUY',async()=>{
 const f=await fixture();try{const load=f.gateway.lowPrices.bind(f.gateway);f.gateway.lowPrices=async(...args)=>{f.engine().requestStop(f.bot.id);return load(...args);};await f.tick('101');assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().length,0);}finally{f.store.close();}
});
test('missing historical prices never authorize an entry and expire within the original wait',async()=>{
 const f=await fixture();try{f.gateway.lowPrices=async()=>[];await f.tick('101');assert.equal(f.current().entrySubmitted,false);assert.match(f.current().error??'',/historial/i);await f.tick('100',300000);assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().length,0);}finally{f.store.close();}
});
test('a slow historical read cannot authorize the main using a stale minimum',async()=>{
 const f=await fixture();try{const read=f.gateway.lowPrices.bind(f.gateway);f.gateway.lowPrices=async(...args)=>{f.advance(6000);return read(...args);};await f.tick('101');assert.equal(f.current().entrySubmitted,false);assert.match(f.current().error??'',/desactualizada/);assert.equal(f.orders().length,0);}finally{f.store.close();}
});
test('normal robots ignore the legacy near-low option',async()=>{
 const f=await fixture({loop:false});try{assert.equal(f.current().config.nearLow,undefined);assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(configSchema.parse({...config,loop:false}).nearLow,undefined);}finally{f.store.close();}
});
test('an old normal still waiting for near-low cannot silently buy when the feature moves to repetition',async()=>{
 const f=await fixture({loop:false,nearLow:undefined,startDelaySeconds:300});try{const b=f.current();b.config.nearLow=config.nearLow;b.config.startDelaySeconds=0;f.store.save(b);await f.tick('101');assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().length,0);assert.match(f.current().error??'',/repetición/);}finally{f.store.close();}
});
test('drop and proximity must both hold, and proximity waiting does not restart after the old drop timeout',async()=>{
 const f=await fixture({loopActivationDropPercent:-5,loopEntryTimeoutSeconds:2},'104',()=> '90');try{await f.tick('98',10000);assert.equal(f.current().entrySubmitted,false);assert.equal(f.store.bots().length,1);await f.tick('91');assert.equal(f.current().entryOrder?.status,'NEW');}finally{f.store.close();}
});
test('proximity is an entry permission and does not cancel an already submitted trailing BUY',async()=>{
 const f=await fixture({},'101');try{await f.tick('110',400000);await f.engine().reconcile();assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.orders().length,1);}finally{f.store.close();}
});
test('after sending a proximity-only buy, a broken public ticker cannot prevent fill reconciliation and protection',async()=>{
 const f=await fixture({},'101');
 try{
  const entry=f.current().entryOrder!;
  const ticker=f.gateway.ticker.bind(f.gateway);
  let calls=0;
  f.gateway.ticker=async()=>{calls++;throw new ReadBudgetError();};
  await f.engine().runPursuits();
  await f.engine().reconcile();
  assert.equal(calls,0);
  const brokenTicker=f.gateway.ticker;
  f.gateway.ticker=ticker;
  await f.gateway.inject(entry.clientOrderId,'filled');
  f.gateway.ticker=brokenTicker;
  await f.engine().reconcile();
  assert.equal(f.current().exitOrder?.status,'NEW');
  assert.equal(f.orders().filter(order=>order.side==='BUY').length,1);
 }finally{f.store.close();}
});
test('a temporary failure to read an accepted buy keeps its status, then confirms the same order',async()=>{
 const f=await fixture({},'101');
 try{
  const id=f.current().entryOrder!.orderId, read=f.gateway.order.bind(f.gateway);
  f.gateway.order=async()=>{throw new ReadBudgetError();};
  await f.engine().reconcile();
  assert.equal(f.current().status,'ENTRY_PENDING');
  assert.match(f.current().orderReadRetry??'',/misma orden automáticamente/);
  f.gateway.order=read;
  await f.engine().reconcile();
  assert.equal(f.current().entryOrder?.orderId,id);
  assert.equal(f.current().orderReadRetry,undefined);
  assert.equal(f.orders().length,1);
 }finally{f.store.close();}
});
test('a price guard cannot delay protecting a fill reported by the order endpoint',async()=>{
 const f=await fixture({weaknessPercent:2},'101');
 try{
  await f.gateway.inject(f.current().entryClientId,'filled');
  f.gateway.ticker=async()=>{throw new ReadBudgetError();};
  await f.engine().reconcile();
  assert.equal(f.current().exitOrder?.status,'NEW');
  assert.equal(f.orders().filter(order=>order.side==='BUY').length,1);
 }finally{f.store.close();}
});
test('scheduled proximity uses its programmed start and still sends early upon matching',async()=>{
 const f=await fixture({scheduledLocal:'2026-10-05T10:31:00'});try{f.advance(60000);await f.engine().runScheduled();assert.equal(f.current().nearLowState?.startedAt,new Date(start+60000).toISOString());await f.tick('101',120000);assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.clock(),start+180000);}finally{f.store.close();}
});
test('waiting for proximity does not freeze background work for the full wait',async()=>{
 const f=await fixture();try{assert.equal(tradingPriority([f.current()],f.clock()).paused,false);}finally{f.store.close();}
});
const candle=(time:number,p:number)=>({time,closeTime:time+999,open:p,high:p,low:p,close:p});
const warmup=()=>Array.from({length:60},(_,i)=>candle(start-60000+i*1000,100));
test('simulation activates as soon as close, then waits for its own trailing rebound',()=>{
 const rows=[104,104,101,101,102.1,99].map((p,i)=>candle(start+i*1000,p)),day=simulateBacktestDay(config,rows,'2026-10-05',start,start+6000,warmup());
 assert.equal(day.events.find(e=>e.label.includes('Cercanía al mínimo alcanzada'))?.time,start+2000);assert.equal(day.trades.length,1);assert.equal(day.trades[0].entryTime,start+4000);
});
test('simulation never uses a future low to pass the startup check',()=>{
 const day=simulateBacktestDay({...config,nearLow:{...config.nearLow!,waitSeconds:0}},[104,100,101].map((p,i)=>candle(start+i*1000,p)),'2026-10-05',start,start+3000,warmup());assert.equal(day.trades.length,0);assert.equal(day.status,'cancelled');
});
test('simulation expires old lows and rejects incomplete pre-start history',()=>{
 const prior=warmup();prior[0]=candle(start-60000,80);const rows=[104,101,102.1].map((p,i)=>candle(start+i*1000,p));const day=simulateBacktestDay(config,rows,'2026-10-05',start,start+3000,prior);assert.equal(day.events.find(e=>e.label.includes('Cercanía al mínimo alcanzada'))?.time,start+1000);assert.throws(()=>simulateBacktestDay(config,rows,'2026-10-05',start,start+3000,prior.slice(1)),/historial previo/);
});
test('completed one-second low history is shared across overlapping requests and only downloads missing rows',async()=>{
 let calls=0;const history=new LowHistory(async(_s,from,to)=>{calls++;return Array.from({length:(to-from)/1000},(_,i)=>({time:from+i*1000,low:'100'}));});
 await Promise.all(Array.from({length:10},()=>history.read('BTCUSDT',start-60000,start)));assert.equal(calls,1);const next=await history.read('BTCUSDT',start-59000,start+1000);assert.equal(calls,2);assert.equal(next.length,60);assert.equal(next[0].time,start-59000);
});
test('rolling cache advances from new seconds, including when the old minimum expires',async()=>{
 const reads:Array<[number,number]>=[];
 const low=new LowHistory(async(_symbol,from,to)=>{
  reads.push([from,to]);
  return Array.from({length:(to-from)/1000},(_,i)=>({time:from+i*1000,low:from+i*1000===start-60_000?'80':from+i*1000===start+1000?'90':'100'}));
 });
 assert.equal((await low.minimum('BTCUSDT',start-60_000,start)).low,'80');
 assert.equal((await low.minimum('BTCUSDT',start-59_000,start+1000)).low,'100');
 assert.equal((await low.minimum('BTCUSDT',start-58_000,start+2000)).low,'90');
 assert.deepEqual(reads,[[start-60_000,start],[start,start+1000],[start+1000,start+2000]]);
});
test('a recent shared quote drives entry without per-robot ticker reads and preserves the latest intrasecond low',async()=>{
 const f=await fixture();
 try{
  const engine=f.engine();
  f.gateway.prices=async()=>[];
  engine.pollStopProtection();
  f.advance(200);
  engine.observeProtectionPrice('BTCUSDT','90',f.clock());
  f.advance(100);
  engine.observeProtectionPrice('BTCUSDT','101',f.clock());
  const ticker=f.gateway.ticker.bind(f.gateway);
  f.gateway.ticker=async()=>{throw new Error('No se esperaba una consulta de precio');};
  await engine.runPursuits();
  assert.equal(f.current().nearLowState?.low,'90');
  assert.equal(f.current().entrySubmitted,false);
  f.gateway.ticker=ticker;
  f.advance(100);
  f.quote('91');
  engine.observeProtectionPrice('BTCUSDT','91',f.clock());
  await engine.runPursuits();
  assert.equal(f.current().entryOrder?.status,'NEW');
 }finally{f.store.close();}
});
test('gaps or invalid low prices fail closed rather than silently shortening the lookback',async()=>{
 for(const corrupt of [true,false]){const history=new LowHistory(async(_s,from,to)=>Array.from({length:(to-from)/1000},(_,i)=>({time:from+i*1000,low:corrupt&&i===1?'NaN':'100'})).filter((_,i)=>corrupt||i!==1));await assert.rejects(history.read('BTCUSDT',start-60000,start),/Historial incompleto/);}
 const q=new RollingLow();q.add(1,80);q.add(2,100);assert.equal(q.minimum(1),80);assert.equal(q.minimum(2),100);
});
test('API dependencies reject fixed waiting and open guards while CSV preserves optional near-low settings',()=>{
 assert.equal(canCancelRise({...config,startDelaySeconds:30}),false);for(const patch of [{startDelaySeconds:30},{cancelRisePercent:2},{cancelOpenDropPercent:2},{nearLow:{...config.nearLow!,lookbackMinutes:0}},{nearLow:{...config.nearLow!,waitSeconds:-1}}])assert.equal(configSchema.safeParse({...config,...patch}).success,false);
 const at=new Date().toISOString(),csv=exportPresetsCsv([{id:'fixture',config,sortOrder:1,environment:'demo',createdAt:at,updatedAt:at}]);assert.deepEqual(configSchema.parse(importPresetsCsv(csv)[0].config).nearLow,config.nearLow);
 const rows=csv.split('\r\n').map(row=>row.split(',')),keep=rows[0].map((s,i)=>s.includes('minimo')?-1:i).filter(i=>i>=0);assert.equal(importPresetsCsv(rows.map(row=>keep.map(i=>row[i]).join(',')).join('\r\n'))[0].config.nearLow,undefined);
});
const history:typeof fetch=async input=>{const q=new URL(String(input)).searchParams,from=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.min(1000,(end+1-from)/1000)},(_,i)=>{const t=from+i*1000,p=t<start?100:t<start+2000?104:t<start+4000?101:t<start+5000?102.1:99;return [t,String(p),String(p),String(p),String(p),'1',t+999];}));};
test('historical tests and optimizer load earlier prices without trading before the chosen start',async()=>{
 const request={config:{...config,symbol:'LOWWINDOWUSDT'},dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:06',includeWeekends:true};
 const result=await runBacktest(request,history,new BacktestHistoryCache());assert.equal(result.points[0].time,start);assert.equal(result.days[0].trades.length,1);
 const plan=optimizationPlan({...request,variations:{nearLowWaitSeconds:[0,300]},exitModes:['stop'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'});const optimized=await runOptimization(plan,new AbortController().signal,()=>{},history,new BacktestHistoryCache());assert.equal(optimized.candidates.length,2);assert.equal(optimized.candidates.find(c=>c.config.nearLow?.waitSeconds===0)?.training.completedTrades,0);assert.equal(optimized.candidates.find(c=>c.config.nearLow?.waitSeconds===300)?.training.completedTrades,1);assert.match(optimizationResultsCsv(optimized,optimized.candidates),/minimo_espera_maxima_segundos/);
 assert.ok(availableOptimizationFields(config).includes('nearLowWaitSeconds'));assert.ok(!availableOptimizationFields(config).includes('startDelaySeconds'));assert.equal(withOptimizationValue(config,'nearLowDistancePercent',1).nearLow?.distancePercent,1);assert.equal(config.nearLow?.distancePercent,2);
});
