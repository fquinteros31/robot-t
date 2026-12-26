import test from 'node:test';
import assert from 'node:assert/strict';
import { BinanceRateLimitCoordinator, collectVerifiedOrderFills, parseRetryAfterMs, publicRateLimitedFetch } from '../server/binance-rate-limit';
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
