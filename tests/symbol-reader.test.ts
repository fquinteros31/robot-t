import test from 'node:test';
import assert from 'node:assert/strict';
import { SymbolReader, marketErrorStatus } from '../server/symbol-reader';
import { BinanceError } from '../server/binance';
import { Demo, demoSymbols } from '../server/demo';
import { Store } from '../server/store';

test('form catalog shares reads, survives restart and recovers from temporary outages',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);let now=0,reads=0,fail=false;
  gateway.symbols=async()=>{reads++;if(fail)throw new BinanceError(-1001);return demoSymbols;};
  const reader=new SymbolReader(undefined,value=>store.set('catalog',value),()=>now);
  try{
    await Promise.all([reader.read(gateway),reader.read(gateway)]);assert.equal(reads,1);
    fail=true;now=60_000;const stale=await reader.read(gateway);assert.deepEqual(stale.symbols,demoSymbols);assert.match(stale.warning!,/Catálogo anterior/);assert.equal(reads,2);
    now=65_000;await reader.read(gateway);assert.equal(reads,2);
    const restarted=new SymbolReader(store.get('catalog'),undefined,()=>now);
    assert.deepEqual((await restarted.read(gateway)).symbols,demoSymbols);
    fail=false;now=70_000;assert.equal((await reader.read(gateway)).warning,undefined);
  }finally{store.close();}
});
test('catalog fallback never hides definitive errors or fabricates data with no recent snapshot',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);
  try{
    gateway.symbols=async()=>{throw new BinanceError(-1001);};await assert.rejects(new SymbolReader().read(gateway),/DESCONECTADO/);
    await assert.rejects(new SymbolReader({at:0,symbols:demoSymbols},undefined,()=>24*60*60_000).read(gateway),/DESCONECTADO/);
    gateway.symbols=async()=>{throw new BinanceError(-2015);};await assert.rejects(new SymbolReader({at:0,symbols:demoSymbols},undefined,()=>60_000).read(gateway),/API Key/);
    assert.equal(marketErrorStatus(new BinanceError(-1001)),503);assert.equal(marketErrorStatus(new BinanceError(-1003)),429);assert.equal(marketErrorStatus(new BinanceError(-2015)),422);
  }finally{store.close();}
});
