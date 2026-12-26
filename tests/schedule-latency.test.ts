import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { chileToUtc, START_GRACE_MS } from '../shared/schedule';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false,scheduledLocal:'2026-10-21T10:30:00'};
const due=Date.parse(chileToUtc(config.scheduledLocal!));
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const gate=()=>{let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};};
function fixture(){const store=new Store(':memory:'),gateway=new Demo(store);let now=due-100_000;const engine=new Engine(store,gateway,()=>now);return {store,gateway,engine,time:(value:number)=>{now=value;}};}

test('three slow validations overlap instead of spending 24 seconds each in series',async()=>{
 const f=fixture(),account=f.gateway.account.bind(f.gateway),metadata=f.gateway.symbolInfo.bind(f.gateway),ticker=f.gateway.ticker.bind(f.gateway);
 const gates=[gate(),gate(),gate()],started=new Set<string>();let running:Promise<void>|undefined;
 f.gateway.account=async()=>{started.add('account');await gates[0].promise;return account();};
 f.gateway.symbolInfo=async symbol=>{started.add('filters');await gates[1].promise;return metadata(symbol);};
 f.gateway.ticker=async symbol=>{started.add('price');await gates[2].promise;return ticker(symbol);};
 try{
  const bot=await f.engine.create(config,randomUUID());f.time(due);running=f.engine.runScheduled();await turn();
  assert.deepEqual([...started].sort(),['account','filters','price']);
  f.time(due+24_000);for(const hold of gates)hold.release();await running;
  assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(bot.id).startedAt,new Date(due+24_000).toISOString());
 }finally{for(const hold of gates)hold.release();await running;f.store.close();}
});

test('one stalled price does not postpone another scheduled symbol',async()=>{
 const f=fixture(),ticker=f.gateway.ticker.bind(f.gateway),hold=gate();let running:Promise<void>|undefined;
 f.gateway.ticker=async symbol=>{if(symbol==='BTCUSDT')await hold.promise;return ticker(symbol);};
 f.gateway.prices=async()=>{throw new Error('all scheduled robots must not depend on a shared price request');};
 try{
  const slow=await f.engine.create(config,randomUUID()),fast=await f.engine.create({...config,symbol:'ETHUSDT'},randomUUID());
  f.time(due);running=f.engine.runScheduled();await turn();
  assert.equal(f.store.bot(slow.id).entrySubmitted,false);assert.equal(f.store.bot(fast.id).status,'ENTRY_PENDING');
 }finally{hold.release();await running;f.store.close();}
});

test('read-only validations run while the mutation lock is busy and recheck a delayed quote',async()=>{
 const f=fixture(),hold=gate(),ticker=f.gateway.ticker.bind(f.gateway);let quotes=0,running:Promise<void>|undefined;
 f.gateway.ticker=async symbol=>{quotes++;return ticker(symbol);};
 const locked=f.engine.exclusive(()=>hold.promise);await turn();
 try{
  const bot=await f.engine.create(config,randomUUID());f.time(due);running=f.engine.runScheduled();await turn();
  assert.equal(quotes,1);assert.equal(f.store.bot(bot.id).entrySubmitted,false);
  f.time(due+20_000);f.store.set('demo-price-BTCUSDT','70000');hold.release();await locked;await running;
  assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(bot.id).entryReferencePrice,'70000');assert.ok(quotes>=2);
 }finally{hold.release();await locked;await running;f.store.close();}
});

test('warming upcoming metadata sends no order, caches no trading authorization and respects its window',async()=>{
 const f=fixture(),metadata=f.gateway.symbolInfo.bind(f.gateway);let lookups=0,accounts=0,quotes=0,canTrade=true;
 f.gateway.symbolInfo=async symbol=>{lookups++;return metadata(symbol);};
 f.gateway.account=async()=>{accounts++;return {canTrade,permissions:['SPOT'],balances:[]};};
 f.gateway.ticker=async()=>{quotes++;return '64250';};
 try{
  const bot=await f.engine.create(config,randomUUID());f.engine.prepareScheduled();await turn();assert.equal(lookups,0);
  f.time(due-90_000);f.engine.prepareScheduled();await turn();f.engine.prepareScheduled();await turn();
  assert.equal(lookups,1);assert.equal(accounts,1);assert.equal(quotes,1);assert.equal(f.store.bot(bot.id).entrySubmitted,false);
  canTrade=false;f.time(due);await f.engine.runScheduled();assert.equal(accounts,2);assert.equal(f.store.bot(bot.id).entrySubmitted,false);assert.match(f.store.bot(bot.id).error!,/trading deshabilitado/);
 }finally{f.store.close();}
});

test('parallel preparation still never sends an entry after the grace period',async()=>{
 const f=fixture(),hold=gate(),ticker=f.gateway.ticker.bind(f.gateway);let running:Promise<void>|undefined;
 f.gateway.ticker=async symbol=>{await hold.promise;return ticker(symbol);};
 try{
  const bot=await f.engine.create(config,randomUUID());f.time(due);running=f.engine.runScheduled();await turn();
  f.time(due+START_GRACE_MS+1);hold.release();await running;
  assert.equal(f.store.bot(bot.id).status,'SCHEDULE_MISSED');assert.equal(f.store.bot(bot.id).entrySubmitted,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
 }finally{hold.release();await running;f.store.close();}
});
