import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { coinAggregateWeight, coinStatsCacheStats, readCoinStats, resetCoinStatsCacheStats } from '../server/coin-stats';
import { Store } from '../server/store';
import { configSchema } from '../server/rules';
import type { ExecutionReport } from '../server/execution-report';
import type { Bot } from '../shared/types';
import { localApi } from './helpers/local-api';
import { coinDaySpanDays } from '../shared/coin-stats';

const config=configSchema.parse({
  symbol:'BTCUSDT',capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
});
const start='2026-12-01T03:00:00.000Z';
const query={symbol:'BTCUSDT',environment:'testnet',origin:'both',from:'2026-12-01',to:'2026-12-02',page:1} as const;
function run(changes:Partial<Bot>={}):Bot{
  return {id:randomUUID(),environment:'demo',config,status:'COMPLETED',capitalReserved:'50',tradingDisabled:true,
    entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:true,createdAt:start,updatedAt:start,
    finishedAt:start,buyCost:'50',realizedPnl:'1',...changes};
}
function report(id:number,side:'BUY'|'SELL',quoteQty:string,time:number,qty='1'):ExecutionReport{
  return {
    order:{orderId:id,symbol:'BTCUSDT',side,clientOrderId:String(id),type:'MARKET',status:'FILLED',origQty:qty,executedQty:qty,cummulativeQuoteQty:quoteQty},
    fill:{id,orderId:id,qty,quoteQty,price:quoteQty,time,commission:'0',commissionAsset:'USDT'},
  };
}

test('coin results reconcile manual FIFO, observed sales, tiers and partial robot cost without duplicates',()=>{
  const store=new Store(':memory:');
  const tracked=(changes:Partial<Bot>)=>run({environment:'testnet',...changes});
  try{
    const ledger=store.manualPnl,at=Date.parse(start);
    const capture={scope:'profile',capturing:true};
    ledger.start(capture.scope,at-5000);
    ledger.record('profile','first',report(1,'BUY','20',at-4000,'2'));
    ledger.record('profile','first',report(2,'SELL','15',at-3000));
    ledger.record('profile','second',report(3,'SELL','13',at));
    ledger.record('profile','second',report(4,'SELL','10',at+1000));
    ledger.record('other','first',report(5,'SELL','90',at));
    const managed=report(6,'SELL','26',at,'0.5');
    ledger.record('profile','second',managed);
    store.save(tracked({sellableQty:'1',exitOrder:managed.order}));
    store.save(tracked({manualPosition:true,realizedPnl:'2',feesComplete:false}));
    store.save(tracked({manualPosition:true,manualSaleWatch:true,realizedPnl:'-4',finishedAt:'2026-12-03T02:59:59.999Z'}));
    store.save(tracked({status:'CANCELLED'}));
    store.save(tracked({status:'ATTEMPT_RESTARTED'}));
    store.save(tracked({status:'MONITORING_ONLY'}));
    store.save(tracked({environment:'real'}));
    store.save(tracked({config:{...config,symbol:'WBTCUSDT'}}));
    store.save(tracked({finishedAt:'2026-12-03T03:00:00.000Z'}));
    const move={kind:'price',price:'51',direction:'up',level:'2',at} as const;
    store.protectionActivity.record(tracked({}),[move,{...move,at:at-1}]);
    store.protectionActivity.record(run(),[move]);
    store.protectionActivity.record(tracked({config:{...config,symbol:'SOLUSDT'}}),[move]);
    const all=readCoinStats(store,query,capture);
    assert.equal(all.activity.length,1);
    assert.equal(all.activity[0].at,at);
    assert.equal(all.count,6);
    assert.deepEqual(all.days,[{day:'2026-12-01',net:6,accumulated:6,count:3,hasClosings:true},{day:'2026-12-02',net:-4,accumulated:2,count:1,hasClosings:true}]);
    assert.equal(all.summary.cost,135);
    assert.equal(all.summary.maxDrop,4);
    assert.equal(all.summary.pending,1);
    assert.equal(all.summary.cancelled,1);
    assert.equal(all.summary.incompleteFees,1);
    assert.equal(all.summary.interrupted,1);
    assert.equal(all.sources.manual.net,3);
    const manual=readCoinStats(store,{...query,origin:'manual'},capture);
    assert.equal(manual.summary.net,1);
    assert.equal(manual.summary.completed,3);
    const robot=readCoinStats(store,{...query,origin:'robot'},capture);
    assert.equal(robot.summary.percent,4);
    assert.equal(robot.summary.cost,25);
    assert.equal(robot.summary.pending,0);
    assert.equal(robot.since,undefined);
    assert.equal(readCoinStats(store,query).summary.net,-1);
  }finally{store.close();}
});

test('coin daily series marks a day without closings without moving totals or confusing a valid zero',()=>{
  const store=new Store(':memory:');
  try{
    const at=(offsetDays:number,pnl:string)=>new Date(Date.parse(start)+offsetDays*86_400_000).toISOString();
    store.save(run({environment:'testnet',finishedAt:at(0,'1'),realizedPnl:'1'}));
    store.save(run({environment:'testnet',finishedAt:at(1,'0'),realizedPnl:'0'})); // valid zero on Dec 2
    // Dec 3 has no closing at all.
    store.save(run({environment:'testnet',finishedAt:at(3,'1'),realizedPnl:'-2'}));
    const result=readCoinStats(store,{...query,to:'2026-12-04'});
    assert.deepEqual(result.days,[
      {day:'2026-12-01',net:1,accumulated:1,count:1,hasClosings:true},
      {day:'2026-12-02',net:0,accumulated:1,count:1,hasClosings:true},
      {day:'2026-12-03',net:0,accumulated:1,count:0,hasClosings:false},
      {day:'2026-12-04',net:-2,accumulated:-1,count:1,hasClosings:true},
    ]);
    assert.equal(result.summary.net,-1);
    assert.equal(result.summary.completed,3);
    assert.equal(result.summary.flat,1,'the valid zero closing still counts as a flat result');
    assert.equal(result.summary.maxDrop,2);
    assert.equal(result.missingDayRanges,undefined,'enumerated series already carry the empty day');
  }finally{store.close();}
});

test('coin daily series enumerates leading and trailing days without closings, and all-empty ranges',()=>{
  const store=new Store(':memory:');
  try{
    store.save(run({environment:'testnet',finishedAt:'2026-12-02T15:00:00.000Z',realizedPnl:'3'}));
    const result=readCoinStats(store,{...query,to:'2026-12-04'});
    assert.deepEqual(result.days,[
      {day:'2026-12-01',net:0,accumulated:0,count:0,hasClosings:false},
      {day:'2026-12-02',net:3,accumulated:3,count:1,hasClosings:true},
      {day:'2026-12-03',net:0,accumulated:3,count:0,hasClosings:false},
      {day:'2026-12-04',net:0,accumulated:3,count:0,hasClosings:false},
    ]);
    const empty=readCoinStats(store,{symbol:'ETHUSDT',environment:'testnet',origin:'both',from:'2026-12-01',to:'2026-12-03',page:1});
    assert.deepEqual(empty.days.map(day=>day.hasClosings),[false,false,false]);
    assert.ok(empty.days.every(day=>day.net===0&&day.accumulated===0&&day.count===0));
    assert.equal(empty.summary.completed,0);
    assert.equal(empty.summary.net,0);
  }finally{store.close();}
});

test('coin daily series over a very long range stays compact and reports missing ranges',()=>{
  const store=new Store(':memory:');
  try{
    store.save(run({environment:'testnet',finishedAt:'2026-12-01T15:00:00.000Z',realizedPnl:'1'}));
    store.save(run({environment:'testnet',finishedAt:'2037-12-10T15:00:00.000Z',realizedPnl:'3'}));
    const range={...query,from:'2026-12-01',to:'2037-12-12'};
    const result=readCoinStats(store,range);
    const span=coinDaySpanDays(range.from,range.to);
    assert.ok(span>3662);
    assert.deepEqual(result.days,[
      {day:'2026-12-01',net:1,accumulated:1,count:1,hasClosings:true},
      {day:'2037-12-10',net:3,accumulated:4,count:1,hasClosings:true},
    ]);
    assert.deepEqual(result.missingDayRanges,[
      {from:'2026-12-02',to:'2037-12-09',days:span-4},
      {from:'2037-12-11',to:'2037-12-12',days:2},
    ]);
    assert.equal(result.summary.net,4);
    assert.equal(result.summary.completed,2);
  }finally{store.close();}
});

test('coin aggregate cache reuses one aggregate across pages and invalidates on manual and bot mutations',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl,at=Date.parse(start),capture={scope:'profile',capturing:true};
    ledger.start(capture.scope,at-5000);
    ledger.record('profile','seg',report(1,'BUY','20',at-4000,'2'));
    ledger.record('profile','seg',report(2,'SELL','15',at));
    resetCoinStatsCacheStats();
    const first=readCoinStats(store,query,capture);
    assert.equal(first.summary.net,5);
    assert.equal(first.count,1,'pre-range buy establishes the lot but is not a movement of the range');
    const afterFirst=coinStatsCacheStats(store);
    assert.equal(afterFirst.misses,1);
    const page2=readCoinStats(store,{...query,page:2},capture);
    assert.equal(page2.summary.net,5);
    const afterPage2=coinStatsCacheStats(store);
    assert.equal(afterPage2.hits,afterFirst.hits+1,'consecutive page must reuse the aggregate without another FIFO pass');
    assert.equal(afterPage2.misses,afterFirst.misses);

    // A late buy from before the range changes the FIFO cost of the in-range sale.
    ledger.record('profile','seg',report(3,'BUY','100',at-4500,'1'));
    assert.equal(readCoinStats(store,query,capture).summary.net,-85);
    // A new manual fill invalidates too.
    ledger.record('profile','seg',report(4,'SELL','30',at+1000,'1'));
    const afterSell=readCoinStats(store,query,capture);
    assert.equal(afterSell.summary.net,-65);
    assert.equal(afterSell.count,2);
    // Marking the order as managed removes it; releasing the sale brings it back.
    ledger.markManaged('testnet',report(4,'SELL','30',at+1000).order,capture.scope);
    const managed=readCoinStats(store,query,capture);
    assert.equal(managed.summary.net,-85);
    assert.equal(managed.count,1);
    ledger.releaseSale('testnet',report(4,'SELL','30',at+1000).order,at+500,capture.scope);
    assert.equal(readCoinStats(store,query,capture).summary.net,-65);

    // Protection activity is read fresh even when the aggregate comes from cache.
    const hitsBeforeActivity=coinStatsCacheStats(store).hits;
    store.protectionActivity.record(run({environment:'testnet'}),[{kind:'price',price:'51',direction:'up',level:'2',at} as const]);
    const withActivity=readCoinStats(store,query,capture);
    assert.equal(withActivity.activity.length,1);
    assert.ok(coinStatsCacheStats(store).hits>hitsBeforeActivity,'activity read must not rebuild the aggregate');

    // Deleting a bot invalidates through historyRevision.
    const doomed=run({environment:'testnet',realizedPnl:'7'});
    store.save(doomed);
    assert.equal(readCoinStats(store,query,capture).summary.net,-58);
    store.deleteHistory(doomed.id);
    assert.equal(readCoinStats(store,query,capture).summary.net,-65);
  }finally{store.close();}
});

test('coin endpoints use local history only, validate dates, paginate movements and retain full totals',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const get=(path:string)=>api.call(path,'GET',undefined,{cookie:session.cookie!,'x-csrf-token':session.body.csrf});
    for(let i=0;i<27;i++)api.store.save(run());
    api.store.save(run({environment:'real',config:{...config,symbol:'ETHUSDT'}}));
    api.store.historyCandidates=()=>{throw new Error('Full history scan');};
    assert.deepEqual((await get('/coin-symbols?environment=demo')).body,['BTCUSDT']);
    const path='/coin-stats?symbol=btc&environment=demo&from=2026-12-01&to=';
    const result=await get(path+'2026-12-01&page=2');
    assert.equal(result.status,200);
    assert.equal(result.body.summary.net,27);
    assert.equal(result.body.movements.length,2);
    assert.equal(result.body.movements[0].entryClientId,undefined);
    assert.equal((await get(path+'2026-11-30')).status,400);
    assert.equal((await get(path+'2026-12-32')).status,400);
    assert.equal((await get(path+'2026-12-01&origin=invalid')).status,400);
    assert.equal((await get(path+'2026-12-01&page=0')).status,400);
    // M07: malformed or unsafe history cursors are rejected, never silently ignored.
    assert.equal((await get('/stop-protection/history?environment=demo&symbol=BTCUSDT&cursor=abc')).status,400);
    assert.equal((await get('/stop-protection/history?environment=demo&symbol=BTCUSDT&cursor=1:2:3')).status,400);
    assert.equal((await get('/stop-protection/history?environment=demo&symbol=BTCUSDT&cursor=99999999999999999999:1')).status,400);
    assert.equal((await get('/stop-protection/history?environment=demo&symbol=BTCUSDT&cursor=1:1')).status,200);
    assert.equal((await get('/stop-protection/history?environment=demo&symbol=BTCUSDT&markers=2')).status,400);
    assert.deepEqual(api.outbound,[]);
    assert.equal(api.realOrders(),0);
  }finally{await api.close();}
});

test('M36b coin cache weight counts movements plus the daily series and evicts LRU aggregates by total weight',()=>{
  assert.equal(coinAggregateWeight({rows:[1,2,3],days:[1,2]}),5,'movements + series points');
  const store=new Store(':memory:');
  try{
    for(const symbol of ['BTCUSDT','ETHUSDT','SOLUSDT'])for(let i=0;i<3;i++)store.save(run({environment:'testnet',config:{...config,symbol}}));
    resetCoinStatsCacheStats();
    // Each aggregate: 3 movements + the enumerated two-day series (one active
    // day, one without closings) -> weight 5. A total budget of 14 retains two
    // aggregates; touching BTC makes ETH the least recently used.
    const limits={maxEntries:10,maxWeight:14,maxEntryWeight:100};
    const coin=(symbol:string)=>readCoinStats(store,{...query,symbol},undefined,undefined,limits);
    assert.equal(coin('BTCUSDT').count,3);
    assert.equal(coin('ETHUSDT').count,3);
    let stats=coinStatsCacheStats(store);
    assert.equal(stats.misses,2);
    assert.equal(stats.weight,10,'two enumerated aggregates of weight 5');
    assert.ok(stats.weight<=14,'total retained weight stays within the budget');
    assert.equal(coin('BTCUSDT').summary.net,3,'a retained aggregate is a hit');
    assert.equal(coin('SOLUSDT').count,3);
    stats=coinStatsCacheStats(store);
    assert.equal(stats.misses,3,'inserting SOL evicted the least-recent ETH aggregate');
    assert.ok(stats.weight<=14);
    assert.equal(coin('BTCUSDT').count,3);
    assert.equal(coinStatsCacheStats(store).hits,2,'the touched BTC aggregate survived eviction');
    assert.equal(coin('ETHUSDT').count,3);
    assert.equal(coinStatsCacheStats(store).misses,4,'evicted ETH is recomputed with the same result');
  }finally{store.close();}

  // An aggregate that alone exceeds the entry budget is served but never retained.
  const oversize=new Store(':memory:');
  try{
    for(let i=0;i<3;i++)oversize.save(run({environment:'testnet'}));
    resetCoinStatsCacheStats();
    const limits={maxEntries:10,maxWeight:100,maxEntryWeight:2};
    assert.equal(readCoinStats(oversize,query,undefined,undefined,limits).count,3);
    assert.equal(readCoinStats(oversize,query,undefined,undefined,limits).count,3);
    const stats=coinStatsCacheStats(oversize);
    assert.equal(stats.entries,0,'oversize aggregate is not retained');
    assert.equal(stats.misses,2,'every read recomputes an oversize aggregate');
  }finally{oversize.close();}
});
