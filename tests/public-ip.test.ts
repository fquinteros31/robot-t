import test from 'node:test';
import assert from 'node:assert/strict';
import {publicIpReader} from '../server/public-ip';

test('public IP lookup shares requests and never returns expired data after a failure',async()=>{
  let now=1,calls=0;
  const read=publicIpReader(async (url,options)=>{
    assert.equal(url,'https://api.ipify.org?format=json');
    assert.equal(options?.headers,undefined);
    calls++;
    return Response.json({ip:calls===2?'invalid':'203.0.113.10'});
  },()=>now);
  const [first,next]=await Promise.all([read(),read()]);
  assert.deepEqual(first,{ip:'203.0.113.10',checkedAt:1});
  assert.equal(first,next);
  await read();assert.equal(calls,1);
  now+=6000;
  await assert.rejects(read(),/IPv4/);
  assert.equal((await read()).checkedAt,now);
  assert.equal(calls,3);
});
