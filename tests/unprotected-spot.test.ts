import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bot, Order } from '../shared/types';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { UnprotectedSpotReader } from '../server/unprotected-spot';
import { BinanceError } from '../server/binance';

test('spot scan includes stops without tiers and deducts quantities already tracked with tiers',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  let now=1000,allowed=true,calls=0,solFree='0.4';
  gateway.account=async()=>{
    calls++;
    return {canTrade:true,balances:[
      {asset:'USDT',free:'1000',locked:'0'},
      {asset:'SOL',free:solFree,locked:'1'},
      {asset:'ETH',free:'0',locked:'0.4'},
      {asset:'BTC',free:'0.15',locked:'0'},
      {asset:'BNB',free:'1',locked:'0'},
      {asset:'UNKNOWN',free:'1000',locked:'0'},
    ]};
  };
  gateway.prices=async()=>['SOL','ETH','BTC','BNB'].map(asset=>({symbol:asset+'USDT',price:'100'}));
  const order=(symbol:string,id:number,origQty:string,executedQty:string,orderListId?:number):Order=>({
    symbol,orderId:id,clientOrderId:String(id),side:'SELL',type:'STOP_LOSS',status:'PARTIALLY_FILLED',origQty,executedQty,cummulativeQuoteQty:'0',orderListId,
  });
  gateway.openOrders=async symbol=>{
    if(symbol==='SOLUSDT')return [order(symbol,1,'0.8','0.05')];
    if(symbol==='ETHUSDT')return [order(symbol,3,'0.4','0')];
    if(symbol==='BNBUSDT')throw Error('Unavailable');
    assert.fail('The scan should skip small or unpriced balances');
  };
  try{
    const tiered={environment:'demo',buyCost:'80',config:{symbol:'SOLUSDT',stopProtection:{}},exitOrder:order('SOLUSDT',1,'0.8','0')} as Bot;
    const reader=new UnprotectedSpotReader(()=>allowed,()=>now,()=>[tiered]);
    assert.equal(reader.snapshot(gateway).pending,true);
    let data=reader.snapshot(gateway);
    for(let i=0;i<20&&data.pending;i++){await new Promise(resolve=>setImmediate(resolve));data=reader.snapshot(gateway);}
    assert.deepEqual(data.rows.map(row=>[row.symbol,row.withoutTiersQuantity,row.withoutTiersValue,row.free,row.hasStop,row.canLinkStop,row.existingExitId]),[
      ['SOLUSDT','0.65','65','0.4',false,false,undefined],
      ['ETHUSDT','0.4','40','0',true,true,3],
    ]);
    assert.equal(data.unverified,1);
    assert.equal(calls,1);
    now+=1000;solFree='0.8';
    assert.equal(reader.snapshot(gateway).pending,false);
    const reopened=reader.snapshot(gateway,true);
    assert.equal(reopened.pending,true);
    assert.equal(reopened.rows[0].free,'0.4');
    assert.equal(reader.snapshot(gateway,true).pending,true);
    for(let i=0;i<20&&reader.snapshot(gateway).pending;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(reader.snapshot(gateway).rows[0].free,'0.8');
    assert.equal(calls,2);
    now+=1000;allowed=false;
    assert.equal(reader.snapshot(gateway,true).paused,true);assert.equal(calls,2);
    allowed=true;
    assert.equal(reader.snapshot(gateway).pending,true);
    for(let i=0;i<20&&reader.snapshot(gateway).pending;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,3);
  }finally{store.close();}
});

test('prices are queried only for held assets and verified balances appear before a slow batch finishes',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  try{
    const assets=Array.from({length:10},(_,i)=>`ASSET${i}`);
    gateway.account=async()=>({canTrade:true,balances:[
      {asset:'USDT',free:'1000',locked:'0'},{asset:'EMPTY',free:'0',locked:'0'},
      ...assets.map(asset=>({asset,free:'1',locked:'0'})),
    ]});
    gateway.openOrders=async()=>[];
    const batches:string[][]=[];
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    gateway.prices=async symbols=>{
      assert.ok(symbols);
      batches.push(symbols);
      if(batches.length===2){await gate;throw new Error('Price batch unavailable');}
      return symbols.map(symbol=>({symbol,price:'100'}));
    };
    const reader=new UnprotectedSpotReader();
    reader.snapshot(gateway);
    for(let i=0;i<20&&batches.length<2;i++)await new Promise(resolve=>setImmediate(resolve));
    const partial=reader.snapshot(gateway);
    assert.deepEqual(partial.progress,{checked:8,total:10});
    assert.equal(partial.rows.length,8);
    assert.equal(partial.pending,true);
    assert.equal(partial.at,undefined);
    assert.deepEqual(batches.flat(),assets.map(asset=>asset+'USDT'));
    release();
    for(let i=0;i<20&&reader.snapshot(gateway).pending;i++)await new Promise(resolve=>setImmediate(resolve));
    const finished=reader.snapshot(gateway);
    assert.equal(finished.pending,false);
    assert.equal(finished.rows.length,8);
    assert.equal(finished.unverified,2);
    assert.ok(finished.at);
  }finally{store.close();}
});

test('an asset without a USDT market does not block the other balances in its price batch',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  try{
    gateway.account=async()=>({canTrade:true,balances:['UNKNOWN','SOL'].map(asset=>({asset,free:'1',locked:'0'}))});
    gateway.openOrders=async symbol=>{assert.equal(symbol,'SOLUSDT');return [];};
    gateway.prices=async symbols=>{
      if(symbols?.includes('UNKNOWNUSDT'))throw new BinanceError(-1121);
      return [{symbol:'SOLUSDT',price:'100'}];
    };
    const reader=new UnprotectedSpotReader();
    reader.snapshot(gateway);
    for(let i=0;i<20&&reader.snapshot(gateway).pending;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(reader.snapshot(gateway).rows.map(row=>row.symbol),['SOLUSDT']);
    assert.equal(reader.snapshot(gateway).unverified,0);
  }finally{store.close();}
});
