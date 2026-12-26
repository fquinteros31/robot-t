import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { configSchema } from '../server/rules';
import { chileToUtc } from '../shared/schedule';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:2,entryTrailingPercent:.5,activationMode:'percent',activationValue:.2,cancelDropPercent:2,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,pursuit:{entryTrailingPercent:.8,exitMode:'stop',exitPercent:2}};
function fixture(){const store=new Store(':memory:');const gateway=new Demo(store);let clock=Date.parse('2026-10-02T12:00:00Z');const engine=new Engine(store,gateway,()=>clock);return {store,gateway,engine,advance:(ms:number)=>{clock+=ms;},now:()=>clock,drop:(price='62965')=>store.set('demo-price-BTCUSDT',price),count:()=>Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n)};}

for(const activationMode of ['none','percent','price'] as const)test(`2% drop launches one pursuit with ${activationMode} activation and independent exit`,async()=>{
  const f=fixture();try{
    const first=await f.engine.create({...config,activationMode,activationValue:activationMode==='price'?65000:.2},randomUUID());
    f.advance(90_000);f.drop('62965.01');await f.engine.runPursuits();assert.equal(f.count(),1);
    f.drop();await Promise.all([f.engine.runPursuits(),f.engine.runPursuits()]);const second=f.store.bot(first.id);
    assert.equal(second.pursuitUsed,true);assert.equal(second.firstEntryOrder?.status,'CANCELED');assert.equal(second.capitalReserved,'200');assert.equal(second.entryParams?.trailingDelta,'80');assert.equal(second.entryParams?.stopPrice,undefined);
    assert.equal(second.cancellationReferencePrice,'64250');assert.equal(second.generalStartedAt,first.generalStartedAt);
    f.drop('61000');await f.engine.runPursuits();await f.engine.reconcile();assert.equal(f.count(),2);assert.equal(f.store.bot(first.id).status,'ENTRY_PENDING');
    await f.gateway.inject(second.entryClientId,'filled');await f.engine.reconcile();const protectedBot=f.store.bot(first.id);
    assert.equal(protectedBot.status,'MONITORING_ONLY');assert.equal(protectedBot.exitParams?.stopPrice,'59780');assert.equal(protectedBot.exitParams?.trailingDelta,undefined);assert.equal(f.count(),3);
  }finally{f.store.close();}
});

test('first-attempt fill keeps primary exit; pursuit can have its own trailing SELL',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();assert.equal(f.store.bot(bot.id).exitParams?.trailingDelta,'100');assert.equal(f.store.bot(bot.id).pursuitUsed,undefined);
  const another=await f.engine.create({...config,pursuit:{entryTrailingPercent:.8,exitMode:'trailing',exitPercent:3}},randomUUID());f.drop();await f.engine.runPursuits();await f.gateway.inject(f.store.bot(another.id).entryClientId,'filled');await f.engine.reconcile();assert.equal(f.store.bot(another.id).exitParams?.trailingDelta,'300');}finally{f.store.close();}
});

test('scheduled start fixes reference and deadline at actual submission',async()=>{
  const f=fixture();try{const local='2026-10-02T10:29:50',due=Date.parse(chileToUtc(local));const bot=await f.engine.create({...config,scheduledLocal:local},randomUUID());f.drop('60000');f.advance(due-f.now()-1);await f.engine.runPursuits();assert.equal(f.count(),0);f.advance(1);await f.engine.runScheduled();const started=f.store.bot(bot.id);assert.equal(started.cancellationReferencePrice,'60000');assert.equal(started.generalStartedAt,new Date(due).toISOString());f.drop('58800');await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).pursuitUsed,true);}finally{f.store.close();}
});

test('general deadline does not reset for pursuit and never triggers another buy',async()=>{
  const f=fixture();try{const bot=await f.engine.create({...config,cancelAfterMinutes:2},randomUUID());f.advance(60_000);f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).pursuitUsed,true);f.advance(59_999);await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');f.advance(1);await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).status,'CANCELLED');assert.equal(f.store.bot(bot.id).generalCancelRequested,true);assert.equal(f.count(),2);}finally{f.store.close();}
});

test('general deadline takes precedence when drop occurs at expiry',async()=>{const f=fixture();try{const bot=await f.engine.create({...config,cancelAfterMinutes:1},randomUUID());f.drop();f.advance(60_000);await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).status,'CANCELLED');assert.equal(f.store.bot(bot.id).pursuitUsed,undefined);assert.equal(f.count(),1);}finally{f.store.close();}});

test('drop and general deadline may both be absent',async()=>{const f=fixture();try{const bot=await f.engine.create({...config,pursuit:undefined,cancelDropPercent:undefined,cancelAfterMinutes:undefined},randomUUID());f.drop('1000');f.advance(10_000_000);await f.engine.runPursuits();await f.engine.reconcile();assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');}finally{f.store.close();}});

test('drop without pursuit cancels and releases reservation',async()=>{const f=fixture();try{const bot=await f.engine.create({...config,pursuit:undefined,startDelaySeconds:30,cancelOpenDropPercent:2},randomUUID());f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).status,'CANCELLED');assert.match(f.store.bot(bot.id).error??'',/2%/);assert.equal((await f.engine.dashboard()).reserved,'0');}finally{f.store.close();}});

test('reference remains fixed after higher sampled prices',async()=>{const f=fixture();try{const bot=await f.engine.create(config,randomUUID());f.drop('70000');await f.engine.reconcile();f.drop('67000');await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).pursuitUsed,undefined);f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).pursuitUsed,true);}finally{f.store.close();}});

test('failed ticker never cancels from stale display readings',async()=>{const f=fixture();try{const bot=await f.engine.create(config,randomUUID());bot.entryCurrentPrice='100';f.store.save(bot);f.gateway.ticker=async()=>{throw new Error('Unavailable');};await f.engine.runPursuits();assert.equal(f.store.bot(bot.id).pursuitUsed,undefined);assert.equal(f.count(),1);}finally{f.store.close();}});

test('fill racing with cancellation protects original buy and prevents replacement',async()=>{const f=fixture();try{const first=await f.engine.create(config,randomUUID());f.gateway.cancel=async()=>{await f.gateway.inject(first.entryClientId,'filled');throw new Error('Order filled');};f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(first.id).status,'MONITORING_ONLY');assert.equal(f.store.bot(first.id).pursuitUsed,undefined);assert.equal(f.count(),2);}finally{f.store.close();}});

test('partial purchase is not replaced by drop; general expiry protects purchased amount',async()=>{const f=fixture();try{const first=await f.engine.create({...config,cancelAfterMinutes:1},randomUUID());await f.gateway.inject(first.entryClientId,'partial');f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(first.id).status,'ENTRY_PARTIALLY_FILLED');assert.equal(f.count(),1);f.advance(60_000);await f.engine.runPursuits();assert.equal(f.store.bot(first.id).status,'MONITORING_ONLY');assert.equal(f.store.bot(first.id).entryOrder?.status,'CANCELED');assert.equal(f.store.bot(first.id).exitParams?.trailingDelta,'100');assert.equal(f.store.bot(first.id).pursuitUsed,undefined);}finally{f.store.close();}});

test('unconfirmed cancellation prevents replacement; confirmed lost reply permits it',async()=>{const f=fixture();try{const first=await f.engine.create(config,randomUUID());const cancel=f.gateway.cancel.bind(f.gateway);f.gateway.cancel=async()=>{throw new Error('Network unavailable');};f.drop();await f.engine.runPursuits();assert.equal(f.count(),1);assert.equal(f.store.bot(first.id).pursuitUsed,undefined);f.drop('65000');f.gateway.cancel=async(s,id)=>{await cancel(s,id);throw new Error('Lost reply');};await f.engine.runPursuits();assert.equal(f.count(),2);assert.equal(f.store.bot(first.id).pursuitUsed,true);}finally{f.store.close();}});

test('restart recovers cancellation and lost replacement response without duplication',async()=>{const f=fixture();try{const first=await f.engine.create(config,randomUUID());await f.gateway.cancel(first.config.symbol,first.entryClientId);first.pursuitCancelRequested=true;first.entryCancelReason='drop';f.store.save(first);const place=f.gateway.place.bind(f.gateway);f.gateway.place=async p=>{const order=await place(p);if(p.newClientOrderId.startsWith('rp'))throw new Error('Lost reply');return order;};await new Engine(f.store,f.gateway,f.now).reconcile();assert.equal(f.count(),2);await new Engine(f.store,f.gateway,f.now).reconcile();assert.equal(f.count(),2);assert.equal(f.store.bot(first.id).status,'ENTRY_PENDING');}finally{f.store.close();}});

test('manual cancellation prevents pursuit',async()=>{const f=fixture();try{const first=await f.engine.create(config,randomUUID());await f.engine.cancel(first.id);f.drop();await f.engine.runPursuits();assert.equal(f.count(),1);}finally{f.store.close();}});

test('routine drop polling does not query signed orders until threshold is observed',async()=>{const f=fixture();try{await f.engine.create(config,randomUUID());const order=f.gateway.order.bind(f.gateway);let queries=0;f.gateway.order=async(symbol,id)=>{queries++;return order(symbol,id);};await f.engine.runPursuits();await f.engine.runPursuits();assert.equal(queries,0);f.drop();await f.engine.runPursuits();assert.ok(queries>0);}finally{f.store.close();}});

test('partial fill racing drop cancellation receives primary protection without pursuit',async()=>{const f=fixture();try{const first=await f.engine.create(config,randomUUID());const cancel=f.gateway.cancel.bind(f.gateway);f.gateway.cancel=async(symbol,id)=>{await f.gateway.inject(first.entryClientId,'partial');return cancel(symbol,id);};f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(first.id).status,'MONITORING_ONLY');assert.equal(f.store.bot(first.id).pursuitUsed,undefined);assert.equal(f.store.bot(first.id).exitParams?.trailingDelta,'100');}finally{f.store.close();}});

test('general deadline crossed while validating pursuit prevents replacement',async()=>{const f=fixture();try{const first=await f.engine.create({...config,cancelAfterMinutes:1},randomUUID());const symbolInfo=f.gateway.symbolInfo.bind(f.gateway);f.gateway.symbolInfo=async(symbol)=>{f.advance(60_000);return symbolInfo(symbol);};f.drop();await f.engine.runPursuits();assert.equal(f.store.bot(first.id).status,'CANCELLED');assert.equal(f.store.bot(first.id).generalCancelRequested,true);assert.equal(f.count(),1);}finally{f.store.close();}});

test('loop carries one general deadline across cycles and preserves accepted SELL',async()=>{
  const f=fixture();try{const presetId=randomUUID(),now=new Date(f.now()).toISOString(),loopConfig:BotConfig={...config,activationMode:'none',pursuit:undefined,loop:true,cancelAfterMinutes:2};f.store.savePreset({id:presetId,sortOrder:1,environment:'demo',config:loopConfig,loopEnabled:true,createdAt:now,updatedAt:now});const first=await f.engine.create(loopConfig,randomUUID(),presetId);await f.gateway.inject(first.entryClientId,'filled');await f.engine.reconcile();f.advance(60_000);await f.gateway.inject(first.exitClientId,'sell');await f.engine.reconcile();await new Promise<void>(resolve=>setImmediate(resolve));await f.engine.exclusive(async()=>{});const second=f.store.bots().find(b=>b.id!==first.id)!;assert.equal(f.store.bots().length,2);assert.equal(second.generalStartedAt,first.generalStartedAt);await f.gateway.inject(second.entryClientId,'filled');await f.engine.reconcile();const exit=f.store.bot(second.id).exitOrder;f.gateway.cancel=async()=>{throw new Error('Must not cancel SELL');};f.advance(60_000);await f.engine.runPursuits();assert.equal(f.store.preset(presetId).loopEnabled,false);assert.deepEqual(f.store.bot(second.id).exitOrder,exit);await f.gateway.inject(second.exitClientId,'sell');await f.engine.reconcile();await new Promise<void>(resolve=>setImmediate(resolve));await f.engine.exclusive(async()=>{});assert.equal(f.store.bots().length,2);}finally{f.store.close();}
});

test('schema permits pursuit without activation and rejects invalid combinations',()=>{
  assert.equal(configSchema.parse({...config,activationMode:'none'}).pursuit?.exitMode,'stop');
  for(const invalid of [{cancelDropPercent:0},{cancelDropPercent:100},{cancelAfterMinutes:0},{cancelAfterMinutes:.5},{cancelDropPercent:undefined},{loop:true},{pursuit:{...config.pursuit,exitPercent:100}},{entryTimeoutSeconds:40}])assert.throws(()=>configSchema.parse({...config,...invalid}));
  assert.equal(configSchema.parse({...config,symbol:'btc'}).symbol,'BTCUSDT');assert.equal(configSchema.parse({...config,symbol:'BTC_USDT'}).symbol,'BTCUSDT');
});
