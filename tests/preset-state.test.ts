import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store';

test('dashboard snapshot follows inserts, changes, deletion and rollback without leaking into the engine',()=>{
 const store=new Store(':memory:');
 try{
   const initial=store.viewSnapshot();
   store.save(bot());
   const active=store.viewSnapshot();
   assert.notEqual(active.revision,initial.revision);
   assert.equal(store.viewSnapshot(),active);
   assert.equal(store.hasBot('b'),true);
   assert.deepEqual(store.presetRuns('p').map(run=>run.id),['b']);
   assert.deepEqual(store.presetRuns('unrelated'),[]);
   store.findBot('b')!.status='CANCELLED';
   assert.equal(active.bots[0].status,'ENTRY_PENDING');
   assert.throws(()=>store.transaction(()=>{
     store.db.exec('DELETE FROM bots');
     assert.equal(store.viewSnapshot().bots.length,0);
     throw new Error('rollback');
   }),/rollback/);
   store.save(bot({status:'CANCELLED'}));
   assert.equal(store.viewSnapshot().bots[0].status,'CANCELLED');
   assert.equal(store.liveBots().length,0);
   store.deleteHistory('b');
   assert.equal(store.viewSnapshot().bots.length,0);
   assert.equal(store.hasBot('b'),false);
 }finally{store.close();}
});
import { presetStateViews, savePresetConfiguration, stopProtectionPositionView } from '../server/preset-state';
import { isActiveRun, isDashboardActiveRun, requiresPositionReview } from '../shared/execution-state';
import type { Bot, RobotPreset } from '../shared/types';
const preset:RobotPreset={id:'p',sortOrder:1,environment:'demo',createdAt:'2026-10-09T13:00:00Z',updatedAt:'2026-10-09T13:00:00Z',config:{symbol:'ALGOUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}};
const bot=(extra:Partial<Bot>={}):Bot=>({id:'b',presetId:'p',environment:'demo',config:preset.config,status:'ENTRY_PENDING',entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,capitalReserved:'50',createdAt:preset.createdAt,updatedAt:preset.createdAt,...extra});

test('the protection position includes the purchase count and both repetition limits',()=>{
 const view=stopProtectionPositionView(bot({status:'MONITORING_ONLY',buyCost:'50',loopBuyCount:3,
  config:{...preset.config,loop:true,loopMaxBuys:5,loopMaxLossPercent:2}}));
 assert.equal(view.presetId,preset.id);
 assert.equal(view.loopBuyCount,3);
 assert.equal(view.config.loopMaxBuys,5);
 assert.equal(view.config.loopMaxLossPercent,2);
 assert.equal(stopProtectionPositionView(bot()).loopBuyCount,undefined);
});

test('a stopped purchase with a cancelled exit is reviewable, not counted as actively executing',()=>{
 const stopped=bot({status:'MONITORING_ONLY',tradingDisabled:true,userStopRequested:true,buyCost:'50',exitOrder:{symbol:'ALGOUSDT',clientOrderId:'sell',orderId:1,side:'SELL',type:'STOP_LOSS',status:'CANCELED',origQty:'200',executedQty:'0',cummulativeQuoteQty:'0'}});
 assert.equal(isDashboardActiveRun(stopped),false);assert.equal(requiresPositionReview(stopped),true);
 assert.equal(isActiveRun(stopped),true,'reconciliation and guards must still retain the purchased position');
 const protectedPosition={...stopped,exitOrder:{...stopped.exitOrder!,status:'NEW'}};
 assert.equal(isDashboardActiveRun(protectedPosition),true);assert.equal(requiresPositionReview(protectedPosition),false);
 assert.equal(isDashboardActiveRun({...stopped,status:'ERROR',tradingDisabled:false,exitOrder:undefined}),true);
});

test('last execution uses actual starts across all history, excluding omitted and future starts',()=>{
 const store=new Store(':memory:');try{
  store.savePreset(preset);
  store.save(bot({id:'started-later',status:'COMPLETED',createdAt:'2026-10-09T12:00:00Z',startedAt:'2026-10-09T15:00:00Z'}));
  store.save(bot({id:'registered-later',status:'COMPLETED',createdAt:'2026-10-09T13:00:00Z',startedAt:'2026-10-09T14:00:00Z'}));
  store.save(bot({id:'missed',status:'SCHEDULE_MISSED',entrySubmitted:false,createdAt:'2026-10-10T13:00:00Z'}));
  store.save(bot({id:'future',status:'SCHEDULED',entrySubmitted:false,createdAt:'2026-10-11T13:00:00Z'}));
  const view=presetStateViews(store)[0];assert.equal(view.lastExecutionAt,'2026-10-09T15:00:00Z');assert.equal(view.latestRun?.id,'future');
 }finally{store.close();}
});

test('a robot omitted without any previous start has no last execution date',()=>{
 const store=new Store(':memory:');try{store.savePreset(preset);store.save(bot({status:'SCHEDULE_MISSED',entrySubmitted:false}));assert.equal(presetStateViews(store)[0].lastExecutionAt,undefined);}finally{store.close();}
});

test('recent P/L keeps three completed results ordered by closure, ignoring restarts and other accounts',()=>{
 const store=new Store(':memory:');try{
  store.savePreset(preset);
  for(let i=0;i<4;i++)store.save(bot({id:`closed-${i}`,status:'COMPLETED',realizedPercent:String(i-2),realizedPnl:String(i-2),finishedAt:`2026-10-09T13:0${i}:00Z`}));
  store.save(bot({id:'restart',status:'ATTEMPT_RESTARTED',createdAt:'2026-10-09T14:00:00Z'}));
  store.save(bot({id:'other-account',environment:'real',status:'COMPLETED',realizedPercent:'99',finishedAt:'2026-10-09T15:00:00Z'}));
  store.save(bot({id:'pending',realizedPercent:'88',createdAt:'2026-10-09T16:00:00Z'}));
  const results=presetStateViews(store)[0].recentResults!;assert.deepEqual(results.map(result=>result.id),['closed-3','closed-2','closed-1']);assert.deepEqual(results.map(result=>result.realizedPercent),['1','0','-1']);
 }finally{store.close();}
});

for(const status of ['SCHEDULED','ENTRY_PENDING','ERROR','MONITORING_ONLY'] as const)test(`execution state agrees with Play guard for ${status}`,()=>{
 const store=new Store(':memory:');try{store.savePreset(preset);store.save(bot({status}));const view=presetStateViews(store)[0];assert.equal(view.executing,true);assert.equal(view.canPlay,false);assert.equal(view.activeRun?.status,status);}finally{store.close();}
});
test('cooldown, queued activation and idle rows expose unambiguous execution state',()=>{
 const store=new Store(':memory:');try{store.savePreset({...preset,config:{...preset.config,loop:true},loopEnabled:true});store.save(bot({status:'COMPLETED',loopRestartAt:'2026-10-09T13:05:00Z'}));assert.equal(presetStateViews(store)[0].executing,true);
 store.savePreset({...preset,loopEnabled:false});assert.equal(presetStateViews(store)[0].executing,false);assert.equal(presetStateViews(store)[0].canPlay,true);
 const queued=presetStateViews(store,[{id:'j',presetId:'p',symbol:'ALGOUSDT',environment:'demo',status:'queued',createdAt:preset.createdAt}])[0];assert.equal(queued.executing,true);assert.equal(queued.canPlay,false);
 }finally{store.close();}
});
test('a confirmed stopped robot is No while its retained SELL remains distinguishable',()=>{
 const store=new Store(':memory:');try{store.savePreset(preset);store.save(bot({status:'MONITORING_ONLY',tradingDisabled:true,userStopRequested:true}));const view=presetStateViews(store)[0];assert.equal(view.executing,false);assert.equal(view.canPlay,false);assert.ok(view.activeRun);}
 finally{store.close();}
});
test('an ERROR with known purchase cannot be misclassified idle by an old submitted flag',()=>{
 assert.equal(isActiveRun(bot({status:'ERROR',entrySubmitted:false,buyCost:'50'})),true);assert.equal(isActiveRun(bot({status:'ERROR',entrySubmitted:false})),false);
});

test('a canceled native SELL is shown inactive with review required and never exposes Play',()=>{
 const store=new Store(':memory:');try{store.savePreset(preset);store.save(bot({status:'MONITORING_ONLY',tradingDisabled:true,buyCost:'50',exitOrder:{symbol:'ALGOUSDT',clientOrderId:'sell',orderId:1,side:'SELL',type:'STOP_LOSS',status:'CANCELED',origQty:'200',executedQty:'0',cummulativeQuoteQty:'0'}}));const view=presetStateViews(store)[0];assert.equal(view.executing,false);assert.equal(view.canPlay,false);}
 finally{store.close();}
});
test('configuration save preserves loop changes made during slow validation',()=>{
 const store=new Store(':memory:');try{
  store.savePreset({...preset,loopEnabled:false});const stale=store.preset('p');stale.config.capital=80;
  store.savePreset({...preset,loopEnabled:true,loopRetryAt:'2026-10-09T13:05:00Z',loopRetryCount:2});savePresetConfiguration(store,stale);
  assert.equal(store.preset('p').loopEnabled,true);assert.equal(store.preset('p').loopRetryCount,2);assert.equal(store.preset('p').config.capital,80);
  const beforeStop=store.preset('p');store.savePreset({...store.preset('p'),loopEnabled:false});savePresetConfiguration(store,beforeStop);assert.equal(store.preset('p').loopEnabled,false);
 }finally{store.close();}
});
