import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { OptimizationJobs } from '../server/backtest-optimization';
import { BacktestWorkQueue } from '../server/backtest-work';
import { OPTIMIZATION_FILES_MARKER } from '../server/optimization-files';
import { localApi } from './helpers/local-api';
import type { OptimizationRequest } from '../shared/backtest-optimization';

const base:OptimizationRequest={
  config:{symbol:'LIFECYCLEUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},
  dateFrom:'2026-10-05',dateTo:'2026-10-06',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,
  variations:{entryTrailingPercent:[.5,1],exitPercent:[1,2]},exitModes:['trailing','stop'],
  costPerSidePercent:0,validationPercent:30,minCompletedTrades:1,criterion:'profit',
};
const oneDay:OptimizationRequest={...base,dateTo:'2026-10-05',validationPercent:0,variations:{exitPercent:[1,2]},exitModes:['trailing']};
const history:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json([100,99,100,104,103,101,100,100].map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
async function until(predicate:()=>boolean|Promise<boolean>,message='Fixture did not progress'){
  const deadline=Date.now()+30_000;
  while(!(await predicate())){if(Date.now()>deadline)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,5));}
}
async function waitTerminal(jobs:OptimizationJobs,id:string){
  await until(()=>!['queued','running'].includes(jobs.progress(id).status));return jobs.get(id);
}

test('snapshot separates active plans from terminal results and releases the plan at completion',async()=>{
  let releaseFetch!:()=>void;const gate=new Promise<void>(resolve=>{releaseFetch=resolve;});
  const jobs=new OptimizationJobs(async(input,init)=>{await gate;return history(input,init);});
  try{
    const accepted=jobs.create(base);
    await until(()=>jobs.progress(accepted.id).status==='running');
    const active=jobs.memorySnapshot();
    assert.equal(active.activeJobs,1);assert.equal(active.terminalJobs,0);
    assert.ok(active.planBytes>0);assert.equal(active.activePlanBytes,active.planBytes);assert.equal(active.resultBytes,0);assert.equal(active.terminalPlanBytes,0);
    const runningProgress=jobs.progress(accepted.id);
    assert.equal(runningProgress.hasResult,false);assert.equal(runningProgress.resultSummary,undefined);assert.equal((runningProgress as {result?:unknown}).result,undefined);
    releaseFetch();
    const done=await waitTerminal(jobs,accepted.id);assert.equal(done.status,'completed',done.error);
    const terminal=jobs.memorySnapshot();
    assert.equal(terminal.activeJobs,0);assert.equal(terminal.terminalJobs,1);
    assert.equal(terminal.planBytes,0,'expanded plan must be released when the job becomes terminal');
    assert.ok(terminal.resultBytes>0);
  }finally{releaseFetch();await jobs.stop();}
});

test('light progress excludes candidates and configs; the full result is fetched once at completion',async()=>{
  const jobs=new OptimizationJobs(history);
  try{
    const done=await waitTerminal(jobs,jobs.create(base).id);assert.equal(done.status,'completed',done.error);
    const progress=jobs.progress(done.id);
    assert.equal(progress.status,'completed');assert.equal(progress.hasResult,true);
    assert.equal(progress.resultSummary?.candidateCount,8);assert.equal(progress.resultSummary?.combinations,8);
    assert.equal((progress as {result?:unknown}).result,undefined);
    const serialized=JSON.stringify(progress);
    assert.equal(serialized.includes('"candidates"'),false);assert.equal(serialized.includes('"config"'),false);
    assert.ok(serialized.length<JSON.stringify(done).length/4,'progress payload must be far smaller than the full result');
    assert.equal(done.result?.candidates.length,8);assert.equal(done.result?.candidates[0].config.symbol,'LIFECYCLEUSDT');
    progress.totalUnits=999999;assert.notEqual(jobs.progress(done.id).totalUnits,999999,'progress must not expose mutable internal state');
  }finally{await jobs.stop();}
});

test('more than ten completed jobs stabilize retained memory and evict the oldest terminal jobs',async()=>{
  const jobs=new OptimizationJobs(history);
  try{
    const ids:string[]=[];
    for(let i=0;i<12;i++){const job=jobs.create(base);ids.push(job.id);assert.equal((await waitTerminal(jobs,job.id)).status,'completed');}
    const afterTwelve=jobs.memorySnapshot();
    assert.equal(afterTwelve.retainedJobs,10);assert.equal(afterTwelve.planBytes,0);
    assert.throws(()=>jobs.get(ids[0]),/Búsqueda no encontrada/);assert.throws(()=>jobs.progress(ids[1]),/Búsqueda no encontrada/);
    assert.equal(jobs.get(ids[11]).status,'completed');
    for(let i=0;i<3;i++){const job=jobs.create(base);assert.equal((await waitTerminal(jobs,job.id)).status,'completed');}
    const afterFifteen=jobs.memorySnapshot();
    assert.equal(afterFifteen.retainedJobs,10);assert.equal(afterFifteen.planBytes,0);assert.equal(afterFifteen.terminalPlanBytes,0);
    assert.ok(afterFifteen.estimatedRetainedBytes<=afterTwelve.estimatedRetainedBytes,'retained estimate must stabilize instead of growing per job');
  }finally{await jobs.stop();}
});

test('late cancellation does not modify a completed job or its result',async()=>{
  const jobs=new OptimizationJobs(history);
  try{
    const done=await waitTerminal(jobs,jobs.create(base).id);assert.equal(done.status,'completed');
    const before=jobs.get(done.id);
    const returned=jobs.cancel(done.id);
    assert.equal(returned.status,'completed');assert.equal(returned.finishedAt,before.finishedAt);
    assert.deepEqual(jobs.get(done.id),before);assert.deepEqual(jobs.cancel(done.id),before);
  }finally{await jobs.stop();}
});

test('cancelling a job queued behind a running job releases its plan and never downloads it',async()=>{
  let reads=0;
  const fetcher:typeof fetch=(_input,init)=>{reads++;return new Promise((_,reject)=>{init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});});};
  const jobs=new OptimizationJobs(fetcher);
  try{
    const first=jobs.create(base);const queued=jobs.create({...base,config:{...base.config,symbol:'QUEUEDLIFEUSDT'}});
    await until(()=>reads===1&&jobs.progress(first.id).status==='running'&&jobs.progress(queued.id).status==='queued');
    assert.equal(jobs.cancel(queued.id).status,'cancelled');
    const afterQueuedCancel=jobs.memorySnapshot();
    assert.equal(afterQueuedCancel.terminalJobs,1,'queued cancellation becomes terminal immediately');
    assert.equal(reads,1);
    jobs.cancel(first.id);
    await until(()=>jobs.memorySnapshot().planBytes===0);
    assert.equal(reads,1);assert.equal(jobs.get(first.id).result,undefined);assert.equal(jobs.get(queued.id).status,'cancelled');
  }finally{await jobs.stop();}
});

test('cancelling while waiting in the shared work queue releases the plan and never downloads',async()=>{
  let reads=0;
  const fetcher:typeof fetch=async(input,init)=>{reads++;return history(input,init);};
  const queue=new BacktestWorkQueue(2);
  const releaseQueue=await queue.acquire();
  const jobs=new OptimizationJobs(fetcher,undefined,undefined,undefined,queue);
  try{
    const job=jobs.create(base);
    await until(()=>jobs.memorySnapshot().activePlanBytes>0&&jobs.progress(job.id).status==='queued');
    assert.equal(jobs.cancel(job.id).status,'cancelled');
    assert.equal(jobs.memorySnapshot().planBytes,0,'queued plan is released without waiting for the shared queue');
    releaseQueue();
    await until(()=>jobs.memorySnapshot().terminalJobs===1);
    assert.equal(reads,0);assert.equal(jobs.get(job.id).status,'cancelled');
  }finally{releaseQueue();await jobs.stop();queue.stop();}
});

test('cancelling during file writing exposes no bundle and cleans its private directory',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-optimization-lifecycle-'));
  let waitCalls=0,writingEntered=false,reads=0;
  const fetcher:typeof fetch=async(input,init)=>{reads++;return history(input,init);};
  const waitForBackground=async(signal?:AbortSignal)=>{
    waitCalls++;
    // Fixture sequence for 1 day / 2 combos: day, fetch, download, 2 candidates,
    // OptimizationFiles.create, then write() — the first write wait is #7.
    if(waitCalls<7)return;
    writingEntered=true;
    await new Promise<void>((_resolve,reject)=>{signal?.addEventListener('abort',()=>reject(signal.reason??new DOMException('aborted','AbortError')),{once:true});});
  };
  const jobs=new OptimizationJobs(fetcher,undefined,waitForBackground,root);
  try{
    const job=jobs.create({...oneDay,exportOnly:true,config:{...oneDay.config,symbol:'WRITEOPTUSDT'}});
    await until(()=>writingEntered);
    assert.equal((await readdir(root)).length,1,'bundle directory exists while writing');
    assert.equal(jobs.cancel(job.id).status,'cancelled');
    await until(()=>jobs.memorySnapshot().planBytes===0);
    await until(()=>readdir(root).then(names=>names.length===0).catch(()=>false),'Writing directory was not cleaned');
    assert.throws(()=>jobs.file(job.id,'guide'),/no están disponibles/);
    assert.equal(reads,1);assert.equal(jobs.progress(job.id).status,'cancelled');
  }finally{await jobs.stop();await rm(root,{recursive:true,force:true});}
});

test('a download admitted before rotation finishes and removal waits for its release',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-optimization-rotation-'));
  const jobs=new OptimizationJobs(history,undefined,undefined,root);
  try{
    const first=await waitTerminal(jobs,jobs.create({...oneDay,exportOnly:true}).id);
    assert.equal(first.status,'completed',first.error);
    const pinned=jobs.acquireFile(first.id,'guide');
    const expected=await readFile(pinned.path,'utf8');
    let evicted=false;
    for(let i=0;i<12&&!evicted;i++){
      const filler=jobs.create(base);assert.equal((await waitTerminal(jobs,filler.id)).status,'completed');
      // The admitted download remains readable before and during rotation.
      assert.equal(await readFile(pinned.path,'utf8'),expected);
      try{jobs.get(first.id);}catch{evicted=true;}
    }
    assert.equal(evicted,true,'oldest terminal job must rotate out');
    assert.equal(await readFile(pinned.path,'utf8'),expected,'admitted download still finishes after eviction');
    pinned.release();
    await until(()=>readdir(root).then(names=>names.length===0).catch(()=>false),'Retired bundle directory was not removed after release');
    assert.equal((await readdir(root)).length,0);
  }finally{await jobs.stop();await rm(root,{recursive:true,force:true});}
});

test('a foreign owner marker is respected, cleanup is retried a bounded number of times and nothing foreign is deleted',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-optimization-foreign-'));
  const jobs=new OptimizationJobs(history,undefined,undefined,root);
  try{
    const first=await waitTerminal(jobs,jobs.create({...oneDay,exportOnly:true}).id);
    assert.equal(first.status,'completed',first.error);
    const guide=jobs.file(first.id,'guide');const directory=dirname(guide.path);
    const markerPath=join(directory,OPTIMIZATION_FILES_MARKER);
    const marker=JSON.parse(await readFile(markerPath,'utf8'));marker.owner=randomUUID();
    await writeFile(markerPath,JSON.stringify(marker));await writeFile(join(directory,'ajeno.txt'),'no borrar');
    // Create fillers one by one until the tampered bundle is evicted; stop as
    // soon as its first cleanup attempt is registered so later creates do not
    // consume maintenance retries.
    for(let i=0;i<12&&jobs.memorySnapshot().pendingCleanups.length===0;i++){
      const filler=jobs.create(base);await waitTerminal(jobs,filler.id);
    }
    await until(()=>jobs.memorySnapshot().pendingCleanups.length===1&&jobs.memorySnapshot().pendingCleanups[0].attempts===1);
    const cleanupId=jobs.memorySnapshot().pendingCleanups[0].cleanupId;
    assert.match(cleanupId,/^[A-Za-z0-9_-]+$/);assert.equal(cleanupId.includes('/'),false);assert.equal(cleanupId.includes('\\'),false);
    assert.equal(await readFile(guide.path,'utf8').then(text=>text.length>0),true);
    assert.equal(await readFile(join(directory,'ajeno.txt'),'utf8'),'no borrar');
    await jobs.retryPendingCleanups();
    assert.deepEqual(jobs.memorySnapshot().pendingCleanups.map(item=>item.attempts),[2]);
    await jobs.retryPendingCleanups();
    assert.deepEqual(jobs.memorySnapshot().pendingCleanups,[],'third failed attempt drops the bounded retry');
    await jobs.retryPendingCleanups();
    assert.equal(await readFile(join(directory,'ajeno.txt'),'utf8'),'no borrar','foreign content survives bounded retries');
    assert.match(await readFile(markerPath,'utf8'),/owner/);
  }finally{await jobs.stop();await rm(root,{recursive:true,force:true});}
});

test('HTTP progress route is light and file download still works through the pinned route',async()=>{
  const api=await localApi({externalResponse:history});
  try{
    const session=await api.call('/session'),auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const accepted=await api.call('/backtest/optimizations','POST',{...oneDay,exportOnly:true},auth);
    assert.equal(accepted.status,202,JSON.stringify(accepted.body));
    const id=accepted.body.id as string;
    let progress:any;
    for(let i=0;i<100;i++){
      const response=await api.call(`/backtest/optimizations/${id}/progress`,'GET',undefined,auth);
      assert.equal(response.status,200,JSON.stringify(response.body));
      progress=response.body;
      if(!['queued','running'].includes(progress.status))break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.equal(progress.status,'completed',JSON.stringify(progress));
    assert.equal(progress.hasResult,false,'export-only jobs expose files, not table candidates');
    assert.equal(JSON.stringify(progress).includes('"candidates"'),false);
    assert.equal(progress.exportFiles?.length,1);
    const missing=await api.call(`/backtest/optimizations/${randomUUID()}/progress`,'GET',undefined,auth);
    assert.equal(missing.status,404);assert.equal(missing.body.code,'OPTIMIZATION_NOT_FOUND');
    const download=await api.call(`/backtest/optimizations/${id}/files/guide`, 'GET', undefined, auth);
    assert.equal(download.status,200);assert.match(String(download.body),/LIFECYCLEUSDT/);
  }finally{await api.close();}
});

test('progress and file reads do not rebuild export files',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-optimization-stable-'));
  const jobs=new OptimizationJobs(history,undefined,undefined,root);
  try{
    const done=await waitTerminal(jobs,jobs.create({...oneDay,exportOnly:true}).id);
    assert.equal(done.status,'completed',done.error);
    const guide=jobs.file(done.id,'guide');
    const before=await stat(guide.path);const entriesBefore=await readdir(dirname(guide.path));
    for(let i=0;i<5;i++){jobs.progress(done.id);jobs.get(done.id);}
    assert.equal((await stat(guide.path)).mtimeMs,before.mtimeMs);assert.equal((await stat(guide.path)).size,before.size);
    assert.deepEqual(await readdir(dirname(guide.path)),entriesBefore);
    assert.deepEqual(jobs.progress(done.id).exportFiles,done.exportFiles);
  }finally{await jobs.stop();await rm(root,{recursive:true,force:true});}
});
