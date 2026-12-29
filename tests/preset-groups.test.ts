import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PresetConflictError, Store } from '../server/store';
import { deletePresetGroup } from '../server/preset-groups';
import { presetsInGroup, applyFixedCapital } from '../shared/presets';
import type { Bot, RobotPreset } from '../shared/types';

function fixture(){
  const store=new Store(':memory:');const now=new Date().toISOString();
  const immediate:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',createdAt:now,updatedAt:now,config:{symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}};
  const scheduled:RobotPreset={...immediate,id:randomUUID(),config:{...immediate.config,scheduledLocal:'10:29:50'}};
  store.savePresets([immediate,scheduled]);return {store,immediate,scheduled,now};
}

function expectedFor(store:Store,group:'scheduled'|'immediate'|'repeat'){
  return presetsInGroup(store.presets(),group).map(p=>({id:p.id,revision:p.revision??0}));
}

test('queued activations prevent group deletion without deleting another table',()=>{
  const {store,immediate,scheduled}=fixture();
  try{assert.throws(()=>deletePresetGroup(store,'immediate',new Set([immediate.id]),expectedFor(store,'immediate')),/activaciones en cola/);assert.equal(store.presets().length,2);assert.equal(deletePresetGroup(store,'scheduled',new Set([immediate.id]),expectedFor(store,'scheduled')),1);assert.equal(store.preset(immediate.id).id,immediate.id);}finally{store.close();}
});

for(const group of ['scheduled','immediate'] as const)test(`deleting ${group} preserves the other table and execution history`,()=>{
  const {store,immediate,scheduled,now}=fixture();
  const selected=group==='scheduled'?scheduled:immediate,other=group==='scheduled'?immediate:scheduled;
  const history:Bot={id:randomUUID(),presetId:selected.id,config:selected.config,environment:'demo',status:'COMPLETED',capitalReserved:'101',entryClientId:'entry',exitClientId:'exit',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,createdAt:now,updatedAt:now};
  try{store.save(history);store.savePreset({...other,loopEnabled:true});assert.equal(deletePresetGroup(store,group,new Set(),expectedFor(store,group)),1);assert.deepEqual(store.presets().map(p=>p.id),[other.id]);assert.equal(store.bot(history.id).presetId,selected.id);assert.throws(()=>deletePresetGroup(store,group,new Set(),expectedFor(store,group)),/No hay robots/);}finally{store.close();}
});

test('a loop in the selected table prevents the entire group deletion',()=>{
  const {store,immediate,scheduled}=fixture();
  try{store.savePreset({...scheduled,loopEnabled:true});assert.throws(()=>deletePresetGroup(store,'scheduled',new Set(),expectedFor(store,'scheduled')),/activos/);assert.deepEqual(new Set(store.presets().map(p=>p.id)),new Set([immediate.id,scheduled.id]));}finally{store.close();}
});

test('a pending execution blocks deletion only in its table',()=>{
  const {store,immediate,scheduled,now}=fixture();
  const active:Bot={id:randomUUID(),presetId:scheduled.id,config:scheduled.config,environment:'demo',status:'SCHEDULED',capitalReserved:'101',entryClientId:'entry',exitClientId:'exit',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now};
  try{store.save(active);assert.throws(()=>deletePresetGroup(store,'scheduled',new Set(),expectedFor(store,'scheduled')),/activos/);assert.equal(store.presets().length,2);assert.equal(deletePresetGroup(store,'immediate',new Set(),expectedFor(store,'immediate')),1);assert.equal(store.preset(scheduled.id).id,scheduled.id);assert.equal(store.bots().length,1);}finally{store.close();}
});

test('bulk capital changes affect only the selected group',()=>{
  const {store,immediate,scheduled}=fixture();
  try{store.savePresets(applyFixedCapital(presetsInGroup(store.presets(),'immediate'),75));assert.equal(store.preset(immediate.id).config.capital,75);assert.equal(store.preset(scheduled.id).config.capital,100);}finally{store.close();}
});

test('repetition capital and deletion preserve both normal tables with the same pair',()=>{
  const {store,immediate,scheduled}=fixture();const repeat={...immediate,id:randomUUID(),config:{...immediate.config,loop:true,loopMaxBuys:2}};
  try{store.savePreset(repeat);store.savePresets(applyFixedCapital(presetsInGroup(store.presets(),'repeat'),75));assert.equal(store.preset(repeat.id).config.capital,75);assert.equal(store.preset(immediate.id).config.capital,100);assert.equal(store.preset(scheduled.id).config.capital,100);assert.equal(deletePresetGroup(store,'repeat',new Set(),expectedFor(store,'repeat')),1);assert.deepEqual(new Set(store.presets().map(p=>p.id)),new Set([immediate.id,scheduled.id]));}finally{store.close();}
});

test('M17 frozen expected with stale revision or new member deletes zero rows',()=>{
  const {store,immediate,scheduled}=fixture();
  try{
    const frozen=expectedFor(store,'immediate');
    store.savePreset({...immediate,revision:1});
    assert.throws(()=>deletePresetGroup(store,'immediate',new Set(),frozen),(error:unknown)=>error instanceof PresetConflictError);
    assert.equal(store.presets().length,2);
    // Same set in another order is still valid after refreshing the frozen list.
    store.savePreset({...store.preset(immediate.id),revision:0});
    const reordered=[...expectedFor(store,'immediate')].reverse();
    assert.equal(deletePresetGroup(store,'immediate',new Set(),reordered),1);
    assert.equal(store.preset(scheduled.id).id,scheduled.id);
  }finally{store.close();}
});

test('M17 frozen expected rejects empty and duplicated lists without deleting',()=>{
  const {store}=fixture();
  try{
    assert.throws(()=>deletePresetGroup(store,'immediate',new Set(),[]),(error:unknown)=>error instanceof PresetConflictError);
    const one=expectedFor(store,'immediate')[0];
    assert.throws(()=>deletePresetGroup(store,'immediate',new Set(),[one,one]),(error:unknown)=>error instanceof PresetConflictError);
    assert.equal(store.presets().length,2);
  }finally{store.close();}
});

test('M17 individual delete requires the frozen revision',()=>{
  const {store,immediate}=fixture();
  try{
    assert.throws(()=>store.deletePreset(immediate.id,99),(error:unknown)=>error instanceof PresetConflictError);
    assert.equal(store.presets().length,2);
    store.deletePreset(immediate.id,immediate.revision??0);
    assert.equal(store.presets().length,1);
  }finally{store.close();}
});
