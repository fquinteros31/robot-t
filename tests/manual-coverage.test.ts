import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { chileDayRange } from '../server/history';
import { readCoinStats } from '../server/coin-stats';
import { dailyRobotPnl } from '../shared/history-stats';
import { coinSource } from '../shared/coin-stats';
import { configSchema } from '../server/rules';
import type { ExecutionReport } from '../server/execution-report';
import type { Bot } from '../shared/types';

const config=configSchema.parse({
  symbol:'BTCUSDT',capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
});
const day='2026-12-10';
const [rangeStartIso,rangeEndIso]=chileDayRange(day,day);
const start=Date.parse(rangeStartIso);
const at=(hours:number,minutes=0)=>start+(hours*60+minutes)*60_000;
function report(id:number,side:'BUY'|'SELL',qty:string,quoteQty:string,time:number,symbol='SOLUSDT'):ExecutionReport{
  return {
    order:{orderId:id,symbol,side,clientOrderId:String(id),type:'MARKET',status:'FILLED',origQty:qty,executedQty:qty,cummulativeQuoteQty:quoteQty},
    fill:{id,orderId:id,qty,quoteQty,price:'100',time,commission:'0',commissionAsset:'USDT'},
  };
}

test('a disconnect gap is recognized without sales, in a subrange and in the full day',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    ledger.connect('scope','seg-1',at(10));
    ledger.disconnect('scope','seg-1',at(10,15));
    ledger.connect('scope','seg-2',at(10,45));
    const subrange=ledger.coverage('scope',at(10,20),at(10,30),{now:at(11),capturing:true,currentSegment:'seg-2'});
    assert.equal(subrange.status,'unknown');
    assert.deepEqual(subrange.gaps,[{from:at(10,20),to:at(10,30),reason:'disconnected'}]);
    const full=ledger.coverage('scope',start,Date.parse(rangeEndIso),{now:at(11),capturing:true,currentSegment:'seg-2'});
    assert.equal(full.status,'partial');
    assert.deepEqual(full.gaps,[
      {from:start,to:at(10),reason:'before-first-segment'},
      {from:at(10,15),to:at(10,45),reason:'disconnected'},
    ]);
    const summary=ledger.summary('scope','real',day,{now:at(11),capturing:true,currentSegment:'seg-2'});
    assert.equal(summary.coverage?.status,'partial');
    assert.equal(summary.sales,0,'the gap is recognized even though no sale is missing from the ledger');
  }finally{store.close();}
});

test('an open segment left by a restart closes at its last activity evidence',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    ledger.connect('scope','seg-old',at(9));
    ledger.record('scope','seg-old',report(1,'BUY','1','100',at(9,5)));
    // No disconnect: the process died here. The next connect closes it abnormally.
    ledger.connect('scope','seg-new',at(10));
    const row=store.db.prepare("SELECT ended_at,end_reason FROM manual_pnl_segments WHERE scope='scope' AND segment='seg-old'").get() as {ended_at:number;end_reason:string};
    assert.equal(row.ended_at,at(9,5));
    assert.equal(row.end_reason,'abnormal-close');
    const coverage=ledger.coverage('scope',at(9,20),at(9,30),{now:at(10,30),capturing:true,currentSegment:'seg-new'});
    assert.equal(coverage.status,'unknown');
    assert.deepEqual(coverage.gaps,[{from:at(9,20),to:at(9,30),reason:'abnormal-close'}]);
  }finally{store.close();}
});

test('repeated connect and disconnect notices are idempotent',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    ledger.connect('scope','seg',at(9));
    ledger.connect('scope','seg',at(9,10));
    ledger.disconnect('scope','seg',at(9,20),'disconnected');
    ledger.disconnect('scope','seg',at(9,30),'engine-stop');
    const row=store.db.prepare("SELECT started_at,ended_at,end_reason FROM manual_pnl_segments WHERE scope='scope' AND segment='seg'").get() as {started_at:number;ended_at:number;end_reason:string};
    assert.equal(row.started_at,at(9));
    assert.equal(row.ended_at,at(9,20));
    assert.equal(row.end_reason,'disconnected');
  }finally{store.close();}
});

test('segment write failures degrade coverage without losing recorded fills',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    ledger.connect('scope','seg',start);
    store.db.exec(`CREATE TRIGGER fail_segment_update BEFORE UPDATE ON manual_pnl_segments
      BEGIN SELECT RAISE(ABORT,'simulated segment write failure'); END;`);
    ledger.record('scope','seg',report(1,'BUY','1','100',at(1)));
    ledger.record('scope','seg',report(2,'SELL','1','110',at(2)));
    const summary=ledger.summary('scope','real',day,{now:at(3),capturing:true,currentSegment:'seg'});
    assert.equal(summary.net,'10','fills are still recorded when segment evidence cannot be written');
    assert.equal(summary.sales,1);
    assert.equal(ledger.degraded('scope'),true);
    assert.equal(summary.coverage?.degraded,true);
    assert.equal(summary.coverage?.status,'partial','degraded evidence can never claim complete coverage');
    store.db.exec('DROP TRIGGER fail_segment_update');
    store.db.exec(`CREATE TRIGGER fail_segment_insert BEFORE INSERT ON manual_pnl_segments
      BEGIN SELECT RAISE(ABORT,'simulated segment insert failure'); END;`);
    assert.throws(()=>ledger.connect('scope-b','seg-b',at(3)),/simulated segment insert failure/);
    assert.equal(ledger.degraded('scope-b'),true);
  }finally{store.close();}
});

test('Chilean DST days keep their real length for coverage',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    const [fallStart,fallEnd]=chileDayRange('2026-04-04','2026-04-04');
    assert.equal(Date.parse(fallEnd)-Date.parse(fallStart),25*3_600_000,'the repeated hour makes a 25-hour day');
    ledger.connect('dst-fall','seg',Date.parse(fallStart));
    ledger.disconnect('dst-fall','seg',Date.parse(fallEnd));
    const fallCoverage=ledger.coverage('dst-fall',Date.parse(fallStart),Date.parse(fallEnd),{now:Date.parse(fallEnd),capturing:false});
    assert.equal(fallCoverage.status,'complete');
    assert.equal(fallCoverage.since,Date.parse(fallStart));
    assert.deepEqual(fallCoverage.gaps,[]);

    const [springStart,springEnd]=chileDayRange('2026-09-06','2026-09-06');
    assert.equal(Date.parse(springEnd)-Date.parse(springStart),23*3_600_000,'the nonexistent midnight makes a 23-hour day');
    ledger.connect('dst-spring','seg',Date.parse(springStart)-3_600_000);
    ledger.disconnect('dst-spring','seg',Date.parse(springEnd));
    assert.equal(ledger.coverage('dst-spring',Date.parse(springStart),Date.parse(springEnd),{now:Date.parse(springEnd),capturing:false}).status,'complete');
  }finally{store.close();}
});

test('coin stats carry the same coverage, robot origin has none, and a complete prior month stays complete',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    const [novStart,novEnd]=chileDayRange('2026-11-01','2026-11-30');
    ledger.connect('scope','nov-seg',Date.parse(novStart)-3_600_000);
    ledger.disconnect('scope','nov-seg',Date.parse(novEnd)+3_600_000);
    ledger.connect('scope','seg-1',at(10));
    ledger.disconnect('scope','seg-1',at(10,15));
    ledger.connect('scope','seg-2',at(10,45));
    const capture={scope:'scope',capturing:true,segment:'seg-2'};
    const december=readCoinStats(store,{environment:'real',symbol:'SOLUSDT',from:day,to:day,origin:'both',page:1},capture,'scope');
    assert.equal(december.coverage?.status,'partial');
    assert.ok(december.coverage?.gaps.some(gap=>gap.reason==='disconnected'&&gap.from===at(10,15)&&gap.to===at(10,45)));
    const robot=readCoinStats(store,{environment:'real',symbol:'SOLUSDT',from:day,to:day,origin:'robot',page:1},capture,'scope');
    assert.equal(robot.coverage,undefined);
    const november=readCoinStats(store,{environment:'real',symbol:'SOLUSDT',from:'2026-11-01',to:'2026-11-30',origin:'both',page:1},capture,'scope');
    assert.equal(november.coverage?.status,'complete','a later disconnect does not invalidate a fully covered prior month');
    assert.deepEqual(november.coverage?.gaps,[]);
  }finally{store.close();}
});

test('duplicate manual sales count once, prior FIFO lots apply, and header origins reconcile with coin sources',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    ledger.connect('scope','seg',at(0));
    ledger.record('scope','seg',report(1,'BUY','2','200',at(-1)));
    const sell=report(2,'SELL','1','110',at(1));
    ledger.record('scope','seg',sell);
    ledger.record('scope','seg-retry',sell);
    ledger.record('scope','seg',report(3,'BUY','1','90',at(2)));
    const movements=[...ledger.coinMovements('scope','real','SOLUSDT',day,Date.parse(rangeEndIso))];
    const sales=movements.filter(movement=>movement.fill.side==='SELL');
    assert.equal(sales.length,1,'the same sale replayed in another segment is recorded once');
    assert.equal(sales[0].result?.net.toFixed(),'10','the prior FIFO lot provides the cost');
    ledger.markManaged('real',sell.order,'scope');
    const afterManaged=[...ledger.coinMovements('scope','real','SOLUSDT',day,Date.parse(rangeEndIso))];
    assert.equal(afterManaged.filter(movement=>movement.fill.side==='SELL').length,0,'managed sales stay out of the direct FIFO');

    const bot=(changes:Partial<Bot>):Bot=>({
      id:randomUUID(),environment:'demo',config,status:'COMPLETED',capitalReserved:'50',tradingDisabled:true,
      entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:true,createdAt:fixedIso(),updatedAt:fixedIso(),finishedAt:fixedIso(),...changes,
    });
    function fixedIso(){return new Date(at(1)).toISOString();}
    const rows=[
      bot({realizedPnl:'1'}),
      bot({realizedPnl:'3',config:{...config,stopProtection:undefined}}),
      bot({manualPosition:true,realizedPnl:'2'}),
      bot({manualPosition:true,manualSaleWatch:true,realizedPnl:'-4'}),
    ];
    const header=dailyRobotPnl(rows);
    assert.deepEqual(rows.map(coinSource),['robot','robot','tiers','observed']);
    assert.equal(header.robot.net,4);
    assert.equal(header.tramos.net,2);
    assert.equal(header.observed.net,-4);
    assert.equal(header.observed.net+header.tramos.net,rows.filter(row=>coinSource(row)!=='robot').reduce((sum,row)=>sum+Number(row.realizedPnl),0),'header Manual plus Tramos equals the coin Manual group');
  }finally{store.close();}
});
