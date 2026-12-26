import test from 'node:test';
import assert from 'node:assert/strict';
import { Binance } from '../server/binance';
test('scheduled opening price reads only the requested second and symbol without account credentials',async()=>{
 const original=globalThis.fetch,at=Date.parse('2026-10-05T13:30:00Z');let calls=0;
 globalThis.fetch=async(input,options)=>{calls++;const url=new URL(String(input));assert.equal(url.pathname,'/api/v3/klines');assert.equal(url.searchParams.get('symbol'),'BTCUSDT');assert.equal(url.searchParams.get('interval'),'1s');assert.equal(url.searchParams.get('startTime'),String(at));assert.equal(url.searchParams.get('endTime'),String(at+999));assert.equal(url.searchParams.get('limit'),'1');assert.equal(new Headers(options?.headers).has('X-MBX-APIKEY'),false);return Response.json([[at,'60000']]);};
 try{const b=new Binance({apiKey:'fixture',apiSecret:'fixture',environment:'real'});assert.equal(await b.openingPrice('BTCUSDT',at), '60000');assert.equal(calls,1);}finally{globalThis.fetch=original;}
});
test('missing, wrong-second and nonpositive opens are never silently replaced with a later price',async()=>{
 const original=globalThis.fetch,at=Date.parse('2026-10-05T13:30:00Z');
 try{for(const rows of [[],[[at+1000,'60000']],[[at,'0']],[[at,'-1']]]){globalThis.fetch=async()=>Response.json(rows);const b=new Binance({apiKey:'fixture',apiSecret:'fixture',environment:'real'});await assert.rejects(()=>b.openingPrice('BTCUSDT',at),/confirmar el open/);}}finally{globalThis.fetch=original;}
});
