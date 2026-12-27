import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store';
import type { ExecutionReport } from '../server/execution-report';

const firstDay=Date.parse('2026-12-10T02:00:00Z');
function report(id:number,side:'BUY'|'SELL',qty:string,quoteQty:string,time=firstDay,commission='0',commissionAsset='USDT',symbol='SOLUSDT'):ExecutionReport{
  return {
    order:{orderId:id,symbol,side,clientOrderId:String(id),type:'MARKET',status:'FILLED',origQty:qty,executedQty:qty,cummulativeQuoteQty:quoteQty},
    fill:{id,orderId:id,qty,quoteQty,price:'100',time,commission,commissionAsset},
  };
}

test('manual P/L uses Chilean sale day, known FIFO costs and one record per fill',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    ledger.start('account',firstDay);ledger.start('account',firstDay+1000);
    ledger.record('account','live',report(1,'BUY','2','200',firstDay,'2'));
    ledger.record('account','live',report(2,'BUY','1','120',firstDay+1000,'0.1','SOL'));
    const sell=report(3,'SELL','2.45','300',firstDay+3_600_000,'1');
    ledger.record('account','live',sell);ledger.record('account','retry',sell);
    assert.equal(ledger.summary('account','real','2026-12-09').net,'0');
    const summary=ledger.summary('account','real','2026-12-10');
    assert.deepEqual({day:summary.day,since:summary.since,net:summary.net,cost:summary.cost,sales:summary.sales,pending:summary.pending,estimated:summary.estimated,interrupted:summary.interrupted},{
      day:'2026-12-10',since:firstDay,net:'37',cost:'262',sales:1,pending:0,estimated:0,interrupted:0,
    });
    assert.equal(summary.coverage?.status,'unknown','fill-only legacy segments do not prove continuous coverage');
    assert.equal(ledger.summary('other-account','real','2026-12-10').sales,0);
  }finally{store.close();}
});

test('managed orders never add to the manual summary and ambiguous live costs remain visible',()=>{
  const store=new Store(':memory:');
  try{
    const ledger=store.manualPnl;
    const buy=report(1,'BUY','1','100');
    const sell=report(2,'SELL','1','115',firstDay+1000);
    ledger.record('account','first',buy);
    ledger.record('account','first',sell);
    ledger.markManaged('real',buy.order);ledger.markManaged('real',sell.order);
    ledger.record('account','first',report(3,'BUY','1','100',firstDay+2000,'0.001','BNB'));
    ledger.record('account','first',report(4,'SELL','0.5','55',firstDay+3000));
    ledger.record('account','after-reconnect',report(5,'SELL','0.5','60',firstDay+4000));
    ledger.record('account','after-reconnect',report(6,'SELL','1','0.01',firstDay+5000,'0','BTC','SOLBTC'));
    const summary=ledger.summary('account','real','2026-12-09');
    assert.deepEqual({day:summary.day,since:summary.since,net:summary.net,cost:summary.cost,sales:summary.sales,pending:summary.pending,estimated:summary.estimated,interrupted:summary.interrupted},{
      day:'2026-12-09',since:undefined,net:'15',cost:'100',sales:2,pending:1,estimated:2,interrupted:1,
    });
    assert.equal(summary.coverage?.status,'partial');
    ledger.releaseSale('real',sell.order,firstDay);
    assert.equal(ledger.summary('account','real','2026-12-09').pending,2);
  }finally{store.close();}
});
