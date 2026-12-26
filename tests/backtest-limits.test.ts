import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runBacktest, simulateBacktestDay } from '../server/backtest';
import { BacktestHistoryCache } from '../server/backtest-history-cache';
import { optimizationPlan, OptimizationJobs, runOptimization } from '../server/backtest-optimization';
import { BacktestWorkQueue, BacktestQueueFullError } from '../server/backtest-work';
import { OptimizationFiles, OPTIMIZATION_FILES_MARKER, OPTIMIZATION_FILES_PREFIX } from '../server/optimization-files';
import { BackgroundGate } from '../server/trading-priority';
import { optimizationJobProgress, type OptimizationJob, type OptimizationRequest } from '../shared/backtest-optimization';
import { BacktestBudgetError, estimateBacktestWork, estimateOptimizationWork } from '../shared/backtest-work';
import type { BotConfig } from '../shared/types';
import { localApi } from './helpers/local-api';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
const optimizationConfig:OptimizationRequest['config']={...config,symbol:'LIMITSOPTUSDT'};
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function until(predicate:()=>boolean,timeout=3000){
  const deadline=Date.now()+timeout;
  while(!predicate()){
    if(Date.now()>deadline)throw new Error('Fixture did not progress');
    await delay(5);
  }
}

test('work estimates account for selected days, samples, warmup, symbols and combinations before starting',()=>{
  const loop:BotConfig={...config,loop:true,nearLow:{lookbackMinutes:60,distancePercent:2}};
  const single=estimateBacktestWork({config:loop,dateFrom:'2026-10-02',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:10',includeWeekends:false});
  assert.equal(single.days,2);assert.equal(single.samples,20);assert.equal(single.warmupSamples,7200);assert.equal(single.work,7220);
  assert.equal(single.combinations,1);assert.equal(single.symbols,1);assert.equal(single.limit,25_000_000);assert.equal(single.withinLimit,true);
  assert.equal(estimateBacktestWork({config:loop,dateFrom:'2026-10-02',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:10',includeWeekends:true}).days,4);
  assert.equal(estimateBacktestWork({config:{...loop,nearLow:{lookbackMinutes:60,distancePercent:2,mode:'manual',initialPrice:'100'}},dateFrom:'2026-10-02',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:10',includeWeekends:false}).warmupSamples,0);

  const estimate=estimateOptimizationWork({config:optimizationConfig,dateFrom:'2026-10-02',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:10',includeWeekends:false,variations:{entryTrailingPercent:[.5,1],exitPercent:[1,2,3]},exitModes:['stop','trailing'],symbols:['BTCUSDT','ETHUSDT']});
  assert.equal(estimate.days,2);assert.equal(estimate.combinations,12);assert.equal(estimate.symbols,2);assert.equal(estimate.work,estimate.samples*estimate.combinations*estimate.symbols);
  const large={config:optimizationConfig,dateFrom:'2020-01-01',dateTo:'2026-10-01',startTime:'10:30:00',endTime:'22:30:00',includeWeekends:true,variations:{entryTrailingPercent:[.5,1]},exitModes:['trailing']};
  assert.equal(estimateOptimizationWork(large).withinLimit,false);
  assert.equal(estimateOptimizationWork({...large,exportOnly:true}).withinLimit,true);
});

test('simple backtests reject a global work budget before requesting history',async()=>{
  let calls=0;
  await assert.rejects(runBacktest({config,dateFrom:'2018-11-08',dateTo:'2026-10-08',startTime:'10:30:00',endTime:'22:30:00',includeWeekends:true},async()=>{calls++;throw new Error('Must not request data');}),(error:unknown)=>error instanceof BacktestBudgetError&&error.code==='BACKTEST_BUDGET_EXCEEDED'&&/presupuesto de trabajo/.test(error.message)&&/límite/.test(error.message));
  assert.equal(calls,0);
});

test('the simulation queue is serial, bounded, cancellable while waiting and stops active work',async()=>{
  const queue=new BacktestWorkQueue(2);
  let releaseFirst!:()=>void;
  const first=queue.run(undefined,async()=>{await new Promise<void>(resolve=>{releaseFirst=resolve;});return 1;});
  assert.equal(queue.activeCount,1);
  const waitingController=new AbortController();
  const cancelled=queue.run(waitingController.signal,async()=>2);
  assert.equal(queue.queuedCount,1);
  waitingController.abort(new DOMException('Prueba cancelada','AbortError'));
  await assert.rejects(cancelled,(error:unknown)=>error instanceof Error&&error.name==='AbortError');
  assert.equal(queue.queuedCount,0);
  const second=queue.run(undefined,async()=>3);
  const third=queue.run(undefined,async()=>4);
  assert.equal(queue.queuedCount,2);
  await assert.rejects(queue.run(undefined,async()=>5),(error:unknown)=>error instanceof BacktestQueueFullError&&error.code==='BACKTEST_QUEUE_FULL'&&/demasiadas pruebas en cola/.test(error.message));
  releaseFirst();assert.equal(await first,1);assert.equal(await second,3);assert.equal(await third,4);
  assert.equal(queue.activeCount,0);assert.equal(queue.queuedCount,0);

  const stopping=new BacktestWorkQueue(2);
  let activeAborted=false;
  const active=stopping.run(undefined,async signal=>{
    await new Promise<void>((_,reject)=>{
      signal.addEventListener('abort',()=>{activeAborted=true;reject(signal.reason);},{once:true});
    });
  });
  const queued=stopping.run(undefined,async()=>1);
  await turn();
  stopping.stop();
  await assert.rejects(active,/abort/i);await assert.rejects(queued,/abort/i);
  assert.equal(activeAborted,true);
  await assert.rejects(stopping.run(undefined,async()=>2),/abort/i);
});

test('progress never reports complete while active or after an error, and completed jobs reach 100%',async()=>{
  for(const status of ['queued','running','failed','cancelled'] as const){
    for(const completedUnits of [0,5,9,10]){
      const progress=optimizationJobProgress({status,completedUnits,totalUnits:10});
      assert.ok(progress.value<10,`${status} ${completedUnits} value`);
      assert.ok(progress.percent<100,`${status} ${completedUnits} percent`);
    }
  }
  assert.equal(optimizationJobProgress({status:'completed',completedUnits:10,totalUnits:10}).percent,100);
  assert.equal(optimizationJobProgress({status:'completed',completedUnits:10,totalUnits:10}).value,10);
  assert.equal(optimizationJobProgress({status:'running',completedUnits:10,totalUnits:10,exportOnly:true}).preparing,true);
  assert.equal(optimizationJobProgress({status:'failed',completedUnits:10,totalUnits:10}).preparing,false);

  const jobs=new OptimizationJobs(async()=>Response.json([]));
  try{
    const accepted=jobs.create({config:optimizationConfig,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{entryTrailingPercent:[.5,1]},exitModes:['trailing'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'});
    await until(()=>!['queued','running'].includes(jobs.get(accepted.id).status));
    const failed=jobs.get(accepted.id);
    assert.equal(failed.status,'failed');assert.equal(failed.completedUnits,failed.totalUnits);
    assert.ok(optimizationJobProgress(failed).value<failed.totalUnits);
    assert.ok(optimizationJobProgress(failed).percent<100);
    assert.match(failed.error??'',/ningún día con historial completo/);
    assert.throws(()=>jobs.get('missing'),/Búsqueda no encontrada.*reiniciarse.*caché local de velas.*no se reanudan automáticamente/is);
  }finally{await jobs.stop();}
});

test('simple backtest HTTP responses expose queue limits, budget errors and client disconnect cancellation',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session'),auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const large=await api.call('/backtest','POST',{config,dateFrom:'2018-11-08',dateTo:'2026-10-08',startTime:'10:30:00',endTime:'22:30:00',includeWeekends:true},auth);
    assert.equal(large.status,422);assert.equal(large.body.code,'BACKTEST_BUDGET_EXCEEDED');assert.match(large.body.error,/presupuesto de trabajo/);
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}

  let fetchCount=0,abortedFetches=0;
  const hanging:typeof fetch=async(_input,init)=>{
    fetchCount++;
    const signal=init?.signal;
    return new Promise<Response>((_,reject)=>{
      const abort=()=>{abortedFetches++;reject(new DOMException('aborted','AbortError'));};
      if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
    });
  };
  const busy=await localApi({externalResponse:hanging});
  try{
    const session=await busy.call('/session'),auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const body={config,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:03',includeWeekends:false};
    const firstController=new AbortController();
    const first=busy.call('/backtest','POST',body,auth,firstController.signal).catch(error=>error);
    await until(()=>fetchCount===1);
    const secondController=new AbortController(),thirdController=new AbortController();
    const second=busy.call('/backtest','POST',body,auth,secondController.signal).catch(error=>error);
    const third=busy.call('/backtest','POST',body,auth,thirdController.signal).catch(error=>error);
    await delay(100);
    const fourth=await busy.call('/backtest','POST',body,auth);
    assert.equal(fourth.status,429);assert.equal(fourth.body.code,'BACKTEST_QUEUE_FULL');assert.match(fourth.body.error,/demasiadas pruebas en cola/);
    assert.equal(fetchCount,1);
    firstController.abort();
    await until(()=>fetchCount===2);
    assert.equal(abortedFetches,1);
    secondController.abort();
    await until(()=>fetchCount===3);
    assert.equal(abortedFetches,2);
    thirdController.abort();
    await Promise.allSettled([first,second,third]);
    await until(()=>abortedFetches===3);
    assert.equal(busy.outbound.length,3);
  }finally{await busy.close();}
});

test('simple backtest cancellation aborts shared downloads without canceling other consumers',async()=>{
  const start=Date.parse('2026-10-05T13:30:00Z');
  let release!:()=>void,started!:()=>void,fetches=0,aborted=false;
  const entered=new Promise<void>(resolve=>{started=resolve;});
  const rows=[100,99,100,101].map((price,index)=>[start+index*1000,String(price),String(price),String(price),String(price),'1',start+index*1000+999]);
  const fetcher:typeof fetch=async(_input,init)=>{
    fetches++;
    return new Promise<Response>((resolve,reject)=>{
      const signal=init?.signal;
      const abort=()=>{aborted=true;reject(new DOMException('aborted','AbortError'));};
      signal?.addEventListener('abort',abort,{once:true});
      started();
      void new Promise<void>(done=>{release=done;}).then(()=>{signal?.removeEventListener('abort',abort);resolve(Response.json(rows));});
    });
  };
  const request={config,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:04',includeWeekends:false};
  const cache=new BacktestHistoryCache();
  const controller=new AbortController();
  const cancelled=runBacktest(request,fetcher,cache,undefined,controller.signal);
  const kept=runBacktest(request,fetcher,cache,undefined);
  await entered;
  controller.abort();
  await assert.rejects(cancelled,/abort/i);
  assert.equal(aborted,false);
  release();
  const result=await kept;
  assert.equal(fetches,1);assert.equal(result.days.length,1);
});

test('priority pauses activated mid-day resume with identical numeric output and cancellation interrupts the wait',async()=>{
  const start=Date.parse('2026-10-05T13:30:00Z');
  const rows=[100,99,100,101,100,98,99,100].map((price,index)=>[start+index*1000,String(price),String(price),String(price),String(price),'1',start+index*1000+999]);
  const fetcher:typeof fetch=async()=>Response.json(rows);
  const request={config,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false};
  const reference=await runBacktest(request,fetcher);
  let paused=false,first=true;
  const gate=new BackgroundGate(()=>({paused}),2);
  const delaying:typeof fetch=async(input,init)=>{const response=await fetcher(input,init);if(first){first=false;paused=true;}return response;};
  let resolved=false;
  const gated=runBacktest(request,delaying,undefined,gate.wait).then(result=>{resolved=true;return result;});
  await until(()=>paused);
  await delay(20);
  assert.equal(resolved,false);
  paused=false;
  const result=await gated;
  assert.deepEqual(result.days,reference.days);assert.deepEqual(result.summary,reference.summary);

  paused=true;first=true;
  const controller=new AbortController();
  let waitSignal:AbortSignal|undefined;
  const waiting=runBacktest(request,fetcher,undefined,(signal)=>{waitSignal=signal;return gate.wait(signal);},controller.signal);
  await until(()=>waitSignal!==undefined);
  assert.equal(waitSignal,controller.signal);
  controller.abort();
  await assert.rejects(waiting,/abort/i);

  const preAborted=new AbortController();preAborted.abort();
  assert.throws(()=>simulateBacktestDay(config,[],'2026-10-05',start,start+1000,[],0,preAborted.signal),/abort/i);
});

test('cancellation during simulation stops before processing later rows',()=>{
  const start=Date.parse('2026-10-05T13:30:00Z');
  const row=(second:number,price:number)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999});
  const rows=[row(0,100),row(1,99),row(2,100)];
  const controller=new AbortController();
  Object.defineProperty(rows,Symbol.iterator,{value:function*(){yield rows[0]!;controller.abort();yield rows[1]!;yield rows[2]!;}});
  assert.throws(()=>simulateBacktestDay(config,rows,'2026-10-05',start,start+3000,[],0,controller.signal),/abort/i);
});

test('optimization file temp directories remove or clean only after verifying their ownership marker',async()=>{
  const fixture:OptimizationRequest={config:optimizationConfig,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{exitPercent:[1,2]},exitModes:['trailing'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'};
  const history:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json([100,99,100,101,100,100,100,100].map((price,index)=>[start+index*1000,String(price),String(price),String(price),String(price),'1',start+index*1000+999]));};
  const result=await runOptimization(optimizationPlan(fixture),new AbortController().signal,()=>{},history);
  const job:OptimizationJob={id:'fixture',status:'running',completedUnits:1,totalUnits:1,combinations:2,createdAt:new Date().toISOString()};
  const root=await mkdtemp(join(tmpdir(),'spot-export-ownership-'));
  try{
    const files=await OptimizationFiles.create(result,job,new AbortController().signal,root);
    const [directory]=await readdir(root);
    assert.ok(directory.startsWith(OPTIMIZATION_FILES_PREFIX));
    const markerPath=join(root,directory,OPTIMIZATION_FILES_MARKER);
    const marker=JSON.parse(await readFile(markerPath,'utf8'));
    assert.equal(marker.directory,directory);assert.match(marker.owner,/^[a-f0-9-]{36}$/);assert.equal(marker.files.length,1);
    const ownedFile=join(root,directory,marker.files[0]);
    await assert.doesNotReject(()=>readFile(ownedFile));
    await writeFile(markerPath,JSON.stringify({...marker,owner:'someone-else'}));
    await assert.rejects(files.remove(),/propietario|pertenece/i);
    assert.ok((await readdir(join(root,directory))).includes(marker.files[0]));

    const foreign=`${OPTIMIZATION_FILES_PREFIX}foreign`;
    await mkdir(join(root,foreign));await writeFile(join(root,foreign,'keep.txt'),'unrelated');
    await OptimizationFiles.cleanupOrphans(root,{maxAgeMs:0,now:()=>Date.now()+1000});
    assert.ok((await readdir(root)).includes(foreign));
    assert.equal((await readFile(join(root,foreign,'keep.txt'),'utf8')),'unrelated');
    assert.ok((await readdir(root)).includes(directory),'a marker with a different owner must not be cleaned');
    assert.ok((await readdir(join(root,directory))).includes(marker.files[0]));

    const orphan=await OptimizationFiles.create(result,job,new AbortController().signal,root);
    const orphanDirectory=(await readdir(root)).find(name=>name.startsWith(OPTIMIZATION_FILES_PREFIX)&&name!==directory&&name!==foreign);
    assert.ok(orphanDirectory);
    await OptimizationFiles.cleanupOrphans(root,{maxAgeMs:60_000});
    assert.ok((await readdir(root)).includes(orphanDirectory),'fresh directories may belong to another active process');
    await OptimizationFiles.cleanupOrphans(root,{maxAgeMs:0,now:()=>Date.now()+1000});
    assert.equal((await readdir(root)).includes(orphanDirectory),false);
    assert.ok((await readdir(root)).includes(directory));

    const partial=await OptimizationFiles.create(result,job,new AbortController().signal,root);
    const partialDirectory=(await readdir(root)).find(name=>name.startsWith(OPTIMIZATION_FILES_PREFIX)&&name!==directory&&name!==foreign&&name!==orphanDirectory);
    assert.ok(partialDirectory);
    await writeFile(join(root,partialDirectory,'keep.txt'),'unrelated');
    await OptimizationFiles.cleanupOrphans(root,{maxAgeMs:0,now:()=>Date.now()+1000});
    assert.deepEqual((await readdir(join(root,partialDirectory))).sort(),['keep.txt']);
    void orphan;void partial;
  }finally{await rm(root,{recursive:true,force:true});}
});
