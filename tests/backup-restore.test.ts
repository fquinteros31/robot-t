import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Store } from '../server/store';
import { Vault } from '../server/security';
import { Backups } from '../server/backups';
import { verifyBackupCopy } from '../server/backup-verifier';
import { rehearseRestore, verifyEncryptedProfiles } from '../server/backup-restore';
import { AuthService, rehearseAccessRestore, verifyAccessBackup, type GoogleIdentity, type OidcProvider } from '../server/auth';

const execFileAsync=promisify(execFile);
const seedConfig={symbol:'BTCUSDT',capitalMode:'amount' as const,capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none' as const,activationValue:0,exitMode:'trailing' as const,exitPercent:1,sellPercent:100,partialConfirmed:false};
async function hashFile(path:string){
  return createHash('sha256').update(await readFile(path)).digest('hex');
}
function seedSource(path:string,encryptedProfiles?:string){
  const store=new Store(path);
  const now=new Date().toISOString();
  const presetId=randomUUID(),botId=randomUUID();
  store.savePreset({id:presetId,sortOrder:1,environment:'demo',revision:0,createdAt:now,updatedAt:now,config:seedConfig});
  store.save({id:botId,presetId,environment:'demo',config:seedConfig,status:'COMPLETED',capitalReserved:'50',entryClientId:'buy-seed',exitClientId:'sell-seed',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,buyCost:'50',realizedPnl:'1',realizedPercent:'2',createdAt:now,updatedAt:now,finishedAt:now,
    entryOrder:{symbol:'BTCUSDT',orderId:201,clientOrderId:'buy-seed',side:'BUY',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'50'},
    exitOrder:{symbol:'BTCUSDT',orderId:202,clientOrderId:'sell-seed',side:'SELL',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'51'}});
  if(encryptedProfiles!==undefined)store.set('credentials-real',encryptedProfiles);
  store.close();
  return {presetId,botId};
}
async function runCli(args:string[]){
  try{
    const {stdout}=await execFileAsync(process.execPath,['--import','tsx','scripts/restore-rehearsal.mjs',...args],{cwd:resolve('.'),timeout:60_000});
    return {code:0,json:JSON.parse(stdout)};
  }catch(error){
    const failed=error as {code?:number;stdout?:string;stderr?:string};
    return {code:failed.code??1,json:JSON.parse(failed.stdout??'{}')};
  }
}

test('restore rehearsal copies exclusively to a new destination, matches counts and leaves the source untouched',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-rehearsal-'));
  try{
    const sourceDir=join(dir,'data');
    const rehearsalDir=join(dir,'rehearsal');
    const {mkdir}=await import('node:fs/promises');
    await mkdir(sourceDir,{recursive:true});
    await mkdir(join(sourceDir,'backups'),{recursive:true});
    const source=join(sourceDir,'spot-manual-1600000000000.sqlite');
    seedSource(source);
    const manualSentinel=join(sourceDir,'backups','spot-manual-1600100000000.sqlite');
    await writeFile(manualSentinel,'manual copy must remain intact');
    const sourceHash=await hashFile(source);
    const manualHash=await hashFile(manualSentinel);
    const destination=join(rehearsalDir,'restored.sqlite');
    const recordPath=join(sourceDir,'backups','restore-rehearsal.json');
    const report=await rehearseRestore({source,destination,recordPath});
    assert.equal(report.ok,true);
    assert.equal(report.code,'pending-key');
    assert.equal(report.keyStatus,'unavailable');
    assert.equal(report.countsMatch,true);
    assert.equal(report.rehearsalVerified,true);
    assert.deepEqual(report.rehearsalReport?.counts,report.sourceReport?.counts);
    assert.equal(verifyBackupCopy(destination).ok,true);
    assert.equal(await hashFile(source),sourceHash,'source copy is read, never modified');
    assert.equal(await hashFile(manualSentinel),manualHash,'existing manual copies remain intact');
    assert.deepEqual(JSON.parse(await readFile(recordPath,'utf8')).code,'pending-key');
    const backups=new Backups(sourceDir,()=>true);
    const status=await backups.status();
    assert.equal(status.rehearsal?.code,'pending-key');
    assert.equal(status.rehearsal?.ok,true);

    const same=await rehearseRestore({source,destination:source});
    assert.equal(same.ok,false);
    assert.equal(same.code,'source-equals-destination');
    assert.equal(await hashFile(source),sourceHash);

    const occupied=join(rehearsalDir,'occupied.sqlite');
    await writeFile(occupied,'keep me');
    const occupiedReport=await rehearseRestore({source,destination:occupied});
    assert.equal(occupiedReport.ok,false);
    assert.equal(occupiedReport.code,'destination-exists');
    assert.equal(await readFile(occupied,'utf8'),'keep me');

    const missing=await rehearseRestore({source:join(dir,'missing.sqlite'),destination:join(rehearsalDir,'new.sqlite')});
    assert.equal(missing.code,'source-missing');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('restore rehearsal rejects an invalid source without creating a destination',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-invalid-'));
  try{
    const source=join(dir,'invalid.sqlite');
    const seeded=seedSource(source);
    const dbStore=new Store(source);
    dbStore.db.prepare('UPDATE robot_presets SET data=? WHERE id=?').run(JSON.stringify({id:seeded.presetId,sortOrder:1,environment:'demo',revision:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),config:seedConfig,afterSale:{positionId:'missing-bot',activationId:'act-x',armedAt:new Date().toISOString(),config:seedConfig}}),seeded.presetId);
    dbStore.close();
    const destination=join(dir,'destination.sqlite');
    const report=await rehearseRestore({source,destination});
    assert.equal(report.ok,false);
    assert.equal(report.code,'verification-failed');
    assert.ok(report.sourceReport?.problems.some(problem=>problem.code==='orphan-wait'));
    await assert.rejects(stat(destination));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('restore rehearsal cleans partial destinations and distinguishes key outcomes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-failures-'));
  try{
    const source=join(dir,'source.sqlite');
    seedSource(source);
    const enospc=join(dir,'enospc.sqlite');
    const noSpace=await rehearseRestore({source,destination:enospc,copy:async(_src,dest)=>{
      await writeFile(dest,'partial');
      throw Object.assign(new Error('no space left on device'),{code:'ENOSPC'});
    }});
    assert.equal(noSpace.ok,false);
    assert.equal(noSpace.code,'copy-failed');
    await assert.rejects(stat(enospc),'partial destination is removed');

    const afterCopy=join(dir,'after-copy.sqlite');
    const failedAfterCopy=await rehearseRestore({source,destination:afterCopy,afterCopy:()=>{throw new Error('simulated post-copy failure');}});
    assert.equal(failedAfterCopy.code,'copy-failed');
    await assert.rejects(stat(afterCopy));

    const corrupted=join(dir,'corrupted-after-copy.sqlite');
    const corruptedReport=await rehearseRestore({source,destination:corrupted,afterCopy:async dest=>{await writeFile(dest,'garbage');}});
    assert.equal(corruptedReport.code,'verification-failed');
    await assert.rejects(stat(corrupted));

    const incompatible=join(dir,'incompatible.sqlite');
    const incompatibleReport=await rehearseRestore({source,destination:incompatible,verifyKey:()=>false});
    assert.equal(incompatibleReport.ok,false);
    assert.equal(incompatibleReport.code,'key-incompatible');
    assert.equal(incompatibleReport.keyStatus,'incompatible');
    await assert.rejects(stat(incompatible));

    const throwing=join(dir,'throwing-key.sqlite');
    const throwingReport=await rehearseRestore({source,destination:throwing,verifyKey:()=>{throw new Error('wrong key');}});
    assert.equal(throwingReport.code,'key-incompatible');
    await assert.rejects(stat(throwing));

    const verified=join(dir,'verified.sqlite');
    const verifiedReport=await rehearseRestore({source,destination:verified,verifyKey:async()=>true});
    assert.equal(verifiedReport.ok,true);
    assert.equal(verifiedReport.code,'ok');
    assert.equal(verifiedReport.keyStatus,'verified');
    assert.equal(verifyBackupCopy(verified).ok,true);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('real vault key check opens matching profiles and rejects a different key',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-key-'));
  try{
    const keyDirA=join(dir,'vault-a'),keyDirB=join(dir,'vault-b');
    const vaultA=new Vault(keyDirA);
    const encrypted=vaultA.encryptText('fake-secret-plain');
    const source=join(dir,'encrypted.sqlite');
    seedSource(source,encrypted);
    assert.equal(verifyEncryptedProfiles(source,keyDirA),true);
    assert.throws(()=>verifyEncryptedProfiles(source,keyDirB));
    assert.equal(JSON.stringify(verifyBackupCopy(source)).includes('fake-secret-plain'),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('offline access restore verifies schema and revokes every restored session',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-access-restore-'));
  const identity:GoogleIdentity={issuer:'https://accounts.google.com',sub:'access-owner-sub',email:'owner@example.test',emailVerified:true};
  const provider:OidcProvider={
    authorizationUrl:({state})=>`https://accounts.google.test/authorize?state=${encodeURIComponent(state)}`,
    exchangeCode:async({callbackUrl,state})=>{
      const callback=new URL(callbackUrl);
      if(callback.searchParams.get('state')!==state||!callback.searchParams.get('code'))throw new Error('bad callback');
      return identity;
    },
  };
  const options={mode:'vps' as const,origin:'https://panel.example',redirectUri:'https://panel.example/auth/google/callback',issuer:'https://accounts.google.com',provider};
  try{
    const source=join(dir,'access.sqlite');
    const auth=new AuthService({...options,path:source});
    const enrollment=auth.createEnrollment();
    const login=async(code:string,enrollmentCode?:string)=>{
      const started=await auth.startLogin({...(enrollmentCode?{enrollmentCode}:{})});
      const state=new URL(started.url).searchParams.get('state')!;
      return auth.completeLogin(`https://panel.example/auth/google/callback?${new URLSearchParams({state,code})}`);
    };
    const first=await login('first-code',enrollment.code);
    const second=await login('second-code');
    assert.ok(first.token);assert.ok(second.token);
    auth.close();
    assert.equal(verifyAccessBackup(source).ok,true);
    assert.equal(verifyAccessBackup(source).activeSessions,2);

    const destination=join(dir,'restored','access.sqlite');
    const report=await rehearseAccessRestore({source,destination,now:Date.parse('2026-12-27T12:00:00Z')});
    assert.equal(report.ok,true);
    assert.equal(report.code,'ok');
    assert.equal(report.revoked,2);
    const revoked=verifyAccessBackup(destination);
    assert.equal(revoked.ok,true);
    assert.equal(revoked.sessions,2);
    assert.equal(revoked.activeSessions,0,'restored sessions are never valid without explicit login');

    const restored=new AuthService({...options,path:destination});
    try{
      assert.equal(restored.validateSession(first.token),undefined);
      assert.equal(restored.validateSession(second.token),undefined);
      const freshStarted=await restored.startLogin();
      const freshState=new URL(freshStarted.url).searchParams.get('state')!;
      const fresh=await restored.completeLogin(`https://panel.example/auth/google/callback?${new URLSearchParams({state:freshState,code:'fresh-code'})}`);
      assert.equal(restored.validateSession(fresh.token)?.email,identity.email,'restored users and memberships remain usable with a new login');
    }finally{restored.close();}

    const occupied=await rehearseAccessRestore({source,destination});
    assert.equal(occupied.ok,false);assert.equal(occupied.code,'destination-exists');
    const missing=await rehearseAccessRestore({source:join(dir,'missing.sqlite'),destination:join(dir,'new.sqlite')});
    assert.equal(missing.code,'source-missing');
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('restore rehearsal CLI exits 2 with pending key, 3 for occupied destination and 0/5 for vault key outcomes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-cli-'));
  try{
    const keyDirA=join(dir,'vault-a'),keyDirB=join(dir,'vault-b');
    const vaultA=new Vault(keyDirA);
    const encryptedSource=join(dir,'encrypted.sqlite');
    seedSource(encryptedSource,vaultA.encryptText('fake-secret-plain'));
    const plainSource=join(dir,'plain.sqlite');
    seedSource(plainSource);
    assert.equal((await readFile('scripts/restore-rehearsal.mjs','utf8')).includes('server/index'),false,'CLI never imports the service entrypoint');

    const pendingDestination=join(dir,'pending.sqlite');
    const pending=await runCli([plainSource,pendingDestination]);
    assert.equal(pending.code,2);
    assert.equal(pending.json.code,'pending-key');
    assert.equal((await stat(pendingDestination)).isFile(),true);

    const occupied=join(dir,'occupied.sqlite');
    await writeFile(occupied,'keep me');
    const exists=await runCli([plainSource,occupied]);
    assert.equal(exists.code,3);
    assert.equal(exists.json.code,'destination-exists');
    assert.equal(await readFile(occupied,'utf8'),'keep me');

    const verifiedDestination=join(dir,'verified.sqlite');
    const verified=await runCli([encryptedSource,verifiedDestination,'--key-dir',keyDirA]);
    assert.equal(verified.code,0);
    assert.equal(verified.json.code,'ok');
    assert.equal(verified.json.keyStatus,'verified');

    const incompatibleDestination=join(dir,'incompatible.sqlite');
    const incompatible=await runCli([encryptedSource,incompatibleDestination,'--key-dir',keyDirB]);
    assert.equal(incompatible.code,5);
    assert.equal(incompatible.json.code,'key-incompatible');
    await assert.rejects(stat(incompatibleDestination));
  }finally{await rm(dir,{recursive:true,force:true});}
});
