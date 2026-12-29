import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import type { BotConfig } from '../shared/types';
import { blocksPresetDeletion } from '../shared/presets';
import { deletePresetGroup } from '../server/preset-groups';
import { remainingOrderQty } from '../shared/manual-stop';

test('M22 remainingOrderQty uses decimal arithmetic and rejects incoherent quantities',()=>{
  assert.equal(remainingOrderQty('0.3','0.1'),'0.2');
  assert.equal(remainingOrderQty('1','0'),'1');
  assert.equal(remainingOrderQty('0.1','0.3'),undefined);
  assert.equal(remainingOrderQty('0.3','0.3'),undefined);
  assert.equal(remainingOrderQty(undefined,'0.1'),undefined);
  assert.equal(remainingOrderQty('abc','0'),undefined);
  assert.equal(remainingOrderQty('-1','0'),undefined);
});

async function fixture(exitMode:BotConfig['exitMode']='trailing'){
  const store=new Store(':memory:');const gateway=new Demo(store);const engine=new Engine(store,gateway);
  const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:2,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode,exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,pursuit:{entryTrailingPercent:.8,exitMode,exitPercent:1}};
  const presetId=randomUUID();const now=new Date().toISOString();store.savePreset({id:presetId,sortOrder:1,environment:'demo',config,loopEnabled:true,createdAt:now,updatedAt:now});
  const bot=await engine.create(config,randomUUID(),presetId);return {store,gateway,engine,bot,presetId};
}

test('manual stop cancels unfilled entry, disables loop and never starts pursuit',async()=>{
  const f=await fixture();try{
    await f.engine.cancel(f.bot.id);await f.engine.reconcile();await f.engine.runPursuits();
    assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.preset(f.presetId).loopEnabled,false);
    assert.equal((await f.gateway.order('BTCUSDT',f.bot.entryClientId))?.status,'CANCELED');
    assert.equal(f.store.bot(f.bot.id).pursuitUsed,undefined);assert.equal(f.store.bots().length,1);
    assert.equal((await f.engine.dashboard()).reserved,'0');
  }finally{f.store.close();}
});

for(const exitMode of ['trailing','stop'] as const)test(`manual stop preserves ${exitMode} SELL unchanged and prevents restart after sale`,async()=>{
  const f=await fixture(exitMode);try{
    await f.gateway.inject(f.bot.entryClientId,'filled');await f.engine.reconcile();
    const protectedBot=f.store.bot(f.bot.id);const original=await f.gateway.order('BTCUSDT',protectedBot.exitClientId);
    f.gateway.cancel=async()=>{throw new Error('Must not touch any accepted protection');};
    const stopped=await f.engine.cancel(f.bot.id);
    assert.equal(stopped.tradingDisabled,true);assert.equal(stopped.userStopRequested,true);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
    assert.deepEqual(await f.gateway.order('BTCUSDT',protectedBot.exitClientId),original);
    await f.gateway.inject(protectedBot.exitClientId,'sell');await f.engine.reconcile();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.store.bot(f.bot.id).status,'COMPLETED');assert.equal(f.store.bots().length,1);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
  }finally{f.store.close();}
});

test('purchase already filled before reconciliation is protected when stopped',async()=>{
  const f=await fixture();try{
    await f.gateway.inject(f.bot.entryClientId,'filled');const result=await f.engine.cancel(f.bot.id);
    assert.equal(result.status,'MONITORING_ONLY');assert.equal(result.tradingDisabled,true);assert.equal(result.exitOrder?.side,'SELL');
    assert.equal(f.store.preset(f.presetId).loopEnabled,false);assert.equal(result.pursuitUsed,undefined);
  }finally{f.store.close();}
});

test('manual stop cancels the remainder of a partial buy and protects only its purchased quantity',async()=>{
  const f=await fixture();try{
    await f.gateway.inject(f.bot.entryClientId,'partial');const result=await f.engine.cancel(f.bot.id);
    assert.equal(result.entryOrder?.status,'CANCELED');assert.equal(result.status,'MONITORING_ONLY');
    assert.equal(result.buyQty,result.entryOrder?.executedQty);assert.ok(Number(result.exitQty)<Number(result.entryOrder?.origQty));
    assert.equal(result.pursuitUsed,undefined);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
  }finally{f.store.close();}
});

test('a fill racing manual cancellation is protected without error or replacement',async()=>{
  const f=await fixture();try{
    f.gateway.cancel=async()=>{await f.gateway.inject(f.bot.entryClientId,'filled');throw new Error('Order filled');};
    const result=await f.engine.cancel(f.bot.id);assert.equal(result.status,'MONITORING_ONLY');assert.equal(result.error,undefined);
    assert.equal(result.pursuitUsed,undefined);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
  }finally{f.store.close();}
});

test('unconfirmed manual cancellation persists stop intent and retries without pursuit after recovery',async()=>{
  const f=await fixture();try{
    const cancel=f.gateway.cancel.bind(f.gateway);f.gateway.cancel=async()=>{throw new Error('Network unavailable');};
    await assert.rejects(()=>f.engine.cancel(f.bot.id),/aún no confirma/);
    assert.equal(f.store.bot(f.bot.id).userStopRequested,true);assert.equal(f.store.preset(f.presetId).loopEnabled,false);
    f.gateway.cancel=cancel;const recovered=new Engine(f.store,f.gateway);await recovered.reconcile();
    assert.equal(f.store.bot(f.bot.id).status,'CANCELLED');assert.equal(f.store.bot(f.bot.id).pursuitUsed,undefined);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  }finally{f.store.close();}
});

for(const bulk of [false,true])test(`stopped robot can be deleted ${bulk?'in bulk':'individually'} while preserving its SELL and history`,async()=>{
  const f=await fixture();try{
    await f.gateway.inject(f.bot.entryClientId,'filled');await f.engine.reconcile();
    assert.equal(blocksPresetDeletion(f.store.bot(f.bot.id)),true);
    const stopped=await f.engine.cancel(f.bot.id);assert.equal(blocksPresetDeletion(stopped),false);
    const original=await f.gateway.order('BTCUSDT',stopped.exitClientId);
    if(bulk)assert.equal(deletePresetGroup(f.store,'repeat',new Set(),[{id:f.presetId,revision:f.store.preset(f.presetId).revision??0}]),1);else f.store.deletePreset(f.presetId);
    assert.equal(f.store.presets().length,0);assert.equal(f.store.bots().length,1);
    assert.deepEqual(await f.gateway.order('BTCUSDT',stopped.exitClientId),original);
    await f.gateway.inject(stopped.exitClientId,'sell');await f.engine.reconcile();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.store.bot(f.bot.id).status,'COMPLETED');assert.equal(f.store.bots().length,1);
  }finally{f.store.close();}
});
