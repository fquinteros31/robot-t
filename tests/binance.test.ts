import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Binance, BinanceError, sessionWindow } from '../server/binance';
import { isMarketOpeningTime } from '../shared/market-session';
import { mkdtempSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Vault } from '../server/security';

test('REST uses documented URLs, backend HMAC signatures, native order parameters',async()=>{
  const original=globalThis.fetch;const calls:URL[]=[];const key='A'.repeat(64),secret='B'.repeat(64);
  globalThis.fetch=async(input,options)=>{const url=new URL(String(input));calls.push(url);assert.equal(url.origin,'https://testnet.binance.vision');if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    const signature=url.searchParams.get('signature');url.searchParams.delete('signature');assert.equal(signature,createHmac('sha256',secret).update(url.searchParams.toString()).digest('hex'));assert.equal(new Headers(options?.headers).get('X-MBX-APIKEY'),key);
    if(url.pathname==='/api/v3/account'){assert.equal(options?.method,'GET');return Response.json({canTrade:true,permissions:['SPOT'],balances:[]});}
    if(url.pathname==='/api/v3/order'){assert.equal(url.searchParams.get('type'),'STOP_LOSS');assert.equal(url.searchParams.get('trailingDelta'),'50');assert.equal(url.searchParams.has('quoteOrderQty'),false);assert.equal(options?.method,'POST');return Response.json({orderId:1});}
    throw new Error('Unexpected endpoint');};
  try{const b=new Binance({apiKey:key,apiSecret:secret,environment:'testnet'});await b.account();assert.equal(calls.filter(c=>c.pathname==='/api/v3/order').length,0);await b.place({symbol:'BTCUSDT',side:'BUY',type:'STOP_LOSS',quantity:'0.01',trailingDelta:'50',newClientOrderId:'fixture'});assert.equal(calls.length,3);}finally{globalThis.fetch=original;}
});
test('Binance errors never expose upstream secret-bearing messages; unknown outcomes are ambiguous',async()=>{
  const original=globalThis.fetch;globalThis.fetch=async input=>{if(new URL(String(input)).pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});return Response.json({code:-1007,msg:'sensitive upstream content'},{status:504});};
  try{const b=new Binance({apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64),environment:'real'});await assert.rejects(()=>b.place({symbol:'BTCUSDT'}),e=>e instanceof BinanceError&&e.ambiguous&&!e.message.includes('sensitive'));}finally{globalThis.fetch=original;}
});
test('market changes use public hourly candles and the Chile 10:29–18:00 window',async()=>{
  const original=globalThis.fetch;globalThis.fetch=async(input,options)=>{const url=new URL(String(input));assert.equal(new Headers(options?.headers).has('X-MBX-APIKEY'),false);if(url.pathname==='/api/v3/ticker/price')return Response.json({symbol:'BTCUSDT',price:'172'});assert.equal(url.pathname,'/api/v3/klines');if(url.searchParams.get('interval')==='1m')return Response.json([[0,'100','101','90','100'],[1,'100','101','95','99']]);assert.equal(url.searchParams.get('interval'),'1h');assert.equal(url.searchParams.get('limit'),'73');return Response.json(Array.from({length:73},(_,i)=>[i,String(100+i),String(100+i),String(100+i),String(100+i)]));};
  try{const gateway=new Binance({apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64),environment:'real'});const changes=await gateway.changes('BTCUSDT');assert.equal(changes.h12,'7.50');assert.equal(changes.h24,'16.22');assert.equal(changes.h48,'38.71');assert.equal(changes.h72,'72.00');assert.equal(await gateway.sessionChange('BTCUSDT'),'-1.00');assert.deepEqual(await gateway.sessionStats('BTCUSDT'),{change:'-1.00',distanceToLow:'10.00'});}finally{globalThis.fetch=original;}
});
test('Chile market window is live only from 10:29 until 18:00 and otherwise keeps the last close',()=>{
  const concise=({day,live}:ReturnType<typeof sessionWindow>)=>({day,live});
  assert.deepEqual(concise(sessionWindow(new Date('2026-10-05T12:00:00Z'))),{day:'2026-10-04',live:false});
  assert.deepEqual(concise(sessionWindow(new Date('2026-10-05T14:00:00Z'))),{day:'2026-10-05',live:true});
  assert.deepEqual(concise(sessionWindow(new Date('2026-10-05T22:00:00Z'))),{day:'2026-10-05',live:false});
});
test('a configured opening is measured in Chile and rolls over at that minute',()=>{
  assert.ok(isMarketOpeningTime('11:30'));
  for(const invalid of ['11:60','8:30','18:00','11:30:00'])assert.equal(isMarketOpeningTime(invalid),false);
  const before=sessionWindow(new Date('2026-10-05T14:29:59Z'),'11:30');
  const at=sessionWindow(new Date('2026-10-05T14:30:00Z'),'11:30');
  assert.equal(before.day,'2026-10-04');
  assert.equal(before.live,false);
  assert.equal(at.live,true);
  assert.equal(new Date(at.start).toISOString(),'2026-10-05T14:30:00.000Z');
  assert.equal(new Date(at.end).toISOString(),'2026-10-05T21:00:00.000Z');
  const spring=sessionWindow(new Date('2026-09-06T10:00:00Z'),'00:15');
  assert.equal(new Date(spring.start).toISOString(),'2026-09-06T04:00:00.000Z');
});
test('session candles honor the configured opening and retain the low across batches',async context=>{
  const window=sessionWindow(new Date('2025-10-06T22:00:00Z'),'00:30');
  const calls:Array<[number,number]>=[];
  context.mock.method(globalThis,'fetch',async(input:unknown)=>{
    const query=new URL(String(input)).searchParams;
    const from=Number(query.get('startTime')),end=Number(query.get('endTime'));
    calls.push([from,end]);
    return calls.length===1?Response.json([[from,'100','105','90','105']]):Response.json([[from,'105','109','98','108']]);
  });
  const gateway=new Binance({apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64),environment:'real'});
  assert.deepEqual(await gateway.sessionStats('BTCUSDT',window),{change:'8.00',distanceToLow:'20.00'});
  const next=window.start+1000*60_000;
  assert.deepEqual(calls,[[window.start,next-1],[next,window.end-1]]);
});
test('encrypted credentials survive restart and reject tampering',()=>{
  const dir=mkdtempSync(join(tmpdir(),'spot-vault-test-'));
  try{const c={apiKey:'testKeyOnly',apiSecret:'testSecretOnly',environment:'testnet' as const};const v=new Vault(dir);const encrypted=v.encrypt(c);assert.equal(encrypted.includes(c.apiSecret),false);assert.deepEqual(new Vault(dir).decrypt(encrypted),c);const damaged=Buffer.from(encrypted,'base64');damaged[30]^=1;assert.throws(()=>v.decrypt(damaged.toString('base64')));}finally{for(const file of readdirSync(dir))rmSync(join(dir,file));rmdirSync(dir);}
});
