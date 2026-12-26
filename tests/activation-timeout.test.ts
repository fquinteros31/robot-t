import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { simulateBacktestDay } from '../server/backtest';
import { effectiveEntryConfig } from '../shared/config-migration';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { availableOptimizationFields, withOptimizationValue } from '../shared/backtest-optimization';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import { emptyOptimizationFilters } from '../shared/optimization-results';
import { optimizationMarkdown } from '../shared/optimization-export';
import type { BotConfig, PullbackConfig } from '../shared/types';

const base:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:2,sellPercent:100,partialConfirmed:false,activationTimeoutSeconds:30};
const deep={entryTrailingPercent:1,activationMode:'none' as const,activationValue:0,exitMode:'stop' as const,exitPercent:3};
const pullback:PullbackConfig={...deep,minRisePercent:5,maxRisePercent:20,minDropPercent:3,maxDropPercent:8,activationTimeoutSeconds:5};
async function fixture(patch:Partial<BotConfig>={}){
 const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-29T13:30:00Z');const c={...base,...patch},presetId=randomUUID(),at=new Date(now).toISOString();store.set('demo-price-BTCUSDT','100');store.savePreset({id:presetId,config:c,environment:'demo',sortOrder:1,loopEnabled:!!c.loop,createdAt:at,updatedAt:at});let engine=new Engine(store,gateway,()=>now);const bot=await engine.create(c,randomUUID(),presetId);
 return {store,gateway,presetId,bot,current:()=>store.bot(bot.id),clock:()=>now,engine:()=>engine,restart:()=>{engine=new Engine(store,gateway,()=>now);},advance:(ms:number)=>now+=ms,tick:async(p='100',ms=1000)=>{store.set('demo-price-BTCUSDT',p);now+=ms;await engine.runPursuits();},orders:()=>store.db.prepare('SELECT data FROM demo_orders').all().map(row=>JSON.parse(String(row.data)))};
}

test('positive activation timeout waits for activation, then expires exactly at its own deadline',async()=>{
 const f=await fixture({activationMode:'percent',activationValue:5});try{await f.tick('104',120000);assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.current().weaknessActivatedAt,undefined);await f.tick('105');const at=f.current().weaknessActivatedAt;await f.tick('104',29000);assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.current().weaknessActivatedAt,at);await f.tick('104',1000);assert.equal(f.current().status,'CANCELLED');assert.equal(f.current().entryOrderHistory?.[0].status,'CANCELED');}finally{f.store.close();}
});

test('zero activation starts the timer at trailing submission without requiring strength protection',async()=>{
 const f=await fixture();try{assert.equal(f.current().config.weaknessPercent,undefined);await f.tick('100',29999);assert.equal(f.current().entryOrder?.status,'NEW');await f.tick('100',1);assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
});

test('delayed main does not start its activation timer during its initial wait',async()=>{
 const f=await fixture({startDelaySeconds:60});try{await f.tick('100',59000);assert.equal(f.current().weaknessActivatedAt,undefined);await f.tick('100',1000);assert.equal(f.current().entrySubmitted,true);await f.tick('100',29000);assert.equal(f.current().status,'ENTRY_PENDING');await f.tick('100',1000);assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
});

test('activation timer survives service restart and expires even if quote reads fail',async()=>{
 const f=await fixture();try{const at=f.current().weaknessActivatedAt;f.restart();f.advance(30000);f.gateway.ticker=async()=>{throw new Error('quote unavailable');};await f.engine().runPursuits();assert.equal(f.current().status,'CANCELLED');assert.equal(f.current().weaknessActivatedAt,undefined);assert.ok(at);}finally{f.store.close();}
});

test('a quote read failing as the activation deadline arrives does not defer cancellation',async()=>{
 const f=await fixture();try{f.advance(29000);f.gateway.ticker=async()=>{f.advance(1000);throw new Error('quote timed out');};await f.engine().runPursuits();assert.equal(f.current().status,'CANCELLED');assert.equal(f.current().entryOrderHistory?.[0].status,'CANCELED');}finally{f.store.close();}
});

test('an already bought position retains its exit after the entry activation deadline',async()=>{
 const f=await fixture();try{await f.gateway.inject(f.current().entryClientId,'filled');await f.engine().reconcile();const exit=f.current().exitClientId;await f.tick('100',60000);assert.equal(f.current().exitClientId,exit);assert.equal(f.current().exitOrder?.status,'NEW');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});

test('expiration cancels a partial BUY remainder and protects the purchased quantity',async()=>{
 const f=await fixture();try{await f.gateway.inject(f.current().entryClientId,'partial');await f.tick('100',30000);assert.equal(f.current().entryOrder?.status,'CANCELED');assert.ok(Number(f.current().buyQty)>0);assert.equal(f.current().exitOrder?.side,'SELL');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});

test('fill racing with timeout cancellation is protected and does not start another route',async()=>{
 const f=await fixture({pursuit:deep,cancelDropPercent:10});try{f.gateway.cancel=async()=>{await f.gateway.inject(f.current().entryClientId,'filled');throw new Error('filled concurrently');};await f.tick('100',30000);await f.tick('90');assert.equal(f.current().exitOrder?.side,'SELL');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});

test('an unknown cancellation stays pending and never permits a replacement BUY',async()=>{
 const f=await fixture({pursuit:deep,cancelDropPercent:10});try{f.gateway.cancel=async()=>{throw new Error('lost response');};const query=f.gateway.order.bind(f.gateway);let reads=0;f.gateway.order=async(...args)=>++reads===1?query(...args):undefined;await f.tick('100',30000);await f.tick('90');assert.equal(f.current().status,'ERROR');assert.ok(f.current().routeTransition);assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});

test('expired pullback can later use a deep rebound with an independent activation timer',async()=>{
 const f=await fixture({pursuitOnly:true,pursuit:{...deep,activationTimeoutSeconds:10},cancelDropPercent:10,pullback});try{await f.tick('106');await f.tick('102.82');await f.tick('102',5000);assert.equal(f.current().entrySubmitted,false);assert.equal(f.current().pullbackState?.invalidated,true);await f.tick('90');assert.equal(f.current().entryStrategy,'pursuit');await f.tick('90',9999);assert.equal(f.current().entryOrder?.status,'NEW');await f.tick('90',1);assert.equal(f.current().status,'CANCELLED');assert.equal(f.orders().filter(o=>o.status==='NEW'&&o.side==='BUY').length,0);}finally{f.store.close();}
});

test('alternative entries do not inherit the main activation timeout',async()=>{
 const f=await fixture({pursuitOnly:true,pursuit:deep,cancelDropPercent:10});try{await f.tick('90',60000);assert.equal(f.current().entryStrategy,'pursuit');await f.tick('90',60000);assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(effectiveEntryConfig(f.current().config,true).activationTimeoutSeconds,undefined);}finally{f.store.close();}
});

test('repetition expiration stops the session instead of sending another BUY',async()=>{
 const f=await fixture({loop:true,loopActivationDropPercent:-5,loopEntryTimeoutSeconds:5});try{await f.tick('95');await f.tick('95',30000);await f.engine().runLoopRestarts();assert.equal(f.current().status,'CANCELLED');assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});

test('native exchange activation time is used when activation occurred between observations',async()=>{
 const f=await fixture({activationMode:'percent',activationValue:5});try{const order=f.current().entryOrder!;order.trailingTime=f.clock()-60000;f.store.bot(f.bot.id);const bot=f.current();bot.entryOrder=order;f.store.save(bot);await f.tick('100');assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
});

test('strength and activation timeout remain independent; the first reached condition cancels',async()=>{
 for(const dropFirst of [true,false]){const f=await fixture({weaknessPercent:2});try{await f.tick(dropFirst?'98':'100',dropFirst?1000:30000);assert.equal(f.current().status,'CANCELLED');assert.match(f.current().error??'',dropFirst?/fuerza/:/Tiempo/);}finally{f.store.close();}}
});

const start=Date.parse('2026-10-29T13:30:00Z');
const simulate=(prices:number[],patch:Partial<BotConfig>={})=>simulateBacktestDay({...base,...patch},prices.map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p})),'2026-10-29',start,start+prices.length*1000);
test('simulation waits for positive activation and times out before a late rebound',()=>{
 const day=simulate([100,104,104,105,104,104,104,106],{activationMode:'percent',activationValue:5,activationTimeoutSeconds:3});assert.equal(day.trades.length,0);const expired=day.events.find(e=>e.label.includes('tiempo sin compra'));assert.equal(expired?.time,start+6000);
});
test('simulation zero activation expires but a purchase before expiration keeps its sale',()=>{
 const expired=simulate([100,99,99,99,101],{activationTimeoutSeconds:3});assert.equal(expired.trades.length,0);assert.ok(expired.events.some(e=>e.label.includes('tiempo sin compra')));
 const bought=simulate([100,101.1,103,103,103,98],{activationTimeoutSeconds:3});assert.equal(bought.trades.length,1);assert.equal(bought.trades[0].status,'completed');assert.ok(!bought.events.some(e=>e.label.includes('tiempo sin compra')));
});
test('simulation expired pullback allows one subsequent deep buy and no main buy',()=>{
 const day=simulate([100,106,102.82,102,102,90,91,87],{pursuitOnly:true,pursuit:deep,cancelDropPercent:10,pullback:{...pullback,activationTimeoutSeconds:2}});assert.equal(day.trades.length,1);assert.equal(day.trades[0].strategy,'pursuit');assert.ok(day.events.some(e=>e.label.includes('tiempo sin compra')));
});
test('simulation delayed main starts its timer only after the delay',()=>{
 const day=simulate([100,100,100,100,100,100,100,102],{startDelaySeconds:4,activationTimeoutSeconds:2});assert.equal(day.trades.length,0);assert.equal(day.events.find(e=>e.label.includes('tiempo sin compra'))?.time,start+6000);
});

test('a delayed main whose Activation Price is already crossed starts the timer at submission',async()=>{
 const f=await fixture({startDelaySeconds:4,activationMode:'percent',activationValue:5,activationTimeoutSeconds:2});try{await f.tick('106',4000);assert.equal(f.current().entryParams?.stopPrice,undefined);await f.tick('106',1999);assert.equal(f.current().entryOrder?.status,'NEW');await f.tick('106',1);assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
 const day=simulate([100,100,100,100,106,106,106,106,107],{startDelaySeconds:4,activationMode:'percent',activationValue:5,activationTimeoutSeconds:2});assert.equal(day.events.find(e=>e.label.includes('tiempo sin compra'))?.time,start+6000);
});
test('activation timeout settings validate, round-trip CSV, and remain optional for old files',()=>{
 for(const value of [0,-1,.5,86401,Infinity])for(const c of [{...base,activationTimeoutSeconds:value},{...base,pursuit:{...deep,activationTimeoutSeconds:value},cancelDropPercent:10},{...base,pullback:{...pullback,activationTimeoutSeconds:value}}])assert.equal(configSchema.safeParse(c).success,false);
 const c={...base,pursuit:{...deep,activationTimeoutSeconds:12},cancelDropPercent:10,pullback:{...pullback,activationTimeoutSeconds:20}},now=new Date().toISOString();const csv=exportPresetsCsv([{id:'fixture',config:c,environment:'demo',sortOrder:1,createdAt:now,updatedAt:now}]);const read=configSchema.parse(importPresetsCsv(csv)[0].config);assert.equal(read.activationTimeoutSeconds,30);assert.equal(read.pursuit?.activationTimeoutSeconds,12);assert.equal(read.pullback?.activationTimeoutSeconds,20);
 const rows=csv.split('\r\n').map(row=>row.split(',')),keep=rows[0].map((v,i)=>v.includes('activacion_sin_compra_segundos')?-1:i).filter(i=>i>=0),old=rows.map(row=>keep.map(i=>row[i]).join(',')).join('\r\n');const prior=configSchema.parse(importPresetsCsv(old)[0].config);assert.equal(prior.activationTimeoutSeconds,undefined);assert.equal(prior.pursuit?.activationTimeoutSeconds,undefined);assert.equal(prior.pullback?.activationTimeoutSeconds,undefined);
});
test('optimizer independently varies enabled timeouts for each entry',()=>{
 const c={...base,pursuit:{...deep,activationTimeoutSeconds:12},cancelDropPercent:10,pullback};const fields=availableOptimizationFields(c);for(const key of ['activationTimeoutSeconds','pursuitActivationTimeoutSeconds','pullbackActivationTimeoutSeconds'] as const)assert.ok(fields.includes(key));assert.ok(!availableOptimizationFields({...base,activationTimeoutSeconds:undefined}).includes('activationTimeoutSeconds'));
 const varied=withOptimizationValue(c,'pursuitActivationTimeoutSeconds',25);assert.equal(varied.pursuit?.activationTimeoutSeconds,25);assert.equal(varied.activationTimeoutSeconds,30);assert.equal(varied.pullback?.activationTimeoutSeconds,5);
 const plan=optimizationPlan({config:c,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:31:00',includeWeekends:true,variations:{activationTimeoutSeconds:[10,20],pullbackActivationTimeoutSeconds:[15,30]},exitModes:['stop'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'});assert.equal(plan.configs.length,4);assert.ok(plan.configs.every(c=>c.pursuit?.activationTimeoutSeconds===12));
});

test('one Markdown exports independent timeout values for all enabled entries',async()=>{
 const config={...base,pursuit:{...deep,activationTimeoutSeconds:12},cancelDropPercent:10,pullback};
 const plan=optimizationPlan({config,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:31:00',includeWeekends:true,variations:{activationTimeoutSeconds:[10,20]},exitModes:['stop'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'});
 const history:typeof fetch=async input=>{const from=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json(Array.from({length:60},(_,i)=>{const p=[100,106,102.82,101,102.1,98][Math.min(i,5)];return [from+i*1000,String(p),String(p),String(p),String(p),'1',from+i*1000+999];}));};
 const result=await runOptimization(plan,new AbortController().signal,()=>{},history);const report=optimizationMarkdown(result,result.candidates,{filters:emptyOptimizationFilters(),sort:{column:'rank',direction:1}});
 const header=[...report.matchAll(/```csv\n([^\n]+)/g)][0][1];for(const field of ['activacion_sin_compra_segundos','persecucion_activacion_sin_compra_segundos','pullbackActivationTimeoutSeconds'])assert.ok(header.includes(field),field);
 assert.ok(!effectiveEntryConfig({...base,pullback:{...pullback,activationTimeoutSeconds:undefined}},false,true).activationTimeoutSeconds);
});

test('a native fill remains protected when the activation deadline was missed during downtime',async()=>{
 const f=await fixture({activationMode:'percent',activationValue:5});try{await f.tick('105');f.advance(60000);await f.gateway.inject(f.current().entryClientId,'filled');f.restart();await f.engine().runPursuits();assert.equal(f.current().exitOrder?.side,'SELL');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});

test('simulation resets the timer for a new repetition after the previous purchase and sale',()=>{
 const day=simulate([100,101.1,103,103,98,98,98,100,96],{loop:true,activationTimeoutSeconds:2});assert.equal(day.trades.length,1);assert.equal(day.trades[0].status,'completed');const expiry=day.events.find(e=>e.label.includes('tiempo sin compra'));assert.ok(expiry&&expiry.time>=start+6000);
});
