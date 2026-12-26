import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/api';
import { BackgroundRead } from '../server/background-read';

test('market snapshot cleanup keeps current keys and lets pending reads finish',async()=>{
  const cache=new BackgroundRead<number>();
  const tick=()=>new Promise<void>(done=>setImmediate(done));
  let finish!:(value:number)=>void;
  cache.read('old-day',async()=>1,60_000);
  cache.read('current-day',async()=>2,60_000);
  cache.read('pending',()=>new Promise(resolve=>{finish=resolve;}),60_000);
  await tick();
  cache.retain(new Set(['current-day']));
  assert.equal(cache.lastReadAt('old-day'),-Infinity);
  assert.equal(cache.read('current-day',async()=>99,60_000).value,2);
  assert.equal(cache.read('pending',async()=>99,60_000).pending,true);
  finish(3);
  await tick();
  assert.equal(cache.read('pending',async()=>99,60_000).value,3);
  cache.retain(new Set(['current-day']));
  assert.equal(cache.lastReadAt('pending'),-Infinity);
});

test('read timeout retries once and recovers while mutation timeout is never resent',async()=>{
  const original=globalThis.fetch;let reads=0,writes=0;
  globalThis.fetch=async(input,init)=>{
    if(String(input)==='/api/session')return Response.json({csrf:'test'});
    if(init?.method==='GET'){if(++reads===1)throw new DOMException('signal timed out','TimeoutError');return Response.json({ok:true});}
    writes++;throw new DOMException('signal timed out','TimeoutError');
  };
  try{assert.deepEqual(await api('/slow-read'),{ok:true});assert.equal(reads,2);await assert.rejects(()=>api('/activations',{ids:['test']}),/Comprueba el estado del robot/);assert.equal(writes,1);}finally{globalThis.fetch=original;}
});

test('persistent read timeout is bounded and translated, and the next poll can recover',async()=>{
  const original=globalThis.fetch;let reads=0,failed=true;
  globalThis.fetch=async(input)=>{if(String(input)==='/api/session')return Response.json({csrf:'test'});reads++;if(failed)throw new DOMException('signal timed out','TimeoutError');return Response.json({ok:true});};
  try{await assert.rejects(()=>api('/slow-read'),/La consulta tardó demasiado.*automáticamente/);assert.equal(reads,2);failed=false;assert.deepEqual(await api('/slow-read'),{ok:true});assert.equal(reads,3);}finally{globalThis.fetch=original;}
});

test('market snapshots return immediately, coalesce pending reads, retain failures and recover independently',async()=>{
  let now=0,loads=0,resolve!:(value:number)=>void;
  const cache=new BackgroundRead<number>(()=>now),load=()=>{loads++;return new Promise<number>(done=>{resolve=done;});},turn=()=>new Promise<void>(done=>setImmediate(done));
  assert.deepEqual(cache.read('slow',load,100),{value:undefined,error:undefined,pending:true});cache.read('slow',load,100);await turn();assert.equal(loads,1);
  cache.read('fast',async()=>42,100);await turn();assert.equal(cache.read('fast',async()=>99,100).value,42);
  resolve(7);await turn();assert.deepEqual(cache.read('slow',load,100),{value:7,error:undefined,pending:false});
  now=101;cache.read('slow',async()=>{throw new DOMException('signal timed out','TimeoutError');},100);await turn();const failed=cache.read('slow',load,100);assert.equal(failed.value,7);assert.match(failed.error!,/consulta tardó demasiado/);assert.equal(failed.pending,false);
  now=202;cache.read('slow',async()=>8,100);await turn();assert.deepEqual(cache.read('slow',load,100),{value:8,error:undefined,pending:false});
  // A new session never reuses a price or probability from the previous session.
  assert.equal(cache.read('next-session',load,100).value,undefined);
});

test('market snapshots bound simultaneous reads and continue after a failure',async()=>{
  const cache=new BackgroundRead<number>(Date.now,2);
  const pending:Array<{resolve:(value:number)=>void;reject:(error:Error)=>void}>=[];
  const load=()=>new Promise<number>((resolve,reject)=>pending.push({resolve,reject}));
  const turn=()=>new Promise<void>(done=>setImmediate(done));
  for(let index=0;index<5;index++)cache.read(String(index),load,100);
  await turn();assert.equal(pending.length,2);
  pending[0].reject(new Error('temporary'));await turn();assert.equal(pending.length,3);
  pending[1].resolve(1);await turn();assert.equal(pending.length,4);
  pending[2].resolve(2);pending[3].resolve(3);await turn();assert.equal(pending.length,5);
  pending[4].resolve(4);await turn();
  assert.match(cache.read('0',load,100).error!,/temporary/);
  assert.equal(cache.read('4',load,100).value,4);
});
