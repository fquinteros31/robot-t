import test from 'node:test';
import assert from 'node:assert/strict';
import { Binance, BinanceError } from '../server/binance';
import { demoSymbols } from '../server/demo';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { configSchema } from '../server/rules';
import { withReadBudget, ReadBudgetError } from '../server/read-budget';

const credentials={apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64),environment:'testnet' as const};
test('local socket exhaustion pauses outbound calls and resumes after a short cooldown',async context=>{
  let now=Date.now(),reads=0;
  context.mock.method(Date,'now',()=>now);
  context.mock.method(globalThis,'fetch',async()=>{
    if(++reads===1)throw new TypeError('fetch failed',{cause:Object.assign(new Error('connect failed'),{code:'EADDRINUSE'})});
    return Response.json({price:'100'});
  });
  const gateway=new Binance({...credentials,environment:'real'});
  await assert.rejects(gateway.ticker('BTCUSDT'),BinanceError);
  await assert.rejects(gateway.ticker('ETHUSDT'),BinanceError);
  await assert.rejects(gateway.account(),BinanceError);
  assert.equal(reads,1);
  now+=5000;
  assert.equal(await gateway.ticker('ETHUSDT'),'100');
  assert.equal(reads,2);
});
test('a stalled shared account body expires and the next validation performs a new read',async context=>{
  let reads=0;
  context.mock.method(globalThis,'fetch',async(input:unknown)=>{
    if(new URL(String(input)).pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    reads++;
    if(reads===1)return {ok:true,status:200,headers:new Headers(),json:()=>new Promise(()=>{})} as Response;
    return Response.json({accountType:'SPOT',canTrade:true,balances:[]});
  });
  const gateway=new Binance(credentials);
  await assert.rejects(withReadBudget(1_000,()=>gateway.account()),ReadBudgetError);
  await new Promise(resolve=>setTimeout(resolve,5));
  const account=await withReadBudget(2_000,()=>gateway.account());
  assert.equal(account.canTrade,true);assert.equal(reads,2);
});
test('per-symbol metadata shares concurrent reads, expires and recovers after failed refresh',async context=>{
  let now=0,reads=0,fail=false;
  context.mock.method(performance,'now',()=>now);
  context.mock.method(globalThis,'fetch',async(input:unknown)=>{
    const url=new URL(String(input));assert.equal(url.searchParams.get('symbol'),'BTCUSDT');reads++;
    if(fail)throw new TypeError('fetch failed');
    return Response.json({symbols:demoSymbols});
  });
  const gateway=new Binance(credentials);
  const [first,second]=await Promise.all([gateway.symbolInfo('BTCUSDT'),gateway.symbolInfo('BTCUSDT')]);
  assert.equal(first,second);assert.equal(reads,1);await gateway.symbolInfo('BTCUSDT');assert.equal(reads,1);
  now=60_001;fail=true;await assert.rejects(gateway.symbolInfo('BTCUSDT'),BinanceError);assert.equal(reads,3);
  fail=false;assert.ok(await gateway.symbolInfo('BTCUSDT'));assert.equal(reads,4);
});
test('public reads retry a transient network failure once and share successful symbol metadata',async()=>{
  const original=globalThis.fetch;let reads=0;
  globalThis.fetch=async()=>{if(++reads===1)throw new TypeError('fetch failed');return Response.json({symbols:demoSymbols});};
  try{
    const gateway=new Binance(credentials);const [one,two]=await Promise.all([gateway.symbols(),gateway.symbols()]);
    assert.deepEqual(one,demoSymbols);assert.equal(one,two);assert.equal(reads,2);
    await gateway.symbols();assert.equal(reads,2);
  }finally{globalThis.fetch=original;}
});
test('failed symbol reads are bounded and a later call can recover',async()=>{
  const original=globalThis.fetch;let fail=true,reads=0;
  globalThis.fetch=async()=>{reads++;if(fail)throw new TypeError('fetch failed');return Response.json({symbols:demoSymbols});};
  try{const gateway=new Binance(credentials);await assert.rejects(gateway.symbols(),error=>error instanceof BinanceError&&error.code===-1001);assert.equal(reads,2);fail=false;assert.deepEqual(await gateway.symbols(),demoSymbols);assert.equal(reads,3);}finally{globalThis.fetch=original;}
});
test('a public GET retries a response body timeout once',async()=>{
  const original=globalThis.fetch;let reads=0;
  globalThis.fetch=async()=>{reads++;return reads===1?new Response(new ReadableStream({start(controller){controller.error(new DOMException('timed out','TimeoutError'));}})):Response.json({symbols:demoSymbols});};
  try{assert.deepEqual(await new Binance(credentials).symbols(),demoSymbols);assert.equal(reads,2);}finally{globalThis.fetch=original;}
});
test('public Spot candles and quotes recover through Binance’s market data host',async context=>{
  const hosts:string[]=[];
  context.mock.method(globalThis,'fetch',async(input:unknown,options:RequestInit)=>{
    const url=new URL(String(input));hosts.push(url.hostname);
    assert.equal(options.method,'GET');
    assert.equal(new Headers(options.headers).has('X-MBX-APIKEY'),false);
    assert.equal(url.searchParams.has('signature'),false);
    if(url.hostname==='api.binance.com')return new Response(new ReadableStream({start(controller){controller.error(new DOMException('timed out','TimeoutError'));}}));
    return Response.json(url.pathname.endsWith('klines')?[[1000,'100','101','99','100','1',1999]]:{price:'100'});
  });
  const gateway=new Binance({...credentials,environment:'real'});
  assert.deepEqual(await gateway.lowPrices('BTCUSDT',1000,2000),[{time:1000,low:'99'}]);
  assert.equal(await gateway.ticker('BTCUSDT'),'100');
  assert.deepEqual(hosts,['api.binance.com','data-api.binance.vision','api.binance.com','data-api.binance.vision']);
});
test('a rate limit on market data does not trigger an alternate host request',async context=>{
  const hosts:string[]=[];
  context.mock.method(globalThis,'fetch',async(input:unknown)=>{
    hosts.push(new URL(String(input)).hostname);
    return Response.json({code:-1003},{status:429,headers:{'retry-after':'60'}});
  });
  await assert.rejects(new Binance({...credentials,environment:'real'}).ticker('BTCUSDT'), error=>error instanceof BinanceError&&error.code===-1003);
  assert.deepEqual(hosts,['api.binance.com']);
});
test('network recovery never resends an uncertain purchase or cancel',async()=>{
  const original=globalThis.fetch;const methods:string[]=[];
  globalThis.fetch=async(input,options)=>{
    if(new URL(String(input)).pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    methods.push(options!.method!);throw new TypeError('fetch failed');
  };
  try{const gateway=new Binance(credentials);
    await assert.rejects(gateway.place({symbol:'BTCUSDT',newClientOrderId:'fixture'}),error=>error instanceof BinanceError&&error.ambiguous);
    await assert.rejects(gateway.cancel('BTCUSDT','fixture'),error=>error instanceof BinanceError&&error.ambiguous);
    assert.deepEqual(methods,['POST','DELETE']);
  }finally{globalThis.fetch=original;}
});
test('execution with Binance unavailable cannot create or send a purchase',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);let orders=0;
  gateway.account=async()=>{throw new BinanceError(-1001);};gateway.place=async()=>{orders++;throw new Error('must not send');};
  try{const engine=new Engine(store,gateway);const config=configSchema.parse({symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false});
    await assert.rejects(engine.create(config,'offline-test'),/DESCONECTADO/);assert.equal(orders,0);assert.equal(store.bots().length,0);
  }finally{store.close();}
});
