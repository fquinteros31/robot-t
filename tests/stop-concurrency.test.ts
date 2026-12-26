import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true};
test('stop intent is durable immediately while engine busy; stale writes cannot undo it and cancellation follows',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),id=randomUUID(),now=new Date().toISOString();store.savePreset({id,sortOrder:1,environment:'demo',config,loopEnabled:true,createdAt:now,updatedAt:now});
  try{const bot=await engine.create(config,randomUUID(),id),stale=store.bot(bot.id);let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;});const busy=engine.exclusive(async()=>{entered();await new Promise<void>(r=>{release=r;});});await ready;const stopping=engine.cancel(bot.id);assert.equal(store.bot(bot.id).userStopRequested,true);assert.equal(store.preset(id).loopEnabled,false);stale.error='Old response';store.save(stale);assert.equal(store.bot(bot.id).userStopRequested,true);release();await busy;await stopping;assert.equal(store.bot(bot.id).status,'CANCELLED');assert.equal((await gateway.order(config.symbol,bot.entryClientId))?.status,'CANCELED');}finally{store.close();}
});

test('pending stop retries automatically after temporary cancellation failure without enabling another entry',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),id=randomUUID(),now=new Date().toISOString();store.savePreset({id,sortOrder:1,environment:'demo',config,loopEnabled:true,createdAt:now,updatedAt:now});
  try{const bot=await engine.create(config,randomUUID(),id),cancel=gateway.cancel.bind(gateway);let attempts=0;gateway.cancel=async(symbol,clientId)=>{if(++attempts<3)throw new Error('Temporary connection failure');return cancel(symbol,clientId);};await assert.rejects(()=>engine.cancel(bot.id),/cancelación/);assert.equal(store.bot(bot.id).userStopRequested,true);assert.equal(store.preset(id).loopEnabled,false);await engine.runPursuits();await engine.runPursuits();assert.equal(store.bot(bot.id).status,'CANCELLED');assert.equal(store.bots().length,1);assert.equal(attempts,3);}finally{store.close();}
});

test('stop is serviced between individual robot checks instead of waiting for the entire reconciliation batch',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),id=randomUUID(),now=new Date().toISOString();store.savePreset({id,sortOrder:1,environment:'demo',config,loopEnabled:true,createdAt:now,updatedAt:now});
  try{const first=await engine.create(config,randomUUID(),id),second=await engine.create({...config,symbol:'ETHUSDT',loop:false},randomUUID()),order=gateway.order.bind(gateway);let release!:()=>void,entered!:()=>void,held=false,checkedSecond=false;const ready=new Promise<void>(r=>{entered=r;});gateway.order=async(symbol,clientId)=>{if(clientId===first.entryClientId&&!held){held=true;entered();await new Promise<void>(r=>{release=r;});}if(clientId===second.entryClientId){checkedSecond=true;assert.equal(store.bot(first.id).status,'CANCELLED');}return order(symbol,clientId);};const checking=engine.reconcile();await ready;const stopping=engine.cancel(first.id);release();await stopping;await checking;assert.equal(checkedSecond,true);}finally{store.close();}
});
