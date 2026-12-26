import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { Binance, BinanceError } from '../server/binance';
import type { Account } from '../shared/types';

const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));

test('USDT display returns immediately, shares pending work and keeps dated balances after failure',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  let now=0,reads=0;
  const engine=new Engine(store,gateway,()=>now);
  let release!:(value:Account)=>void;
  gateway.account=()=>{reads++;return new Promise(resolve=>{release=resolve;});};
  gateway.prices=async()=>{throw new Error('must not load wallet prices');};
  gateway.tradeHistory=async()=>{throw new Error('must not load wallet histories');};
  try{
    const first=engine.dashboardSnapshot();
    assert.equal(first.available,undefined);assert.equal(first.balancePending,true);
    await settle();
    engine.dashboardSnapshot();engine.dashboardSnapshot();assert.equal(reads,1);
    release({canTrade:true,balances:[{asset:'USDT',free:'75',locked:'25'},{asset:'BTC',free:'2',locked:'0'}]});
    await settle();
    const loaded=engine.dashboardSnapshot();
    assert.equal(loaded.available,'75');assert.equal(loaded.usdtTotal,'100');assert.equal(loaded.balanceUpdatedAt,new Date(0).toISOString());
    assert.equal('balances' in loaded,false);assert.equal(reads,1);
    now=15_000;gateway.account=async()=>{reads++;throw new BinanceError(-1001);};
    assert.equal(engine.dashboardSnapshot().available,'75');await settle();
    const stale=engine.dashboardSnapshot();assert.equal(stale.available,'75');assert.equal(stale.connected,false);
    assert.equal(stale.balanceUpdatedAt,loaded.balanceUpdatedAt);assert.match(stale.balanceError!,/DESCONECTADO/);
    engine.dashboardSnapshot();assert.equal(reads,2);
    now=30_000;gateway.account=async()=>({canTrade:true,balances:[{asset:'USDT',free:'90',locked:'0'}]});
    engine.dashboardSnapshot();await settle();const recovered=engine.dashboardSnapshot();
    assert.equal(recovered.available,'90');assert.equal(recovered.balanceError,undefined);assert.equal(recovered.connected,true);
    assert.equal(recovered.balanceUpdatedAt,new Date(now).toISOString());
  }finally{store.close();}
});

test('order reconciliation no longer requests an unrelated account heartbeat',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  gateway.account=async()=>{throw new Error('unnecessary account read');};
  try{await engine.reconcile();assert.equal(engine.error,undefined);}finally{store.close();}
});

test('Binance shares concurrent account reads but always fetches again for a subsequent validation',async context=>{
  let reads=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  context.mock.method(globalThis,'fetch',async(input:unknown)=>{
    const url=new URL(String(input));
    if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    assert.equal(url.pathname,'/api/v3/account');reads++;await gate;
    return Response.json({canTrade:true,balances:[{asset:'USDT',free:String(reads),locked:'0'}]});
  });
  const gateway=new Binance({environment:'testnet',apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64)});
  const first=gateway.account(),second=gateway.account();assert.equal(first,second);
  await settle();assert.equal(reads,1);release();await Promise.all([first,second]);
  const fresh=await gateway.account();assert.equal(reads,2);assert.equal(fresh.balances[0].free,'2');
});

test('bulk robot prices request only the selected symbols',async context=>{
  context.mock.method(globalThis,'fetch',async(input:unknown)=>{
    const url=new URL(String(input));assert.equal(url.pathname,'/api/v3/ticker/price');
    assert.deepEqual(JSON.parse(url.searchParams.get('symbols')!),['BTCUSDT','ETHUSDT']);
    return Response.json([{symbol:'BTCUSDT',price:'100'},{symbol:'ETHUSDT',price:'50'}]);
  });
  const gateway=new Binance({environment:'testnet',apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64)});
  assert.equal((await gateway.prices(['BTCUSDT','ETHUSDT','BTCUSDT'])).length,2);
  assert.deepEqual(await gateway.prices([]),[]);
});
