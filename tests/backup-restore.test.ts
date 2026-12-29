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
import { rehearseRestore, verifyEncryptedProfiles, restoreRequirements, restoreIntoEmptyInstallation, admitRestoredEntries, restoredEntriesBlocked, restoreRehearsalExitCode, classifyRestoreKeyError } from '../server/backup-restore';
import { ExternalVaultError, FakeExternalVaultProvider, openVaultWithExternalCustody } from '../server/external-vault';
import { assertEntriesAllowed } from '../server/entry-pause';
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
    new Vault(keyDirB); // an existing but different keyring: a wrong key (exit 5), not missing custody (exit 6)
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

test('restore rehearsal separates temporary unavailability, access loss and wrong key',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-access-'));
  try{
    const source=join(dir,'source.sqlite');
    seedSource(source);

    const temporaryDest=join(dir,'temporary.sqlite');
    const temporary=await rehearseRestore({source,destination:temporaryDest,verifyKey:()=>({verified:false,kind:'temporary-unavailable'})});
    assert.equal(temporary.ok,true);
    assert.equal(temporary.code,'pending-key');
    assert.equal(temporary.accessKind,'temporary-unavailable');
    assert.equal(temporary.keyStatus,'unavailable');
    assert.equal(temporary.entriesBlocked,true);
    assert.equal(temporary.reconciliation,'unconfirmed');
    assert.match(temporary.message,/No se afirma que el acceso se conserve/);
    assert.equal((await stat(temporaryDest)).isFile(),true,'a retryable outage keeps the verified copy for a later key check');

    const lostDest=join(dir,'lost.sqlite');
    const lost=await rehearseRestore({source,destination:lostDest,verifyKey:()=>{throw new ExternalVaultError('access-lost','custodia perdida');}});
    assert.equal(lost.ok,false);
    assert.equal(lost.code,'key-access-lost');
    assert.equal(lost.accessKind,'access-lost');
    assert.equal(lost.keyStatus,'access-lost');
    await assert.rejects(stat(lostDest));

    const deniedDest=join(dir,'denied.sqlite');
    const denied=await rehearseRestore({source,destination:deniedDest,verifyKey:async()=>({verified:false,kind:'access-lost'})});
    assert.equal(denied.code,'key-access-lost');

    const wrongDest=join(dir,'wrong.sqlite');
    const wrong=await rehearseRestore({source,destination:wrongDest,verifyKey:()=>{throw new ExternalVaultError('wrong-key','clave incorrecta');}});
    assert.equal(wrong.code,'key-incompatible');
    assert.equal(wrong.accessKind,'wrong-key');

    // No keyring was provided at all: lost custody, distinct from a wrong key.
    const missingDest=join(dir,'missing-keyring.sqlite');
    const missing=await rehearseRestore({source,destination:missingDest,verifyKey:path=>verifyEncryptedProfiles(path,join(dir,'no-such-keyring'))});
    assert.equal(missing.code,'key-access-lost');
    assert.equal(missing.accessKind,'access-lost');
    assert.equal(classifyRestoreKeyError(new Error('Falta la clave de cifrado del servidor y existen perfiles cifrados. No se creó una clave nueva.')),'access-lost');
    assert.equal(classifyRestoreKeyError(new Error('clave incorrecta')),'wrong-key');
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('restore inventory records required versions and custody without any sensitive material',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-inventory-'));
  try{
    const keyDir=join(dir,'vault');
    const vault=new Vault(keyDir);
    const source=join(dir,'inventory.sqlite');
    seedSource(source);
    const store=new Store(source);
    const apiSecretMarker='APISECRET-INVENTORY-MARKER-1234567890';
    const token='123456789:'+'I'.repeat(35);
    store.set('credentials-real',vault.encrypt({environment:'real',apiKey:'A'.repeat(32),apiSecret:apiSecretMarker}));
    store.set('telegram-price-alerts',{stepPercent:3,revision:randomUUID(),levelsId:randomUUID(),destination:vault.encryptText(JSON.stringify({token,chatId:'-1001234'}))});
    store.close();

    const requirements=restoreRequirements(source,{kind:'external',custodian:'Cuenta del proveedor externo del operador',reference:'fake://profile-a/v1'});
    assert.equal(requirements.requiresVaultKey,true);
    assert.equal(requirements.telegramOnly,false);
    assert.deepEqual(requirements.keyVersions,[1]);
    assert.equal(requirements.encrypted.credentials,1);
    assert.equal(requirements.encrypted.telegram,1);
    assert.equal(requirements.custody.kind,'external');
    assert.equal(requirements.custody.reference,'fake://profile-a/v1');
    assert.ok(requirements.operationsRequired.includes('verify-telegram-destination'));
    const serialized=JSON.stringify(requirements);
    for(const marker of [apiSecretMarker,token,'-1001234']){
      assert.equal(serialized.includes(marker),false,`inventory leaked ${marker}`);
    }

    const telegramOnlySource=join(dir,'telegram-only.sqlite');
    seedSource(telegramOnlySource);
    const telegramStore=new Store(telegramOnlySource);
    telegramStore.set('telegram-price-alerts',{stepPercent:3,revision:randomUUID(),levelsId:randomUUID(),destination:vault.encryptText(JSON.stringify({token,chatId:'-1001234'}))});
    telegramStore.close();
    const telegramRequirements=restoreRequirements(telegramOnlySource);
    assert.equal(telegramRequirements.telegramOnly,true);
    assert.equal(telegramRequirements.encrypted.credentials,0);
    assert.equal(telegramRequirements.requiresVaultKey,true);
    assert.equal(verifyEncryptedProfiles(telegramOnlySource,keyDir),true);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('restore into an empty installation blocks entries until key and reconciliation are confirmed',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-empty-'));
  try{
    const keyDir=join(dir,'vault-a');
    const wrongKeyDir=join(dir,'vault-b');
    const vaultA=new Vault(keyDir);
    new Vault(wrongKeyDir);
    const source=join(dir,'source.sqlite');
    seedSource(source,vaultA.encryptText(JSON.stringify({environment:'real',apiKey:'A'.repeat(32),apiSecret:'B'.repeat(32)})));
    const sourceHash=await hashFile(source);

    // No key supplied: no empty key is invented and entries stay blocked.
    const missingDest=join(dir,'empty','missing.sqlite');
    const missing=await restoreIntoEmptyInstallation({source,destination:missingDest});
    assert.equal(missing.ok,false);
    assert.equal(missing.code,'key-missing');
    assert.equal(missing.entriesBlocked,true);
    assert.equal(missing.entryPauseApplied,true);
    assert.equal(missing.reconciliation,'unconfirmed');
    const missingStore=new Store(missingDest);
    try{
      assert.equal(restoredEntriesBlocked(missingStore),true);
      assert.throws(()=>assertEntriesAllowed(missingStore),/pausadas/);
      assert.throws(()=>admitRestoredEntries(missingStore,{accessKind:'unknown',reconciliationConfirmed:true}),/sin confirmar la clave/);
      assert.throws(()=>admitRestoredEntries(missingStore,{accessKind:'verified',reconciliationConfirmed:false}),/sin confirmar la conciliación/);
      admitRestoredEntries(missingStore,{accessKind:'verified',reconciliationConfirmed:true});
      assert.equal(restoredEntriesBlocked(missingStore),false);
    }finally{missingStore.close();}

    // Wrong key: the rehearsal destination is removed and the source is untouched.
    const wrongDest=join(dir,'empty','wrong.sqlite');
    const wrong=await restoreIntoEmptyInstallation({source,destination:wrongDest,keyDirectory:wrongKeyDir});
    assert.equal(wrong.ok,false);
    assert.equal(wrong.code,'key-incompatible');
    assert.equal(wrong.accessKind,'wrong-key');
    assert.equal(wrong.entryPauseApplied,false);
    await assert.rejects(stat(wrongDest));

    // Correct key: restored, but entries remain paused pending reconciliation.
    const okDest=join(dir,'empty','ok.sqlite');
    const restored=await restoreIntoEmptyInstallation({source,destination:okDest,keyDirectory:keyDir});
    assert.equal(restored.ok,true);
    assert.equal(restored.code,'ok');
    assert.equal(restored.accessKind,'verified');
    assert.equal(restored.reconciliation,'pending');
    assert.equal(restored.entriesBlocked,true);
    assert.equal(restored.entryPauseApplied,true);
    const okStore=new Store(okDest);
    try{
      assert.equal(restoredEntriesBlocked(okStore),true);
      assert.equal(verifyEncryptedProfiles(okDest,keyDir),true);
    }finally{okStore.close();}
    assert.equal(await hashFile(source),sourceHash,'source backup is never modified');

    // Occupied destination in the empty installation is never overwritten.
    const occupied=await restoreIntoEmptyInstallation({source,destination:okDest,keyDirectory:keyDir});
    assert.equal(occupied.code,'destination-exists');
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('restore into an empty installation works through external custody and reports outages separately',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-external-'));
  try{
    const provider=new FakeExternalVaultProvider();
    const vault=await openVaultWithExternalCustody(provider,{profileId:'personal'});
    const source=join(dir,'source.sqlite');
    seedSource(source,vault.encryptText('external-sealed-marker-text'));
    const sourceReport=verifyBackupCopy(source);
    assert.equal(JSON.stringify(sourceReport).includes('external-sealed-marker-text'),false);

    const dest=join(dir,'empty','restored.sqlite');
    const restored=await restoreIntoEmptyInstallation({
      source,destination:dest,externalProvider:provider,profileId:'personal',
      custody:{kind:'external',custodian:'Proveedor externo del operador (simulado)',reference:'fake://personal/v1'},
    });
    assert.equal(restored.ok,true);
    assert.equal(restored.accessKind,'verified');
    assert.equal(restored.requirements.custody.reference,'fake://personal/v1');
    assert.equal(JSON.stringify(restored).includes('external-sealed-marker-text'),false);

    provider.setUnavailable('personal',true);
    const outageDest=join(dir,'empty','outage.sqlite');
    const outage=await restoreIntoEmptyInstallation({source,destination:outageDest,externalProvider:provider,profileId:'personal'});
    assert.equal(outage.ok,false);
    assert.equal(outage.code,'key-unavailable');
    assert.equal(outage.accessKind,'temporary-unavailable');
    assert.equal(outage.entryPauseApplied,true);
    assert.match(outage.message,/No se afirma que el acceso se conserve/);
    provider.setUnavailable('personal',false);

    const otherProvider=new FakeExternalVaultProvider();
    const wrongDest=join(dir,'empty','wrong.sqlite');
    const wrong=await restoreIntoEmptyInstallation({source,destination:wrongDest,externalProvider:otherProvider,profileId:'personal'});
    assert.equal(wrong.ok,false);
    assert.equal(wrong.code,'key-access-lost','a provider holding no custody for the profile is lost access, not a wrong key');
    await assert.rejects(stat(wrongDest));
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('restore rehearsal records never contain sealed or plain secret material',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-noleak-'));
  try{
    const keyDir=join(dir,'vault');
    const vault=new Vault(keyDir);
    const plainMarker='PLAINTEXT-MARKER-DO-NOT-LEAK-abcdef';
    const source=join(dir,'source.sqlite');
    seedSource(source,vault.encryptText(plainMarker));
    const destination=join(dir,'destination.sqlite');
    const recordPath=join(dir,'restore-rehearsal.json');
    const report=await rehearseRestore({source,destination,recordPath,verifyKey:path=>verifyEncryptedProfiles(path,keyDir)});
    assert.equal(report.ok,true);
    const record=await readFile(recordPath,'utf8');
    assert.equal(record.includes(plainMarker),false);
    assert.equal(JSON.stringify(report).includes(plainMarker),false);
    assert.equal(JSON.stringify(report).includes(vault.encryptText(plainMarker)),false);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('restore rehearsal exit codes separate wrong key, lost access and temporary unavailability',async()=>{
  assert.equal(restoreRehearsalExitCode({code:'ok',accessKind:'verified'}),0);
  assert.equal(restoreRehearsalExitCode({code:'pending-key',accessKind:'unknown'}),2);
  assert.equal(restoreRehearsalExitCode({code:'pending-key',accessKind:'not-required'}),2);
  assert.equal(restoreRehearsalExitCode({code:'destination-exists'}),3);
  assert.equal(restoreRehearsalExitCode({code:'verification-failed'}),4);
  assert.equal(restoreRehearsalExitCode({code:'copy-failed'}),4);
  assert.equal(restoreRehearsalExitCode({code:'key-incompatible',accessKind:'wrong-key'}),5);
  assert.equal(restoreRehearsalExitCode({code:'key-access-lost',accessKind:'access-lost'}),6);
  assert.equal(restoreRehearsalExitCode({code:'key-missing'}),6);
  assert.equal(restoreRehearsalExitCode({code:'pending-key',accessKind:'temporary-unavailable'}),7);
  assert.equal(restoreRehearsalExitCode({code:'key-unavailable'}),7);
  assert.equal((await readFile('scripts/restore-rehearsal.mjs','utf8')).includes('restoreRehearsalExitCode(report)'),true,'CLI uses the shared classification helper');
});

test('restore CLI exits 6 when no keyring custody was provided and 5 for a wrong keyring',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-restore-cli-access-'));
  try{
    const keyDirA=join(dir,'vault-a'),keyDirB=join(dir,'vault-b');
    const vaultA=new Vault(keyDirA);
    new Vault(keyDirB);
    const source=join(dir,'encrypted.sqlite');
    seedSource(source,vaultA.encryptText('fake-secret-plain'));

    const missingDest=join(dir,'missing.sqlite');
    const missing=await runCli([source,missingDest,'--key-dir',join(dir,'no-such-keyring')]);
    assert.equal(missing.code,6);
    assert.equal(missing.json.code,'key-access-lost');
    assert.equal(missing.json.accessKind,'access-lost');
    assert.equal(JSON.stringify(missing.json).includes('fake-secret-plain'),false);
    await assert.rejects(stat(missingDest));

    const wrongDest=join(dir,'wrong.sqlite');
    const wrong=await runCli([source,wrongDest,'--key-dir',keyDirB]);
    assert.equal(wrong.code,5);
    assert.equal(wrong.json.code,'key-incompatible');
    await assert.rejects(stat(wrongDest));
  }finally{await rm(dir,{recursive:true,force:true});}
});
