import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,copyFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../server/store';
import {Backups,BACKUP_STATUS_CACHE_TTL_MS} from '../server/backups';

test('an invalid source never replaces or rotates previous backups',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-invalid-db-'));
  const folder=join(dir,'backups');
  try{
    await mkdir(folder);
    await writeFile(join(dir,'spot.sqlite'),'invalid');
    const files=['spot-auto-1600000000000.sqlite','spot-auto-1600100000000.sqlite','spot-auto-1600200000000.sqlite'];
    for(const file of files)await writeFile(join(folder,file),'previous');
    const service=new Backups(dir,()=>true);
    await service.run(false);
    assert.ok((await service.status()).error);
    assert.deepEqual((await readdir(folder)).sort(),files);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('backup restores WAL data, waits for priority and rotates only verified automatic copies',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-backup-test-'));
  const db=new Store(join(dir,'spot.sqlite'));
  let allowed=false,time=Date.now();
  const backups=new Backups(dir,()=>allowed,()=>time);
  try{
    db.set('sample','original');
    await backups.run(false);
    const deferredStatus=await backups.status();
    assert.equal(deferredStatus.deferred,true);
    assert.match(deferredStatus.deferredReason??'',/prioritaria/);
    assert.ok(Number.isFinite(Date.parse(deferredStatus.deferredAt??'')), 'last deferral carries its date');
    allowed=true;
    const task=backups.run(true);
    assert.equal(backups.run(true),task);
    await task;
    const result=await backups.status();
    assert.equal(result.error,undefined);
    assert.equal(result.count,1);
    assert.equal(result.deferred,false);
    assert.ok(result.checkpoint);
    assert.equal(result.verification?.file,result.last!.name);
    assert.equal(result.verification?.integrityOk,true);
    assert.equal(result.verification?.logicalOk,true);
    const folder=join(dir,'backups');
    const manual=join(folder,result.last!.name);
    await writeFile(join(folder,'user.sqlite'),'keep');
    db.set('sample','changed');
    for(let i=0;i<4;i++){
      time+=86_400_000;
      await backups.run(false);
    }
    const restarted=new Backups(dir,()=>true,()=>time+60_000);
    await restarted.run(false);
    const files=await readdir(folder);
    assert.equal(files.filter(f=>f.endsWith('.sqlite')).length,5,'three automatic copies plus the manual copy and the untracked user file');
    assert.ok(files.includes('user.sqlite'));
    assert.ok(files.includes('last-verification.json'),'the last logical verification is recorded beside the copies');
    assert.equal(files.filter(f=>f.startsWith('spot-auto-')).length,3);
    assert.equal((await restarted.status()).verification?.logicalOk,true);
    assert.equal((await restarted.status()).last?.time,time);
    const path=join(dir,'restored.sqlite');
    await copyFile(manual,path);
    const restored=new Store(path);
    try{assert.equal(restored.get('sample'),'original');}
    finally{restored.close();}
  }finally{
    await backups.stop();
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});

test('M36a ten concurrent panel queries share one disk read per instance, with TTL cache, fresh bypass and folder isolation',async()=>{
  const dirA=await mkdtemp(join(tmpdir(),'spot-m36a-a-'));
  const dirB=await mkdtemp(join(tmpdir(),'spot-m36a-b-'));
  try{
    for(const [dir,file] of [[dirA,'spot-auto-1700000000000.sqlite'],[dirB,'spot-manual-1700000001000.sqlite']] as const){
      await mkdir(join(dir,'backups'));
      await writeFile(join(dir,'spot.sqlite'),'db');
      await writeFile(join(dir,'backups',file),'copy');
    }
    let time=1700000002000,readsA=0,readsB=0;
    const a=new Backups(dirA,()=>true,()=>time,{onDiskRead:()=>{readsA++;}});
    const b=new Backups(dirB,()=>true,()=>time,{onDiskRead:()=>{readsB++;}});
    const ten=await Promise.all(Array.from({length:10},()=>a.status()));
    assert.equal(readsA,1,'one concurrent disk read for ten tabs of the same instance');
    assert.ok(ten.every(s=>s.count===1&&s.last?.name==='spot-auto-1700000000000.sqlite'));
    assert.equal((await a.status()).count,1);
    assert.equal(readsA,1,'sequential query within the TTL reuses the measured result');
    await writeFile(join(dirA,'backups','spot-auto-1700000002000.sqlite'),'copy2');
    assert.equal((await a.status()).count,1,'informative cache is still within its TTL');
    const fresh=await a.status({fresh:true});
    assert.equal(fresh.count,2,'a fresh read bypasses the informative cache');
    assert.equal(fresh.measuredAt,new Date(time).toISOString(),'the measurement moment is carried with the result');
    assert.equal(readsA,2);
    assert.equal((await a.status()).count,2);
    assert.equal(readsA,2,'the fresh read repopulates the informative cache');
    time+=BACKUP_STATUS_CACHE_TTL_MS+1;
    assert.equal((await a.status()).count,2);
    assert.equal(readsA,3,'after the TTL the next query re-measures');
    const tenB=await Promise.all(Array.from({length:10},()=>b.status()));
    assert.equal(readsB,1);
    assert.ok(tenB.every(s=>s.last?.name==='spot-manual-1700000001000.sqlite'),'a second instance/profile never receives the first folder data');
  }finally{
    await rm(dirA,{recursive:true,force:true});
    await rm(dirB,{recursive:true,force:true});
  }
});

test('M36a a failed shared disk read is dropped and the next query recovers',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-m36a-fail-'));
  try{
    await mkdir(join(dir,'backups'));
    await writeFile(join(dir,'spot.sqlite'),'db');
    let fail=true,reads=0;
    const service=new Backups(dir,()=>true,Date.now,{statusTtlMs:60_000,onDiskRead:()=>{reads++;if(fail)throw new Error('disk unavailable');}});
    const settled=await Promise.allSettled(Array.from({length:10},()=>service.status()));
    assert.equal(reads,1,'ten concurrent queries shared the failed read');
    assert.ok(settled.every(r=>r.status==='rejected'));
    fail=false;
    const recovered=await service.status();
    assert.equal(recovered.count,0);
    assert.equal(reads,2,'the failed promise was removed, so recovery re-reads');
    await Promise.all(Array.from({length:10},()=>service.status()));
    assert.equal(reads,2,'after recovery the result is cached within the TTL');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('M36a simulated copy invalidates the panel cache at start and finish, live state stays separate, and a rehearsal invalidation re-reads',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-m36a-copy-'));
  const db=new Store(join(dir,'spot.sqlite'));
  let allowed=false,time=1700000000000,reads=0;
  const backups=new Backups(dir,()=>allowed,()=>time,{onDiskRead:()=>{reads++;}});
  try{
    db.set('sample','original');
    const primed=await backups.status();
    assert.equal(primed.count,0);
    assert.equal(reads,1);
    await backups.run(false);
    const deferred=await backups.status();
    assert.equal(deferred.deferred,true,'live deferred state is reported, not disk statistics');
    assert.equal(reads,2,'starting the (deferred) run invalidated the informative cache');
    allowed=true;
    const task=backups.run(true);
    const during=await backups.status();
    assert.equal(during.running,true,'live running state is merged over disk statistics');
    await task;
    const after=await backups.status();
    assert.equal(after.running,false);
    assert.equal(after.deferred,false);
    assert.equal(after.count,1);
    assert.equal(after.verification?.logicalOk,true);
    assert.ok(after.checkpoint);
    await writeFile(join(dir,'backups','restore-rehearsal.json'),JSON.stringify({at:new Date(time).toISOString(),ok:true,code:'ok',keyStatus:'verified'}));
    assert.equal((await backups.status()).rehearsal,undefined,'the rehearsal marker is not visible until invalidation within the TTL');
    backups.invalidateStatusCache();
    assert.equal((await backups.status()).rehearsal?.ok,true,'invalidation after a rehearsal re-reads this folder');
  }finally{
    await backups.stop();
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});

test('M36a a corrupt verification or rehearsal report is never treated as success and never returns another file record',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-m36a-corrupt-'));
  const db=new Store(join(dir,'spot.sqlite'));
  const time=1700000000000;
  const backups=new Backups(dir,()=>true,()=>time);
  try{
    db.set('sample','original');
    await backups.run(true);
    const ok=await backups.status({fresh:true});
    assert.equal(ok.verification?.logicalOk,true);
    const folder=join(dir,'backups'),latest=ok.last!.name;
    await writeFile(join(folder,'last-verification.json'),'{broken');
    await writeFile(join(folder,'restore-rehearsal.json'),'{broken');
    const corrupt=await backups.status({fresh:true});
    assert.equal(corrupt.verification,undefined,'corrupt verification report is not a success, even with an in-memory record');
    assert.equal(corrupt.rehearsal,undefined,'corrupt rehearsal report is not a success');
    assert.equal(corrupt.error,undefined);
    await writeFile(join(folder,'last-verification.json'),JSON.stringify({file:latest,at:new Date(time).toISOString(),integrityOk:false,logicalOk:false,problems:[{code:'check',message:'failed'}]}));
    const failing=await backups.status({fresh:true});
    assert.equal(failing.verification?.integrityOk,false);
    assert.equal(failing.verification?.logicalOk,false,'a failing report for the latest file is preserved as failing');
    await writeFile(join(folder,'last-verification.json'),JSON.stringify({file:'spot-auto-1600000000000.sqlite',at:new Date(time).toISOString(),integrityOk:true,logicalOk:true,problems:[]}));
    const other=await backups.status({fresh:true});
    assert.equal(other.verification?.file,latest,'a report for another file is never returned as this file record');
  }finally{
    await backups.stop();
    db.close();
    await rm(dir,{recursive:true,force:true});
  }
});
