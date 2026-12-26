import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPortfolioPrices, portfolioPriceBatches } from '../shared/portfolio-prices';
import { PortfolioPriceReader } from '../server/portfolio';
import { Demo } from '../server/demo';
import { Store } from '../server/store';

test('large wallets keep every unique symbol within both request limits',async()=>{
  for(const symbols of [Array.from({length:151},(_,i)=>`COIN${i}USDT`),Array.from({length:80},(_,i)=>`LONGASSETNAME${i}USDT`)]){
    const input=[...symbols,symbols[0],''];const batches=portfolioPriceBatches(input);
    assert.ok(batches.length>1);assert.deepEqual(batches.flat(),symbols);
    const prices=await loadPortfolioPrices(input,async batch=>{
      assert.ok(batch.length<=50);assert.ok(batch.join(',').length<=700);
      return batch.map(symbol=>({symbol,price:'12'}));
    });assert.deepEqual(prices.map(price=>price.symbol),symbols);
  }
  assert.deepEqual(portfolioPriceBatches([]),[]);
});

test('failed price chunk rejects the update rather than returning an incomplete wallet',async()=>{
  let reads=0;
  await assert.rejects(loadPortfolioPrices(Array.from({length:101},(_,i)=>`COIN${i}USDT`),async batch=>{
    if(++reads===2)throw new Error('temporary outage');return batch.map(symbol=>({symbol,price:'1'}));
  }),/temporary outage/);assert.equal(reads,2);
});

test('price chunks share a public snapshot and refresh without caching failures or mixing gateways',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);let now=0;let reads=0;let fail=false;
  gateway.prices=async()=>{reads++;if(fail)throw new Error('offline');return [{symbol:'BTCUSDT',price:String(reads)},{symbol:'ETHUSDT',price:'2'}];};
  gateway.ticker=async()=>{throw new Error('individual tickers should not be read');};
  const reader=new PortfolioPriceReader(()=>now);
  try{
    const [btc,eth]=await Promise.all([reader.read(gateway,['BTCUSDT']),reader.read(gateway,['ETHUSDT'])]);
    assert.equal(reads,1);assert.deepEqual(btc,[{symbol:'BTCUSDT',price:'1'}]);assert.deepEqual(eth,[{symbol:'ETHUSDT',price:'2'}]);
    now=999;await reader.read(gateway,['BTCUSDT']);assert.equal(reads,1);
    now=1000;assert.equal((await reader.read(gateway,['BTCUSDT']))[0].price,'2');
    now=2000;fail=true;await assert.rejects(reader.read(gateway,['BTCUSDT']),/offline/);
    fail=false;assert.equal((await reader.read(gateway,['BTCUSDT']))[0].price,'4');
    const other=new Demo(store);other.prices=async()=>[{symbol:'BTCUSDT',price:'99'}];
    assert.equal((await reader.read(other,['BTCUSDT']))[0].price,'99');
  }finally{store.close();}
});
