import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { optimizationPlan, OptimizationJobs, runOptimization } from '../server/backtest-optimization';
import { OPTIMIZATION_FILES_MARKER, OPTIMIZATION_FILES_PREFIX, OptimizationFiles } from '../server/optimization-files';
import { optimizationResultsCsv, optimizationMarketCsv } from '../shared/optimization-export';
import type { OptimizationJob, OptimizationRequest } from '../shared/backtest-optimization';

const request:OptimizationRequest={config:{symbol:'FILEOPTUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},dateFrom:'2026-10-01',dateTo:'2026-10-11',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:true,variations:{exitPercent:[1,2]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:30,minCompletedTrades:0,criterion:'profit'};
const prices=[100,99,100,104,103,101,100,100];
const history:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json(prices.map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
async function waitFor(jobs:OptimizationJobs,id:string){
  const deadline=Date.now()+30_000;
  while(Date.now()<deadline){
    const job=jobs.get(id);if(!['queued','running'].includes(job.status))return job;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  throw new Error('Fixture job did not finish');
}
test('file-only plan accepts workloads beyond table limit while keeping date, time and combination bounds',()=>{
  const large={...request,dateFrom:'2020-01-01',dateTo:'2026-10-01',endTime:'22:30:00'};
  assert.throws(()=>optimizationPlan(large),/Solo informe .md/);
  assert.ok(optimizationPlan({...large,exportOnly:true}).dates.length>2000);
  assert.throws(()=>optimizationPlan({...large,exportOnly:true,dateFrom:'2010-01-01'}),/95 meses/);
  assert.throws(()=>optimizationPlan({...large,exportOnly:true,startTime:'01:00:00'}),/12 horas/);
  const noMinimum={...request,minCompletedTrades:undefined};assert.equal(optimizationPlan(noMinimum).request.minCompletedTrades,0);
});
test('11-day file job exports the same full-range metrics and global split as the table without returning candidates',async()=>{
  let reads=0;
  const jobs=new OptimizationJobs(async(input,init)=>{reads++;return history(input,init);});
  try{
    const accepted=jobs.create({...request,exportOnly:true});assert.equal(accepted.totalBlocks,2);
    assert.throws(()=>jobs.file(accepted.id,'guide'),/espera/);
    const job=await waitFor(jobs,accepted.id);
    assert.equal(job.status,'completed',job.error);assert.equal(reads,11);
    assert.equal(job.result,undefined);assert.equal(job.currentBlock,2);assert.equal(job.completedUnits,22);
    assert.equal(job.exportSummary?.days,11);assert.equal(job.exportFiles?.length,1);
    assert.equal(JSON.stringify(job).includes('candidates'),false);
    const reference=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history);
    assert.equal(reference.trainingDates.length,7);assert.equal(reference.validationDates.length,4);
    const file=jobs.file(job.id,'guide'),report=await readFile(file.path,'utf8'),blocks=[...report.matchAll(/```csv\n([\s\S]*?)\n```/g)].map(match=>match[1]);
    assert.equal(blocks.length,2);assert.match(file.filename,/\.md$/);const csv=blocks[0];
    assert.equal(csv,optimizationResultsCsv(reference,reference.candidates).replace(/^\uFEFF/,''));
    assert.equal(blocks[1],optimizationMarketCsv(reference).replace(/^\uFEFF/,''));
    const headers=csv.split('\r\n')[0];assert.equal(headers.includes('combinacion_id'),false);assert.equal(headers.includes('json'),false);
    assert.match(file.filename,/FILEOPTUSDT_2026-10-01_a_2026-10-11/);
    for(const exported of job.exportFiles!){const f=jobs.file(job.id,exported.kind);assert.equal((await stat(f.path)).size,exported.bytes);}
    const guide=await readFile(jobs.file(job.id,'guide').path,'utf8');
    assert.match(guide,/Días de selección: 7. Días de comprobación: 4/);assert.match(guide,/acumulado único del rango/);
    assert.equal(blocks[1].split('\r\n').length,12);assert.throws(()=>jobs.file(job.id,'market'),/Archivo no disponible/);assert.throws(()=>jobs.file(job.id,'results'),/Archivo no disponible/);
  }finally{await jobs.stop();}
});
test('missing day is omitted while later complete days produce files with actual day counts',async()=>{
  let reads=0;
  const jobs=new OptimizationJobs(async(input,init)=>{reads++;return reads===2?Response.json([]):history(input,init);});
  try{
    const job=await waitFor(jobs,jobs.create({...request,config:{...request.config,symbol:'FILEMISSINGUSDT'},exportOnly:true}).id);
    assert.equal(job.status,'completed',job.error);assert.equal(reads,11);
    assert.equal(job.exportSummary!.days,10);assert.deepEqual(job.exportSummary!.missingDates,['2026-10-02']);
    assert.equal(job.exportFiles?.length,1);assert.equal(job.result,undefined);
    const report=await readFile(jobs.file(job.id,'guide').path,'utf8'),market=[...report.matchAll(/```csv\n([\s\S]*?)\n```/g)][1][1];assert.equal(market.includes(';2026-10-02;'),false);
    const guide=await readFile(jobs.file(job.id,'guide').path,'utf8');assert.match(guide,/Días analizados: 10/);assert.match(guide,/Días omitidos.*2026-10-02/);
  }finally{await jobs.stop();}
});

test('positive-only files retain the tested count and export only positive full-period rows',async()=>{
  for(const cost of [.1,2]){
    const jobs=new OptimizationJobs(history);
    try{
      const job=await waitFor(jobs,jobs.create({...request,variations:{},exitModes:['trailing','stop'],costPerSidePercent:cost,positiveOnly:true,exportOnly:true}).id);
      assert.equal(job.status,'completed',job.error);
      assert.equal(job.exportSummary!.combinations,2);assert.equal(job.exportSummary!.positiveOnly,true);
      assert.equal(job.exportSummary!.exportedCombinations,cost===.1?1:0);
      const report=await readFile(jobs.file(job.id,'guide').path,'utf8'),csv=[...report.matchAll(/```csv\n([\s\S]*?)\n```/g)][0][1],lines=csv.trim().split(/\r?\n/),headers=lines[0].split(';');
      assert.equal(lines.length,cost===.1?2:1);
      if(lines[1])assert.ok(Number(lines[1].split(';')[headers.indexOf('resultado_total_periodo')])>0);
      const guide=await readFile(jobs.file(job.id,'guide').path,'utf8');assert.match(guide,/estrictamente mayor que 0%/);assert.match(guide,/Se excluyen los totales cero y negativos/);
    }finally{await jobs.stop();}
  }
});
test('an admitted download finishes while removal waits, then the directory is removed once',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-export-pin-'));
  try{
    const result=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history);
    const job:OptimizationJob={id:'fixture',status:'running',completedUnits:1,totalUnits:1,combinations:result.combinations,createdAt:new Date().toISOString()};
    const files=await OptimizationFiles.create(result,job,new AbortController().signal,root);
    const pinned=files.acquire('guide');const expected=await readFile(pinned.path,'utf8');
    let removalsSettled=0;
    const first=files.remove().then(()=>{removalsSettled++;});
    const second=files.remove().then(()=>{removalsSettled++;});
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(removalsSettled,0,'removal must wait for the pinned download');
    assert.equal(files.isRetiring,true);assert.equal(files.pinnedDownloads,1);
    assert.throws(()=>files.acquire('guide'),/Archivo no disponible/,'no new downloads are admitted while retiring');
    assert.equal(await readFile(pinned.path,'utf8'),expected,'admitted download still reads the complete file');
    pinned.release();pinned.release();
    await Promise.all([first,second]);assert.equal(removalsSettled,2,'concurrent removals are serialized onto one cleanup');
    assert.deepEqual(await readdir(root),[]);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('a foreign owner marker is refused and its files are preserved',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-export-foreign-'));
  try{
    const result=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history);
    const job:OptimizationJob={id:'fixture',status:'running',completedUnits:1,totalUnits:1,combinations:result.combinations,createdAt:new Date().toISOString()};
    const files=await OptimizationFiles.create(result,job,new AbortController().signal,root);
    const guide=files.file('guide'),directory=dirname(guide.path),markerPath=join(directory,OPTIMIZATION_FILES_MARKER);
    const marker=JSON.parse(await readFile(markerPath,'utf8'));marker.owner=randomUUID();
    await writeFile(markerPath,JSON.stringify(marker));await writeFile(join(directory,'ajeno.txt'),'no borrar');
    await assert.rejects(files.remove(),/marca de propietario/);
    assert.equal(await readFile(join(directory,'ajeno.txt'),'utf8'),'no borrar');
    assert.match(await readFile(guide.path,'utf8'),/FILEOPTUSDT/);
    assert.match(await readFile(markerPath,'utf8'),/owner/);
    assert.match(files.cleanupId,/^[A-Za-z0-9_-]+$/);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('orphan cleanup respects foreign markers and unrecognized content, removing only fully recognized old bundles',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-export-orphans-'));
  const future=()=>Date.now()+3*24*60*60*1000;
  const bundle=async(name:string,marker:unknown,extra?:string)=>{
    const directory=join(root,name);await mkdir(directory);
    await writeFile(join(directory,OPTIMIZATION_FILES_MARKER),JSON.stringify(marker));
    const files=Array.isArray((marker as {files?:unknown}).files)?(marker as {files:string[]}).files:[];
    for(const file of files)await writeFile(join(directory,file),`contenido ${file}`);
    if(extra)await writeFile(join(directory,extra),'ajeno');
    return directory;
  };
  try{
    const owner=randomUUID();
    const foreign=await bundle(`${OPTIMIZATION_FILES_PREFIX}foreign`,{version:1,directory:'otra-carpeta',owner,files:['informe.md']});
    const unexpected=await bundle(`${OPTIMIZATION_FILES_PREFIX}mixed00`,{version:1,directory:`${OPTIMIZATION_FILES_PREFIX}mixed00`,owner,files:['informe.md']},'ajeno.txt');
    const recognized=await bundle(`${OPTIMIZATION_FILES_PREFIX}recog00`,{version:1,directory:`${OPTIMIZATION_FILES_PREFIX}recog00`,owner,files:['informe.md']});
    await OptimizationFiles.cleanupOrphans(root,{now:future});
    assert.equal(await readFile(join(foreign,'informe.md'),'utf8'),'contenido informe.md','foreign marker directory is untouched');
    assert.equal(await readFile(join(unexpected,'ajeno.txt'),'utf8'),'ajeno','unrecognized content is never deleted');
    await assert.rejects(readFile(join(unexpected,'informe.md'),'utf8'),/ENOENT/,'only marker-listed files are removed');
    await assert.rejects(stat(recognized),/ENOENT/,'fully recognized old bundle is removed');
  }finally{await rm(root,{recursive:true,force:true});}
});
test('cancelled file writing cleans its private directory and exposes no incomplete bundle',async()=>{
  const root=await mkdtemp(join(tmpdir(),'spot-export-test-'));
  try{
    const result=await runOptimization(optimizationPlan(request),new AbortController().signal,()=>{},history);
    result.candidates=Array.from({length:5000},(_,i)=>({...result.candidates[0],id:i+1}));result.combinations=5000;
    const controller=new AbortController();
    const job:OptimizationJob={id:'fixture',status:'running',completedUnits:1,totalUnits:1,combinations:5000,createdAt:new Date().toISOString()};
    const pending=OptimizationFiles.create(result,job,controller.signal,root);
    // Abort after the directory exists so this covers cleanup during generation.
    for(let i=0;i<100&&!((await readdir(root)).length);i++)await new Promise(resolve=>setTimeout(resolve,1));
    controller.abort();await assert.rejects(pending,/abort/i);assert.deepEqual(await readdir(root),[]);
  }finally{await rmdir(root);}
});
