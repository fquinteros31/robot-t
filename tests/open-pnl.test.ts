import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openPnlCoverage, openPositionPnl, openPositionValuation } from '../shared/open-pnl';
import type { Bot, BotConfig } from '../shared/types';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { BinanceError } from '../server/binance';

const position={status:'MONITORING_ONLY',buyCost:'100',sellableQty:'1',price:'110'} as Bot;
test('open P/L marks only unsold quantity at the current price',()=>{
  assert.deepEqual(openPositionPnl(position),{pnl:'10',percent:'10.00'});
  assert.deepEqual(openPositionPnl({...position,price:'90'}),{pnl:'-10',percent:'-10.00'});
  assert.deepEqual(openPositionPnl({...position,price:'100'}),{pnl:'0',percent:'0.00'});
  assert.deepEqual(openPositionPnl({...position,exitOrder:{executedQty:'.25'} as Bot['exitOrder'],exitOrderHistory:[{executedQty:'.25'} as NonNullable<Bot['exitOrder']>]}),{pnl:'5',percent:'10.00'});
});
test('open P/L never substitutes the entry price for a missing live quote',()=>{
  for(const bot of [undefined,{...position,price:undefined,averageBuyPrice:'100'},{...position,status:'COMPLETED' as const},{...position,sellableQty:'0'},{...position,price:'NaN'},{...position,exitOrder:{executedQty:'1'} as Bot['exitOrder']}])assert.equal(openPositionPnl(bot),undefined);
});
test('position valuation shows proportional invested cost and market value after a partial sale',()=>{
  const partial={...position,price:'90',exitOrder:{executedQty:'.25'} as Bot['exitOrder']};
  assert.deepEqual(openPositionValuation(partial),{invested:'75',market:{value:'67.5',pnl:'-7.5',percent:'-10.00'}});
  assert.deepEqual(openPositionValuation({...partial,price:undefined}),{invested:'75'});
});
test('a quote outage preserves dated P/L and confirmed protection, then recovers without creating orders',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);let now=Date.now();const engine=new Engine(store,gateway,()=>now);
  const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
  try{
    const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();
    const first=store.bot(bot.id);assert.equal(first.status,'MONITORING_ONLY');assert.equal(first.priceUpdatedAt,new Date(now).toISOString());
    const quote=gateway.ticker.bind(gateway);gateway.ticker=async()=>{throw new BinanceError(-1001);};now+=15_000;
    await engine.reconcile();const stale=store.bot(bot.id);
    assert.equal(stale.price,first.price);assert.equal(stale.priceUpdatedAt,first.priceUpdatedAt);assert.match(stale.priceError!,/DESCONECTADO/);
    assert.equal(stale.status,'MONITORING_ONLY');assert.equal(stale.error,undefined);assert.equal(stale.exitOrder?.orderId,first.exitOrder?.orderId);
    gateway.ticker=quote;now+=15_000;await engine.reconcile();const recovered=store.bot(bot.id);
    assert.equal(recovered.priceError,undefined);assert.equal(recovered.priceUpdatedAt,new Date(now).toISOString());
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
  }finally{store.close();}
});

test('dashboard open P/L matches openPositionValuation after partial sales and missing quotes',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);const engine=new Engine(store,gateway);
  const now=new Date().toISOString();
  const config:BotConfig={symbol:'SOLUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
  try{
    const partial:Bot={
      id:randomUUID(),environment:'demo',config,status:'MONITORING_ONLY',capitalReserved:'100',
      entryClientId:'b1',exitClientId:'s1',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
      buyCost:'100',sellableQty:'1',averageBuyPrice:'100',price:'110',
      exitOrder:{symbol:'SOLUSDT',orderId:1,clientOrderId:'s1',side:'SELL',type:'STOP_LOSS',status:'PARTIALLY_FILLED',origQty:'1',executedQty:'0.4',cummulativeQuoteQty:'44'},
      createdAt:now,updatedAt:now,
    };
    const unpriced:Bot={
      id:randomUUID(),environment:'demo',config:{...config,symbol:'ETHUSDT'},status:'MONITORING_ONLY',capitalReserved:'50',
      entryClientId:'b2',exitClientId:'s2',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
      buyCost:'50',sellableQty:'0.5',averageBuyPrice:'100',price:undefined,
      createdAt:now,updatedAt:now,
    };
    const otherEnv:Bot={...partial,id:randomUUID(),environment:'real',price:'500'};
    const dash=await engine.dashboard();
    assert.equal(dash.openPositionsCount,0);
    assert.equal(dash.openPnl,'0');
    const mixed=engine.dashboardSnapshot([partial,otherEnv]);
    assert.equal(mixed.invested,'60');
    assert.equal(mixed.openPnl,'6');
    assert.equal(mixed.openPnlPercent,'10.00');
    assert.equal(mixed.openPositionsCount,1);
    assert.equal(mixed.openPositionsUnpriced,0);
    const withUnpriced=engine.dashboardSnapshot([partial,unpriced]);
    assert.equal(withUnpriced.invested,'110');
    assert.equal(withUnpriced.openPnl,'6');
    assert.equal(withUnpriced.openPnlPercent,'10.00');
    assert.equal(withUnpriced.openPositionsCount,2);
    assert.equal(withUnpriced.openPositionsUnpriced,1);
  }finally{await new Promise(resolve=>setImmediate(resolve));store.close();}
});

test('M14 openPnlCoverage distinguishes none, unvalued, partial and full',()=>{
  assert.deepEqual(openPnlCoverage({}),{total:0,priced:0,unpriced:0,stale:0,kind:'none'});
  assert.deepEqual(openPnlCoverage({openPositionsCount:3,openPositionsUnpriced:3}),{total:3,priced:0,unpriced:3,stale:0,kind:'unvalued'});
  assert.deepEqual(openPnlCoverage({openPositionsCount:5,openPositionsUnpriced:2,openPositionsStale:1}),{total:5,priced:3,unpriced:2,stale:1,kind:'partial'});
  assert.deepEqual(openPnlCoverage({openPositionsCount:2,openPositionsUnpriced:0}),{total:2,priced:2,unpriced:0,stale:0,kind:'full'});
});
