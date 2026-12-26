import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { savePresetConfiguration } from '../server/preset-state';
import { configSchema } from '../server/rules';
import { PresetConflictError, Store } from '../server/store';
import type { Bot, RobotPreset } from '../shared/types';
import { localApi } from './helpers/local-api';

const baseConfig=(symbol='BTCUSDT',loop=false)=>configSchema.parse({
  symbol,capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop,
});

function makePreset(overrides:Partial<RobotPreset>={}):RobotPreset{
  const now=new Date().toISOString();
  return {id:randomUUID(),sortOrder:1,environment:'demo',config:baseConfig(),createdAt:now,updatedAt:now,...overrides};
}

function makeBot(preset:RobotPreset,overrides:Partial<Bot>={}):Bot{
  const now=new Date().toISOString();
  return {
    id:randomUUID(),presetId:preset.id,environment:preset.environment,config:preset.config,
    status:'ENTRY_PENDING',capitalReserved:'50',entryClientId:'buy-'+randomUUID().slice(0,8),exitClientId:'sell-'+randomUUID().slice(0,8),
    entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now,...overrides,
  };
}

test('createPreset rejects duplicate IDs and identities without replacing the stored row',()=>{
  const store=new Store(':memory:');
  try{
    const id=randomUUID();
    const first=store.createPreset(makePreset({id,config:baseConfig('BTCUSDT')}));
    assert.equal(first.revision,0);
    assert.throws(()=>store.createPreset(makePreset({id,config:baseConfig('ETHUSDT')})),PresetConflictError);
    assert.equal(store.preset(id).config.symbol,'BTCUSDT');
    assert.throws(()=>store.createPreset(makePreset({id:randomUUID(),config:baseConfig('BTCUSDT')})),PresetConflictError);
    assert.equal(store.presets().length,1);
  }finally{store.close();}
});

test('updatePreset never resurrects deleted rows and detects same-millisecond revision conflicts',()=>{
  const store=new Store(':memory:');
  try{
    const created=store.createPreset(makePreset());
    const updated=savePresetConfiguration(store,{...created,config:{...created.config,capital:80}},undefined,undefined,{expectedRevision:0});
    assert.equal(updated.revision,1);
    assert.throws(
      ()=>savePresetConfiguration(store,{...created,config:{...created.config,capital:90}},undefined,undefined,{expectedRevision:0}),
      PresetConflictError,
    );
    assert.equal(store.preset(created.id).config.capital,80);
    // Operational updates must not bump revision.
    const operational=store.updatePresetState(created.id,fresh=>({...fresh,loopRetryCount:2,loopError:'temporal'}),'ROBOT_LOOP_RETRY_SCHEDULED');
    assert.equal(operational.revision,1);
    // Delete prevents resurrection from late writes.
    store.deletePreset(created.id);
    assert.throws(()=>store.updatePresetState(created.id,fresh=>({...fresh,loopEnabled:true})),PresetConflictError);
    assert.throws(()=>savePresetConfiguration(store,updated,undefined,undefined,{expectedRevision:1}),PresetConflictError);
    assert.equal(store.presets().length,0);
  }finally{store.close();}
});

test('savePresetConfiguration preserves omitted source fields and unlinks explicit null',()=>{
  const store=new Store(':memory:');
  try{
    const sourceId=randomUUID();
    const created=store.createPreset(makePreset({
      config:baseConfig('SOLUSDT',true),
      afterSalePositionId:sourceId,
      afterSaleExternal:{buyOrderId:10,exitOrderId:11},
    }));
    const kept=savePresetConfiguration(store,{...created,config:{...created.config,capital:75},afterSalePositionId:undefined,afterSaleExternal:undefined},undefined,undefined,{
      expectedRevision:0,hasAfterSalePositionId:false,hasAfterSaleExternal:false,
    });
    assert.equal(kept.afterSalePositionId,sourceId);
    assert.deepEqual(kept.afterSaleExternal,{buyOrderId:10,exitOrderId:11});
    const unlinked=savePresetConfiguration(store,{...kept,afterSalePositionId:null,afterSaleExternal:null},undefined,undefined,{
      expectedRevision:1,hasAfterSalePositionId:true,hasAfterSaleExternal:true,
    });
    assert.equal(unlinked.afterSalePositionId,null);
    assert.equal(unlinked.afterSaleExternal,null);
  }finally{store.close();}
});

test('resumeLoops respects loopStartingActivationId owner with and without a previous completed cycle',async()=>{
  const store=new Store(':memory:');
  const gateway=new Demo(store);
  let now=Date.parse('2026-12-19T14:00:00Z');
  const engine=new Engine(store,gateway,()=>now);
  let created=0;
  engine.create=async(...args)=>{created++;return {id:args[1]} as Bot;};
  try{
    const ownerA=randomUUID();
    const pA=store.createPreset(makePreset({config:baseConfig('BTCUSDT',true),loopEnabled:true,loopStartingActivationId:ownerA}));
    // Previous completed cycle exists, but ownerA has no bot and no pending job -> must NOT restart from old cycle.
    store.save(makeBot(pA,{status:'COMPLETED',finishedAt:new Date(now-60_000).toISOString()}));
    await engine.runLoopRestarts();
    assert.equal(created,0);
    assert.equal(store.preset(pA.id).loopEnabled,false);
    assert.equal(store.preset(pA.id).loopStartingActivationId,undefined);

    // Pending job in queue for ownerB -> waits without clearing flag or restarting old cycle.
    const ownerB=randomUUID();
    const pB=store.createPreset(makePreset({config:baseConfig('ETHUSDT',true),loopEnabled:true,loopStartingActivationId:ownerB}));
    store.save(makeBot(pB,{status:'COMPLETED',finishedAt:new Date(now-60_000).toISOString()}));
    store.set('activation-queue',[{id:ownerB,status:'queued',startDeadlineAt:new Date(now+60_000).toISOString()}]);
    await engine.runLoopRestarts();
    assert.equal(created,0);
    assert.equal(store.preset(pB.id).loopEnabled,true);
    assert.equal(store.preset(pB.id).loopStartingActivationId,ownerB);

    // Expired job in queue -> clears only that reservation.
    now+=120_000;
    await engine.runLoopRestarts();
    assert.equal(created,0);
    assert.equal(store.preset(pB.id).loopEnabled,false);
    assert.equal(store.preset(pB.id).loopStartingActivationId,undefined);

    // Owner bot exists and is active -> transfers ownership without creating a second BUY.
    const ownerC=randomUUID();
    const pC=store.createPreset(makePreset({config:baseConfig('SOLUSDT',true),loopEnabled:true,loopStartingActivationId:ownerC}));
    store.save(makeBot(pC,{id:ownerC,status:'ENTRY_PENDING'}));
    await engine.runLoopRestarts();
    assert.equal(created,0);
    assert.equal(store.preset(pC.id).loopEnabled,true);
    assert.equal(store.preset(pC.id).loopStartingActivationId,undefined);

    // Owner bot was cancelled -> does NOT restart from an earlier completed cycle.
    const ownerD=randomUUID();
    const pD=store.createPreset(makePreset({config:baseConfig('XRPUSDT',true),loopEnabled:true,loopStartingActivationId:ownerD}));
    store.save(makeBot(pD,{status:'COMPLETED',finishedAt:new Date(now-60_000).toISOString()}));
    store.save(makeBot(pD,{id:ownerD,status:'CANCELLED',createdAt:new Date(now-1_000).toISOString(),updatedAt:new Date(now-1_000).toISOString()}));
    await engine.runLoopRestarts();
    assert.equal(created,0);
    assert.equal(store.preset(pD.id).loopStartingActivationId,undefined);
  }finally{store.close();}
});

test('HTTP preset routes return 409 on duplicate UUID or stale revision',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const id=randomUUID();
    const first=await api.call('/presets','POST',{id,preset:{sortOrder:1,environment:'demo',config:baseConfig('BTCUSDT')}},auth);
    assert.equal(first.status,201);
    assert.equal(first.body.revision,0);
    const dup=await api.call('/presets','POST',{id,preset:{sortOrder:2,environment:'demo',config:baseConfig('ETHUSDT')}},auth);
    assert.equal(dup.status,409);
    assert.equal(dup.body.code,'PRESET_CONFLICT');
    assert.equal(api.store.preset(id).config.symbol,'BTCUSDT');

    const ok=await api.call(`/presets/${id}`,'PUT',{revision:0,sortOrder:1,environment:'demo',config:{...baseConfig('BTCUSDT'),capital:90}},auth);
    assert.equal(ok.status,200);
    assert.equal(ok.body.revision,1);
    const stale=await api.call(`/presets/${id}`,'PUT',{revision:0,sortOrder:1,environment:'demo',config:{...baseConfig('BTCUSDT'),capital:110}},auth);
    assert.equal(stale.status,409);
    assert.equal(stale.body.code,'PRESET_CONFLICT');
    assert.equal(api.store.preset(id).config.capital,90);
  }finally{await api.close();}
});
