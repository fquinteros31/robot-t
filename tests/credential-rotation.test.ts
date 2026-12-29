import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Runtime } from '../server/runtime';
import { Vault } from '../server/security';
import { Binance, AccountUidError, parseAccountResponse } from '../server/binance';
import type { Gateway } from '../server/binance';
import type { Credentials } from '../server/security';
import { checkSpotAccess, readAccountIdentity } from '../server/spot-access';
import { canonicalUid, canReplace, migrateProfileIdentity, personalAccountFor, type VerifiedIdentity } from '../server/profile-identity';
import { CredentialRotation, type CredentialApprovalContext } from '../server/credential-rotation';
import { verifyBackupCopy } from '../server/backup-verifier';
import { verifyEncryptedProfiles } from '../server/backup-restore';
import { localApi } from './helpers/local-api';
import type { BotConfig } from '../shared/types';

const UID_A='9007199254740993';
const UID_A_NEIGHBOR='9007199254740992';
const UID_B='9007199254740995';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};

function encoded(value:string){return Buffer.from(`enc:${value}`,'utf8').toString('base64');}
function decoded(value:string){const raw=Buffer.from(value,'base64').toString('utf8');if(!raw.startsWith('enc:'))throw new Error('bad cipher');return raw.slice(4);}
function fakeVault(){
  return {
    encrypt:(value:Credentials)=>encoded(JSON.stringify(value)),
    decrypt:(value:string)=>JSON.parse(decoded(value)) as Credentials,
    encryptText:(value:string)=>encoded(value),
    decryptText:(value:string)=>decoded(value),
  };
}
type AccountBehavior={uid?:string|number;failAccount?:string;gate?:Promise<void>;disabled?:boolean;onAccount?:()=>void;};
function fixture(initialUid=UID_A){
  const store=new Store(':memory:');
  const migrated=migrateProfileIdentity(store);
  const scope=personalAccountFor(store.db,'real')!.ledgerScope;
  const vault=fakeVault();
  const behaviors=new Map<string,AccountBehavior>();
  const setAccount=(key:string,behavior:AccountBehavior)=>behaviors.set(key,behavior);
  let createdGateways=0,startedGateways=0;
  const factory=(credentials:Credentials):Gateway=>{
    createdGateways++;
    const demo=new Demo(store);
    const behavior=behaviors.get(credentials.apiKey);
    return {
      environment:credentials.environment,streamStatus:'fixture',
      account:async()=>{
        behavior?.onAccount?.();
        if(behavior?.failAccount)throw new Error(behavior.failAccount);
        if(behavior?.gate)await behavior.gate;
        const base=await demo.account();
        const uid=behavior&&'uid' in behavior?behavior.uid:credentials.environment==='testnet'?initialUid:undefined;
        const account={...base,canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'1000',locked:'0'}]} as Awaited<ReturnType<Gateway['account']>>;
        if(uid!==undefined)account.uid=uid as string;
        return account;
      },
      apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:!behavior?.disabled}),
      symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),fills:demo.fills.bind(demo),
      cancel:demo.cancel.bind(demo),place:demo.place.bind(demo),
      start:()=>{startedGateways++;},stop:()=>{},
    } as Gateway;
  };
  const runtime=new Runtime(store,vault,factory);
  let now=Date.parse('2026-12-27T12:00:00Z');
  const approvals:CredentialApprovalContext[]=[];
  let approve:boolean|((context:CredentialApprovalContext)=>boolean|Promise<boolean>)=true;
  const rotation=new CredentialRotation({
    store,runtime,createGateway:factory,
    verifyApproval:async(context)=>{approvals.push(context);return typeof approve==='function'?approve(context):approve;},
    now:()=>now,ttlMs:60_000,
  });
  return {store,migrated,scope,vault,behaviors,setAccount,factory,runtime,rotation,approvals,setApprove:(value:typeof approve)=>{approve=value;},advance:(ms:number)=>{now+=ms;},counts:()=>({createdGateways,startedGateways})};
}

function credential(environment:'real'|'testnet',apiKey:string,apiSecret='SecretValue00000001'):Credentials{
  return {environment,apiKey,apiSecret};
}

test('Binance UID contract is lossless, canonical and separates identity from trading authorization',async()=>{
  const before:VerifiedIdentity={environment:'real',uid:UID_A};
  assert.equal(canReplace(before,{...before}),true);
  assert.equal(canReplace(before,{...before,uid:UID_A_NEIGHBOR}),false);
  assert.equal(canReplace(before,{...before,environment:'testnet'}),false);
  assert.equal(canReplace(undefined,before),false);
  assert.throws(()=>canonicalUid(Number(before.uid)),/UID impreciso/);
  assert.throws(()=>canonicalUid(''),/UID inválido/);
  assert.throws(()=>canonicalUid('0'),/UID inválido/);
  assert.throws(()=>canonicalUid('1'.repeat(19)+'0'),/UID inválido/);
  assert.throws(()=>canonicalUid(undefined),/UID ausente/);

  const parsed=parseAccountResponse(`{"uid":${UID_A},"canTrade":true,"permissions":["SPOT"],"balances":[]}`);
  assert.equal(parsed.uid,UID_A);
  assert.equal(parseAccountResponse(`{"uid":${UID_A_NEIGHBOR},"canTrade":true}`).uid,UID_A_NEIGHBOR,'neighbor 64-bit values stay distinct');
  assert.equal(parseAccountResponse(`{"uid":"${UID_A}","canTrade":true}`).uid,UID_A,'text UID is canonicalized too');
  for(const raw of ['1.5','1e5','-1','0','9223372036854775808','null']){
    assert.throws(()=>parseAccountResponse(`{"uid":${raw},"canTrade":true}`),AccountUidError,raw);
  }
  assert.equal(parseAccountResponse('{"canTrade":true,"balances":[]}').uid,undefined,'missing field stays missing for the identity reader to reject');

  const original=globalThis.fetch;
  globalThis.fetch=async input=>{
    const url=new URL(String(input));
    if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    if(url.pathname==='/api/v3/account')return new Response(`{"uid":${UID_A},"canTrade":true,"accountType":"SPOT","permissions":["SPOT"],"balances":[]}`,{status:200,headers:{'Content-Type':'application/json'}});
    throw new Error(`Unexpected request ${url.pathname}`);
  };
  try{
    const account=await new Binance({environment:'testnet',apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64)}).account();
    assert.equal(account.uid,UID_A);
  }finally{globalThis.fetch=original;}

  const calls:string[]=[];
  const identityGateway:Gateway={
    environment:'real',streamStatus:'fixture',
    account:async()=>({canTrade:true,uid:UID_A,balances:[]}),
    symbols:async()=>[],ticker:async()=>'1',order:async()=>undefined,place:async()=>{throw new Error('no order');},cancel:async()=>{throw new Error('no cancel');},fills:async()=>[],
    apiRestrictions:async()=>{calls.push('restrictions');return {enableReading:false,enableSpotAndMarginTrading:false};},
    start:()=>{calls.push('start');},stop:()=>{},
  };
  const identity=await readAccountIdentity(identityGateway);
  assert.equal(identity.uid,UID_A);
  assert.equal(identity.environment,'real');
  assert.deepEqual(calls,[],'identity read does not check trading permissions, start an engine or send orders');
  await assert.rejects(()=>checkSpotAccess(identityGateway),/permiso de lectura/);
  await assert.rejects(()=>readAccountIdentity({...identityGateway,account:async()=>({canTrade:true,balances:[]})}),/UID ausente/);
});

test('prepare stores only sealed candidates, requires approval, expires/cancels and consumes once',async()=>{
  const f=fixture();
  try{
    f.setAccount('KeyInitial00000001',{uid:UID_A});
    const input={environment:'real' as const,intent:'initial' as const,apiKey:'KeyInitial00000001',apiSecret:'SecretInitial00001'};
    const prepared=await f.rotation.prepare(input);
    assert.deepEqual(Object.keys(prepared).sort(),['accountLabel','expiresAt','proposalId','status']);
    assert.equal(prepared.status,'prepared');
    assert.ok(prepared.accountLabel.endsWith(UID_A.slice(-4)));
    assert.equal(JSON.stringify(prepared).includes(UID_A),false,'full UID is not returned');
    assert.equal(JSON.stringify(prepared).includes(input.apiKey),false);
    assert.equal(JSON.stringify(prepared).includes(input.apiSecret),false);
    const raw=JSON.stringify(f.store.get('credential-rotation-proposals'));
    for(const secret of [input.apiKey,input.apiSecret,UID_A])assert.equal(raw.includes(secret),false,`${secret} must be sealed in the proposal`);
    assert.equal(f.counts().createdGateways,1,'temporary candidate gateway was created');
    assert.equal(f.runtime.credentials('real'),undefined,'prepare never touches active credentials');
    assert.equal(personalAccountFor(f.store.db,'real')?.verifiedUidCiphertext,undefined,'prepare alone does not link the UID');

    const rotationWithoutVerifier=new CredentialRotation({store:f.store,runtime:f.runtime,createGateway:f.factory,now:()=>Date.parse('2026-12-27T12:00:00Z')});
    await assert.rejects(()=>rotationWithoutVerifier.confirm(prepared.proposalId),/verificación adicional/i);
    assert.ok(f.store.get('credential-rotation-proposals'),'proposal remains until confirmation succeeds or expires');

    f.setApprove(false);
    await assert.rejects(()=>f.rotation.confirm(prepared.proposalId,{kind:'fake'}),/rechazada/i);
    assert.ok(f.store.get('credential-rotation-proposals'));
    f.setApprove(true);
    const applied=await f.rotation.confirm(prepared.proposalId,{kind:'fake'});
    assert.equal(applied.status,'applied');
    assert.equal(applied.credentialVersion,1);
    assert.equal(f.approvals.length,2);
    assert.equal(f.approvals[1].action,'binance-credential');
    assert.equal(f.approvals[1].proposalId,prepared.proposalId);
    assert.equal(f.store.get('credential-rotation-proposals'),undefined,'candidate is deleted after confirmation');
    const account=personalAccountFor(f.store.db,'real')!;
    assert.equal(account.credentialVersion,1);
    assert.ok(account.verifiedUidCiphertext&&account.verifiedUidCiphertext!==UID_A);
    assert.equal(f.runtime.unsealText(account.verifiedUidCiphertext!),UID_A);
    assert.deepEqual(f.runtime.credentials('real'),{environment:input.environment,apiKey:input.apiKey,apiSecret:input.apiSecret});
    await assert.rejects(()=>f.rotation.confirm(prepared.proposalId),/no existe|consumida/i);

    // Replaying an old prepared candidate after a version change is rejected and removed.
    f.setAccount('KeySecond000000001',{uid:UID_A});
    const stale=await f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeySecond000000001',apiSecret:'SecretSecond000001'});
    assert.ok(stale.proposalId);
    assert.equal(f.store.get('credential-rotation-proposals')!==undefined,true);
    f.rotation.cancel(stale.proposalId);
    assert.equal(f.store.get('credential-rotation-proposals'),undefined);

    // Expiry removes the candidate and refuses confirmation.
    f.setAccount('KeyThird0000000001',{uid:UID_A});
    const expiring=await f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyThird0000000001',apiSecret:'SecretThird0000001'});
    f.advance(60_001);
    await assert.rejects(()=>f.rotation.confirm(expiring.proposalId),/no existe|consumida|venci/i);
    assert.equal(f.store.get('credential-rotation-proposals'),undefined,'expired candidate is deleted');
    assert.equal(f.runtime.credentials('real')?.apiKey,input.apiKey,'active credentials stay on the original key');
  }finally{f.runtime.stop();f.store.close();}
});

test('replacement keeps account/scope only for the same verified UID and blocks pending work except recovery',async()=>{
  const f=fixture();
  try{
    const scope=f.scope;
    const accountId=personalAccountFor(f.store.db,'real')!.accountId;
    f.setAccount('KeyInitial00000001',{uid:UID_A});
    const initial=await f.rotation.prepare({environment:'real',intent:'initial',apiKey:'KeyInitial00000001',apiSecret:'SecretInitial00001'});
    await f.rotation.confirm(initial.proposalId);
    // Persist one synthetic bot attributed to the account scope; replacement must keep it.
    const bot={id:randomUUID(),environment:'real' as const,config,status:'COMPLETED' as const,capitalReserved:'50',entryClientId:'b',exitClientId:'s',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,buyCost:'50',realizedPnl:'1',realizedPercent:'2',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),finishedAt:new Date().toISOString()};
    f.store.attributeBot(bot.id,scope);f.store.save(bot,'ROBOT_CREATED');

    // UID absent / imprecise / different / provider failure never substitutes or merges.
    f.setAccount('KeyMissingUid000001',{});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyMissingUid000001',apiSecret:'SecretMissing00001'}),/UID ausente/);
    f.setAccount('KeyPrecise00000001',{uid:Number(UID_A)});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyPrecise00000001',apiSecret:'SecretPrecise00001'}),/UID impreciso/);
    f.setAccount('KeyDifferent000001',{uid:UID_B});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyDifferent000001',apiSecret:'SecretDifferent0001'}),/otra cuenta de Binance/);
    f.setAccount('KeyOffline00000001',{uid:UID_A,failAccount:'Binance temporalmente caído'});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyOffline00000001',apiSecret:'SecretOffline00001'}),/temporalmente caído/);
    assert.equal(personalAccountFor(f.store.db,'real')!.credentialVersion,1);
    assert.equal(f.runtime.credentials('real')?.apiKey,'KeyInitial00000001');
    assert.equal(f.store.get('credential-rotation-proposals'),undefined);

    // Pending work blocks normal replacement before and after the network check.
    f.store.set('activation-queue',[{id:randomUUID(),presetId:randomUUID(),environment:'real',status:'queued'}]);
    f.setAccount('KeyBlocked00000001',{uid:UID_A});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyBlocked00000001',apiSecret:'SecretBlocked00001'}),/pendientes|cola/);
    f.store.set('activation-queue',[]);
    f.setAccount('KeyRace00000000001',{uid:UID_A});
    const prepared=await f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyRace00000000001',apiSecret:'SecretRace00000001'});
    f.store.set('activation-queue',[{id:randomUUID(),presetId:randomUUID(),environment:'real',status:'queued'}]);
    await assert.rejects(()=>f.rotation.confirm(prepared.proposalId),/pendientes|cola/);
    assert.equal(f.runtime.credentials('real')?.apiKey,'KeyInitial00000001','pending work arriving during validation keeps the old key');
    assert.ok(f.store.get('credential-rotation-proposals'),'retryable pending-work rejection keeps the proposal');
    f.store.set('activation-queue',[]);
    const applied=await f.rotation.confirm(prepared.proposalId);
    assert.equal(applied.credentialVersion,2);
    let account=personalAccountFor(f.store.db,'real')!;
    assert.equal(account.accountId,accountId);
    assert.equal(account.ledgerScope,scope,'scope never changes on rotation');
    assert.equal(f.runtime.unsealText(account.verifiedUidCiphertext!),UID_A);
    assert.equal(f.runtime.credentials('real')?.apiKey,'KeyRace00000000001');
    assert.equal(f.store.profileOfBot(bot.id),scope,'history stays attributed');
    assert.equal(f.store.bot(bot.id).id,bot.id);

    // Two proposals for the same version: only one confirmation can apply.
    f.setAccount('KeyConcurrent00001',{uid:UID_A});
    f.setAccount('KeyConcurrent00002',{uid:UID_A});
    const p1=await f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyConcurrent00001',apiSecret:'SecretConcurrent001'});
    const p2=await f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyConcurrent00002',apiSecret:'SecretConcurrent002'});
    const results=await Promise.allSettled([f.rotation.confirm(p1.proposalId),f.rotation.confirm(p2.proposalId)]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1,'exactly one concurrent confirmation wins');
    assert.equal(results.filter(result=>result.status==='rejected').length,1);
    account=personalAccountFor(f.store.db,'real')!;
    assert.equal(account.credentialVersion,3,'version increases once for the winning confirmation');
    assert.equal(f.store.get('credential-rotation-proposals'),undefined,'all proposals for the account are cleared');

    // Recovery is the exceptional path allowed with pending work, still requiring the same UID.
    const recoveryJob={id:randomUUID(),presetId:randomUUID(),environment:'real' as const,status:'queued' as const,createdAt:new Date().toISOString()};
    f.store.set('activation-queue',[recoveryJob]);
    f.setAccount('KeyRecovery0000001',{uid:UID_A});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyRecovery0000001',apiSecret:'SecretRecovery00001'}),/pendientes|cola/);
    const recovery=await f.rotation.prepare({environment:'real',intent:'recover',apiKey:'KeyRecovery0000001',apiSecret:'SecretRecovery00001'});
    const recovered=await f.rotation.confirm(recovery.proposalId);
    assert.equal(recovered.intent,'recover');
    assert.equal(recovered.credentialVersion,4);
    account=personalAccountFor(f.store.db,'real')!;
    assert.equal(account.ledgerScope,scope);
    assert.equal(f.runtime.credentials('real')?.apiKey,'KeyRecovery0000001');
    assert.deepEqual(f.store.get('activation-queue'),[recoveryJob],'pending work is preserved for recovery');

    // Deleting the connection preserves account/UID/scope and reconnect requires the same UID.
    f.store.set('activation-queue',[]);
    await f.runtime.remove('real');
    assert.equal(f.runtime.credentials('real'),undefined);
    account=personalAccountFor(f.store.db,'real')!;
    assert.equal(account.accountId,accountId);
    assert.equal(account.ledgerScope,scope);
    assert.equal(account.verifiedUidCiphertext!==undefined,true);
    f.setAccount('KeyDifferentAfterDel',{uid:UID_B});
    await assert.rejects(()=>f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyDifferentAfterDel',apiSecret:'SecretDiffAfter0001'}),/otra cuenta de Binance/);
    f.setAccount('KeyReconnect000001',{uid:UID_A});
    const reconnect=await f.rotation.prepare({environment:'real',intent:'replace',apiKey:'KeyReconnect000001',apiSecret:'SecretReconnect0001'});
    const reconnected=await f.rotation.confirm(reconnect.proposalId);
    assert.equal(reconnected.credentialVersion,5);
    assert.equal(personalAccountFor(f.store.db,'real')!.accountId,accountId);
    assert.equal(f.runtime.unsealText(personalAccountFor(f.store.db,'real')!.verifiedUidCiphertext!),UID_A);
  }finally{f.runtime.stop();f.store.close();}
});

test('credential replacement HTTP flow rejects the old shortcut, keeps the UID on delete and verifies sealed backups',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-credential-backup-'));
  const uidByKey:Record<string,string>={'HttpInitialKey00001':UID_A,'HttpReplaceKey00001':UID_A,'HttpForeignKey00001':UID_B};
  const api=await localApi({
    prepareStore:store=>{migrateProfileIdentity(store);},
    wrapGateway:(gateway,credentials)=>({
      ...gateway,
      environment:credentials.environment,
      apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),
      account:async()=>({...(await gateway.account()),canTrade:true,accountType:'SPOT',permissions:['SPOT'],uid:uidByKey[credentials.apiKey]}),
    }),
    verifyCredentialChange:()=>true,
  });
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const post=(path:string,body:unknown)=>api.call(path,'POST',body,auth);
    const initial=await post('/settings/binance/prepare',{environment:'real',intent:'initial',apiKey:'HttpInitialKey00001',apiSecret:'HttpSecret00000001'});
    assert.equal(initial.status,200);
    assert.deepEqual(Object.keys(initial.body).sort(),['accountLabel','expiresAt','proposalId','status']);
    const confirmed=await post('/settings/binance/confirm',{proposalId:initial.body.proposalId});
    assert.equal(confirmed.status,200);
    assert.equal(confirmed.body.status,'applied');
    assert.equal(confirmed.body.credentialVersion,1);
    const accountBefore=personalAccountFor(api.store.db,'real')!;
    assert.equal(api.store.db.prepare('SELECT COUNT(*) AS n FROM trading_accounts WHERE verified_uid_ciphertext IS NOT NULL').get()!.n,1);

    const shortcut=await api.call('/settings','PUT',{environment:'real',apiKey:'HttpReplaceKey00001',apiSecret:'HttpSecret00000002'},auth);
    assert.equal(shortcut.status,409);
    assert.equal(shortcut.body.code,'REPLACEMENT_REQUIRES_APPROVAL');
    assert.equal(api.store.get('credentials-real')!==undefined,true);
    assert.equal(shortcut.body.error.includes('HttpSecret'),false);

    const foreign=await post('/settings/binance/prepare',{environment:'real',intent:'replace',apiKey:'HttpForeignKey00001',apiSecret:'HttpSecret00000003'});
    assert.equal(foreign.status,409);
    assert.equal(foreign.body.code,'UID_MISMATCH');
    // M28 case: a rejected substitution never deletes the previous connection.
    assert.equal(api.store.get('credentials-real')!==undefined,true,'rejected replacement keeps the previous credentials');
    assert.equal(personalAccountFor(api.store.db,'real')!.credentialVersion,1,'rejected replacement keeps the previous version');

    const prepared=await post('/settings/binance/prepare',{environment:'real',intent:'replace',apiKey:'HttpReplaceKey00001',apiSecret:'HttpSecret00000002'});
    assert.equal(prepared.status,200);
    const replaced=await post('/settings/binance/confirm',{proposalId:prepared.body.proposalId});
    assert.equal(replaced.status,200);
    assert.equal(replaced.body.credentialVersion,2);
    const accountAfter=personalAccountFor(api.store.db,'real')!;
    assert.equal(accountAfter.accountId,accountBefore.accountId);
    assert.equal(accountAfter.ledgerScope,accountBefore.ledgerScope);
    assert.equal(api.store.get('credential-rotation-proposals'),undefined);

    const deleted=await api.call('/settings','DELETE',{environment:'real'},auth);
    assert.equal(deleted.status,200);
    assert.equal(deleted.body.accountRetained,true);
    assert.equal(api.store.get('credentials-real'),undefined);
    assert.ok(personalAccountFor(api.store.db,'real')!.verifiedUidCiphertext,'deleting credentials does not unlink the verified UID');
  }finally{await api.close();}

  try{
    const path=join(dir,'identity.sqlite');
    const keyDir=join(dir,'vault');
    const vault=new Vault(keyDir);
    const store=new Store(path);
    migrateProfileIdentity(store);
    const demo=new Demo(store);
    const runtime=new Runtime(store,vault,(credentials:Credentials):Gateway=>({
      environment:credentials.environment,streamStatus:'fixture',
      account:async()=>({...(await demo.account()),canTrade:true,accountType:'SPOT',permissions:['SPOT'],uid:UID_A}),
      apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),
      symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),fills:demo.fills.bind(demo),cancel:demo.cancel.bind(demo),place:demo.place.bind(demo),start:()=>{},stop:()=>{},
    }));
    try{
      await runtime.save(credential('real','BackupKey000000001','BackupSecret0000001'));
      const rotation=new CredentialRotation({store,runtime,createGateway:credentials=>({
        environment:credentials.environment,streamStatus:'fixture',
        account:async()=>({...(await demo.account()),canTrade:true,accountType:'SPOT',permissions:['SPOT'],uid:UID_A}),
        apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),
        symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),fills:demo.fills.bind(demo),cancel:demo.cancel.bind(demo),place:demo.place.bind(demo),start:()=>{},stop:()=>{},
      }),verifyApproval:()=>true});
      const proposal=await rotation.prepare({environment:'real',intent:'replace',apiKey:'BackupNextKey000001',apiSecret:'BackupNextSecret0001'});
      assert.ok(proposal.proposalId);
      const before=verifyBackupCopy(path);
      assert.equal(before.ok,true);
      assert.equal(before.versions.future,false);
      assert.equal(verifyEncryptedProfiles(path,keyDir),true);
      assert.throws(()=>verifyEncryptedProfiles(path,join(dir,'wrong-vault')));
      assert.equal(JSON.stringify(before).includes(UID_A),false);
      runtime.stop();
    }finally{try{runtime.stop();}catch{}store.close();}
    const db=new (await import('node:sqlite')).DatabaseSync(path);
    try{
      db.prepare("UPDATE trading_accounts SET profile_id='missing-profile' WHERE environment='real'").run();
      db.prepare("UPDATE settings SET value='99' WHERE key='profile_identity_schema_version'").run();
    }finally{db.close();}
    const broken=verifyBackupCopy(path);
    assert.equal(broken.ok,false);
    assert.equal(broken.versions.future,true);
    assert.ok(broken.problems.some(problem=>problem.code==='orphan-trading-account'));
    assert.ok(broken.problems.some(problem=>problem.code==='future-identity-version'));
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});