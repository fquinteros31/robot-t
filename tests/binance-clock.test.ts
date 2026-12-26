import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Binance, BinanceError, streamRetryMs } from '../server/binance';

test('private rejection stays visible until the affected endpoint recovers',async()=>{
  const original=globalThis.fetch;
  const gateway=new Binance(credentials);
  let denied=true;
  globalThis.fetch=async input=>{
    const path=new URL(String(input)).pathname;
    if(path.endsWith('/time'))return Response.json({serverTime:Date.now()});
    if(path.endsWith('/account'))return Response.json(account);
    return denied?Response.json({code:-2015},{status:401}):Response.json({orderId:1,clientOrderId:'client'});
  };
  try{
    await assert.rejects(gateway.order('BTCUSDT','client'),{code:-2015});
    await gateway.account();
    assert.equal(gateway.accessRejected,true);
    denied=false;
    await gateway.order('BTCUSDT','client');
    assert.equal(gateway.accessRejected,false);
    assert.deepEqual([0,1,2,3,4,100].map(streamRetryMs),[5000,10000,20000,40000,60000,60000]);
  }finally{globalThis.fetch=original;}
});

const credentials={apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64),environment:'testnet' as const};
const account={canTrade:true,permissions:['SPOT'],balances:[]};
function verify(url:URL){const signature=url.searchParams.get('signature');url.searchParams.delete('signature');assert.equal(signature,createHmac('sha256',credentials.apiSecret).update(url.searchParams.toString()).digest('hex'));}

test('timestamp rejection refreshes the cached clock and re-signs a single retry',async()=>{
  const original=globalThis.fetch;let timeCalls=0,accountCalls=0;const server=Date.now(),timestamps:number[]=[];
  globalThis.fetch=async input=>{const url=new URL(String(input));if(url.pathname==='/api/v3/time'){timeCalls++;return Response.json({serverTime:server+(timeCalls-1)*300_000});}verify(url);timestamps.push(Number(url.searchParams.get('timestamp')));if(++accountCalls===1)return Response.json({code:-1021},{status:400});return Response.json(account);};
  try{assert.deepEqual(await new Binance(credentials).account(),account);assert.equal(timeCalls,2);assert.equal(accountCalls,2);assert(timestamps[1]-timestamps[0]>299_000);}finally{globalThis.fetch=original;}
});

test('only the explicit timestamp retry extends the receive window for high latency',async()=>{
 const original=globalThis.fetch;const windows:string[]=[];
 globalThis.fetch=async input=>{const url=new URL(String(input));if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});verify(url);windows.push(url.searchParams.get('recvWindow')!);return windows.length===1?Response.json({code:-1021},{status:400}):Response.json(account);};
 try{await new Binance(credentials).account();assert.deepEqual(windows,['15000','20000']);}finally{globalThis.fetch=original;}
});

test('Windows wall-clock jumps cannot invalidate already synchronized signed requests',async()=>{
  const originalFetch=globalThis.fetch,originalNow=Date.now;const server=originalNow();let timeCalls=0;const timestamps:number[]=[];
  globalThis.fetch=async input=>{const url=new URL(String(input));if(url.pathname==='/api/v3/time'){timeCalls++;return Response.json({serverTime:server});}timestamps.push(Number(url.searchParams.get('timestamp')));return Response.json(account);};
  try{const gateway=new Binance(credentials);await gateway.account();Date.now=()=>server+3_600_000;await gateway.account();Date.now=()=>server-3_600_000;await gateway.account();assert.equal(timeCalls,1);assert(timestamps.every(timestamp=>Math.abs(timestamp-server)<1000));}finally{globalThis.fetch=originalFetch;Date.now=originalNow;}
});

test('concurrent account reads share the account request and its clock retry',async()=>{
  const original=globalThis.fetch;let timeCalls=0,reads=0;
  globalThis.fetch=async input=>{const url=new URL(String(input));if(url.pathname==='/api/v3/time'){timeCalls++;await new Promise<void>(resolve=>setImmediate(resolve));return Response.json({serverTime:Date.now()});}if(++reads===1)return Response.json({code:-1021},{status:400});return Response.json(account);};
  try{const gateway=new Binance(credentials);await Promise.all([gateway.account(),gateway.account(),gateway.account()]);assert.equal(timeCalls,2);assert.equal(reads,2);}finally{globalThis.fetch=original;}
});

test('independent signed order reads still share initial and forced clock synchronization',async()=>{
  const original=globalThis.fetch;let timeCalls=0,reads=0;
  globalThis.fetch=async input=>{
    const url=new URL(String(input));
    if(url.pathname==='/api/v3/time'){timeCalls++;await new Promise<void>(resolve=>setImmediate(resolve));return Response.json({serverTime:Date.now()});}
    verify(url);if(++reads<=3)return Response.json({code:-1021},{status:400});
    return Response.json({clientOrderId:url.searchParams.get('origClientOrderId')});
  };
  try{const gateway=new Binance(credentials);await Promise.all(['one','two','three'].map(id=>gateway.order('BTCUSDT',id)));assert.equal(timeCalls,2);assert.equal(reads,6);}finally{globalThis.fetch=original;}
});

test('explicit clock rejection retries an order with the same client ID and accepts it once',async()=>{
  const original=globalThis.fetch;let attempts=0,accepted=0;const ids:string[]=[];
  globalThis.fetch=async(input,options)=>{const url=new URL(String(input));if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});verify(url);assert.equal(options?.method,'POST');ids.push(url.searchParams.get('newClientOrderId')!);if(++attempts===1)return Response.json({code:-1021},{status:400});accepted++;return Response.json({clientOrderId:ids.at(-1),orderId:1});};
  try{await new Binance(credentials).place({symbol:'BTCUSDT',newClientOrderId:'clock-safe-order'});assert.deepEqual(ids,['clock-safe-order','clock-safe-order']);assert.equal(accepted,1);}finally{globalThis.fetch=original;}
});

test('persistent clock rejection is bounded and invalidates the cache for the next read',async()=>{
  const original=globalThis.fetch;let timeCalls=0,reads=0;
  globalThis.fetch=async input=>{if(new URL(String(input)).pathname==='/api/v3/time'){timeCalls++;return Response.json({serverTime:Date.now()});}return ++reads<=2?Response.json({code:-1021},{status:400}):Response.json(account);};
  try{const gateway=new Binance(credentials);await assert.rejects(()=>gateway.account(),e=>e instanceof BinanceError&&e.code===-1021&&!e.ambiguous);assert.equal(reads,2);assert.equal(timeCalls,2);await gateway.account();assert.equal(timeCalls,3);}finally{globalThis.fetch=original;}
});

for(const scenario of ['network','server','rate-limit'] as const)test(`clock recovery never replays ${scenario} failures`,async()=>{
  const original=globalThis.fetch;let attempts=0;
  globalThis.fetch=async input=>{if(new URL(String(input)).pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});attempts++;if(scenario==='network')throw new Error('network failure');return Response.json({code:-1021},{status:scenario==='server'?503:429});};
  try{await assert.rejects(()=>new Binance(credentials).place({symbol:'BTCUSDT',newClientOrderId:'uncertain-order'}),e=>e instanceof BinanceError&&(scenario==='rate-limit'||e.ambiguous));assert.equal(attempts,1);}finally{globalThis.fetch=original;}
});
