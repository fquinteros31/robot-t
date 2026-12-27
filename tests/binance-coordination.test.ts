import test from 'node:test';
import assert from 'node:assert/strict';
import { BinanceRateLimitCoordinator, SharedEgressBudget, collectVerifiedOrderFills, parseRetryAfterMs, publicRateLimitedFetch } from '../server/binance-rate-limit';
import { Binance } from '../server/binance';
import type { Fill } from '../shared/types';

const fill=(id:number,orderId=10):Fill=>({
  id,orderId,price:'100',qty:'1',quoteQty:'100',commission:'0.001',commissionAsset:'USDT',time:1700000000000+id,
});

test('rate limit coordinator separates scopes, keeps highest expiry, and parses Retry-After',()=>{
  let now=1_000_000;
  const coordinator=new BinanceRateLimitCoordinator(()=>now);
  assert.equal(parseRetryAfterMs('12',now),12_000);
  assert.equal(parseRetryAfterMs(new Date(now+25_000).toUTCString(),now),25_000);
  assert.equal(parseRetryAfterMs('invalid',now),60_000);

  coordinator.recordThrottle('real:api.binance.com','30');
  coordinator.recordThrottle('real:api.binance.com','10');
  assert.equal(coordinator.remainingMs('real:api.binance.com'),30_000);
  assert.equal(coordinator.isPaused('testnet:testnet.binance.vision'),false);
  assert.equal(coordinator.isPaused('real:data-api.binance.vision'),false);

  now+=31_000;
  assert.equal(coordinator.isPaused('real:api.binance.com'),false);
});

test('collectVerifiedOrderFills handles 999, 1000, 1001, overlap, and out-of-order pages',async()=>{
  // 999 rows -> single page.
  const r999=await collectVerifiedOrderFills(10,async()=>Array.from({length:999},(_,i)=>fill(i+1)));
  assert.equal(r999.length,999);

  // 1000 rows -> checks next page and stops on empty.
  let calls=0;
  const r1000=await collectVerifiedOrderFills(10,async fromId=>{
    calls++;
    if(fromId===undefined)return Array.from({length:1000},(_,i)=>fill(i+1));
    assert.equal(fromId,'1001');
    return [];
  });
  assert.equal(calls,2);
  assert.equal(r1000.length,1000);

  // 1001 rows with out-of-order first page and overlapping fill ID.
  const r1001=await collectVerifiedOrderFills(10,async fromId=>{
    if(fromId===undefined)return Array.from({length:1000},(_,i)=>fill(1000-i));
    return [fill(1000),fill(1001)];
  });
  assert.equal(r1001.length,1001);
  assert.equal(r1001[0].id,1);
  assert.equal(r1001.at(-1)?.id,1001);
});

test('collectVerifiedOrderFills rejects foreign order IDs, unsafe IDs, and stalled pages',async()=>{
  await assert.rejects(
    ()=>collectVerifiedOrderFills(10,async()=>[fill(1,99)]),
    /otra orden/,
  );
  await assert.rejects(
    ()=>collectVerifiedOrderFills(10,async()=>[fill(Number.MAX_SAFE_INTEGER+1)]),
    /rango seguro/,
  );
  await assert.rejects(
    ()=>collectVerifiedOrderFills(10,async()=>Array.from({length:1000},(_,i)=>fill(i+1))),
    /no avanzó/,
  );
});

test('publicRateLimitedFetch shares 429/418 pauses and blocks subsequent calls without hitting fetch',async()=>{
  let now=10_000,calls=0;
  const limiter=new BinanceRateLimitCoordinator(()=>now);
  const fetcher:typeof fetch=async()=>{
    calls++;
    return new Response('{}',{status:429,headers:{'retry-after':'15'}});
  };
  const first=await publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'public:data-api.binance.vision',limiter);
  assert.equal(first.status,429);
  assert.equal(calls,1);
  await assert.rejects(
    ()=>publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'public:data-api.binance.vision',limiter),
    /pausadas por límite/,
  );
  assert.equal(calls,1,'must not issue outbound fetch during pause');
  now+=16_000;
  await publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'public:data-api.binance.vision',limiter);
  assert.equal(calls,2);
});

test('shared egress budget applies one quota per outbound IP across profiles and refills by window',()=>{
  let now=1_000_000;
  const budget=new SharedEgressBudget(()=>now,{limit:3,windowMs:60_000});
  const ipA='203.0.113.10',ipB='203.0.113.11';
  assert.deepEqual(budget.consume(ipA),{allowed:true,used:1,remaining:2,retryAfterMs:0});
  // A second profile using the same egress IP spends from the same budget.
  assert.deepEqual(budget.consume(ipA),{allowed:true,used:2,remaining:1,retryAfterMs:0});
  assert.deepEqual(budget.consume(ipA),{allowed:true,used:3,remaining:0,retryAfterMs:0});
  assert.deepEqual(budget.consume(ipA),{allowed:false,used:3,remaining:0,retryAfterMs:60_000});
  assert.equal(budget.remaining(ipA),0);
  // Another outbound IP keeps an independent budget.
  assert.equal(budget.consume(ipB).allowed,true);
  assert.equal(budget.remaining(ipB),2);
  now+=25_000;
  assert.equal(budget.consume(ipA).retryAfterMs,35_000);
  now+=35_001;
  assert.deepEqual(budget.consume(ipA),{allowed:true,used:1,remaining:2,retryAfterMs:0});
});

test('public requests from different profile scopes share the same egress budget and stop before fetch when exhausted',async()=>{
  let now=1_000_000,calls=0;
  const budget=new SharedEgressBudget(()=>now,{limit:2,windowMs:10_000});
  const limiter=new BinanceRateLimitCoordinator(()=>now);
  const egressKey='198.51.100.7';
  const fetcher:typeof fetch=async()=>{calls++;return new Response('{}',{status:200});};
  await publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'profile-a:public',limiter,{budget,egressKey});
  await publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'profile-b:public',limiter,{budget,egressKey});
  await assert.rejects(
    ()=>publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'profile-c:public',limiter,{budget,egressKey}),
    /Presupuesto compartido de salida/,
  );
  assert.equal(calls,2,'the blocked profile request never reaches fetch');
  await publicRateLimitedFetch(fetcher,'https://data-api.binance.vision/api/v3/klines',{},'profile-c:public',limiter,{budget,egressKey:'198.51.100.8'});
  assert.equal(calls,3,'another egress IP has its own budget');
});

test('two Binance gateways for different profiles share one outbound IP budget',async()=>{
  let now=1_000_000,calls=0;
  const budget=new SharedEgressBudget(()=>now,{limit:1,windowMs:60_000});
  const original=globalThis.fetch;
  async function stubFetch(input: RequestInfo | URL) {
    const url = new URL(String(input));
    if (url.pathname === '/api/v3/ticker/price') { calls++; return Response.json([{ symbol: 'BTCUSDT', price: '100' }]); }
    throw new Error(`Unexpected request ${url.pathname}`);
  }
  globalThis.fetch = stubFetch as typeof fetch;
  try{
    const gatewayA=new Binance({environment:'real',apiKey:'ProfileAKey000001',apiSecret:'ProfileASecret001'},new BinanceRateLimitCoordinator(()=>now),undefined,{egressBudget:budget,egressKey:'203.0.113.20'});
    const gatewayB=new Binance({environment:'real',apiKey:'ProfileBKey000001',apiSecret:'ProfileBSecret001'},new BinanceRateLimitCoordinator(()=>now),undefined,{egressBudget:budget,egressKey:'203.0.113.20'});
    assert.equal((await gatewayA.prices(['BTCUSDT'])).length,1);
    await assert.rejects(()=>gatewayB.prices(['BTCUSDT']),/límite|limit|1003|Error/i);
    assert.equal(calls,1,'the second profile cannot send another request with the exhausted shared budget');
    now+=60_001;
    assert.equal((await gatewayB.prices(['BTCUSDT'])).length,1);
    assert.equal(calls,2);
  }finally{globalThis.fetch=original;}
});
