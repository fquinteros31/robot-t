import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,copyFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../server/store';
import {Backups} from '../server/backups';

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
