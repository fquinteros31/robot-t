import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { previewPresetImport, MAX_CSV_IMPORT_ROWS } from '../shared/preset-import';
import { buildImportPreview, importPresetsAtomic, updateBulkCapitalAtomic } from '../server/preset-service';
import { configSchema } from '../server/rules';
import { PresetConflictError, Store } from '../server/store';
import type { RobotPreset } from '../shared/types';
import { localApi } from './helpers/local-api';

const cfg=(symbol='BTCUSDT',overrides:Record<string,unknown>={})=>configSchema.parse({
  symbol,capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
  ...overrides,
});

function makePreset(overrides:Partial<RobotPreset>={}):RobotPreset{
  const now=new Date().toISOString();
  return {id:randomUUID(),sortOrder:1,environment:'demo',config:cfg(),createdAt:now,updatedAt:now,...overrides};
}

test('preview detects demo-over-real conflict, manual source conflict, duplicates, limits, and rowNumber=2',()=>{
  const real=makePreset({environment:'real',config:cfg('BTCUSDT'),revision:3});
  const manual=makePreset({environment:'demo',config:cfg('ETHUSDT',{loop:true}),afterSalePositionId:randomUUID()});
  const preview=previewPresetImport([
    {sortOrder:1,environment:'demo',config:cfg('BTCUSDT')},
    {sortOrder:2,environment:'demo',config:cfg('ETHUSDT',{loop:true})},
    {sortOrder:3,environment:'demo',config:cfg('SOLUSDT')},
    {sortOrder:4,environment:'demo',config:cfg('SOLUSDT')},
  ],[real,manual]);
  assert.equal(preview.rows[0].rowNumber,2);
  assert.equal(preview.rows[0].action,'conflict');
  assert.match(preview.rows[0].conflicts[0],/Conflicto de cuenta/);
  assert.equal(preview.rows[1].rowNumber,3);
  assert.equal(preview.rows[1].action,'conflict');
  assert.match(preview.rows[1].conflicts[0],/venta manual/);
  assert.equal(preview.rows[2].action,'conflict');
  assert.equal(preview.rows[3].action,'conflict');
  assert.equal(preview.conflicts,4);

  const oversized=previewPresetImport(
    Array.from({length:MAX_CSV_IMPORT_ROWS+1},(_,i)=>({sortOrder:i+1,environment:'demo' as const,config:cfg(`COIN${i}USDT`)})),
    [],
  );
  assert.ok(oversized.limitsExceeded.some(msg=>msg.includes('500')));

  const tooBigBytes=previewPresetImport([{sortOrder:1,environment:'demo',config:cfg('BTCUSDT')}],[],{jsonBytes:512*1024+1});
  assert.ok(tooBigBytes.limitsExceeded.some(msg=>msg.includes('512 KiB')));
});

test('importPresetsAtomic aborts entire batch if a row is deleted, edited, queued, or activated during validation',async()=>{
  const runScenario=async(mutate:(store:Store,preset:RobotPreset,queued:Set<string>)=>void,expectedPattern:RegExp)=>{
    const store=new Store(':memory:');
    try{
      const existing=store.createPreset(makePreset({config:cfg('BTCUSDT')}));
      const queued=new Set<string>();
      await assert.rejects(()=>importPresetsAtomic(store,[
        {sortOrder:1,environment:'demo',config:cfg('ETHUSDT')},
        {sortOrder:2,environment:'demo',config:cfg('BTCUSDT',{capital:120})},
      ],{
        queuedPresetIds:()=>queued,
        busyPresetIds:()=>new Set(),
        validateSelection:()=>{},
        validateMarkets:async()=>{mutate(store,existing,queued);return [];},
      }),err=>err instanceof PresetConflictError&&expectedPattern.test(err.message));
      assert.equal(store.presets().some(p=>p.config.symbol==='ETHUSDT'),false,'no partial create allowed');
    }finally{store.close();}
  };
  await runScenario((store,preset)=>{store.deletePreset(preset.id);},/eliminado/);
  await runScenario((store,preset)=>{store.updatePreset(preset.id,f=>({...f,config:{...f.config,capital:99}}),{bumpRevision:true});},/cambió durante/);
  await runScenario((_store,preset,queued)=>{queued.add(preset.id);},/activó o entró en cola/);
  await runScenario((store,preset)=>{store.updatePresetState(preset.id,f=>({...f,loopEnabled:true}));},/activó o entró en cola/);
  await runScenario((store,preset)=>{store.updatePresetState(preset.id,f=>({...f,afterSale:{positionId:randomUUID(),activationId:randomUUID(),armedAt:new Date().toISOString(),config:f.config}}));},/activó o entró en cola/);
});

test('updateBulkCapitalAtomic preserves deferred validations, counts real/percent/loops, and rejects stale expected',async()=>{
  const store=new Store(':memory:');
  try{
    const p1=store.createPreset(makePreset({environment:'real',config:cfg('BTCUSDT',{capitalMode:'percent',capital:25,loop:true}),loopEnabled:true}));
    const p2=store.createPreset(makePreset({environment:'demo',config:cfg('ETHUSDT',{capitalMode:'amount',capital:80,loop:true})}));
    await assert.rejects(()=>updateBulkCapitalAtomic(store,{
      capital:150,scope:'repeat',
      expected:[{id:p1.id,revision:99},{id:p2.id,revision:0}],
      busyPresetIds:()=>new Set(),
      validateMarkets:async()=>[],
    }),PresetConflictError);
    const result=await updateBulkCapitalAtomic(store,{
      capital:150,scope:'repeat',
      expected:[{id:p1.id,revision:0},{id:p2.id,revision:0}],
      busyPresetIds:()=>new Set(),
      validateMarkets:async()=>['BTCUSDT'],
    });
    assert.equal(result.updated,2);
    assert.equal(result.realCount,1);
    assert.equal(result.convertedFromPercent,1);
    assert.equal(result.activeLoopCount,1);
    assert.deepEqual(result.deferred,['BTCUSDT']);
    assert.equal(result.validationDeferred,true);
    assert.equal(store.preset(p1.id).revision,1);
    assert.equal(store.preset(p1.id).loopEnabled,true,'loop flag preserved');
    assert.equal(store.preset(p1.id).config.capital,150);
    assert.equal(store.preset(p1.id).config.capitalMode,'amount');
  }finally{store.close();}
});

test('HTTP preview, quick PATCH, import, and bulk capital enforce revisions and zero side effects on preview',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const btc=api.store.createPreset(makePreset({environment:'demo',config:cfg('BTCUSDT')}));

    const preview=await api.call('/presets/import/preview','POST',{
      presets:[
        {sortOrder:1,environment:'demo',config:cfg('BTCUSDT',{capital:75})},
        {sortOrder:2,environment:'demo',config:cfg('ETHUSDT')},
      ],
    },auth);
    assert.equal(preview.status,200);
    assert.equal(preview.body.updated,1);
    assert.equal(preview.body.created,1);
    assert.equal(preview.body.rows[0].rowNumber,2);
    assert.equal(api.store.presets().length,1,'preview must not write');

    // Quick PATCH with stale revision returns 409.
    const patchOk=await api.call(`/presets/${btc.id}`,'PATCH',{revision:0,sortOrder:5},auth);
    assert.equal(patchOk.status,200);
    assert.equal(patchOk.body.sortOrder,5);
    assert.equal(patchOk.body.revision,1);
    assert.equal((await api.call(`/presets/${btc.id}`,'PATCH',{revision:0,capital:60},auth)).status,409);

    // Import with stale expected revision from preview returns 409.
    const staleImport=await api.call('/presets/import','POST',{
      presets:[
        {sortOrder:1,environment:'demo',config:cfg('BTCUSDT',{capital:75})},
        {sortOrder:2,environment:'demo',config:cfg('ETHUSDT')},
      ],
      expected:preview.body.rows.map((row:{existingId?:string;existingRevision?:number;rowNumber:number})=>({id:row.existingId,revision:row.existingRevision,rowNumber:row.rowNumber})),
    },auth);
    assert.equal(staleImport.status,409);
    assert.equal(api.store.presets().length,1);

    // Fresh import preview & apply succeeds.
    const fresh=buildImportPreview(api.store,[
      {sortOrder:1,environment:'demo',config:cfg('BTCUSDT',{capital:75})},
      {sortOrder:2,environment:'demo',config:cfg('ETHUSDT')},
    ],{queuedPresetIds:new Set(),busyPresetIds:new Set()});
    const okImport=await api.call('/presets/import','POST',{
      presets:[
        {sortOrder:1,environment:'demo',config:cfg('BTCUSDT',{capital:75})},
        {sortOrder:2,environment:'demo',config:cfg('ETHUSDT')},
      ],
      expected:fresh.rows.map(row=>({id:row.existingId,revision:row.existingRevision,rowNumber:row.rowNumber})),
    },auth);
    assert.equal(okImport.status,200);
    assert.equal(okImport.body.created,1);
    assert.equal(okImport.body.updated,1);
    assert.equal(api.store.presets().length,2);
    assert.equal(api.store.preset(btc.id).config.capital,75);
    assert.equal(api.store.preset(btc.id).revision,2);
  }finally{await api.close();}
});
