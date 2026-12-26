import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { Binance } from '../server/binance';
import { botAlerts } from '../shared/bot-alerts';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:10,entryTrailingPercent:.5,activationMode:'percent',activationValue:.2,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};

test('pending entry records prices, authoritative activation and sampled lows without placing another order',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);const engine=new Engine(store,gateway);let sends=0;
  const place=gateway.place.bind(gateway);gateway.place=async params=>{sends++;return place(params);};
  let trackingTime=-1;const order=gateway.order.bind(gateway);gateway.order=async(s,id)=>{const found=await order(s,id);return found?{...found,trailingTime:trackingTime}:undefined;};
  const withReference=Object.assign(gateway,{trackingReference:async()=> '65000'});
  try{
    const bot=await engine.create(config,randomUUID());assert.equal(bot.entryCurrentPrice,'64250');assert.equal(bot.entryReferencePrice,'64250');assert.equal(bot.entryTrackingAt,undefined);
    store.set('demo-price-BTCUSDT','64400');await engine.reconcile();assert.equal(store.bot(bot.id).entryCurrentPrice,'64400');assert.equal(store.bot(bot.id).entryTrackingAt,undefined);
    trackingTime=Date.now();store.set('demo-price-BTCUSDT','64900');await engine.reconcile();const active=store.bot(bot.id);
    assert.equal(active.entryTrackingPrice,'65000');assert.equal(active.entryTrackingPriceSource,'trade');assert.equal(active.entryObservedLow,'64900');assert.equal(active.entryTrackingAt,new Date(trackingTime).toISOString());
    store.set('demo-price-BTCUSDT','64700');await engine.reconcile();store.set('demo-price-BTCUSDT','64800');await engine.reconcile();assert.equal(store.bot(bot.id).entryObservedLow,'64700');assert.equal(store.bot(bot.id).entryCurrentPrice,'64800');assert.equal(store.bot(bot.id).entryTrackingPrice,'65000');assert.equal(sends,1);
    const restart=new Engine(store,withReference);await restart.reconcile();assert.equal(store.bot(bot.id).entryObservedLow,'64700');assert.equal(sends,1);
    gateway.ticker=async()=>{throw new Error('Fixture price unavailable');};await restart.reconcile();const stale=store.bot(bot.id);assert.equal(stale.status,'ENTRY_PENDING');assert.match(stale.entryMarketError!,/Precio no actualizado/);assert.equal(stale.error,undefined);assert.equal(stale.entryCurrentPrice,'64800');assert.equal(sends,1);
  }finally{store.close();}
});

test('native activation uses a labelled sampled reference when the first trade cannot be read',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);const engine=new Engine(store,gateway);
  const order=gateway.order.bind(gateway);gateway.order=async(s,id)=>{const found=await order(s,id);return found?{...found,trailingTime:1700000000000}:undefined;};
  Object.assign(gateway,{trackingReference:async()=>{throw new Error('Unavailable public history');}});
  try{const bot=await engine.create(config,randomUUID());assert.equal(bot.entryTrackingPriceSource,'sample');assert.equal(bot.entryTrackingPrice,'64250');assert.equal(bot.status,'ENTRY_PENDING');assert.equal(bot.error,undefined);}finally{store.close();}
});

test('sound milestones distinguish accepted orders, activation, partial/full buys and sale without price-update alerts',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);const engine=new Engine(store,gateway);
  try{
    const pending=await engine.create(config,randomUUID());assert.deepEqual(botAlerts(undefined,pending),['entry']);assert.deepEqual(botAlerts(pending,{...pending,entryCurrentPrice:'65000'}),[]);
    const active={...pending,entryTrackingAt:new Date().toISOString()};assert.deepEqual(botAlerts(pending,active),['trailing']);assert.deepEqual(botAlerts(active,active),[]);
    const partial={...active,entryOrder:{...active.entryOrder!,status:'PARTIALLY_FILLED',executedQty:'0.001'}};assert.deepEqual(botAlerts(active,partial),['partial']);assert.deepEqual(botAlerts(partial,partial),[]);
    await gateway.inject(pending.entryClientId,'filled');await engine.reconcile();const bought=store.bot(pending.id);assert.deepEqual(botAlerts(pending,bought),['buy','protected']);
    await gateway.inject(bought.exitClientId,'sell');await engine.reconcile();const sold=store.bot(pending.id);assert.deepEqual(botAlerts(bought,sold),['sell']);assert.deepEqual(botAlerts(sold,sold),[]);
    assert.deepEqual(botAlerts(pending,{...pending,error:'Problem'}),['error']);assert.deepEqual(botAlerts({...pending,error:'Problem'},{...pending,error:'Problem'}),[]);
  }finally{store.close();}
});

test('activation reference queries public trades at the Binance trailing timestamp without signed credentials',async()=>{
  const original=globalThis.fetch;let tradeTime=1700000000000;
  globalThis.fetch=async(input,options)=>{const url=new URL(String(input));assert.equal(url.pathname,'/api/v3/aggTrades');assert.equal(url.searchParams.get('startTime'),'1700000000000');assert.equal(url.searchParams.get('endTime'),'1700000001000');assert.equal(url.searchParams.get('limit'),'1');assert.equal(options?.method,'GET');assert.equal(new Headers(options?.headers).has('X-MBX-APIKEY'),false);return Response.json([{p:'65000',T:tradeTime}]);};
  try{const gateway=new Binance({environment:'testnet',apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64)});assert.equal(await gateway.trackingReference('BTCUSDT',1700000000000),'65000');tradeTime++;assert.equal(await gateway.trackingReference('BTCUSDT',1700000000000),undefined);}finally{globalThis.fetch=original;}
});
