import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { historyPage,historyPerformance,realizedSummary } from '../shared/history-stats';

test('closed P/L orders results by time, combines ties and measures peak to trough',()=>{
  const close=(second:number,pnl:string,symbol='BTCUSDT')=>{
    const b=bot({status:'COMPLETED',realizedPnl:pnl,finishedAt:new Date(1700000000000+second*1000).toISOString()});
    b.config.symbol=symbol;
    return b;
  };
  const rows=[close(5,'9'),close(4,'-5'),close(2,'8.1'),close(3,'-10'),close(3,'7.9','ETHUSDT'),
    close(1,'-2'),bot({realizedPnl:'40'}),close(4,'')];
  const s=historyPerformance(rows);
  assert.deepEqual(s.points.map(p=>p.net),[0,-2,6.1,4,-1,8]);
  assert.deepEqual([s.maxDrop,s.from,s.to],[7.1,2,4]);
  assert.equal(s.points.at(-1)?.net,realizedSummary(rows).net);
  assert.deepEqual(s.ranking,[{symbol:'ETHUSDT',net:7.9,count:1,wins:1},{symbol:'BTCUSDT',net:0.1,count:5,wins:2}]);
  assert.equal(historyPerformance([close(1,'-2')]).maxDrop,2);
  assert.equal(historyPerformance([close(1,'0'),close(2,'1')]).maxDrop,0);
});

test('history statistics use only completed numeric outcomes and preserve partial cost',()=>{
  const finished=(pnl:string)=>bot({status:'COMPLETED',realizedPnl:pnl,buyCost:'20'});
  const partial=finished('6');
  partial.sellableQty='2';
  partial.exitOrder={symbol:'BTCUSDT',orderId:1,clientOrderId:'sale',side:'SELL',type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'16'};
  const s=realizedSummary([partial,{...finished('-2'),feesComplete:false},finished('0'),finished(''),bot({realizedPnl:'100'})]);
  assert.deepEqual([s.completed,s.wins,s.losing,s.flat,s.missing,s.unverifiedFees],[3,1,1,1,1,1]);
  assert.deepEqual([s.net,s.cost,s.percent,s.averageWin,s.averageLoss,s.profitFactor],[4,50,8,6,-2,3]);
  assert.equal(s.averageNet,4/3);
  assert.equal(s.winRate,100/3);
  assert.equal(realizedSummary([partial]).profitFactor,undefined);
  assert.equal(realizedSummary([]).averageNet,undefined);
});

test('history pages split days without reducing their totals and clamp after deletions',()=>{
  const days=new Map([['2026-12-12',[bot(),bot(),bot()]],['2026-12-11',[bot(),bot()]]]);
  const second=historyPage(days,2,2);
  assert.deepEqual(second.groups.map(g=>[g.bots.length,g.all.length]),[[1,3],[1,2]]);
  assert.deepEqual([second.pages,second.count,second.start,second.end],[3,5,2,4]);
  days.delete('2026-12-11');
  assert.equal(historyPage(days,3,2).page,2);
  assert.equal(historyPage(new Map(),1,25).groups.length,0);
});
import { deleteCancelledHistory, deleteFinishedHistory } from '../server/history';
import { cancelledHistory, isHistoryRun, isRepeatAttemptRestart } from '../shared/history';
import { isActiveRun } from '../shared/execution-state';
import { botAlerts } from '../shared/bot-alerts';
import type { Bot, RobotPreset } from '../shared/types';

function bot(overrides:Partial<Bot>={}):Bot{
  const now='2026-10-09T13:00:00Z';
  return {id:randomUUID(),environment:'real',config:{symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopEntryTimeoutSeconds:60},status:'CANCELLED',capitalReserved:'50.5',entryClientId:randomUUID(),exitClientId:randomUUID(),entrySubmitted:true,exitSubmitted:false,tradingDisabled:true,createdAt:now,updatedAt:now,finishedAt:now,...overrides};
}

test('restarts by time and drop, including legacy records, are neither history operations nor cancelled alerts',()=>{
  for(const entryCancelReason of ['loop-timeout','drop'] as const){
    for(const status of ['CANCELLED','ATTEMPT_RESTARTED'] as const){
      const attempt=bot({entryCancelReason,status,error:status==='CANCELLED'?'Entrada cancelada al completar 60 segundos sin compra.':undefined});
      assert.equal(isRepeatAttemptRestart(attempt),true);assert.equal(isHistoryRun(attempt),false);assert.equal(isActiveRun(attempt),false);
      assert.deepEqual(cancelledHistory([attempt],{environment:'all'}),[]);assert.deepEqual(botAlerts({...attempt,status:'ENTRY_PENDING',error:undefined},attempt),[]);
    }
  }
});

test('manual stop and general expiry remain cancellations; a partial purchase is never a restart',()=>{
  for(const overrides of [{userStopRequested:true,entryCancelReason:'loop-timeout' as const},{generalCancelRequested:true,entryCancelReason:'loop-timeout' as const},{entryCancelReason:'deadline' as const}]){
    const stopped=bot(overrides);assert.equal(isRepeatAttemptRestart(stopped),false);assert.equal(isHistoryRun(stopped),true);assert.deepEqual(cancelledHistory([stopped],{environment:'all'}),[stopped]);
  }
  assert.equal(isRepeatAttemptRestart(bot({entryCancelReason:'loop-timeout',buyQty:'1',buyCost:'1'})),false);
});

test('delete all cancelled respects environment and Chile day while retaining completed, active and restart records',()=>{
  const store=new Store(':memory:');const selected=bot(),otherDay=bot({finishedAt:'2026-10-10T02:59:59Z'}),nextDay=bot({finishedAt:'2026-10-10T03:00:00Z'}),demo=bot({environment:'demo'}),completed=bot({status:'COMPLETED',buyCost:'50',realizedPnl:'1'}),active=bot({status:'ENTRY_PENDING',tradingDisabled:false}),restart=bot({entryCancelReason:'loop-timeout'});
  try{
    for(const record of [selected,otherDay,nextDay,demo,completed,active,restart])store.save(record,'AUDIT_EVENT');
    store.order('real',{symbol:'BTCUSDT',orderId:1,clientOrderId:selected.entryClientId,status:'CANCELED',side:'BUY',type:'STOP_LOSS',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'});
    assert.deepEqual(deleteCancelledHistory(store,{environment:'real',day:'2026-10-09'}),{deleted:2,retained:0});
    assert.deepEqual(new Set(store.bots().map(b=>b.id)),new Set([nextDay,demo,completed,active,restart].map(b=>b.id)));
    assert.equal(store.events().filter(e=>e.bot_id===selected.id||e.bot_id===otherDay.id).length,0);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get()!.n,1);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM trades').get()!.n,1);
    assert.deepEqual(deleteCancelledHistory(store,{environment:'all'}),{deleted:2,retained:0});
    assert.deepEqual(deleteCancelledHistory(store,{environment:'all'}),{deleted:0,retained:0});
  }finally{store.close();}
});

test('deleting history cannot remove the latest state needed by an enabled repetition or an unresolved entry',()=>{
  const store=new Store(':memory:'),presetId=randomUUID(),latest=bot({presetId,userStopRequested:true}),older=bot({presetId,createdAt:'2026-10-08T13:00:00Z'});
  const preset:RobotPreset={id:presetId,sortOrder:1,environment:'real',config:latest.config,loopEnabled:true,createdAt:latest.createdAt,updatedAt:latest.updatedAt};
  try{
    store.savePreset(preset);store.save(latest);store.save(older);
    assert.deepEqual(deleteCancelledHistory(store,{environment:'all'}),{deleted:1,retained:1});
    assert.equal(store.bot(latest.id).id,latest.id);assert.equal(store.preset(presetId).loopEnabled,true);assert.throws(()=>deleteFinishedHistory(store,latest.id),/repetición activa/);
    const active=bot({status:'ERROR',tradingDisabled:false});store.save(active);assert.throws(()=>deleteFinishedHistory(store,active.id),/finalizadas/);
    store.savePreset({...preset,loopEnabled:false});assert.deepEqual(deleteCancelledHistory(store,{environment:'all'}),{deleted:1,retained:0});assert.equal(store.bot(active.id).id,active.id);
  }finally{store.close();}
});
