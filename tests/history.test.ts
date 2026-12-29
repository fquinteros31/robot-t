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
import { createHistoryReader, deleteCancelledHistory, deleteFinishedHistory, historyEntryWeight, readDailyRobotPnl } from '../server/history';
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
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders_profile').get()!.n,1);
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

test('history cursor keeps tie order and whole-filter totals without resending the overview',()=>{
  const store=new Store(':memory:');
  try{
    const rows=[bot({status:'COMPLETED',realizedPnl:'4'}),bot({status:'COMPLETED',realizedPnl:'-1'}),bot({status:'COMPLETED',realizedPnl:'2',finishedAt:'2026-10-10T02:59:59Z'})];
    const unrelated=bot({status:'COMPLETED',realizedPnl:'50',environment:'testnet'});
    for(const run of [...rows,unrelated,bot({entryCancelReason:'loop-timeout'}),bot({status:'ERROR'})])store.save(run);
    const read=createHistoryReader(store),filter={environment:'real',result:'completed',symbol:'BTC',day:'2026-10-09'} as const;
    const first=read(filter,2);
    assert.equal(first.cursorReset,undefined,'an absent cursor is a normal first page');
    assert.equal(first.count,3);
    assert.deepEqual(first.groups[0].bots.map(run=>run.id),[rows[2].id,rows[0].id]);
    assert.deepEqual(first.overview?.total,realizedSummary(rows));
    assert.deepEqual(first.overview?.performance,historyPerformance(rows));
    assert.equal(first.overview?.accounts.real,3);
    assert.equal(first.groups[0].count,3);
    const second=read(filter,2,first.next,first.revision);
    assert.equal(second.cursorReset,undefined,'an existing cursor keeps its page');
    assert.deepEqual(second.groups[0].bots.map(run=>run.id),[rows[1].id]);
    assert.equal(second.previous,first.groups[0].bots[0].id);
    assert.equal(second.overview,undefined);
    const missingCursor=read(filter,2,'missing-record-id',first.revision);
    assert.equal(missingCursor.cursorReset,true,'a requested cursor that no longer exists is explicit');
    assert.equal(missingCursor.start,0);
    assert.deepEqual(missingCursor.groups[0].bots.map(run=>run.id),[rows[2].id,rows[0].id],'a missing cursor falls back to the first page');
    store.deleteHistory(rows[1].id);
    const afterDelete=read(filter,2,first.next,first.revision);
    assert.equal(afterDelete.cursorReset,true);
    assert.equal(afterDelete.count,2);
    assert.equal(afterDelete.start,0);
    assert.equal(afterDelete.overview?.total.net,6);
    const restarted=read(filter,2,undefined,afterDelete.overview?undefined:afterDelete.revision);
    assert.equal(restarted.cursorReset,undefined,'after clearing the cursor, the first page is normal again');
  }finally{store.close();}
});

test('daily realization uses the Chilean day across the missing midnight on DST start',()=>{
  const store=new Store(':memory:');
  try{
    for(const [finishedAt,realizedPnl] of [['2026-09-06T03:59:59Z','100'],['2026-09-06T04:00:00Z','3'],['2026-09-07T02:59:59Z','2'],['2026-09-07T03:00:00Z','100']]){
      store.save(bot({status:'COMPLETED',finishedAt,realizedPnl}));
    }
    assert.equal(readDailyRobotPnl(store,'real','2026-09-06').robot.net,5);
  }finally{store.close();}
});

test('active-price updates leave history alone and a terminal change is reported by sequence',()=>{
  const store=new Store(':memory:');
  try{
    const run=bot({status:'ENTRY_PENDING',tradingDisabled:false});
    store.save(run);
    const revision=store.historyRevision();
    store.save({...run,price:'101'});
    assert.equal(store.historyRevision(),revision);
    const closed={...run,status:'COMPLETED' as const};
    store.save(closed);
    assert.deepEqual(store.activeBots(),[]);
    const changes=store.terminalChanges(revision);
    assert.equal(changes[0].id,run.id);
    assert.ok(botAlerts(run,changes[0]).includes('sell'));
    assert.deepEqual(store.terminalChanges(store.historyRevision()),[]);
    assert.equal(store.historyCount(store.historyRevision()),1);
    store.save(run);
    assert.equal(store.historyCount(store.historyRevision()),0);
    assert.deepEqual(store.terminalChanges(revision),[]);
  }finally{store.close();}
});

test('M36b history weight budget evicts least-recent filters, keeps reproducible cursors and avoids a second global recount',()=>{
  const store=new Store(':memory:');
  try{
    const seeded=new Map<string,string[]>();
    for(const symbol of ['BTCUSDT','ETHUSDT','SOLUSDT']){
      const ids:string[]=[];
      for(let i=0;i<4;i++){
        const run=bot({status:'COMPLETED',realizedPnl:String(i+1),finishedAt:new Date(1700000000000+i*60_000).toISOString()});
        run.config.symbol=symbol;
        ids.push(run.id);
        store.save(run);
      }
      seeded.set(symbol,ids);
    }
    let filteredReads=0,countsReads=0;
    const originalFiltered=store.historyFilteredRows.bind(store);
    const originalCounts=store.historyCounts.bind(store);
    (store as {historyFilteredRows:unknown}).historyFilteredRows=(...args:unknown[])=>{filteredReads++;return (originalFiltered as (...a:unknown[])=>unknown)(...args);};
    (store as {historyCounts:unknown}).historyCounts=(...args:unknown[])=>{countsReads++;return (originalCounts as (...a:unknown[])=>unknown)(...args);};
    // Four rows per filter weigh 26 slots (rows+offsets+5 series points+one group x8+one
    // day+ranking x4); a budget of 60 retains two filters, so inserting a third must
    // evict the least recently used.
    const read=createHistoryReader(store,undefined,{maxEntries:10,maxWeight:60});
    const filterB={environment:'real',result:'completed',symbol:'BTC'} as const;
    const filterE={environment:'real',result:'completed',symbol:'ETH'} as const;
    const filterS={environment:'real',result:'completed',symbol:'SOL'} as const;
    const bFirst=read(filterB,2);
    assert.equal(bFirst.count,4);
    assert.deepEqual(bFirst.groups[0].bots.map(run=>run.id),[seeded.get('BTCUSDT')![3],seeded.get('BTCUSDT')![2]]);
    const eFirst=read(filterE,2);
    assert.equal(eFirst.count,4);
    read(filterB,2); // touch B, making E the least recently used
    assert.equal(filteredReads,2,'cached filters do not re-read rows');
    read(filterS,2); // exceeds the total weight budget and evicts E
    assert.equal(filteredReads,3);
    const countsAfterFill=countsReads;
    const bSecond=read(filterB,2,bFirst.next,bFirst.revision);
    assert.equal(bSecond.cursorReset,undefined,'a retained cursor keeps its page');
    assert.equal(bSecond.overview,undefined,'the same revision does not resend the overview/counts');
    assert.equal(filteredReads,3,'the touched filter survived eviction');
    const eSecond=read(filterE,2,eFirst.next,eFirst.revision);
    assert.equal(filteredReads,4,'the least-recently-used filter was recomputed after eviction');
    assert.equal(countsReads,countsAfterFill,'recompute after eviction reuses the counts memo for the same revision/scope instead of a second global recount');
    assert.equal(eSecond.cursorReset,undefined,'eviction alone does not invalidate a reproducible cursor');
    assert.equal(eSecond.count,4);
    assert.equal(eSecond.overview,undefined,'counts are not resent for the same revision after eviction');
    assert.deepEqual(eSecond.groups[0].bots.map(run=>run.id),[seeded.get('ETHUSDT')![1],seeded.get('ETHUSDT')![0]]);
    // An entry that alone exceeds the budget is served but never retained; the counts
    // memo (keyed by revision/visibility) still spares the global recount.
    const tiny=createHistoryReader(store,undefined,{maxEntries:10,maxWeight:5});
    const beforeTinyFiltered=filteredReads,beforeTinyCounts=countsReads;
    const one=tiny(filterB,2);
    assert.equal(one.count,4);
    const two=tiny(filterB,2,one.next,one.revision);
    assert.equal(two.cursorReset,undefined);
    assert.deepEqual(two.groups[0].bots.map(run=>run.id),[seeded.get('BTCUSDT')![1],seeded.get('BTCUSDT')![0]]);
    assert.equal(filteredReads,beforeTinyFiltered+2,'an oversize entry is not retained between pages');
    assert.equal(countsReads,beforeTinyCounts+1,'the oversize recompute does not recount globally a second time');
    // A revision change invalidates both the entry and the counts memo.
    store.deleteHistory(seeded.get('BTCUSDT')![0]);
    const afterDelete=read(filterB,2);
    assert.equal(afterDelete.count,3);
    assert.equal(afterDelete.overview?.total.net,9);
  }finally{store.close();}
});

test('M36b history entry weight counts rows, offsets, groups, days and series together',()=>{
  const overview={accounts:{real:0,testnet:0,demo:0},results:{completed:0,cancelled:0,missed:0,error:0,all:0},days:['2026-10-09','2026-10-08'],mixed:false,
    total:realizedSummary([]),performance:{points:[{time:0,net:0,change:0},{time:1,net:1,change:1},{time:2,net:2,change:1}],ranking:[{symbol:'BTCUSDT',net:1,count:1,wins:1}],maxDrop:0,from:0,to:0},protectedCount:0};
  const weight=historyEntryWeight({rows:[{id:'a',day:'2026-10-09'},{id:'b',day:'2026-10-09'},{id:'c',day:'2026-10-08'}],
    offsets:new Map([['a',0],['b',1],['c',2]]),groups:new Map([['2026-10-09',{}],['2026-10-08',{}]]),overview});
  assert.equal(weight,3+3+3+2*8+2+1*4,'rows + offsets + series points + group summaries + days + ranking');
});
