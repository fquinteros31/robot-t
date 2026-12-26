import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readCoinStats } from '../server/coin-stats';
import { Store } from '../server/store';
import { configSchema } from '../server/rules';
import type { ExecutionReport } from '../server/execution-report';
import type { Bot } from '../shared/types';
import { localApi } from './helpers/local-api';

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
    assert.deepEqual(all.days,[{day:'2026-12-01',net:6,accumulated:6,count:3},{day:'2026-12-02',net:-4,accumulated:2,count:1}]);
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
    assert.deepEqual(api.outbound,[]);
    assert.equal(api.realOrders(),0);
  }finally{await api.close();}
});
