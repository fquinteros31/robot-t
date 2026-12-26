import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryCost, PortfolioReader, recentBuyCost } from '../server/portfolio';
import { Binance } from '../server/binance';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import type { AccountTrade } from '../shared/types';

const trade=(id:number,isBuyer:boolean,qty:string,quoteQty:string,commission='0',commissionAsset='USDT'):AccountTrade=>({id,orderId:id,time:id,isBuyer,qty,quoteQty,commission,commissionAsset,price:'100'});

test('inventory average cost accounts for buys, partial sells and base/quote fees',()=>{
  const trades=[trade(1,true,'2','200','2'),trade(2,true,'1','160','0.01','BTC'),trade(3,false,'0.99','150')];
  const result=inventoryCost('BTC','2',trades,true);
  assert.ok(Math.abs(Number(result.cost)-362/2.99*2)<1e-10);
  assert.ok(Math.abs(Number(result.averageCost)-362/2.99)<1e-10);
  const reset=inventoryCost('BTC','1',[trade(1,true,'2','200'),trade(2,false,'2','220'),trade(3,true,'1','150')],true);
  assert.equal(reset.cost,'150');
});

test('incomplete histories, transfers and unaccounted sales do not fabricate P/L',()=>{
  for(const result of [inventoryCost('BTC','1',[],true),inventoryCost('BTC','2',[trade(1,true,'1','100')],true),inventoryCost('BTC','1',[trade(1,false,'1','100')],true),inventoryCost('BTC','1',[trade(1,true,'1','100')],false)]){
    assert.equal(result.cost,undefined);assert.ok(result.note);
  }
  assert.match(inventoryCost('BTC','1',[trade(1,true,'1','100','0.001','BNB')],true).note,/excluye comisiones/);
});

test('recent buys provide a labelled approximate cost when the wallet cannot be reconciled',()=>{
  const recent=recentBuyCost('BTC','1.5',[trade(1,true,'1','100'),trade(2,true,'1','150')]);assert.equal(recent.cost,'200');assert.ok(Math.abs(Number(recent.averageCost)-200/1.5)<1e-12);assert.match(recent.note!,/aproximado/);
  const largest=recentBuyCost('BTC','4',[trade(1,true,'1','100'),trade(2,true,'2','260')]);assert.equal(largest.averageCost,'130');assert.equal(largest.cost,'520');assert.match(largest.note!,/mayor monto/);
});

test('portfolio includes existing and locked holdings, isolates unavailable costs and caches reads',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);let reads=0;let now=0;
  gateway.account=async()=>{reads++;return {canTrade:true,balances:[{asset:'BTC',free:'0.5',locked:'0.5'},{asset:'ETH',free:'1',locked:'0'},{asset:'OTHER',free:'2',locked:'0'},{asset:'USDT',free:'50',locked:'10'},{asset:'ZERO',free:'0',locked:'0'}]};};
  gateway.prices=async()=>[{symbol:'BTCUSDT',price:'120'},{symbol:'ETHUSDT',price:'90'}];
  gateway.tradeHistory=async symbol=>{if(symbol==='ETHUSDT')throw new Error('Historial no disponible');return {trades:[trade(1,true,'1','100')],complete:true};};
  const reader=new PortfolioReader(()=>now);
  try{
    const [portfolio,duplicate]=await Promise.all([reader.read(gateway),reader.read(gateway)]);assert.equal(portfolio,duplicate);assert.equal(reads,1);
    assert.equal(portfolio.holdings.length,4);assert.equal(portfolio.valuedTotal,'270');assert.equal(portfolio.unpricedAssets,1);assert.equal(portfolio.knownCostPnl,'20');assert.equal(portfolio.costedAssets,1);
    const btc=portfolio.holdings.find(h=>h.asset==='BTC')!;assert.equal(btc.quantity,'1');assert.equal(btc.locked,'0.5');assert.equal(btc.pnlPercent,'20.00');
    const eth=portfolio.holdings.find(h=>h.asset==='ETH')!;assert.equal(eth.value,'90');assert.equal(eth.pnl,undefined);assert.match(eth.note!,/Historial no disponible/);
    now=59_999;await reader.read(gateway);assert.equal(reads,1);now=60_000;await reader.read(gateway);assert.equal(reads,2);
    const another=new Demo(store);const separate=await reader.read(another);assert.equal(separate.holdings.some(h=>h.asset==='BTC'),false);
  }finally{store.close();}
});

test('portfolio history paginates signed GETs and adds recent trades when the complete history is bounded',async()=>{
  const original=globalThis.fetch;let pages=0,recentReads=0;let full=false;
  globalThis.fetch=async(input,options)=>{const url=new URL(String(input));assert.equal(options?.method,'GET');assert.equal(url.origin,'https://testnet.binance.vision');
    if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    if(url.pathname==='/api/v3/ticker/price')return Response.json([{symbol:'BTCUSDT',price:'120'}]);
    assert.equal(url.pathname,'/api/v3/myTrades');assert.equal(url.searchParams.get('symbol'),'BTCUSDT');assert.equal(url.searchParams.get('limit'),'1000');assert.ok(url.searchParams.has('signature'));assert.equal(url.searchParams.has('orderId'),false);
    if(!url.searchParams.has('fromId')){recentReads++;assert.equal(full,true);return Response.json(Array.from({length:1000},(_,i)=>trade(9000+i,true,'1','120')));}
    const from=Number(url.searchParams.get('fromId'));assert.equal(from,pages*1000);pages++;
    return Response.json(!full&&pages===2?[]:Array.from({length:1000},(_,i)=>trade(from+i,true,'1','100')));
  };
  try{const gateway=new Binance({environment:'testnet',apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64)});const history=await gateway.tradeHistory('BTCUSDT');assert.equal(history.complete,true);assert.equal(history.trades.length,1000);assert.equal(pages,2);assert.equal((await gateway.prices())[0].price,'120');
    full=true;pages=0;const capped=await gateway.tradeHistory('BTCUSDT');assert.equal(capped.complete,false);assert.equal(pages,5);assert.equal(recentReads,1);assert.equal(capped.trades.length,6000);
  }finally{globalThis.fetch=original;}
});
