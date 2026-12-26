import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../server/store';
import { Vault } from '../server/security';
import { verifyBackupCopy } from '../server/backup-verifier';
import { localApi } from './helpers/local-api';

test('Store rejects future schema versions before writing and Vault refuses missing key when allowCreate=false',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-f15-'));
  try{
    const dbPath=join(dir,'future.sqlite');
    const seed=new Store(dbPath);
    seed.set('robot_config_version',99);
    seed.close();
    assert.throws(()=>new Store(dbPath),/más nueva/);

    const ro=new DatabaseSync(dbPath,{readOnly:true});
    const value=JSON.parse(String((ro.prepare("SELECT value FROM settings WHERE key='robot_config_version'").get() as {value:string}).value));
    ro.close();
    assert.equal(value,99,'future schema must remain untouched');

    assert.throws(()=>new Vault(join(dir,'missing-vault'),{allowCreate:false}),/Falta la clave/);

    const validPath=join(dir,'valid.sqlite');
    const valid=new Store(validPath);
    valid.close();
    const report=verifyBackupCopy(validPath);
    assert.equal(report.ok,true);
    assert.equal(report.quickCheck,'ok');
    assert.equal(report.issues.length,0);
    assert.equal(verifyBackupCopy(dbPath).ok,false);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('API returns JSON 404 under /api with requestId/code and separates telemetry rate limit from safety stops',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const missing=await api.call('/does-not-exist','GET',undefined,auth);
    assert.equal(missing.status,404);
    assert.equal(missing.body.code,'API_NOT_FOUND');
    assert.ok(missing.body.requestId);

    // Exhaust telemetry bucket (60/min) -> 61st returns 429 RATE_LIMIT_TELEMETRY.
    let limited=false;
    for(let i=0;i<62;i++){
      const res=await api.call('/diagnostics/client','POST',{entries:[]},auth);
      if(res.status===429){assert.equal(res.body.code,'RATE_LIMIT_TELEMETRY');limited=true;break;}
    }
    assert.equal(limited,true);
    // Safety/stop route still gets through (not 429!).
    const stopRes=await api.call('/bots/00000000-0000-4000-8000-000000000000/cancel','POST',{},auth);
    assert.notEqual(stopRes.status,429);
  }finally{await api.close();}
});
