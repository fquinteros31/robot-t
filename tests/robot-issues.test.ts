import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { correlateReceipts, robotIssues } from '../shared/robot-issues';
import { prepareImmediateRetry } from '../server/immediate-retry';
import { ActivationQueue } from '../server/activation-queue';
import { Engine } from '../server/engine';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import type { ActivationJob, ActivationReceipt } from '../shared/activations';
import type { Bot, RobotPresetView } from '../shared/types';

const time='2026-10-14T13:31:00Z';
const preset:RobotPresetView={id:randomUUID(),sortOrder:1,environment:'demo',changes:{},createdAt:time,updatedAt:time,config:{symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,scheduledLocal:'10:29:30'}};
const run=(extra:Partial<Bot>={}):Bot=>({id:randomUUID(),presetId:preset.id,environment:'demo',config:preset.config,status:'SCHEDULE_MISSED',capitalReserved:'100',entryClientId:'buy',exitClientId:'sell',entrySubmitted:false,exitSubmitted:false,tradingDisabled:true,createdAt:time,updatedAt:time,error:'La hora programada pasó.',...extra});
const job=(extra:Partial<ActivationJob>={}):ActivationJob=>({id:randomUUID(),presetId:preset.id,symbol:'BTCUSDT',environment:'demo',status:'failed',createdAt:'2026-10-14T13:32:00Z',error:'Sin conexión',...extra});

test('a missed start is visible and retry-now does not reuse or modify its saved time',()=>{
  const previous=run(),view={...preset,lastRun:previous,latestRun:previous,canPlay:true};
  const issue=robotIssues([view],[])[0];assert.equal(issue.label,'Inicio omitido');assert.equal(issue.canRetry,true);
  const prepared=prepareImmediateRetry(preset,[previous],[]);assert.equal(prepared.config.scheduledLocal,undefined);assert.equal(preset.config.scheduledLocal,'10:29:30');assert.equal(prepared.id,preset.id);
});
test('unknown submitted entries, retained exits, active repetitions and pending jobs block a fresh BUY',()=>{
  for(const previous of [run({status:'ERROR',entrySubmitted:true,tradingDisabled:false}),run({status:'MONITORING_ONLY',entrySubmitted:true})]){
    assert.throws(()=>prepareImmediateRetry(preset,[previous],[]),/orden por revisar/);
    assert.equal(robotIssues([{...preset,activeRun:previous,latestRun:previous}],[])[0].canRetry,false);
  }
  assert.throws(()=>prepareImmediateRetry({...preset,loopEnabled:true},[],[]),/reintento pendiente/);
  assert.throws(()=>prepareImmediateRetry(preset,[],[job({status:'queued'})]),/reintento pendiente/);
});
test('pre-send failures are visible, while normal cancellations and successful replacements clear alerts',()=>{
  assert.equal(robotIssues([preset],[job()])[0].label,'No se pudo activar');
  for(const flags of [{userStopRequested:true},{entryCancelReason:'drop' as const},{generalCancelRequested:true}])assert.deepEqual(robotIssues([{...preset,latestRun:run({status:'CANCELLED',...flags})}],[]),[]);
  assert.deepEqual(robotIssues([preset],[job({status:'cancelled'})]),[]);
  assert.deepEqual(robotIssues([{...preset,latestRun:run()}],[job({status:'expired'})]),[]);
  const success=run({status:'COMPLETED',error:undefined,createdAt:'2026-10-14T13:33:00Z'});
  assert.deepEqual(robotIssues([{...preset,latestRun:success}],[job()]),[]);
  assert.deepEqual(robotIssues([{...preset,latestRun:run()}],[job({status:'completed',error:undefined})]),[]);
});
test('dismissal keys survive state polling, but a new failed run gets its own alert',()=>{
  const previous=run();const old=robotIssues([{...preset,latestRun:previous}],[])[0];
  assert.equal(robotIssues([{...preset,latestRun:{...previous,updatedAt:'2026-10-14T15:00:00Z'}}],[])[0].key,old.key);
  assert.notEqual(robotIssues([{...preset,latestRun:run()}],[])[0].key,old.key);
});
test('automatic retries expose next time without enabling another manual activation',()=>{
  const pending=job({status:'queued',retryAt:'2026-10-14T13:33:00Z'});
  const issue=robotIssues([preset],[pending])[0];assert.equal(issue.label,'Reintento automático');assert.equal(issue.retryAt,pending.retryAt);assert.equal(issue.canRetry,false);
  const scheduled=run({status:'SCHEDULED',scheduledRetryAt:pending.retryAt});
  assert.equal(robotIssues([{...preset,activeRun:scheduled,latestRun:scheduled}],[])[0].retryAt,pending.retryAt);
});
test('a newer pending manual retry replaces the old failure message and disables repeat clicks',()=>{
  const pending=job({status:'queued',error:undefined});
  const issue=robotIssues([{...preset,latestRun:run()}],[pending])[0];assert.equal(issue.label,'Reintento en curso');assert.equal(issue.canRetry,false);
});
test('an older active execution requiring attention is not hidden by a newer completed run',()=>{
  const active=run({status:'MONITORING_ONLY',entrySubmitted:true,error:'Salida cancelada sin protección'});
  const latest=run({status:'COMPLETED',createdAt:'2026-10-14T14:00:00Z',error:undefined});
  const issue=robotIssues([{...preset,activeRun:active,latestRun:latest}],[])[0];assert.equal(issue.reason,active.error);assert.equal(issue.canRetry,false);
});
test('retry-now runs after the saved time, uses fresh market data and sends only once in demo',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);const engine=new Engine(store,gateway);
  const queue=new ActivationQueue(store,(p,id)=>engine.create(p.config,id,p.id));
  try{
    store.savePreset(preset);const missed=run();store.save(missed);store.set('demo-price-BTCUSDT','61000');
    const prepared=prepareImmediateRetry(preset,store.bots(),queue.list());
    const first=queue.enqueue([prepared])[0],same=queue.enqueue([prepared])[0];assert.equal(first.id,same.id);
    queue.start();for(let i=0;i<20&&queue.list()[0].status==='running';i++)await new Promise(resolve=>setImmediate(resolve));
    const current=store.bot(first.id);assert.equal(current.status,'ENTRY_PENDING');assert.equal(current.config.scheduledLocal,undefined);assert.equal(current.entryReferencePrice,'61000');
    assert.equal(store.preset(preset.id).config.scheduledLocal,'10:29:30');assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
    assert.throws(()=>prepareImmediateRetry(store.preset(preset.id),store.bots(),queue.list()),/orden por revisar/);
  }finally{queue.stop();store.close();}
});
test('M21 correlateReceipts merges by activationId and keeps unmatched receipts independent',()=>{
  const jobA=job({id:'act-a',status:'completed',error:undefined,presetId:'p-a'});
  const jobB=job({id:'act-b',status:'completed',error:undefined,presetId:'p-b'});
  const receiptFor=(operationId:string,activationId:string,state:ActivationReceipt['rows'][number]['state']):ActivationReceipt=>({operationId,version:1,createdAt:time,jobs:[],rows:[{presetId:'p-a',symbol:'SOLUSDT',environment:'demo',activationId,state,reason:state==='rejected'?'Rechazado por Binance':undefined}]});
  const {recent,unmatchedReceipts}=correlateReceipts([jobA,jobB],[receiptFor('op-a','act-a','rejected'),receiptFor('op-x','act-gone','queued')]);
  assert.equal(recent.length,2);
  assert.equal(recent.find(entry=>entry.job.id==='act-a')?.receipt?.operationId,'op-a');
  assert.equal(recent.find(entry=>entry.job.id==='act-b')?.receipt,undefined,'two SOLUSDT jobs stay separate entries');
  assert.deepEqual(unmatchedReceipts.map(r=>r.operationId),['op-x']);
});
