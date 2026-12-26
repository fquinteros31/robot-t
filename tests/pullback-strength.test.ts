import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { simulateBacktestDay } from '../server/backtest';
import { configSchema } from '../server/rules';
import type { BotConfig, PullbackConfig } from '../shared/types';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { availableOptimizationFields, withOptimizationValue } from '../shared/backtest-optimization';
import { optimizationPlan } from '../server/backtest-optimization';
import { BinanceError } from '../server/binance';
const pullback:PullbackConfig={minRisePercent:5,maxRisePercent:20,minDropPercent:3,maxDropPercent:8,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:2};
const deep={entryTrailingPercent:1,activationMode:'none' as const,activationValue:0,exitMode:'trailing' as const,exitPercent:3};
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,startDelaySeconds:300,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:5,sellPercent:100,partialConfirmed:false,pullback,pursuit:deep,cancelDropPercent:10};
async function fixture(patch:Partial<BotConfig>={}){const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.parse('2026-10-28T13:30:00Z');store.set('demo-price-BTCUSDT','100');const c={...config,...patch},presetId=randomUUID(),at=new Date(now).toISOString();store.savePreset({id:presetId,config:c,environment:'demo',sortOrder:1,loopEnabled:!!c.loop,createdAt:at,updatedAt:at});const engine=new Engine(store,gateway,()=>now),bot=await engine.create(c,randomUUID(),presetId);return {store,gateway,engine,bot,presetId,clock:()=>now,advance:(ms:number)=>{now+=ms;},price:async(p:string,e=engine)=>{store.set('demo-price-BTCUSDT',p);now+=1000;await e.runPursuits();},current:()=>store.bot(bot.id),orders:()=>store.db.prepare('SELECT data FROM demo_orders').all().map(row=>JSON.parse(String(row.data)))};}
test('pullback requires the minimum rise and correction, then sends a trailing BUY without buying',async()=>{
 const f=await fixture();try{await f.price('104');assert.equal(f.current().entrySubmitted,false);await f.price('106');await f.price('104');assert.equal(f.current().entrySubmitted,false);await f.price('102.82');const b=f.current();assert.equal(b.entryStrategy,'pullback');assert.equal(b.entryOrder?.status,'NEW');assert.equal(b.entryParams?.trailingDelta,'100');assert.equal(b.buyQty,undefined);assert.ok(f.clock()<Date.parse(b.entrySendAfter!));await f.price('101');assert.equal(f.current().entryClientId,b.entryClientId);assert.equal(f.orders().length,1);}finally{f.store.close();}
});
test('excess correction cancels the pullback and later allows a deep rebound from the original open',async()=>{
 const f=await fixture();try{await f.price('106');await f.price('102.82');const id=f.current().entryClientId;await f.price('97');assert.equal((await f.gateway.order('BTCUSDT',id))?.status,'CANCELED');assert.equal(f.current().pullbackState?.invalidated,true);await f.price('90');assert.equal(f.current().entryStrategy,'pursuit');assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.current().strategyOpenPrice,'100');assert.equal(f.orders().filter(o=>o.status==='NEW'&&o.side==='BUY').length,1);}finally{f.store.close();}
});
test('maximum rise permanently invalidates only pullback and still permits the deep route',async()=>{
 const f=await fixture();try{await f.price('121');await f.price('110');assert.equal(f.current().pullbackState?.invalidated,true);assert.equal(f.current().entrySubmitted,false);await f.price('90');assert.equal(f.current().entryStrategy,'pursuit');}finally{f.store.close();}
});
test('pullback cancels the previous main BUY before sending its independent activation and exit',async()=>{
 const f=await fixture({startDelaySeconds:0,activationMode:'percent',activationValue:10,pullback:{...pullback,activationMode:'percent',activationValue:1}});try{const main=f.current().entryClientId;await f.price('106');await f.price('102.82');const b=f.current();assert.equal((await f.gateway.order('BTCUSDT',main))?.status,'CANCELED');assert.equal(b.entryStrategy,'pullback');assert.equal(b.entryParams?.stopPrice,'103.85');assert.equal(f.orders().filter(o=>o.status==='NEW'&&o.side==='BUY').length,1);}finally{f.store.close();}
});
test('fill racing with a switch protects the main position and forbids an alternative BUY',async()=>{
 const f=await fixture({startDelaySeconds:0});try{f.gateway.cancel=async()=>{await f.gateway.inject(f.bot.entryClientId,'filled');throw new Error('fill race');};await f.price('106');await f.price('102.82');assert.equal(f.current().exitOrder?.side,'SELL');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);assert.equal(f.current().entryStrategy,'main');}finally{f.store.close();}
});
test('an unconfirmed cancellation or unknown submitted order never permits a second BUY',async()=>{
 const f=await fixture({startDelaySeconds:0});try{const order=f.gateway.order.bind(f.gateway);f.gateway.cancel=async()=>{throw new Error('network');};let reads=0;f.gateway.order=async(...args)=>++reads===1?order(...args):undefined;await f.price('106');await f.price('102.82');await f.price('90');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);assert.ok(f.current().routeTransition);assert.equal(f.current().status,'ERROR');}finally{f.store.close();}
});
test('pullback state and pending client ID survive restart without replay',async()=>{
 const f=await fixture();try{await f.price('106');await f.price('102.82');const id=f.current().entryClientId;await f.price('101',new Engine(f.store,f.gateway,f.clock));assert.equal(f.current().entryClientId,id);assert.equal(f.orders().length,1);await f.price('97',new Engine(f.store,f.gateway,f.clock));await f.price('90');assert.equal(f.current().entryStrategy,'pursuit');}finally{f.store.close();}
});
test('weakness waits for activation, fixes its price and ignores later highs as a reference',async()=>{
 const f=await fixture({startDelaySeconds:0,pullback:undefined,pursuit:undefined,cancelDropPercent:undefined,activationMode:'percent',activationValue:5,weaknessPercent:2});try{await f.price('103');await f.price('101');assert.equal(f.current().entryOrder?.status,'NEW');assert.equal(f.current().weaknessActivationPrice,undefined);await f.price('105');assert.equal(f.current().weaknessActivationPrice,'105');await f.price('106');await f.price('103.5');assert.equal(f.current().entryOrder?.status,'NEW');await f.price('102.9');assert.equal(f.current().status,'CANCELLED');assert.equal(f.current().entryOrderHistory?.[0].status,'CANCELED');}finally{f.store.close();}
});
test('weakness with Activation Price zero starts from the submitted trailing reference without a timer',async()=>{
 const f=await fixture({startDelaySeconds:0,pullback:undefined,pursuit:undefined,cancelDropPercent:undefined,weaknessPercent:2});try{assert.equal(f.current().weaknessActivationPrice,'100');f.advance(1000000);await f.price('98');assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
});
test('pullback weakness can fail earlier than its maximum correction and preserve the deep opportunity',async()=>{
 const f=await fixture({pullback:{...pullback,weaknessPercent:2}});try{await f.price('106');await f.price('102.82');await f.price('100');assert.equal(f.current().entrySubmitted,false);assert.equal(f.current().pullbackState?.invalidated,true);await f.price('90');assert.equal(f.current().entryStrategy,'pursuit');}finally{f.store.close();}
});
test('deep weakness uses its own percent rather than inheriting the main protection',async()=>{
 const f=await fixture({pullback:undefined,weaknessPercent:1,pursuit:{...deep,weaknessPercent:3}});try{await f.price('90');assert.equal(f.current().entryStrategy,'pursuit');await f.price('89');assert.equal(f.current().entryOrder?.status,'NEW');await f.price('87.3');assert.equal(f.current().status,'CANCELLED');assert.equal(f.current().pursuitFailed,true);}finally{f.store.close();}
});
test('a partially bought pullback is protected with its own exit and never replaced with a deep BUY',async()=>{
 const f=await fixture();try{await f.price('106');await f.price('102.82');await f.gateway.inject(f.current().entryClientId,'partial');await f.price('97');assert.equal(f.current().exitOrder?.side,'SELL');assert.equal(f.current().exitParams?.stopPrice,'100.76');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);await f.price('90');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});
test('stop during pullback validation and a further collapse prevent a new order',async()=>{
 for(const stop of [true,false]){const f=await fixture();try{await f.price('106');const account=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{if(stop)f.engine.requestStop(f.bot.id);else f.store.set('demo-price-BTCUSDT','97');return account();};await f.price('102.82');assert.equal(f.orders().length,0);if(stop)assert.equal(f.current().status,'CANCELLED');else assert.equal(f.current().pullbackState?.invalidated,true);}finally{f.store.close();}}
});
test('pullback and deep may be observed without the main route',async()=>{
 const c={...config,pursuitOnly:true};assert.equal(configSchema.safeParse(c).success,true);assert.equal(configSchema.safeParse({...c,pursuit:undefined,cancelDropPercent:undefined}).success,true);
 const f=await fixture(c);try{await f.price('106');await f.price('102.82');assert.equal(f.current().entryStrategy,'pullback');assert.equal(f.orders().length,1);}finally{f.store.close();}
});
test('repetition weakness stops the current repetition and preserves any executed buy',async()=>{
 const f=await fixture({loop:true,startDelaySeconds:undefined,pullback:undefined,pursuit:undefined,cancelDropPercent:undefined,weaknessPercent:2});try{await f.price('98');assert.equal(f.current().status,'CANCELLED');assert.equal(f.store.preset(f.presetId).loopEnabled,false);await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);}finally{f.store.close();}
});
test('simulation follows lower lows before a rebound and uses pullback exit',()=>{
 const start=Date.parse('2026-10-28T13:30:00Z'),rows=[100,106,102.82,101,102.1,100].map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p}));const day=simulateBacktestDay(config,rows,'2026-10-28',start,start+6000);assert.equal(day.trades.length,1);assert.equal(day.trades[0].strategy,'pullback');assert.equal(day.trades[0].entryPrice,102.1);assert.equal(day.trades[0].status,'completed');
});
test('simulation allows a deep rebound after excessive pullback decline and never duplicates purchases',()=>{
 const start=Date.parse('2026-10-28T13:30:00Z'),rows=[100,106,102.82,97,90,91,87].map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p}));const day=simulateBacktestDay(config,rows,'2026-10-28',start,start+7000);assert.equal(day.trades.length,1);assert.equal(day.trades[0].strategy,'pursuit');assert.equal(day.trades[0].entryPrice,91);
});

test('ordinary confirmed pullback fill keeps its own protection without a cancellation trigger',async()=>{
 const f=await fixture();try{await f.price('106');await f.price('102.82');await f.gateway.inject(f.current().entryClientId,'filled');await f.engine.reconcile();assert.equal(f.current().exitOrder?.side,'SELL');assert.equal(f.current().exitParams?.stopPrice,'100.76');assert.equal(f.orders().filter(o=>o.side==='BUY').length,1);}finally{f.store.close();}
});

test('main open guard leaves a pullback-only alternative armed',async()=>{
 const f=await fixture({startDelaySeconds:1,cancelRisePercent:2,pursuit:undefined,cancelDropPercent:undefined,activationMode:'percent',activationValue:15});try{await f.price('100');assert.equal(f.current().entrySubmitted,true);await f.price('106');await f.engine.reconcile();assert.equal(!!f.current().tradingDisabled,false);assert.equal(f.current().mainEntryCancelled,true);await f.price('102.82');assert.equal(f.current().entryStrategy,'pullback');}finally{f.store.close();}
});

test('all optional strength settings and independent pullback fields round-trip CSV',()=>{
 const c={...config,weaknessPercent:2,pursuit:{...deep,weaknessPercent:3},pullback:{...pullback,weaknessPercent:4}},at=new Date().toISOString();
 const csv=exportPresetsCsv([{id:'fixture',config:c,environment:'demo',sortOrder:1,createdAt:at,updatedAt:at}]);const result=configSchema.parse(importPresetsCsv(csv)[0].config);
 assert.deepEqual(result.pullback,c.pullback);assert.equal(result.weaknessPercent,2);assert.equal(result.pursuit?.weaknessPercent,3);
});

test('pullback validates ordered thresholds and requires a normal bot',()=>{
 for(const patch of [{maxRisePercent:5},{maxDropPercent:3},{minRisePercent:0},{maxDropPercent:100},{weaknessPercent:0}])assert.equal(configSchema.safeParse({...config,pullback:{...pullback,...patch}}).success,false);
 assert.equal(configSchema.safeParse({...config,loop:true}).success,false);
});

test('optimizer varies independent pullback settings and its own exit while omitting main',()=>{
 const c={...config,pursuitOnly:true,pursuit:undefined,cancelDropPercent:undefined,pullback:{...pullback,weaknessPercent:2}};
 assert.ok(availableOptimizationFields(c).includes('pullbackWeaknessPercent'));assert.ok(!availableOptimizationFields(config).includes('pullbackWeaknessPercent'));
 const changed=withOptimizationValue(c,'pullbackEntryTrailingPercent',2);assert.equal(changed.pullback?.entryTrailingPercent,2);assert.equal(changed.entryTrailingPercent,1);assert.equal(c.pullback.entryTrailingPercent,1);
 const plan=optimizationPlan({config:c,dateFrom:'2026-10-28',dateTo:'2026-10-28',startTime:'10:30:00',endTime:'10:31:00',includeWeekends:true,variations:{pullbackMinDropPercent:[2,3]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:0,minCompletedTrades:0,criterion:'profit'});
 assert.equal(plan.configs.length,2);assert.ok(plan.configs.every(c=>c.pursuit===undefined&&c.pullback?.exitMode==='trailing'&&c.pursuitOnly));
});

test('simulation strength uses fixed AP reference and zero AP uses the start price',()=>{
 const start=Date.parse('2026-10-28T13:30:00Z');const run=(prices:number[],patch:Partial<BotConfig>)=>simulateBacktestDay({...config,pullback:undefined,pursuit:undefined,cancelDropPercent:undefined,startDelaySeconds:0,entryTrailingPercent:10,weaknessPercent:2,...patch},prices.map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p})),'2026-10-28',start,start+prices.length*1000);
 const positive=run([100,103,105,106,103.5,102.9],{activationMode:'percent',activationValue:5});assert.equal(positive.trades.length,0);assert.ok(positive.events.some(e=>e.label.includes('pérdida de fuerza')&&e.price===102.9));assert.ok(!positive.events.some(e=>e.label.includes('pérdida de fuerza')&&e.price===103.5));
 const zero=run([100,98,100],{});assert.equal(zero.trades.length,0);assert.ok(zero.events.some(e=>e.label.includes('pérdida de fuerza')&&e.price===98));
});

test('strength protection preserves repetition drop activation and the session rise stop',async()=>{
 const f=await fixture({loop:true,startDelaySeconds:undefined,pullback:undefined,pursuit:undefined,cancelDropPercent:undefined,loopActivationDropPercent:-5,loopStopRisePercent:8,weaknessPercent:2});try{await f.price('95');assert.equal(f.current().entrySubmitted,true);assert.equal(f.current().weaknessActivationPrice,'95');await f.price('108');assert.equal(f.current().loopRiseStopped,true);assert.equal(f.current().status,'CANCELLED');}finally{f.store.close();}
});

test('proven pullback rejection can await deep while an ambiguous submission cannot send another BUY',async()=>{
 for(const ambiguous of [false,true]){const f=await fixture();try{const place=f.gateway.place.bind(f.gateway);let calls=0;f.gateway.place=async p=>{calls++;if(calls===1)throw new BinanceError(-2010,ambiguous);return place(p);};await f.price('106');await f.price('102.82');assert.equal(f.current().status,ambiguous?'ERROR':'WAITING_SIGNAL');await f.price('90');assert.equal(calls,ambiguous?1:2);if(!ambiguous)assert.equal(f.current().entryStrategy,'pursuit');}finally{f.store.close();}}
});

test('scheduled pullback uses the programmed open even when main is omitted or has no delay field',async()=>{
 for(const omit of [true,false]){const f=await fixture({scheduledLocal:'2026-10-28T10:31:00',pursuitOnly:omit||undefined,startDelaySeconds:undefined,activationMode:'percent',activationValue:20});try{Object.assign(f.gateway,{openingPrice:async()=> '100'});f.advance(65000);f.store.set('demo-price-BTCUSDT','106');await f.engine.runScheduled();assert.equal(f.current().strategyOpenPrice,'100');assert.ok(!f.current().error);await f.price('106');await f.price('102.82');assert.equal(f.current().entryStrategy,'pullback');assert.equal(f.orders().filter(o=>o.side==='BUY'&&o.status==='NEW').length,1);}finally{f.store.close();}}
});

test('main without a delay field can switch to the deep route using the original open',async()=>{
 const f=await fixture({startDelaySeconds:undefined,activationMode:'percent',activationValue:20});try{await f.price('90');assert.equal(f.current().entryStrategy,'pursuit');assert.equal(f.orders().filter(o=>o.side==='BUY'&&o.status==='NEW').length,1);}finally{f.store.close();}
});
