import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { BacktestWorkQueue } from '../server/backtest-work';
import { demoSymbols } from '../server/demo';
import { decodeLiveKline, StrategyLiveMarket } from '../server/strategy-live-market';
import { StrategyMonitor } from '../server/strategy-monitor';
import { bars, cut, minute } from './helpers/strategy-bars';

const symbol='BTCUSDT';
const params={id:'range',revision:1,params:{zoneFraction:.2,breakBufferPct:.2,entryTrailingPercent:.5,exitPercent:1}} as const;
function candle(t:number,closed=true,s=symbol){
  return {e:'kline',E:t+1000,s,k:{i:'1s',s,t,T:t+999,x:closed,o:'100.00',c:'100.000',l:'100.000',
    h:'100.00',v:'1.00',q:'100.00',n:1,V:'0.50',Q:'50.00'}};
}

function fixture(){
  let now=cut;
  let allowed=true;
  let connection:((value:boolean)=>void)|undefined;
  let receiveTrade:((symbol:string,price:string,at:number)=>void)|undefined;
  let receiveCandle:((value:unknown)=>void)|undefined;
  const requests:{interval:string;from:number;to:number}[]=[];
  const watched:Set<string>[]=[];
  const provider=new StrategyLiveMarket({
    allowed:()=>allowed,
    time:async()=>({asOf:now,clockSource:'exchange',offsetMs:0,latencyMs:8}),
    filters:async()=>demoSymbols[0],
    warmup:async(_symbol,at)=>({
      micro:bars(960,15_000,Math.floor(at/15_000)*15_000),
      short:bars(720,minute,Math.floor(at/minute)*minute),
      day:bars(288,5*minute,Math.floor(at/(5*minute))*5*minute),week:[],macro:[],
    }),
    bars:async(_symbol,interval,from,to)=>{
      requests.push({interval,from,to});
      const step=interval==='1s'?1000:interval==='1m'?minute:5*minute;
      return bars((to-from)/step,step,to);
    },
  },new BacktestWorkQueue(),()=>now,events=>{
    connection=events.connection;receiveTrade=events.trade;receiveCandle=events.closed;
    return {watch:symbols=>watched.push(symbols),close:()=>events.connection(false)};
  });
  return {provider,requests,watched,observe:()=>provider.observe(symbol,params,.1),
    allow:(value:boolean)=>{allowed=value;},
    connection:(value:boolean)=>connection!(value),setClock:(value:number)=>{now=value;},
    trade:()=>receiveTrade!(symbol,'100',now),kline:(event:unknown)=>receiveCandle!(event)};
}

test('explica cuando la prioridad del motor pausa la carga y vuelve a observar al liberarse',async()=>{
  const f=fixture();
  try{
    f.allow(false);
    f.observe();
    f.connection(true);
    assert.equal(f.observe().status,'paused');
    assert.equal(f.provider.context(symbol),undefined);
    f.allow(true);
    assert.equal(f.observe().status,'warming');
    await settle();
    f.trade();
    assert.equal(f.observe().status,'ready');
  }finally{await f.provider.stop();}
});

test('el codec WebSocket descarta velas abiertas, símbolos contradictorios y valores inválidos',()=>{
  assert.equal(decodeLiveKline(candle(cut))?.bar.c,'100');
  assert.equal(decodeLiveKline(candle(cut,false)),undefined);
  const mismatched=candle(cut);mismatched.k.s='ETHUSDT';
  assert.equal(decodeLiveKline(mismatched),undefined);
  const invalid=candle(cut);invalid.k.h='99.99';
  assert.equal(decodeLiveKline(invalid),undefined);
  const early=candle(cut);early.E=cut;
  assert.equal(decodeLiveKline(early),undefined);
});

test('inicia datos públicos por demanda y agrega quince segundos cerrados aun si llegan desordenados',async()=>{
  const f=fixture();
  try{
    assert.equal(f.watched.length,0);
    assert.equal(f.observe().status,'disconnected');
    assert.deepEqual([...f.watched[0]],[symbol]);
    f.connection(true);
    await settle();
    assert.equal(f.observe().status,'stale');
    f.trade();
    assert.equal(f.observe().status,'ready');

    // The editor renews the observation while it watches. Keep the lease alive
    // so this test exercises aggregation, not reopening an expired feed.
    f.setClock(cut+7500);
    f.trade();
    assert.equal(f.observe().status,'ready');
    await settle();

    f.setClock(cut+15_100);
    f.trade();
    for(let i=14;i>=0;i--)f.kline(candle(cut+i*1000));
    const read=f.observe();
    assert.equal(read.status,'ready');
    assert.equal(f.provider.context(symbol)?.closed.micro.at(-1)?.t,cut);
    assert.deepEqual(f.requests,[]);
    assert.equal(f.watched.length,1);
    assert.equal(new StrategyMonitor(f.provider).canActivate('demo','range'),false);
  }finally{await f.provider.stop();}
});

test('pierde la señal al desconectar y recupera solo las velas cerradas que faltan',async()=>{
  const f=fixture();
  try{
    f.observe();f.connection(true);await settle();
    f.trade();assert.equal(f.observe().status,'ready');
    f.connection(false);
    assert.equal(f.observe().status,'disconnected');
    // Keep the observation alive while the connection is down.
    for(let passed=5000;passed<=60_000;passed+=5000){
      f.setClock(cut+passed);f.observe();await settle();
    }
    f.setClock(cut+65_000);
    f.connection(true);
    f.trade();
    f.observe();await settle();
    assert.equal(f.observe().status,'ready');
    assert.ok(f.requests.some(row=>row.interval==='1m'&&row.from===cut&&row.to===cut+minute));

    f.setClock(cut+85_000);
    assert.equal(f.provider.context(symbol),undefined);
    const last=f.watched.length;
    f.observe();
    assert.deepEqual([...f.watched[last]],[]);
    assert.deepEqual([...f.watched[last+1]],[symbol]);
  }finally{await f.provider.stop();}
});
