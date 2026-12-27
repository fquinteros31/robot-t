import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/api';

test('invalid session data cannot authorize an action and a later valid session recovers',async()=>{
  const original=globalThis.fetch;let valid=false,actions=0;
  globalThis.fetch=async input=>{
    if(String(input)==='/api/session')return Response.json(valid?{csrf:'valid'}:{});
    actions++;return Response.json({ok:true});
  };
  try{
    await assert.rejects(api('/action',{}),/sesión.*inválida/);assert.equal(actions,0);
    valid=true;assert.deepEqual(await api('/action',{}),{ok:true});assert.equal(actions,1);
  }finally{globalThis.fetch=original;}
});

test('HTML service failures have a useful message instead of a JSON parser error',async()=>{
  const original=globalThis.fetch;let requests=0;
  globalThis.fetch=async()=>{requests++;return new Response('<html>Bad gateway</html>',{status:502});};
  try{await assert.rejects(api('/dashboard'),/respuesta inválida.*HTTP 502.*servidor/);assert.equal(requests,1);}finally{globalThis.fetch=original;}
});

test('API errors preserve the server conflict code, status and request ID after translation',async()=>{
  const original=globalThis.fetch;let requests=0;
  globalThis.fetch=async input=>{
    if(String(input)==='/api/session')return Response.json({csrf:'valid'});
    requests++;
    return Response.json({code:'PRESET_CONFLICT',error:'La configuración del robot cambió mientras se editaba. Recarga el robot e inténtalo de nuevo.'},{status:409,headers:{'X-Request-Id':'req-conflict'}});
  };
  try{
    await assert.rejects(api('/presets/x',{revision:0},'PUT'),(error:unknown)=>{
      if(!(error instanceof Error))return false;
      const coded=error as Error&{code?:string;status?:number;requestId?:string};
      return coded.code==='PRESET_CONFLICT'&&coded.status===409&&coded.requestId==='req-conflict'&&/Recarga/.test(error.message);
    });
    assert.equal(requests,1,'a conflict is never retried automatically');
  }finally{globalThis.fetch=original;}
});

test('lost or malformed mutation replies are never replayed and explain uncertain completion',async()=>{
  const original=globalThis.fetch;
  try{
    for(const reply of ['network','json']){
      let requests=0;globalThis.fetch=async()=>{requests++;if(reply==='network')throw new TypeError('Failed to fetch');return new Response('{');};
      await assert.rejects(api('/activations',{ids:['fixture']}),/Comprueba el estado del robot antes de repetir/);
      assert.equal(requests,1);
    }
  }finally{globalThis.fetch=original;}
});

test('a successful empty response and a malformed advisory do not report failed actions',async()=>{
  const original=globalThis.fetch;
  try{
    globalThis.fetch=async()=>new Response(null,{status:204});
    assert.equal(await api('/action',{}),undefined);
    globalThis.fetch=async()=>Response.json({ok:true},{headers:{'X-Spot-Market-Warning':'invalid%'}});
    let warning:string|undefined;
    assert.deepEqual(await api('/action',{},'POST',value=>{warning=value;}),{ok:true});assert.equal(warning,'invalid%');
    globalThis.fetch=async()=>Response.json(null,{status:503});
    await assert.rejects(api('/dashboard'),/HTTP 503/);
  }finally{globalThis.fetch=original;}
});

test('caller cancellation aborts once with AbortError and is not retried as a timeout or network failure',async()=>{
  const original=globalThis.fetch;
  try{
    let started!:()=>void,requests=0;const requestStarted=new Promise<void>(resolve=>{started=resolve;});
    globalThis.fetch=async(input,init)=>{
      if(String(input)==='/api/session')return Response.json({csrf:'valid'});
      requests++;started();
      return new Promise<Response>((_,reject)=>{
        const signal=init?.signal;
        const abort=()=>reject(signal?.reason??new DOMException('aborted','AbortError'));
        if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
      });
    };
    const controller=new AbortController();
    const pending=api('/dashboard',undefined,'GET',undefined,controller.signal);
    await requestStarted;
    controller.abort();
    await assert.rejects(pending,(error:unknown)=>error instanceof Error&&error.name==='AbortError'&&!/tardó demasiado|No se pudo conectar/.test(error.message));
    assert.equal(requests,1);

    const alreadyAborted=new AbortController();alreadyAborted.abort();
    let attempts=0;globalThis.fetch=async()=>{attempts++;return Response.json({});};
    await assert.rejects(api('/dashboard',undefined,'GET',undefined,alreadyAborted.signal),(error:unknown)=>error instanceof Error&&error.name==='AbortError');
    assert.equal(attempts,0);
  }finally{globalThis.fetch=original;}
});
