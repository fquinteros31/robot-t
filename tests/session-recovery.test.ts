import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/api';

test('late 401 polls reuse one renewed session even when the CSRF token stays the same',async()=>{
  const original=globalThis.fetch;let sessions=0;const rejected=new Set<string>();let release!:()=>void;
  const renewed=new Promise<void>(resolve=>{release=resolve;});
  globalThis.fetch=async input=>{
    const path=String(input);
    if(path==='/api/session'){sessions++;if(sessions===2)release();return Response.json({csrf:'same-token'});}
    if(path==='/api/warmup')return Response.json({ok:true});
    if(!rejected.has(path)){
      rejected.add(path);if(path==='/api/late')await renewed;
      return Response.json({error:'expired'},{status:401});
    }
    return Response.json({ok:true});
  };
  try{await api('/warmup');assert.deepEqual(await Promise.all([api('/first'),api('/late')]),[{ok:true},{ok:true}]);assert.equal(sessions,2);}finally{globalThis.fetch=original;}
});

test('a rejected stale session token can renew and execute a mutation exactly once',async()=>{
  const original=globalThis.fetch;let sessions=0,requests=0,executions=0;
  globalThis.fetch=async(input,init)=>{
    if(String(input)==='/api/session'){sessions++;return Response.json({csrf:'fresh'});}
    requests++;assert.equal(init?.method,'POST');
    if(requests===1)return Response.json({error:'expired',code:'LOCAL_SESSION_EXPIRED'},{status:403});
    assert.equal(new Headers(init?.headers).get('X-CSRF-Token'),'fresh');executions++;return Response.json({ok:true});
  };
  try{assert.deepEqual(await api('/activations',{ids:['fixture']}),{ok:true});assert.equal(sessions,1);assert.equal(requests,2);assert.equal(executions,1);}finally{globalThis.fetch=original;}
});

test('permission failures and generic 401 mutations are not replayed; LOCAL_SESSION_EXPIRED retries once',async()=>{
  const original=globalThis.fetch;let sessions=0,requests=0;let status=403;let code:string|undefined;
  globalThis.fetch=async input=>{
    if(String(input)==='/api/session'){sessions++;return Response.json({csrf:'fresh'});}
    requests++;return Response.json({error:'denied',...(code?{code}:{})},{status});
  };
  try{
    await assert.rejects(api('/denied',{value:1}),/denied/);assert.equal(requests,1);assert.equal(sessions,0);
    status=401;code=undefined;requests=0;sessions=0;
    await assert.rejects(api('/generic-401',{value:1}),/denied/);assert.equal(requests,1);assert.equal(sessions,0);
    status=401;code='LOCAL_SESSION_EXPIRED';requests=0;sessions=0;
    await assert.rejects(api('/expired',{value:1}),/denied/);assert.equal(requests,2);assert.equal(sessions,1);
  }finally{globalThis.fetch=original;}
});
