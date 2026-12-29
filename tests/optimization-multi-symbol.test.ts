import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { OptimizationJobs, optimizationPlan } from '../server/backtest-optimization';
import { parseOptimizationSymbols, type OptimizationRequest } from '../shared/backtest-optimization';

const input:OptimizationRequest={config:{symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{exitPercent:[1,2]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:0,minCompletedTrades:0,criterion:'profit',exportOnly:true,symbols:['BTC','ETH','SOL','BNB','XRP']};
const rows=(url:string)=>{const start=Number(new URL(url).searchParams.get('startTime'));return Response.json([100,99,100,104,103,101,100,100].map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
async function until(predicate:()=>boolean){const deadline=Date.now()+30_000;while(!predicate()){if(Date.now()>deadline)throw new Error('Fixture did not progress');await new Promise(resolve=>setTimeout(resolve,10));}}
test('coin list normalizes and deduplicates, permits ten coins, and rejects lists in table mode',()=>{
  assert.deepEqual(parseOptimizationSymbols('BTC; eth, BTC_USDT SOLUSDT\nBNB XRP'),['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT']);
  assert.deepEqual(parseOptimizationSymbols(''),[]);
  assert.throws(()=>parseOptimizationSymbols('BTC; USDT'),/Revisa/);
  assert.throws(()=>parseOptimizationSymbols(Array.from({length:11},(_,i)=>`COIN${i}`).join(';')),/10/);
  assert.equal(optimizationPlan({...input,symbols:['BTC','btc_usdt','ETH']}).request.symbols?.length,2);
  assert.throws(()=>optimizationPlan({...input,exportOnly:false}),/únicamente/);
});
test('five coins are processed sequentially, publish files before the next completes, and preserve symbol isolation',async()=>{
  const calls:string[]=[];let active=0,maxActive=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const jobs=new OptimizationJobs(async url=>{
    const symbol=new URL(String(url)).searchParams.get('symbol')!;calls.push(symbol);active++;maxActive=Math.max(maxActive,active);
    if(symbol==='ETHUSDT')await gate;else await yieldTurn();
    active--;return rows(String(url));
  });
  try{
    const accepted=jobs.create(input);assert.equal(accepted.coins?.length,5);assert.equal(accepted.totalUnits,10);
    await until(()=>calls.includes('ETHUSDT'));
    const mid=jobs.get(accepted.id);assert.equal(mid.status,'running');assert.equal(mid.coins![0].status,'completed');assert.equal(mid.coins![1].status,'running');
    assert.equal(mid.coins![2].status,'queued');assert.equal(mid.coins![0].exportFiles?.length,1);
    assert.match(await readFile(jobs.file(mid.id,'guide','BTCUSDT').path,'utf8'),/BTCUSDT/);
    assert.throws(()=>jobs.file(mid.id,'guide','ETHUSDT'),/no están disponibles/);
    assert.throws(()=>jobs.file(mid.id,'guide'),/no están disponibles/);
    release();await until(()=>!['queued','running'].includes(jobs.get(mid.id).status));
    const done=jobs.get(mid.id);assert.equal(done.status,'completed');assert.equal(done.completedUnits,10);assert.equal(done.result,undefined);
    assert.equal(maxActive,1);assert.deepEqual(calls,['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT']);
    for(const coin of done.coins!){
      assert.equal(coin.status,'completed');assert.equal(coin.exportSummary!.symbol,coin.symbol);
      const file=jobs.file(done.id,'guide',coin.symbol);assert.ok(file.filename.includes(coin.symbol));
      const report=await readFile(file.path,'utf8'),csv=[...report.matchAll(/```csv\n([\s\S]*?)\n```/g)][0][1];for(const row of csv.trim().split(/\r?\n/).slice(1))assert.equal(row.split(';')[1],coin.symbol);
      const guide=await readFile(jobs.file(done.id,'guide',coin.symbol).path,'utf8');assert.ok(guide.includes(`Par: ${coin.symbol}.`));
    }
  }finally{release();await jobs.stop();}
});
test('a failed coin does not stop later coins or remove completed downloads',async()=>{
  const jobs=new OptimizationJobs(async url=>new URL(String(url)).searchParams.get('symbol')==='ETHUSDT'?Response.json([]):rows(String(url)));
  try{
    const job=jobs.create(input);await until(()=>!['queued','running'].includes(jobs.get(job.id).status));const done=jobs.get(job.id);
    assert.equal(done.status,'completed');assert.deepEqual(done.coins!.map(c=>c.status),['completed','failed','completed','completed','completed']);
    assert.match(done.coins![1].error!,/ningún día/);assert.throws(()=>jobs.file(job.id,'guide','ETHUSDT'),/no están disponibles/);
    assert.ok(jobs.file(job.id,'guide','XRPUSDT').filename.includes('XRPUSDT'));
  }finally{await jobs.stop();}
});
test('cancelling a batch preserves completed files and never starts the remaining coins',async()=>{
  const calls:string[]=[];
  const jobs=new OptimizationJobs(async(url,init)=>{
    const symbol=new URL(String(url)).searchParams.get('symbol')!;calls.push(symbol);
    if(symbol==='ETHUSDT')await new Promise((_,reject)=>{const abort=()=>reject(new DOMException('aborted','AbortError'));init?.signal?.addEventListener('abort',abort,{once:true});if(init?.signal?.aborted)abort();});
    return rows(String(url));
  });
  try{
    const job=jobs.create(input);await until(()=>calls.includes('ETHUSDT'));const cancelled=jobs.cancel(job.id);
    assert.equal(cancelled.status,'cancelled');assert.deepEqual(cancelled.coins!.map(c=>c.status),['completed','cancelled','cancelled','cancelled','cancelled']);
    assert.deepEqual(calls,['BTCUSDT','ETHUSDT']);assert.match(await readFile(jobs.file(job.id,'guide','BTCUSDT').path,'utf8'),/BTCUSDT/);
    const progress=jobs.progress(job.id);
    assert.equal(progress.hasResult,false);assert.equal((progress as {result?:unknown}).result,undefined);
    assert.deepEqual(progress.coins!.map(c=>c.status),['completed','cancelled','cancelled','cancelled','cancelled']);
    assert.equal(progress.coins![0].exportFiles?.length,1,'light progress preserves completed per-coin export metadata');
    assert.equal(JSON.stringify(progress).includes('"candidates"'),false);
  }finally{await jobs.stop();}
});
