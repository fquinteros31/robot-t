import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { Binance, BinanceError, type Gateway } from '../server/binance';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:2,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:false};
async function fixture(accepted=false){
  const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.now();const engine=new Engine(store,gateway,()=>now);
  const place=gateway.place.bind(gateway),order=gateway.order.bind(gateway);
  gateway.place=async params=>{if(accepted)await place(params);throw new BinanceError(-1001,true);};
  gateway.order=async()=>undefined;
  const bot=await engine.create(config,randomUUID());gateway.place=place;
  let proof=true;let reads=0;(gateway as Gateway).confirmEntryAbsent=async()=>{reads++;return proof;};
  return {store,gateway,engine,bot,order,advance:(ms:number)=>now+=ms,proof:(value:boolean)=>proof=value,reads:()=>reads};
}

test('stop resolves an unknown entry only after three spaced order and complete-history confirmations',async()=>{
  const f=await fixture();try{
    f.advance(60_000);await f.engine.cancel(f.bot.id);
    assert.equal(f.store.bot(f.bot.id).status,'ERROR');assert.equal(f.store.bot(f.bot.id).userStopRequested,true);
    await f.engine.reconcile();assert.equal(f.reads(),1);
    f.advance(15_000);await f.engine.reconcile();assert.equal(f.store.bot(f.bot.id).status,'ERROR');
    // Durable confirmations survive service restart.
    const restarted=new Engine(f.store,f.gateway,()=>Date.parse(f.bot.startedAt!)+90_000);
    await restarted.reconcile();const stopped=f.store.bot(f.bot.id);
    assert.equal(stopped.status,'CANCELLED');assert.equal(stopped.tradingDisabled,true);assert.equal(stopped.error,undefined);
    assert.equal((await restarted.dashboard()).reserved,'0');assert.equal(f.store.bots().length,1);
  }finally{f.store.close();}
});

test('history uncertainty and failed signed queries reset absence evidence',async()=>{
  const f=await fixture();try{
    f.advance(60_000);await f.engine.cancel(f.bot.id);
    f.advance(15_000);f.proof(false);await f.engine.reconcile();assert.equal(f.store.bot(f.bot.id).entryMissingConfirmation,undefined);
    f.proof(true);f.advance(15_000);await f.engine.reconcile();assert.equal(f.store.bot(f.bot.id).entryMissingConfirmation?.count,1);
    f.gateway.order=async()=>{throw new BinanceError(-1021);};f.advance(15_000);await f.engine.reconcile();
    assert.equal(f.store.bot(f.bot.id).entryMissingConfirmation,undefined);assert.equal(f.store.bot(f.bot.id).status,'ERROR');
  }finally{f.store.close();}
});

test('an accepted order discovered while stopping preserves and protects its partial fill',async()=>{
  const f=await fixture(true);try{
    f.advance(60_000);await f.engine.cancel(f.bot.id);
    f.gateway.order=f.order;await f.gateway.inject(f.bot.entryClientId,'partial');
    f.advance(30_000);await f.engine.reconcile();const bot=f.store.bot(f.bot.id);
    assert.equal(bot.status,'MONITORING_ONLY');assert.equal(bot.entryOrder?.status,'CANCELED');
    assert.ok(Number(bot.buyQty)>0);assert.equal(bot.exitOrder?.side,'SELL');assert.equal(bot.entryMissingConfirmation,undefined);
  }finally{f.store.close();}
});

test('an order previously confirmed accepted never closes on absence evidence',async()=>{
  const f=await fixture(true);try{
    const bot=f.store.bot(f.bot.id);bot.entryOrder=await f.order(bot.config.symbol,bot.entryClientId);f.store.save(bot);
    f.advance(60_000);await f.engine.cancel(bot.id);f.advance(30_000);await f.engine.reconcile();
    assert.equal(f.reads(),0);assert.equal(f.store.bot(bot.id).status,'ERROR');assert.equal(f.store.bot(bot.id).tradingDisabled,false);
  }finally{f.store.close();}
});

test('without a stop request an uncertain BUY is never closed or resubmitted',async()=>{
  const f=await fixture();try{
    f.gateway.place=async()=>{assert.fail('must not submit another BUY');};
    f.advance(90_000);await f.engine.reconcile();assert.equal(f.reads(),0);assert.equal(f.store.bot(f.bot.id).status,'ERROR');
  }finally{f.store.close();}
});

test('repetition timeout never retries an uncertain submitted BUY automatically',async()=>{
 const f=await fixture();try{
  const presetId=randomUUID(),bot=f.store.bot(f.bot.id);bot.presetId=presetId;bot.config={...bot.config,loop:true,loopEntryTimeoutSeconds:60};f.store.save(bot);
  f.store.savePreset({id:presetId,sortOrder:1,environment:'demo',config:bot.config,loopEnabled:true,createdAt:bot.createdAt,updatedAt:bot.createdAt});
  f.gateway.order=async(symbol,id)=>id===bot.entryClientId?undefined:f.order(symbol,id);let buys=0;const place=f.gateway.place.bind(f.gateway);f.gateway.place=async params=>{buys++;return place(params);};
  f.advance(60_000);await f.engine.reconcile();assert.equal(buys,0);assert.equal(f.store.bot(bot.id).status,'ERROR');
  f.advance(15_000);await f.engine.reconcile();assert.equal(buys,0);
  f.advance(15_000);await f.engine.reconcile();await new Promise<void>(resolve=>setImmediate(resolve));await f.engine.exclusive(async()=>{});
  await f.engine.runLoopRestarts();assert.equal(f.store.bot(bot.id).status,'ERROR');assert.equal(buys,0);assert.equal(f.store.bots().length,1);assert.equal(f.store.preset(presetId).loopEnabled,true);
 }finally{f.store.close();}
});

test('a definite timestamp rejection closes without retaining a phantom reservation',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  try{gateway.place=async()=>{throw new BinanceError(-1021);};const bot=await engine.create(config,randomUUID());
    assert.equal(bot.status,'CANCELLED');assert.equal(bot.entrySubmitted,false);assert.equal(bot.entryFailureCode,-1021);
    assert.equal((await engine.dashboard()).reserved,'0');
  }finally{store.close();}
});

for(const scenario of ['absent','filled','truncated'] as const)test(`Binance history confirms absence conservatively: ${scenario}`,async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=async(input)=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith('/time'))return Response.json({serverTime:Date.now()});
    assert.equal(url.pathname,'/api/v3/allOrders');assert.equal(url.searchParams.get('symbol'),'BTCUSDT');
    return Response.json(scenario==='absent'?[]:scenario==='filled'?[{clientOrderId:'wanted',status:'FILLED'}]:Array.from({length:1000},()=>({clientOrderId:'other'})));
  };
  try{const gateway=new Binance({environment:'real',apiKey:'test',apiSecret:'test'});
    assert.equal(await gateway.confirmEntryAbsent('BTCUSDT','wanted',new Date(Date.now()-120_000).toISOString()),scenario==='absent');
  }finally{globalThis.fetch=original;}
});

test('a server error carrying an order-not-found code is not absence confirmation',async()=>{
  const original=globalThis.fetch;
  globalThis.fetch=async input=>new URL(String(input)).pathname.endsWith('/time')?Response.json({serverTime:Date.now()}):Response.json({code:-2013},{status:500});
  try{const gateway=new Binance({environment:'real',apiKey:'test',apiSecret:'test'});
    await assert.rejects(gateway.order('BTCUSDT','wanted'),e=>e instanceof BinanceError&&e.ambiguous);
  }finally{globalThis.fetch=original;}
});
