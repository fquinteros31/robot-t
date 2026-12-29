import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BacktestHistoryCache, completeHistory } from '../server/backtest-history-cache';
import { runBacktest } from '../server/backtest';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import type { OptimizationRequest } from '../shared/backtest-optimization';

const start=Date.parse('2026-10-05T13:30:00Z');
const query={symbol:'BTCUSDT',interval:'1s' as const,start,end:start+4000};
const rows=(offset=0)=>[100,99,101,102].map((price,index)=>({time:start+offset+index*1000,open:price,high:price,low:price,close:price,closeTime:start+offset+index*1000+999}));
async function directory(){
  const path=await mkdtemp(join(tmpdir(),'spot-history-'));
  return {path,close:async()=>{for(const name of await readdir(path))await unlink(join(path,name));await rmdir(path);}};
}
const owned=(names:string[])=>names.filter(name=>/^[a-f0-9]{64}\.json\.gz$/.test(name));

test('complete closed candles are reused in memory and survive a new cache instance',async()=>{
  const dir=await directory();let downloads=0;
  const loader=async()=>{downloads++;return rows();};
  try{
    const first=await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04');
    assert.deepEqual(await first.read(query,loader),rows());await first.read(query,loader);assert.equal(downloads,1);
    assert.match(first.description(),/1 días desde caché local, 1 descargados/);
    assert.equal(owned(await readdir(dir.path)).length,1);
    const restarted=await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04');
    assert.deepEqual(await restarted.read(query,async()=>{assert.fail('Must use disk with no Binance request');}),rows());
    assert.match(restarted.description(),/1 días desde caché local, 0 descargados/);
  }finally{await dir.close();}
});

test('different symbols, dates and resolutions cannot reuse each other’s prices',async()=>{
  const cache=new BacktestHistoryCache(),session=await cache.session('10:30:00','10:30:04');let calls=0;
  const load=async()=>{calls++;return rows();};
  await session.read(query,load);await session.read({...query,symbol:'ETHUSDT'},load);
  await session.read({...query,start:start+86400_000,end:query.end+86400_000},load);
  await session.read({...query,interval:'1m'},load);assert.equal(calls,4);
});

test('changing the execution time reuses exact-query candles and keeps unrelated files',async()=>{
  const dir=await directory();let downloads=0;
  const loader=async()=>{downloads++;return rows();};
  try{
    await writeFile(join(dir.path,'keep.txt'),'unrelated');
    const cache=new BacktestHistoryCache(dir.path),first=await cache.session('10:30:00','10:30:04');
    assert.deepEqual(await first.read(query,loader),rows());assert.equal(owned(await readdir(dir.path)).length,1);
    const other=await cache.session('10:31:00','10:35:04');
    assert.equal(owned(await readdir(dir.path)).length,1,'a new time window must not purge reusable candles');
    assert.equal(await readFile(join(dir.path,'keep.txt'),'utf8'),'unrelated');
    assert.deepEqual(await other.read(query,loader),rows());
    const again=await cache.session('10:30:00','10:30:04');assert.deepEqual(await again.read(query,loader),rows());
    assert.equal(downloads,1,'A-B-A with the same exact query downloads once');
    const manifest=JSON.parse(await readFile(join(dir.path,'window.json'),'utf8'));assert.equal(manifest.version,2);
  }finally{await dir.close();}
});

test('A-B-A across symbols and resolutions downloads each exact key only once',async()=>{
  const cache=new BacktestHistoryCache();
  let downloads=0;
  const load=async()=>{downloads++;return rows();};
  const a=await cache.session('10:00:00','11:00:00');
  const b=await cache.session('11:00:00','12:00:00');
  assert.deepEqual(await a.read(query,load),rows());
  assert.deepEqual(await b.read(query,load),rows(),'same exact query under another window must hit cache');
  assert.deepEqual(await b.read({...query,symbol:'ETHUSDT'},load),rows());
  assert.deepEqual(await a.read({...query,symbol:'ETHUSDT'},load),rows());
  await a.read({...query,interval:'1m'},async()=>{downloads++;return rows().map(row=>({...row,closeTime:row.closeTime+59_000}));});
  assert.equal(downloads,3,'one download per distinct symbol/resolution/start/end key');
});

test('legacy version 1 single-window files are migrated to version 2 keys and reused',async()=>{
  const dir=await directory();
  try{
    const {gzip}=await import('node:zlib');
    const {promisify}=await import('node:util');
    const keyOf=(version:number,scope:string|null)=>createHash('sha256').update(JSON.stringify(version===1?[1,scope,query.symbol,query.interval,query.start,query.end]:[2,query.symbol,query.interval,query.start,query.end])).digest('hex');
    const legacyKey=keyOf(1,'10:30:00|10:30:04'),migratedKey=keyOf(2,null);
    await writeFile(join(dir.path,`${legacyKey}.json.gz`),await promisify(gzip)(JSON.stringify({version:1,scope:'10:30:00|10:30:04',query,rows:rows()})));
    await writeFile(join(dir.path,'window.json'),JSON.stringify({version:1,scope:'10:30:00|10:30:04'}));
    const session=await new BacktestHistoryCache(dir.path).session('11:00:00','12:00:00');
    assert.deepEqual(await session.read(query,async()=>{assert.fail('Migrated legacy candles must be reused');}),rows());
    assert.deepEqual(owned(await readdir(dir.path)),[`${migratedKey}.json.gz`]);
    assert.equal(JSON.parse(await readFile(join(dir.path,'window.json'),'utf8')).version,2);
  }finally{await dir.close();}
});

test('an in-flight download completes only its own key after the time window changes',async()=>{
  const dir=await directory();let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;}),downloading=new Promise<void>(resolve=>{entered=resolve;});
  try{
    const cache=new BacktestHistoryCache(dir.path),old=await cache.session('10:30:00','10:30:04');
    const pending=old.read(query,async()=>{entered();await gate;return rows();});await downloading;
    const current=await cache.session('10:31:00','10:31:04');release();assert.deepEqual(await pending,rows());
    assert.equal(owned(await readdir(dir.path)).length,1,'the finished download persists under its own exact key');
    assert.deepEqual(await current.read(query,async()=>{assert.fail('Finished download must be reusable under the new window');}),rows());
    const next={...query,start:start+60_000,end:query.end+60_000};await current.read(next,async()=>rows(60_000));
    assert.equal(owned(await readdir(dir.path)).length,2);
    const restarted=await new BacktestHistoryCache(dir.path).session('10:31:00','10:31:04');
    assert.deepEqual(await restarted.read(next,async()=>{assert.fail('Should have kept the downloaded candles');}),rows(60_000));
    assert.deepEqual(await restarted.read(query,async()=>{assert.fail('Should have kept the migrated-window candles');}),rows());
  }finally{release();await dir.close();}
});

test('empty, incomplete, inconsistent and still-open candles are never persisted or memoized',async()=>{
  const dir=await directory();
  try{
    const fixtures=[[],rows().slice(0,3),rows().map((row,index)=>index===1?{...row,time:row.time+1}:row),rows().map(row=>({...row,high:row.low-1})),rows().map(row=>({...row,closeTime:row.closeTime-1}))];
    for(const [index,data] of fixtures.entries()){
      const session=await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04');let calls=0;
      const key={...query,symbol:`PARTIAL${index}USDT`},load=async()=>{calls++;return data;};
      await session.read(key,load);await session.read(key,load);assert.equal(calls,2);assert.equal(owned(await readdir(dir.path)).length,0);
    }
    const current=await new BacktestHistoryCache(dir.path,undefined,undefined,()=>start+3500).session('10:30:00','10:30:04');let calls=0;
    await current.read(query,async()=>{calls++;return rows();});await current.read(query,async()=>{calls++;return rows();});assert.equal(calls,2);
    assert.equal(owned(await readdir(dir.path)).length,0);assert.equal(completeHistory(query,rows(),start+3500),false);
  }finally{await dir.close();}
});

test('a failed download never poisons the next attempt',async()=>{
  const dir=await directory();
  try{
    const session=await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04');
    await assert.rejects(session.read(query,async()=>{throw new Error('fixture offline');}),/offline/);
    assert.equal(owned(await readdir(dir.path)).length,0);
    assert.deepEqual(await session.read(query,async()=>rows()),rows());
    assert.equal(owned(await readdir(dir.path)).length,1);
  }finally{await dir.close();}
});

test('a corrupted file is replaced using a fresh download and works after restart',async()=>{
  const dir=await directory();
  try{
    await (await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04')).read(query,async()=>rows());
    const [name]=owned(await readdir(dir.path));await writeFile(join(dir.path,name),'damaged archive');
    const next=await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04');let reads=0;
    assert.deepEqual(await next.read(query,async()=>{reads++;return rows();}),rows());assert.equal(reads,1);
    await (await new BacktestHistoryCache(dir.path).session('10:30:00','10:30:04')).read(query,async()=>{assert.fail('Repaired cache should survive restart');});
  }finally{await dir.close();}
});

test('identical concurrent requests share one download; canceling one does not cancel another',async()=>{
  const session=await new BacktestHistoryCache().session('10:30:00','10:30:04');let release!:()=>void,entered!:()=>void,loads=0,aborted=false;
  const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;}),controller=new AbortController();
  const loader=async(signal:AbortSignal)=>{loads++;signal.addEventListener('abort',()=>{aborted=true;});entered();await gate;return rows();};
  const first=session.read(query,loader,controller.signal);const rejected=assert.rejects(first,/abort/i);
  const second=session.read(query,loader);await started;controller.abort();await rejected;assert.equal(aborted,false);
  release();assert.deepEqual(await second,rows());assert.equal(loads,1);assert.match(session.description(),/1 consultas compartidas/);
});

test('canceling the only consumer aborts the transfer and a new attempt can start immediately',async()=>{
  const session=await new BacktestHistoryCache().session('10:30:00','10:30:04');let entered!:()=>void,aborted=false;
  const started=new Promise<void>(resolve=>{entered=resolve;}),controller=new AbortController();
  const first=session.read(query,signal=>new Promise((_,reject)=>{signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);});entered();}),controller.signal);
  const rejected=assert.rejects(first,/abort/i);await started;controller.abort();await rejected;
  assert.deepEqual(await session.read(query,async()=>rows()),rows());assert.equal(aborted,true);
});

test('memory eviction can reread disk and disk capacity removes older owned entries',async()=>{
  const dir=await directory();
  try{
    const cache=new BacktestHistoryCache(dir.path,undefined,0),session=await cache.session('10:30:00','10:30:04');
    await session.read(query,async()=>rows());await session.read(query,async()=>{assert.fail('Memory eviction must fall back to disk');});
    const [name]=owned(await readdir(dir.path)),bytes=(await stat(join(dir.path,name))).size;
    const limited=await new BacktestHistoryCache(dir.path,bytes+100,0).session('10:30:00','10:30:04');
    await limited.read({...query,symbol:'SECONDUSDT'},async()=>rows());
    const files=owned(await readdir(dir.path));assert.equal(files.length,1);assert.notEqual(files[0],name);
  }finally{await dir.close();}
});

test('budgets are global across windows: a new window evicts the least recently used entry',async()=>{
  const dir=await directory();
  try{
    const first=await new BacktestHistoryCache(dir.path,undefined,0).session('10:00:00','11:00:00');
    await first.read(query,async()=>rows());
    const [name]=owned(await readdir(dir.path)),bytes=(await stat(join(dir.path,name))).size;
    const limited=new BacktestHistoryCache(dir.path,bytes+100,0);
    const a=await limited.session('10:00:00','11:00:00');
    assert.deepEqual(await a.read(query,async()=>{assert.fail('First entry should come from disk');}),rows());
    const b=await limited.session('11:00:00','12:00:00');
    await b.read({...query,symbol:'SECONDUSDT'},async()=>rows());
    const files=owned(await readdir(dir.path));
    assert.equal(files.length,1,'global disk budget must evict across windows, not per window');
    assert.notEqual(files[0],name);
    let downloads=0;
    assert.deepEqual(await a.read(query,async()=>{downloads++;return rows();}),rows());
    assert.equal(downloads,1,'evicted entry downloads again on demand');
  }finally{await dir.close();}
});

test('an unavailable cache directory does not prevent simulations',async()=>{
  const dir=await directory();
  try{
    const file=join(dir.path,'occupied');await writeFile(file,'unrelated');
    const session=await new BacktestHistoryCache(file).session('10:30:00','10:30:04');let calls=0;
    await session.read(query,async()=>{calls++;return rows();});await session.read(query,async()=>{assert.fail('Should retain an in-memory fallback');});assert.equal(calls,1);
    assert.equal(await readFile(file,'utf8'),'unrelated');
  }finally{await dir.close();}
});

test('optimization and individual backtests reuse persisted dates when only robot settings change',async()=>{
  const dir=await directory();let reads=0;
  const fetcher:typeof fetch=async input=>{reads++;const parameters=new URL(String(input)).searchParams,base=Number(parameters.get('startTime'));return Response.json(rows(base-start).map(row=>[row.time,String(row.open),String(row.high),String(row.low),String(row.close),'1',row.closeTime]));};
  const input:OptimizationRequest={config:{symbol:'INTEGRATIONUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},dateFrom:'2026-10-05',dateTo:'2026-10-06',startTime:'10:30:00',endTime:'10:30:04',includeWeekends:false,variations:{entryTrailingPercent:[.5,1]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:30,minCompletedTrades:1,criterion:'profit'};
  try{
    const first=await runOptimization(optimizationPlan(input),new AbortController().signal,()=>{},fetcher,new BacktestHistoryCache(dir.path));assert.equal(reads,2);
    const {config,dateFrom,dateTo,startTime,endTime,includeWeekends}=input;
    const result=await runBacktest({config:{...config,exitPercent:2},dateFrom,dateTo,startTime,endTime,includeWeekends},async()=>{assert.fail('Individual backtest should use persisted optimizer history');},new BacktestHistoryCache(dir.path));
    assert.match(result.source,/2 días desde caché local, 0 descargados/);
    const second=await runOptimization(optimizationPlan({...input,costPerSidePercent:.2,variations:{entryTrailingPercent:[1,2]}}),new AbortController().signal,()=>{},async()=>{assert.fail('Different strategy should reuse historical prices');},new BacktestHistoryCache(dir.path));
    assert.match(second.historySource!,/2 días desde caché local, 0 descargados/);assert.equal(first.combinations,second.combinations);assert.equal(reads,2);
  }finally{await dir.close();}
});

test('snapshot reports bounded memory and disk counts without retaining flights after reads settle',async()=>{
  const dir=await directory();
  try{
    const cache=new BacktestHistoryCache(dir.path,undefined,8);
    const session=await cache.session('10:30:00','10:30:04');
    await session.read(query,async()=>rows());
    const afterOne=cache.snapshot();
    assert.equal(afterOne.memoryEntries,1);assert.equal(afterOne.memorySamples,4);assert.equal(afterOne.inFlight,0);
    assert.equal(afterOne.diskFiles,1);assert.ok(afterOne.diskBytes>0);assert.ok(afterOne.memorySamples<=afterOne.maxMemorySamples);
    await session.read({...query,symbol:'SNAPSHOT2USDT'},async()=>rows());
    await session.read({...query,symbol:'SNAPSHOT3USDT'},async()=>rows());
    const afterEviction=cache.snapshot();
    assert.ok(afterEviction.memorySamples<=8,'memory samples stay within the configured budget');
    assert.equal(afterEviction.inFlight,0);
  }finally{await dir.close();}
});
