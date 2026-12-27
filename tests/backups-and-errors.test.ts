import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

const seedConfig={symbol:'BTCUSDT',capitalMode:'amount' as const,capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none' as const,activationValue:0,exitMode:'trailing' as const,exitPercent:1,sellPercent:100,partialConfirmed:false};
async function seedValidCopy(path:string){
  const store=new Store(path);
  const now=new Date().toISOString();
  const presetId=randomUUID(),botId=randomUUID(),operationId=randomUUID();
  const preset={id:presetId,sortOrder:1,environment:'demo' as const,revision:0,createdAt:now,updatedAt:now,config:seedConfig};
  store.savePreset(preset);
  store.save({id:botId,presetId,environment:'demo',config:seedConfig,status:'COMPLETED',capitalReserved:'50',entryClientId:'buy-seed',exitClientId:'sell-seed',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,buyCost:'50',realizedPnl:'1',realizedPercent:'2',createdAt:now,updatedAt:now,finishedAt:now,
    entryOrder:{symbol:'BTCUSDT',orderId:101,clientOrderId:'buy-seed',side:'BUY',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'50'},
    exitOrder:{symbol:'BTCUSDT',orderId:102,clientOrderId:'sell-seed',side:'SELL',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'51'}});
  store.set('activation-queue',[{id:'job-finished',presetId,symbol:'BTCUSDT',environment:'demo',status:'completed',createdAt:now,finishedAt:now,preset}]);
  store.set('credentials-real','FAKE_SECRET_VALUE');
  store.db.prepare('INSERT INTO activation_operations VALUES(?,?,?)').run(operationId,'digest-seed',JSON.stringify({version:1,operationId,createdAt:now,rows:[{presetId,symbol:'BTCUSDT',environment:'demo',activationId:'job-finished',state:'queued'}],jobs:[]}));
  store.close();
  return {presetId,botId,operationId};
}
function mutateCopy(path:string,mutate:(db:DatabaseSync)=>void){
  const db=new DatabaseSync(path);
  try{mutate(db);}finally{db.close();}
}
const problemCodes=(report:ReturnType<typeof verifyBackupCopy>)=>report.problems.map(problem=>problem.code);
const warningCodes=(report:ReturnType<typeof verifyBackupCopy>)=>report.warnings.map(problem=>problem.code);

test('backup verification separates physical integrity, versions and logical coherence on a valid copy',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-backup-verify-'));
  try{
    const path=join(dir,'valid.sqlite');
    await seedValidCopy(path);
    const report=verifyBackupCopy(path);
    assert.equal(report.ok,true);
    assert.equal(report.integrity,'ok');
    assert.equal(report.logical,'ok');
    assert.equal(report.versions.future,false);
    assert.equal(report.versions.legacy,false);
    assert.deepEqual(report.counts,{presets:1,bots:1,trades:1,operations:1,encryptedProfiles:1,waitingRepeats:0,pendingQueue:0,finishedQueueJobs:1,loopStartReservations:0,receipts:1,acceptedReceipts:1});
    assert.deepEqual(report.problems,[]);
    assert.deepEqual(report.warnings,[]);
    assert.equal(JSON.stringify(report).includes('FAKE_SECRET_VALUE'),false,'verification never exposes stored secrets');
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('backup verification reports concrete codes for orphan waits, invalid JSON, duplicate jobs and future versions',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-backup-negative-'));
  try{
    const orphanPath=join(dir,'orphan.sqlite');
    const seeded=await seedValidCopy(orphanPath);
    mutateCopy(orphanPath,db=>{
      const row=db.prepare('SELECT data FROM robot_presets WHERE id=?').get(seeded.presetId) as {data:string};
      const preset=JSON.parse(row.data);
      preset.afterSale={positionId:'missing-bot',activationId:'act-orphan',armedAt:new Date().toISOString(),config:preset.config};
      db.prepare('UPDATE robot_presets SET data=? WHERE id=?').run(JSON.stringify(preset),seeded.presetId);
    });
    const orphan=verifyBackupCopy(orphanPath);
    assert.equal(orphan.ok,false);
    assert.equal(orphan.integrity,'ok','physical integrity can pass while logical coherence fails');
    assert.equal(orphan.logical,'failed');
    assert.ok(problemCodes(orphan).includes('orphan-wait'));
    assert.equal(orphan.counts.waitingRepeats,1);
    assert.equal(JSON.stringify(orphan).includes('FAKE_SECRET_VALUE'),false);

    const invalidPath=join(dir,'invalid.sqlite');
    const invalidSeed=await seedValidCopy(invalidPath);
    // JSON expression indexes on bots reject broken payloads at write time; presets exercise the same verifier path.
    mutateCopy(invalidPath,db=>{db.prepare('UPDATE robot_presets SET data=? WHERE id=?').run('{broken',invalidSeed.presetId);});
    const invalid=verifyBackupCopy(invalidPath);
    assert.equal(invalid.ok,false);
    assert.ok(problemCodes(invalid).includes('invalid-json'));
    assert.equal(invalid.problems.find(problem=>problem.code==='invalid-json')?.table,'robot_presets');

    const duplicatePath=join(dir,'duplicate.sqlite');
    const duplicateSeed=await seedValidCopy(duplicatePath);
    mutateCopy(duplicatePath,db=>{
      const job={id:'job-dup',presetId:duplicateSeed.presetId,symbol:'BTCUSDT',environment:'demo',status:'completed',createdAt:new Date().toISOString()};
      db.prepare("UPDATE settings SET value=? WHERE key='activation-queue'").run(JSON.stringify([job,{...job}]));
    });
    const duplicate=verifyBackupCopy(duplicatePath);
    assert.equal(duplicate.ok,false);
    assert.ok(problemCodes(duplicate).includes('duplicate-queue-job'));
    assert.equal(duplicate.counts.finishedQueueJobs,2);

    const futurePath=join(dir,'future.sqlite');
    await seedValidCopy(futurePath);
    mutateCopy(futurePath,db=>{db.prepare("UPDATE settings SET value='99' WHERE key='robot_config_version'").run();});
    const future=verifyBackupCopy(futurePath);
    assert.equal(future.ok,false);
    assert.equal(future.versions.future,true);
    assert.ok(problemCodes(future).includes('future-config-version'));

    const mismatchPath=join(dir,'mismatch.sqlite');
    const mismatchSeed=await seedValidCopy(mismatchPath);
    mutateCopy(mismatchPath,db=>{
      const row=db.prepare('SELECT data FROM bots WHERE id=?').get(mismatchSeed.botId) as {data:string};
      const bot=JSON.parse(row.data);bot.id='different-id';
      db.prepare('UPDATE bots SET data=? WHERE id=?').run(JSON.stringify(bot),mismatchSeed.botId);
    });
    assert.ok(problemCodes(verifyBackupCopy(mismatchPath)).includes('id-mismatch'));
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('backup verification fails in a controlled way for missing tables and corrupt copies',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-backup-corrupt-'));
  try{
    const missingPath=join(dir,'missing.sqlite');
    await seedValidCopy(missingPath);
    mutateCopy(missingPath,db=>{db.exec('DROP TABLE trades');});
    const missing=verifyBackupCopy(missingPath);
    assert.equal(missing.ok,false);
    assert.equal(missing.logical,'unavailable');
    assert.ok(problemCodes(missing).includes('missing-table'));
    assert.equal(missing.problems.find(problem=>problem.code==='missing-table')?.table,'trades');
    assert.equal(missing.counts.trades,0);

    const corruptPath=join(dir,'corrupt.sqlite');
    const {writeFile}=await import('node:fs/promises');
    await writeFile(corruptPath,'not a database');
    const corrupt=verifyBackupCopy(corruptPath);
    assert.equal(corrupt.ok,false);
    assert.equal(corrupt.integrity,'failed');
    assert.ok(problemCodes(corrupt).includes('unreadable-copy')||problemCodes(corrupt).includes('quick-check-failed'));
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('backup verification distinguishes legacy data, retired jobs and expired receipts as warnings',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-backup-legacy-'));
  try{
    const path=join(dir,'legacy.sqlite');
    const seeded=await seedValidCopy(path);
    const now=new Date();
    mutateCopy(path,db=>{
      const presetRow=db.prepare('SELECT data FROM robot_presets WHERE id=?').get(seeded.presetId) as {data:string};
      const preset=JSON.parse(presetRow.data);delete preset.revision;
      db.prepare('UPDATE robot_presets SET data=? WHERE id=?').run(JSON.stringify(preset),seeded.presetId);
      const botRow=db.prepare('SELECT data FROM bots WHERE id=?').get(seeded.botId) as {data:string};
      const bot=JSON.parse(botRow.data);bot.presetId=randomUUID();
      db.prepare('UPDATE bots SET data=? WHERE id=?').run(JSON.stringify(bot),seeded.botId);
      const finished=Array.from({length:51},(_item,index)=>({id:`old-job-${index}`,presetId:seeded.presetId,symbol:'BTCUSDT',environment:'demo',status:'completed',createdAt:now.toISOString(),finishedAt:now.toISOString()}));
      db.prepare("INSERT OR REPLACE INTO settings VALUES('activation-queue',?)").run(JSON.stringify(finished));
      db.prepare("INSERT OR REPLACE INTO settings VALUES('credentials',?)").run(JSON.stringify('FAKE_SECRET_VALUE'));
      const expiredId=randomUUID();
      db.prepare('INSERT INTO activation_operations VALUES(?,?,?)').run(expiredId,'digest-expired',JSON.stringify({version:1,operationId:expiredId,createdAt:new Date(now.getTime()-31*86_400_000).toISOString(),rows:[{presetId:seeded.presetId,symbol:'BTCUSDT',environment:'demo',activationId:'act-retired-missing',state:'queued'}],jobs:[]}));
    });
    const report=verifyBackupCopy(path);
    assert.equal(report.ok,true,'legacy and retired data are distinguished without failing the copy');
    assert.equal(report.logical,'ok');
    assert.equal(report.legacy.presetsWithoutRevision,1);
    assert.equal(report.legacy.botsWithDeletedPreset,1);
    assert.equal(report.legacy.finishedJobsBeyondRetention,1);
    assert.equal(report.legacy.expiredReceipts,1);
    assert.equal(report.legacy.legacyCredentials,true);
    assert.ok(warningCodes(report).includes('receipt-expired'));
    assert.ok(warningCodes(report).includes('receipt-job-retired'));
    assert.ok(warningCodes(report).includes('deleted-preset-history'));
    assert.equal(JSON.stringify(report).includes('FAKE_SECRET_VALUE'),false);
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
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
