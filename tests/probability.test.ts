import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateProbability, classification, ProbabilityReader, probabilitySession, sessionStart, shiftDay } from '../server/probability';
import { Store } from '../server/store';

test('stable previews keep minute freshness and archive quarters, score changes and final',()=>{
  const store=new Store(':memory:');
  try{
    const day='2026-10-07',start=sessionStart(day);
    const preview=(minute:number)=>({...calculateProbability('BTCUSDT',day,[1,1,1,1,1],new Date(start-3600000+minute*60000)),provisional:true});
    const count=()=>store.db.prepare('SELECT COUNT(*) AS n FROM probability_history').get()!.n;
    for(let minute=0;minute<60;minute++)store.saveProbability(preview(minute));
    assert.equal(count(),4);
    assert.deepEqual(store.probability('BTCUSDT',day),preview(59));
    const changed={...preview(60),probabilidad:80,calculatedAt:new Date(start-1000).toISOString()};
    store.saveProbability(changed);
    assert.equal(count(),5);
    const final={...preview(60),provisional:false};
    store.saveProbability(final);
    store.saveProbability(preview(57));
    assert.equal(count(),6);
    assert.deepEqual(store.probability('BTCUSDT',day),final);
  }finally{store.close();}
});

test('specified adjustments and compounded returns',()=>{
  const result=calculateProbability('BTCUSDT','2026-10-07',[4,1,0,-2.2,-3.8]);
  assert.equal(result.probabilidad,87);assert.equal(result.clasificacion,'MUY FAVORABLE');
  assert.ok(Math.abs(result.retorno_3d-(-5.9164))<1e-9);assert.equal(result.racha_roja,2);assert.equal(result.movimiento_fuerte_5d,true);
  assert.equal(calculateProbability('X','2026-10-07',[1,1,1,1,1]).probabilidad,61);
  assert.equal(calculateProbability('X','2026-10-07',[4,1,-2,-2,-3]).probabilidad,90);
  assert.equal(calculateProbability('X','2026-10-07',[-1,-1,-1,-1,-1,-1]).racha_roja,6);
  assert.throws(()=>calculateProbability('X','2026-10-07',[1,2]),/5 sesiones/);
});
test('all visual category boundaries',()=>{
  for(const [value,label] of [[40,'DÉBIL'],[59,'DÉBIL'],[60,'NORMAL'],[71,'NORMAL'],[72,'FAVORABLE'],[79,'FAVORABLE'],[80,'MUY FAVORABLE'],[90,'MUY FAVORABLE']] as const)assert.equal(classification(value),label);
});
test('10:30 boundary and DST use Santiago calendar sessions',()=>{
  const start=sessionStart('2026-10-07');assert.equal(probabilitySession(new Date(start-90*60_000-1)),'2026-10-07');assert.equal(probabilitySession(new Date(start-90*60_000)),'2026-10-07');assert.equal(probabilitySession(new Date(start-1)),'2026-10-07');assert.equal(probabilitySession(new Date(start)),'2026-10-07');
  assert.equal((sessionStart('2026-09-06')-sessionStart('2026-09-05'))/3_600_000,23);
  assert.equal((sessionStart('2026-04-05')-sessionStart('2026-04-04'))/3_600_000,25);
});

test('17:00 switches to tomorrow and preserves that target through midnight, weekends and DST',()=>{
  for(const day of ['2026-10-08','2026-10-09','2026-12-31','2026-09-05','2026-04-04']){
    const next=shiftDay(day,1),at17=sessionStart(day)+6.5*3_600_000;
    assert.equal(probabilitySession(new Date(at17-1)),day);
    assert.equal(probabilitySession(new Date(at17)),next);
    assert.equal(probabilitySession(new Date(sessionStart(next)-2*3_600_000)),next);
    assert.equal(probabilitySession(new Date(sessionStart(next))),next);
  }
});

test('tomorrow preview refreshes after 17:00, persists across midnight, and finalizes only at its 10:30',async()=>{
  const store=new Store(':memory:');try{
    const day='2026-10-08',next=shiftDay(day,1),at17=sessionStart(day)+6.5*3_600_000;
    let calls=0;
    const request:typeof fetch=async(input)=>{
      calls++;const query=new URL(String(input)).searchParams,from=Number(query.get('startTime')),to=Number(query.get('endTime'));
      const step=query.get('interval')==='1m'?60_000:1_800_000,rows=[];
      for(let t=from;t<=to&&rows.length<1000;t+=step)rows.push([t,'100','105','95',step===60_000?'96':'101','1',t+step-1]);
      return new Response(JSON.stringify(rows));
    };
    const reader=new ProbabilityReader(store,request);
    const today=await reader.get('BTCUSDT',new Date(at17-1));assert.equal(today.fecha_sesion,day);assert.equal(today.provisional,false);
    const tomorrow=await reader.get('BTCUSDT',new Date(at17));assert.equal(tomorrow.fecha_sesion,next);assert.equal(tomorrow.provisional,true);assert.equal(tomorrow.dataThrough,new Date(at17).toISOString());
    const firstCalls=calls;assert.deepEqual(await reader.get('BTCUSDT',new Date(at17+40_000)),tomorrow);assert.equal(calls,firstCalls);
    const updated=await reader.get('BTCUSDT',new Date(at17+60_000));assert.equal(updated.fecha_sesion,next);assert.equal(updated.retorno_1d,-4);assert.ok(calls>firstCalls);
    const overnight=await new ProbabilityReader(store,request).get('BTCUSDT',new Date(sessionStart(next)-10*3_600_000));assert.equal(overnight.fecha_sesion,next);assert.equal(overnight.provisional,true);
    const final=await reader.get('BTCUSDT',new Date(sessionStart(next)));assert.equal(final.fecha_sesion,next);assert.equal(final.provisional,false);
    assert.equal(store.probability('BTCUSDT',day)?.provisional,false);assert.equal(store.probability('BTCUSDT',next)?.provisional,false);
  }finally{store.close();}
});
function mockHistory(day:string,missing=false){
  let calls=0;
  const request:typeof fetch=async(input)=>{
    calls++;const url=new URL(String(input));assert.equal(url.searchParams.get('interval'),'30m');
    const from=Number(url.searchParams.get('startTime')),to=Number(url.searchParams.get('endTime'));const rows=[];
    for(let time=from;time<=to&&rows.length<1000;time+=1_800_000){if(missing&&time===sessionStart(shiftDay(day,-2)))continue;rows.push([time,'100','105','99','101','1',time+1_800_000-1]);}
    return new Response(JSON.stringify(rows),{status:200});
  };return {request,calls:()=>calls};
}
test('reader deduplicates by symbol, persists calculation and reuses after restart',async()=>{
  const store=new Store(':memory:');try{
    const day='2026-10-07',history=mockHistory(day),reader=new ProbabilityReader(store,history.request),now=new Date(sessionStart(day));
    const [a,b]=await Promise.all([reader.get('BTCUSDT',now),reader.get('BTCUSDT',now)]);
    assert.deepEqual(a,b);assert.equal(history.calls(),1);assert.equal(a.fecha_sesion,day);assert.equal(a.probabilidad,61);
    assert.deepEqual(store.probability('BTCUSDT',day),a);
    const restarted=new ProbabilityReader(store,async()=>{throw new Error('Must use persisted calculation');});assert.deepEqual(await restarted.get('BTCUSDT',now),a);
  }finally{store.close();}
});
test('missing session data never saves a fabricated probability',async()=>{
  const store=new Store(':memory:');try{const day='2026-10-07',history=mockHistory(day,true);const reader=new ProbabilityReader(store,history.request);await assert.rejects(()=>reader.get('BTCUSDT',new Date(sessionStart(day))),/faltan velas/);assert.equal(store.probability('BTCUSDT',day),undefined);}finally{store.close();}
});
test('reader extends history to find the entire negative streak',async()=>{
  const store=new Store(':memory:');try{
    const day='2026-10-07';let calls=0;
    const request:typeof fetch=async(input)=>{calls++;const query=new URL(String(input)).searchParams;const from=Number(query.get('startTime')),to=Number(query.get('endTime'));const rows=[];for(let t=from;t<=to&&rows.length<1000;t+=1_800_000)rows.push([t,'100','101','98',t>=sessionStart(shiftDay(day,-7))?'99':'101','1',t+1_800_000-1]);return new Response(JSON.stringify(rows));};
    const result=await new ProbabilityReader(store,request).get('BTCUSDT',new Date(sessionStart(day)));
    assert.equal(result.racha_roja,7);assert.equal(calls,2);
  }finally{store.close();}
});
test('today preview updates each minute, survives restart, and becomes definitive at 10:30',async()=>{
  const store=new Store(':memory:');try{
    const day='2026-10-07',start=sessionStart(day);let calls=0;
    const request:typeof fetch=async(input)=>{
      calls++;const query=new URL(String(input)).searchParams,from=Number(query.get('startTime')),to=Number(query.get('endTime'));
      const step=query.get('interval')==='1m'?60_000:1_800_000;const rows=[];
      for(let t=from;t<=to&&rows.length<1000;t+=step)rows.push([t,'100','105','95',step===60_000&&to<start-89*60_000?'96':'101','1',t+step-1]);
      return new Response(JSON.stringify(rows));
    };
    const reader=new ProbabilityReader(store,request),firstTime=new Date(start-89*60_000);
    const first=await reader.get('BTCUSDT',firstTime);
    assert.equal(first.fecha_sesion,day);assert.equal(first.provisional,true);assert.equal(first.retorno_1d,-4);assert.equal(first.probabilidad,80);assert.equal(first.dataThrough,firstTime.toISOString());assert.equal(calls,2);
    assert.deepEqual(await reader.get('BTCUSDT',new Date(firstTime.getTime()+40_000)),first);assert.equal(calls,2);
    const restarted=new ProbabilityReader(store,request);assert.deepEqual(await restarted.get('BTCUSDT',firstTime),first);assert.equal(calls,2);
    const second=await reader.get('BTCUSDT',new Date(start-88*60_000));assert.equal(second.probabilidad,61);assert.equal(second.provisional,true);assert.equal(calls,3);
    const final=await reader.get('BTCUSDT',new Date(start));assert.equal(final.provisional,false);assert.equal(final.dataThrough,new Date(start).toISOString());assert.equal(final.probabilidad,61);assert.equal(calls,4);
    assert.deepEqual(await reader.get('BTCUSDT',new Date(start+60_000)),final);assert.equal(calls,4);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM probability_history').get()!.n,3);
    // A delayed preview must never overwrite the final session result.
    store.saveProbability(first);assert.deepEqual(store.probability('BTCUSDT',day),final);
  }finally{store.close();}
});
test('missing minute data does not replace an existing preview',async()=>{
  const store=new Store(':memory:');try{
    const day='2026-10-07',now=new Date(sessionStart(day)-89*60_000);
    const reader=new ProbabilityReader(store,async()=>new Response('[]'));
    await assert.rejects(()=>reader.get('BTCUSDT',now),/estimación por minuto/);assert.equal(store.probability('BTCUSDT',day),undefined);
  }finally{store.close();}
});
