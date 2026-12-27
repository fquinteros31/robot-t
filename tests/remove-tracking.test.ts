import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { removeStoppedTracking } from '../server/history';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { presetStateViews } from '../server/preset-state';
import type { Bot, RobotPreset } from '../shared/types';

const record=():Bot=>{const now=new Date().toISOString();return {id:randomUUID(),presetId:'deleted-preset',environment:'demo',status:'MONITORING_ONLY',tradingDisabled:true,userStopRequested:true,config:{symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false},capitalReserved:'50',buyCost:'49',entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:true,createdAt:now,updatedAt:now,exitOrder:{symbol:'BTCUSDT',clientOrderId:'sell',orderId:1,side:'SELL',type:'STOP_LOSS',status:'CANCELED',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'}};};

test('releasing a reviewed manual exit unlocks the preset without exchange calls and allows a new run',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
 try{
  const previous=record();store.save(previous);store.order('demo',previous.exitOrder!);
  store.savePreset({id:previous.presetId!,config:previous.config,environment:'demo',sortOrder:1,createdAt:previous.createdAt,updatedAt:previous.updatedAt});
  const blocked=presetStateViews(store)[0];assert.equal(blocked.executing,false);assert.equal(blocked.canPlay,false);
  removeStoppedTracking(store,previous.id);
  const released=presetStateViews(store)[0];assert.equal(released.canPlay,true);assert.equal(released.activeRun,undefined);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders_profile').get()!.n,1);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  assert.equal(store.trackingRemoved(previous.id),true);
  const next=await engine.create(previous.config,randomUUID(),previous.presetId);
  assert.notEqual(next.id,previous.id);assert.equal(next.status,'ENTRY_PENDING');assert.equal(presetStateViews(store)[0].canPlay,false);
 }finally{store.close();}
});
test('removal of stopped orphan tracking keeps audit and exchange records and cannot be resurrected',async()=>{
 const store=new Store(':memory:');try{
  const bot=record();store.save(bot);store.order('demo',bot.exitOrder!);const engine=new Engine(store,new Demo(store));
  removeStoppedTracking(store,bot.id);assert.equal(store.bots().length,0);assert.equal(store.trackingRemoved(bot.id),true);
  assert.deepEqual(JSON.parse(String(store.db.prepare('SELECT data FROM removed_bot_tracking WHERE id=?').get(bot.id)!.data)),bot);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders_profile').get()!.n,1);
  store.save({...bot,error:'Old network callback'},'LATE_CALLBACK');assert.equal(store.bots().length,0);
  removeStoppedTracking(store,bot.id);await assert.rejects(()=>engine.create(bot.config,bot.id),/seguimiento.*eliminado/);
 }finally{store.close();}
});
test('removal cannot discard live entries, protection in flight or an open SELL',()=>{
 const store=new Store(':memory:');try{
  for(const extra of [{status:'ENTRY_PENDING' as const,tradingDisabled:false},{status:'EXIT_CREATING' as const,tradingDisabled:false},{exitOrder:{...record().exitOrder!,status:'NEW'}}]){
   const bot={...record(),...extra};store.save(bot);assert.throws(()=>removeStoppedTracking(store,bot.id),/Solo puedes/);assert.equal(store.trackingRemoved(bot.id),false);
  }
 }finally{store.close();}
});
test('a queued activation or enabled loop prevents removal of the run it still needs',()=>{
 const store=new Store(':memory:');try{
  const bot=record();store.save(bot);const preset:RobotPreset={id:bot.presetId!,config:bot.config,environment:'demo',sortOrder:1,loopEnabled:true,createdAt:bot.createdAt,updatedAt:bot.updatedAt};store.savePreset(preset);
  assert.throws(()=>removeStoppedTracking(store,bot.id),/Detén la repetición/);store.savePreset({...preset,loopEnabled:false});
  assert.throws(()=>removeStoppedTracking(store,bot.id,[{id:'queued',presetId:preset.id,symbol:'BTCUSDT',environment:'demo',status:'queued',createdAt:bot.createdAt}]),/activaciones pendientes/);
 }finally{store.close();}
});
test('an engine batch that was queued before removal skips the old run without exchange order requests',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);let release!:()=>void,calls=0;
 gateway.order=async()=>{calls++;throw new Error('Removed run must not query Binance');};
 try{
  const bot=record();store.save(bot);const held=engine.exclusive(()=>new Promise<void>(resolve=>{release=resolve;}));await new Promise(resolve=>setImmediate(resolve));
  const removing=engine.exclusive(async()=>removeStoppedTracking(store,bot.id));const checking=engine.reconcile();
  release();await held;await removing;await checking;assert.equal(calls,0);assert.equal(engine.error,undefined);assert.equal(store.bots().length,0);
 }finally{store.close();}
});
