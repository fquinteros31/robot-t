import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { BinanceError } from '../server/binance';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
function fixture(){const store=new Store(':memory:'),gateway=new Demo(store);return {store,gateway,engine:new Engine(store,gateway)};}

test('fixed stop is sent even when the quote endpoint is unavailable',async()=>{
  const {store,gateway,engine}=fixture();
  try{
    const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');
    let quoteReads=0;gateway.ticker=async()=>{quoteReads++;throw new BinanceError(-1001);};
    const place=gateway.place.bind(gateway);let exits=0;
    gateway.place=async params=>{assert.equal(quoteReads,0);exits++;return place(params);};
    await engine.reconcile();
    assert.equal(exits,1);assert.equal(store.bot(bot.id).exitOrder?.type,'STOP_LOSS');
    assert.equal(store.bot(bot.id).tradingDisabled,true);
  }finally{store.close();}
});

test('restart resumes protection from a confirmed filled purchase without another BUY lookup',async()=>{
  const {store,gateway,engine}=fixture();
  try{
    const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');
    const fills=gateway.fills.bind(gateway);gateway.fills=async()=>{throw new BinanceError(-1001);};
    await engine.reconcile();const pending=store.bot(bot.id);
    assert.equal(pending.status,'EXIT_CREATING');assert.match(pending.error!,/SIN PROTECCI/);
    assert.equal(pending.entryOrder?.status,'FILLED');assert.ok(pending.entryConfirmedAt);
    gateway.fills=fills;const order=gateway.order.bind(gateway);
    gateway.order=async(symbol,id)=>{assert.notEqual(id,bot.entryClientId);return order(symbol,id);};
    await new Engine(store,gateway).reconcile();
    assert.equal(store.bot(bot.id).exitOrder?.side,'SELL');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
  }finally{store.close();}
});

test('stream events received during a batch move every affected robot ahead of ordinary checks',async()=>{
  const {store,gateway,engine}=fixture();
  let release=()=>{};
  try{
    const bots=[];for(let i=0;i<4;i++)bots.push(await engine.create(config,randomUUID()));
    const order=gateway.order.bind(gateway),seen:string[]=[];
    let entered=()=>{};const ready=new Promise<void>(resolve=>{entered=resolve;});
    const held=new Promise<void>(resolve=>{release=resolve;});
    gateway.order=async(symbol,id)=>{seen.push(id);if(seen.length===1){entered();await held;}return order(symbol,id);};
    const checking=engine.reconcile();await ready;
    await engine.reconcile(bots[2].entryClientId);await engine.reconcile(bots[3].entryClientId);
    release();await checking;
    // Drain the scheduled recovery pass before closing SQLite.
    await new Promise(resolve=>setImmediate(resolve));await engine.exclusive(async()=>{});
    assert.deepEqual(seen.slice(0,4),[bots[0],bots[2],bots[3],bots[1]].map(bot=>bot.entryClientId));
  }finally{release();store.close();}
});

test('a known unprotected purchase is processed before a previously protected position',async()=>{
  const {store,gateway,engine}=fixture();
  try{
    const protectedBot=await engine.create(config,randomUUID());await gateway.inject(protectedBot.entryClientId,'filled');await engine.reconcile();
    const pending=await engine.create({...config,symbol:'ETHUSDT'},randomUUID());await gateway.inject(pending.entryClientId,'filled');
    const confirmed=store.bot(pending.id);confirmed.entryOrder=await gateway.order('ETHUSDT',pending.entryClientId);confirmed.entryConfirmedAt=new Date().toISOString();confirmed.status='ENTRY_FILLED';store.save(confirmed);
    const order=gateway.order.bind(gateway);
    gateway.order=async(symbol,id)=>{if(id===protectedBot.exitClientId)assert.ok(store.bot(pending.id).exitOrder);return order(symbol,id);};
    await engine.reconcile();assert.ok(store.bot(pending.id).exitOrder);
  }finally{store.close();}
});
