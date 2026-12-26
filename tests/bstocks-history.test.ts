import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store';
import {loadBStockHistory} from '../server/bstocks-history';
import {BStocksReader} from '../server/bstocks';
import {historyDistances} from '../shared/bstocks';
const DAY=86400000;
const candle=(open:number,high='50',low='10')=>[open,'20',high,low,'25','1',open+DAY-1];

test('historic scan paginates from listing, resumes a failed page and publishes only a complete result',async()=>{
  const store=new Store(':memory:');const calls:number[]=[];let fail=true;
  const json=async(input:string)=>{
    const query=new URL(input).searchParams,start=Number(query.get('startTime'));calls.push(start);assert.equal(query.get('interval'),'1d');
    if(start===0)return Array.from({length:1000},(_,i)=>candle((i+1)*DAY,i===5?'80':'50',i===6?'2':'10'));
    if(fail)throw new Error('offline');
    return [candle(1001*DAY,'90','5'),candle(1002*DAY,'60','1')];
  };
  try{
    await assert.rejects(loadBStockHistory(store,'TESTUSDT',json,1002*DAY+1000),/offline/);
    assert.equal(store.get('bstocks-history:TESTUSDT'),undefined);assert.ok(store.get('bstocks-history:TESTUSDT:checkpoint'));
    fail=false;const history=await loadBStockHistory(store,'TESTUSDT',json,1002*DAY+1000);
    assert.deepEqual(calls,[0,1001*DAY,1001*DAY]);assert.equal(history.firstOpen,DAY);assert.equal(history.high,90);assert.equal(history.low,1);
    assert.equal(store.get('bstocks-history:TESTUSDT:checkpoint'),undefined);
    const refreshed=await loadBStockHistory(store,'TESTUSDT',async url=>{assert.equal(Number(new URL(url).searchParams.get('startTime')),1002*DAY);return [candle(1002*DAY,'100','.5')];},1002*DAY+2000);
    assert.equal(refreshed.high,100);assert.equal(refreshed.low,.5);assert.equal(refreshed.firstOpen,DAY);
  }finally{store.close();}
});
test('historical loading does not block base statistics and cache is reused across readers',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-12T15:00:00Z'));
  const store=new Store(':memory:');let finish!:(r:Response)=>void,calls=0;
  const request=(async()=>{calls++;return new Promise<Response>(resolve=>{finish=resolve;});}) as typeof fetch;
  const base={version:2,at:new Date(Date.now()).toISOString(),price:25,low:15,distance:(25/15-1)*100,redStreak:1,greenStreak:0,streakComplete:true,volume:100};
  store.set('bstocks-stats:TESTUSDT:7:10:29::',base);
  try{
    const reader=new BStocksReader(store,()=>true,request);
    const initial=reader.history('TESTUSDT');assert.equal(initial.historyPending,true);assert.equal(initial.historical,undefined);
    assert.deepEqual(reader.stats('TESTUSDT',7,'10:29').stats,base);
    finish(Response.json([candle(Math.floor(Date.now()/DAY)*DAY)]));
    for(let i=0;i<20&&reader.history('TESTUSDT').historyPending;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(reader.history('TESTUSDT').historical?.high,50);
    const restored=new BStocksReader(store,()=>true,request);assert.equal(restored.history('TESTUSDT').historical?.low,10);assert.equal(calls,1);
    restored.history('TESTUSDT',60);assert.equal(new BStocksReader(store).history('TESTUSDT').historical?.high,60);
    restored.history('TESTUSDT',5);assert.equal(new BStocksReader(store).history('TESTUSDT').historical?.low,5);assert.equal(calls,1);
    const paused=new BStocksReader(store,()=>false,request);assert.equal(paused.history('OTHERUSDT').historyPending,false);assert.equal(calls,1);
  }finally{store.close();}
});
test('malformed historical data preserves the previous complete snapshot',async()=>{
  const store=new Store(':memory:');const saved={high:50,low:10,firstOpen:DAY,lastOpen:2*DAY,at:new Date(2*DAY+1).toISOString()};
  store.set('bstocks-history:TESTUSDT',saved);
  try{
    await assert.rejects(loadBStockHistory(store,'TESTUSDT',async()=>[candle(2*DAY,'NaN','0')],3*DAY),/inválidas/);
    assert.deepEqual(store.get('bstocks-history:TESTUSDT'),saved);
  }finally{store.close();}
});
test('distances show percentage below the high and above the low, including newly observed extremes',()=>{
  const history={high:50,low:10,firstOpen:0,lastOpen:0,at:new Date().toISOString()};
  assert.deepEqual(historyDistances(history,25),{high:50,low:10,highDistance:-50,lowDistance:150});
  assert.equal(historyDistances(history,60)?.highDistance,0);assert.equal(historyDistances(history,5)?.lowDistance,0);
  assert.equal(historyDistances(history)?.highDistance,undefined);assert.equal(historyDistances(undefined,25),undefined);
});
