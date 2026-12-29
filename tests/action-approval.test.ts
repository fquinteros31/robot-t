import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { migrateProfileIdentity } from '../server/profile-identity';
import { Store } from '../server/store';
import { ActionApproval, ActionApprovalError, type ApprovalContext, type WebAuthnAdapter } from '../server/action-approval';
import { ROUTE_POLICIES, routePolicy } from '../server/route-policy';
import type { BotConfig } from '../shared/types';
import { localApi } from './helpers/local-api';

class FakeWebAuthn implements WebAuthnAdapter{
  sequence=0;
  failVerification=false;
  userVerified=true;
  async generateRegistrationOptions(input:{rpName:string;rpID:string;userName:string;userID:string;excludeCredentials:Array<{id:string;transports?:string[]}>}){
    return {
      challenge:`reg-challenge-${++this.sequence}`,rp:{name:input.rpName,id:input.rpID},
      user:{id:'dXNlcg',name:input.userName,displayName:input.userName},
      pubKeyCredParams:[{alg:-7,type:'public-key' as const}],timeout:60_000,attestation:'none' as const,
      excludeCredentials:input.excludeCredentials.map(item=>({...item,type:'public-key' as const})),authenticatorSelection:{residentKey:'preferred' as const,userVerification:'required' as const},
    };
  }
  async verifyRegistration(input:{response:unknown;expectedChallenge:string;expectedOrigin:string;expectedRPID:string;requireUserVerification:boolean}){
    const response=input.response as {challenge?:string;credentialId?:string;userVerified?:boolean}|undefined;
    if(!response?.credentialId||response.challenge!==input.expectedChallenge||input.requireUserVerification!==true||response.userVerified===false){
      return {verified:false,credentialId:'',publicKey:'',counter:0};
    }
    return {verified:true,credentialId:response.credentialId,publicKey:`public-key-${response.credentialId}`,counter:0,transports:['internal'],deviceType:'singleDevice',backedUp:false,userVerified:true};
  }
  async generateAuthenticationOptions(input:{rpID:string;allowCredentials:Array<{id:string;transports?:string[]}>;timeout:number}){
    return {challenge:`auth-challenge-${++this.sequence}`,rpId:input.rpID,allowCredentials:input.allowCredentials.map(item=>({...item,type:'public-key' as const})),timeout:input.timeout,userVerification:'required' as const};
  }
  async verifyAuthentication(input:{response:unknown;expectedChallenge:string;expectedOrigin:string;expectedRPID:string;credential:{id:string;publicKey:string;counter:number;transports?:string[]};requireUserVerification:boolean}){
    const response=input.response as {id?:string;challenge?:string;userVerified?:boolean}|undefined;
    if(this.failVerification||this.userVerified===false||!response||response.userVerified===false||response.id!==input.credential.id||response.challenge!==input.expectedChallenge||input.requireUserVerification!==true){
      return {verified:false,newCounter:input.credential.counter,userVerified:false};
    }
    return {verified:true,newCounter:input.credential.counter+1,userVerified:true};
  }
}

function registrationResponse(options:{challenge:string},credentialId:string){
  return {challenge:options.challenge,credentialId,userVerified:true};
}
function authenticationResponse(options:{challenge:string},credentialId:string){
  return {id:credentialId,challenge:options.challenge,userVerified:true};
}
function baseContext(overrides:Partial<ApprovalContext>={}):ApprovalContext{
  return {
    sessionId:'screen-1',userId:'user-1',profileId:'personal',accountId:'account-real',
    environment:'real',credentialVersion:3,origin:'https://panel.example',rpID:'panel.example',userName:'owner@example.test',
    ...overrides,
  };
}
function setup(){
  const store=new Store(':memory:');
  const webauthn=new FakeWebAuthn();
  let now=Date.parse('2026-12-27T12:00:00Z');
  const approvals=new ActionApproval({store,webauthn,now:()=>now});
  const owner={sessionId:'screen-1',userId:'user-1',profileId:'personal',origin:'https://panel.example',rpID:'panel.example',userName:'owner@example.test'};
  const register=async(credentialId:string,label:string,who=owner)=>{
    const begun=await approvals.beginRegistration(who);
    return approvals.finishRegistration(begun.registrationId,registrationResponse(begun.options,credentialId),who,label);
  };
  return {store,webauthn,approvals,owner,register,advance:(ms:number)=>{now+=ms;},now:()=>now};
}

function extractDeclaredRoutes(source:string):string[]{
  const declared:string[]=[];
  for(const match of source.matchAll(/app\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g)){
    declared.push(`${match[1].toUpperCase()} ${match[3]}`);
  }
  for(const match of source.matchAll(/app\.get\(\[([^\]]+)\]/g)){
    for(const path of match[1].matchAll(/['"]([^'"]+)['"]/g))declared.push(`GET ${path[1]}`);
  }
  return declared;
}
function routeInventoryProblems(declared:readonly string[],policies:readonly {method:string;path:string}[]):string[]{
  const problems:string[]=[];
  const countRoutes=(routes:readonly string[],label:string)=>{
    const counts=new Map<string,number>();
    for(const route of routes)counts.set(route,(counts.get(route)??0)+1);
    for(const [route,count] of counts)if(count>1)problems.push(`duplicate ${label} route: ${route}`);
    return new Set(counts.keys());
  };
  const declaredSet=countRoutes(declared,'declared');
  const inventorySet=countRoutes(policies.map(policy=>`${policy.method} ${policy.path}`),'policy');
  for(const route of declaredSet)if(!inventorySet.has(route))problems.push(`route without policy: ${route}`);
  for(const route of inventorySet)if(!declaredSet.has(route))problems.push(`policy without route: ${route}`);
  return problems;
}

test('route inventory fails for a new route without policy, an extra policy and duplicates',()=>{
  const synthetic=extractDeclaredRoutes(`app.get('/api/history',handler);app.post('/api/nueva',handler);app.get(['/api/a','/api/b'],handler);`);
  assert.deepEqual(synthetic,['GET /api/history','POST /api/nueva','GET /api/a','GET /api/b']);
  const problems=routeInventoryProblems(synthetic,[
    {method:'GET',path:'/api/history'},{method:'GET',path:'/api/a'},
    {method:'GET',path:'/api/b'},{method:'POST',path:'/api/extra'},
  ]);
  assert.ok(problems.includes('route without policy: POST /api/nueva'),problems.join('; '));
  assert.ok(problems.includes('policy without route: POST /api/extra'),problems.join('; '));
  const duplicated=routeInventoryProblems(
    ['GET /api/history','GET /api/history'],
    [{method:'GET',path:'/api/history'},{method:'GET',path:'/api/history'}],
  );
  assert.ok(duplicated.includes('duplicate declared route: GET /api/history'),duplicated.join('; '));
  assert.ok(duplicated.includes('duplicate policy route: GET /api/history'),duplicated.join('; '));
});

test('route inventory covers every method and route in server/app.ts and server/routes/',async()=>{
  const files=['server/app.ts'];
  try{
    for(const name of (await readdir('server/routes')).sort()){
      if(name.endsWith('.ts'))files.push(join('server','routes',name));
    }
  }catch(error){
    if((error as {code?:unknown}).code!=='ENOENT')throw error;
  }
  const declared:string[]=[];
  for(const file of files)declared.push(...extractDeclaredRoutes(await readFile(file,'utf8')));
  assert.deepEqual(routeInventoryProblems(declared,ROUTE_POLICIES),[],`route inventory mismatch across: ${files.join(', ')}`);
  assert.equal(routePolicy('GET','/api/dashboard')?.access,'session');
  assert.equal(routePolicy('POST','/api/activations')?.access,'approval-real');
  assert.equal(routePolicy('PUT','/api/settings/telegram')?.access,'approval');
  assert.equal(routePolicy('POST','/api/service/drain')?.access,'control');
  assert.equal(routePolicy('POST','/api/unknown'),undefined);
  assert.equal(routePolicy('GET','/api/presets/00000000-0000-4000-8000-000000000000/state'),undefined);
  // Sensitive batches, imports, after-sale, protections, connections, tests, maintenance and security
  // have explicit non-session policies.
  for(const [method,path,access] of [
    ['POST','/api/presets/play-many','approval-real'],
    ['POST','/api/presets/import','approval-real'],
    ['PUT','/api/presets/capital','approval-real'],
    ['DELETE','/api/presets','approval-real'],
    ['POST','/api/presets/00000000-0000-4000-8000-000000000000/after-sale','approval-real'],
    ['PUT','/api/stop-protection/profiles/personal','approval'],
    ['POST','/api/stop-protection/positions/00000000-0000-4000-8000-000000000000/manual-stop','approval-real'],
    ['POST','/api/settings/test','approval'],
    ['PUT','/api/settings','approval'],
    ['DELETE','/api/settings','approval'],
    ['POST','/api/settings/binance/confirm','approval'],
    ['POST','/api/system/backup','approval'],
    ['POST','/api/service/drain','control'],
    ['POST','/api/service/resume','control'],
    ['POST','/api/security/recovery-codes','security'],
    ['POST','/api/security/passkeys/00000000-0000-4000-8000-000000000000/revoke','security'],
    ['POST','/api/emergency/pause','session'],
    ['POST','/api/emergency/resume','approval'],
  ] as const){
    assert.equal(routePolicy(method,path)?.access,access,`${method} ${path}`);
  }
});

test('the server resolves Real from stored preset resources even inside mixed batches',async()=>{
  let clock=Date.now();
  let realPresetId='';
  let demoPresetId='';
  const webauthn=new FakeWebAuthn();
  const api=await localApi({
    real:true,webauthn,approvalNow:()=>clock,
    prepareStore:store=>{
      const now=new Date().toISOString();
      const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:250,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
      realPresetId=randomUUID();demoPresetId=randomUUID();
      store.savePreset({id:realPresetId,environment:'real',sortOrder:1,createdAt:now,updatedAt:now,loopEnabled:true,config:{...config,loop:true}});
      store.savePreset({id:demoPresetId,environment:'demo',sortOrder:2,createdAt:now,updatedAt:now,config:{...config,symbol:'ETHUSDT'}});
    },
  });
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const options=await api.call('/security/passkeys/options','POST',{label:'PC'},auth);
    const registered=await api.call('/security/passkeys','POST',{registrationId:options.body.registrationId,response:registrationResponse(options.body.options,'cred-resource'),label:'PC'},auth);
    assert.equal(registered.status,200);

    const single=await api.call(`/presets/${realPresetId}/stop`,'POST',{},auth);
    assert.equal(single.status,428);assert.equal(single.body.code,'APPROVAL_REQUIRED');
    assert.equal(single.body.approval.summary.environment,'real');
    assert.ok(Array.isArray(single.body.approval.summary.resources));
    assert.ok(single.body.approval.summary.resources.some((row:{id:string;environment:string})=>row.id===realPresetId&&row.environment==='real'));
    // The unconfirmed action did not stop, modify or otherwise consume the Real preset.
    assert.equal(api.store.preset(realPresetId).loopEnabled,true);
    assert.equal(api.store.preset(realPresetId).environment,'real');

    // A mixed batch containing one Real preset is bound to the Real account and asks for approval.
    const batch=await api.call('/presets/play-many','POST',{ids:[demoPresetId,realPresetId]},auth);
    assert.equal(batch.status,428);assert.equal(batch.body.code,'APPROVAL_REQUIRED');
    assert.equal(batch.body.approval.summary.environment,'real');
    assert.equal(batch.body.approval.summary.resourcesTotal,2);
    assert.deepEqual(batch.body.approval.summary.resources.map((row:{id:string})=>row.id).sort(),[demoPresetId,realPresetId].sort());
    assert.ok(batch.body.approval.summary.warnings.some((warning:string)=>/sin límite de compras/i.test(warning)));

    const stop='/presets/'+realPresetId+'/stop';
    const sign=(challenge:typeof single)=>({
      approvalId:challenge.body.approval.approvalId,
      approvalResponse:authenticationResponse(challenge.body.approval.options,'cred-resource'),
    });
    assert.equal((await api.call(stop,'POST',sign(single),auth)).status,200);
    assert.equal((await api.call(stop,'POST',sign(single),auth)).status,409);
    const until=clock+3_600_000;
    assert.equal((await api.call('/security/passkeys','GET',undefined,auth)).body.robotUnlockUntil,until);
    const other=await api.call('/session');
    assert.equal((await api.call(stop,'POST',{},{cookie:other.cookie!,'x-csrf-token':other.body.csrf})).status,428);
    const arm=()=>api.store.updatePresetState(realPresetId,current=>({...current,loopEnabled:true}),'TEST_ROBOT_ACTIVE');
    arm();
    clock=until-1;
    assert.equal((await api.call(stop,'POST',{},auth)).status,200);
    assert.equal((await api.call('/settings/telegram','DELETE',{},auth)).status,428);
    assert.equal((await api.call('/trading-policy','PUT',{},auth)).status,428);
    arm();
    clock=until;
    const expired=await api.call(stop,'POST',{},auth);
    assert.equal(expired.status,428);
    assert.equal((await api.call(stop,'POST',sign(expired),auth)).status,200);
    assert.equal((await api.call('/security/lock','POST',{},auth)).status,200);
    assert.equal((await api.call(stop,'POST',{},auth)).status,428);
  }finally{await api.close();}
});

test('credential confirmation requires a verified server assertion and preserves the account on reconnect',async()=>{
  const api=await localApi({
    webauthn:new FakeWebAuthn(),
    prepareStore:store=>{migrateProfileIdentity(store);},
    wrapGateway:gateway=>({...gateway,account:async()=>({...await gateway.account(),uid:'1254607',canTrade:true,accountType:'SPOT',permissions:['SPOT']})}),
  });
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const options=await api.call('/security/passkeys/options','POST',{},auth);
    const registered=await api.call('/security/passkeys','POST',{registrationId:options.body.registrationId,response:registrationResponse(options.body.options,'cred-rotate')},auth);
    assert.equal(registered.status,200);
    const confirmed=async(path:string,body:object,method='POST')=>{
      const challenge=await api.call(path,method,body,auth);
      assert.equal(challenge.status,428);
      const {approvalId,options}=challenge.body.approval;
      const result=await api.call(path,method,{...body,approvalId,approvalResponse:authenticationResponse(options,'cred-rotate')},auth);
      assert.equal(result.status,200,result.body.error);
      return result.body;
    };
    const keys={environment:'real',apiKey:'HttpInitialKey00001',apiSecret:'HttpSecret00000001'};
    await confirmed('/settings',keys,'PUT');
    await confirmed('/settings',{environment:'real'},'DELETE');
    const settings=await api.call('/settings','GET',undefined,auth);
    assert.ok(settings.body.connections.find((c:{environment:string})=>c.environment==='real').linked);
    const pending=await confirmed('/settings/binance/prepare',{...keys,apiKey:'HttpReplaceKey00001',intent:'recover'});
    const spoof=await api.call('/settings/binance/confirm','POST',{proposalId:pending.proposalId,actionApproved:true},auth);
    assert.equal(spoof.status,428);
    const result=await confirmed('/settings/binance/confirm',{proposalId:pending.proposalId});
    assert.equal(result.status,'applied');
  }finally{await api.close();}
});

test('action approval requires passkeys, binds session/account/version/action/params and consumes exactly once with a receipt',async()=>{
  const f=setup();
  try{
    const context=baseContext();
    const input={context,action:'activate-real',params:{ids:['preset-1'],capital:100},snapshot:{rows:[{id:'preset-1',capital:100}]},summary:{symbol:'BTCUSDT',capital:100,environment:'real'}};
    await assert.rejects(()=>f.approvals.prepare(input),error=>error instanceof ActionApprovalError&&error.code==='PASSKEY_REQUIRED');
    const first=await f.register('cred-phone','Teléfono');
    assert.equal(first.label,'Teléfono');
    const second=await f.register('cred-pc','PC');
    assert.equal(second.label,'PC');
    assert.equal(f.approvals.passkeyCount({userId:'user-1',profileId:'personal'}),2);
    const begun=await f.register('cred-other-user','Otro',{...f.owner,userId:'user-2'});
    assert.ok(begun.id);
    const listed=f.approvals.listPasskeys({userId:'user-1',profileId:'personal'});
    assert.equal(listed.length,2);
    assert.equal('publicKey' in listed[0],false);
    assert.ok(f.store.db.prepare('SELECT public_key FROM passkeys WHERE credential_id=?').get('cred-phone'));

    // Signing in again (a new screen/session) keeps the registered passkeys usable for new approvals.
    const nextSession=baseContext({sessionId:'screen-2'});
    const reauthenticated=await f.approvals.prepare({context:nextSession,action:'continuar',params:{step:2},summary:{step:2}});
    const confirmedNext=await f.approvals.confirm(reauthenticated.approvalId,authenticationResponse(reauthenticated.options,'cred-pc'),nextSession,()=>'ok');
    assert.equal(confirmedNext.receipt.result,'ok');

    const prepared=await f.approvals.prepare(input);
    assert.equal(prepared.action,'activate-real');
    assert.deepEqual(prepared.summary,input.summary);
    assert.equal(prepared.expiresAt,new Date(f.now()+120_000).toISOString());
    assert.deepEqual((prepared.options.allowCredentials??[]).map(item=>item.id).sort(),['cred-pc','cred-phone']);

    // A credential from another owner or missing user verification is rejected without applying.
    let applied=0;
    await assert.rejects(()=>f.approvals.confirm(prepared.approvalId,authenticationResponse(prepared.options,'cred-other-user'),context,()=>{applied++;}),error=>error instanceof ActionApprovalError&&error.code==='APPROVAL_INVALID');
    assert.equal(applied,0);
    assert.equal(f.approvals.receipt(prepared.approvalId,context)?.status,'invalidated');

    // Failed WebAuthn verification does not apply and can be retried until the attempt limit.
    const retryable=await f.approvals.prepare(input);
    f.webauthn.failVerification=true;
    await assert.rejects(()=>f.approvals.confirm(retryable.approvalId,authenticationResponse(retryable.options,'cred-phone'),context,()=>{applied++;}),error=>error instanceof ActionApprovalError&&error.code==='APPROVAL_FAILED');
    assert.equal(applied,0);
    f.webauthn.failVerification=false;
    const success=await f.approvals.confirm(retryable.approvalId,authenticationResponse(retryable.options,'cred-phone'),context,snapshot=>{applied++;return {snapshot};});
    assert.equal(applied,1);
    assert.equal(success.replayed,false);
    assert.equal(success.receipt.status,'confirmed');
    assert.deepEqual(success.receipt.summary,input.summary);
    assert.deepEqual(success.result,{snapshot:input.snapshot});
    // Replaying the same confirmed request returns the receipt without applying again.
    const replay=await f.approvals.confirm(retryable.approvalId,authenticationResponse(retryable.options,'cred-phone'),context,()=>{applied++;return 'again';});
    assert.equal(applied,1);
    assert.equal(replay.replayed,true);
    assert.deepEqual(replay.receipt,success.receipt);
    const receipt=f.approvals.receipt(retryable.approvalId,context);
    assert.equal(receipt?.status,'confirmed');
    assert.deepEqual(receipt && 'result' in receipt ? receipt.result : undefined,{snapshot:input.snapshot});

    // Any context, action or parameter change invalidates a pending approval.
    for(const changed of [
      {field:'sessionId',value:'screen-2'},{field:'userId',value:'user-2'},
      {field:'profileId',value:'other-profile'},{field:'accountId',value:'other-account'},
      {field:'credentialVersion',value:4},{field:'environment',value:'testnet' as const},
      {field:'origin',value:'https://evil.example'},
    ]){
      const pending=await f.approvals.prepare(input);
      await assert.rejects(()=>f.approvals.confirm(pending.approvalId,authenticationResponse(pending.options,'cred-phone'),{...context,[changed.field]:changed.value},()=>{applied++;}),error=>error instanceof ActionApprovalError&&['APPROVAL_NOT_FOUND','APPROVAL_INVALID'].includes(error.code));
      assert.equal(applied,1,`${changed.field} change must not apply`);
    }
    const wrongAction=await f.approvals.prepare(input);
    await assert.rejects(()=>f.approvals.confirm(wrongAction.approvalId,authenticationResponse(wrongAction.options,'cred-phone'),context,()=>{applied++;},{action:'another-action'}),error=>error instanceof ActionApprovalError&&error.code==='APPROVAL_INVALID');
    const wrongParams=await f.approvals.prepare(input);
    await assert.rejects(()=>f.approvals.confirm(wrongParams.approvalId,authenticationResponse(wrongParams.options,'cred-phone'),context,()=>{applied++;},{action:input.action,params:{ids:['preset-1'],capital:999},snapshot:input.snapshot}),error=>error instanceof ActionApprovalError&&error.code==='APPROVAL_INVALID');
    assert.equal(applied,1);

    // Expired approvals never apply.
    const expiring=await f.approvals.prepare(input);
    f.advance(120_001);
    await assert.rejects(()=>f.approvals.confirm(expiring.approvalId,authenticationResponse(expiring.options,'cred-phone'),context,()=>{applied++;}),error=>error instanceof ActionApprovalError&&error.code==='APPROVAL_EXPIRED');
    assert.equal(applied,1);

    // A failed apply rolls back consumption and can be retried once without double side effects.
    const rollback=await f.approvals.prepare(input);
    await assert.rejects(()=>f.approvals.confirm(rollback.approvalId,authenticationResponse(rollback.options,'cred-pc'),context,()=>{throw new Error('apply failed');}),/apply failed/);
    assert.equal(f.approvals.receipt(rollback.approvalId,context)?.status,'pending');
    const retried=await f.approvals.confirm(rollback.approvalId,authenticationResponse(rollback.options,'cred-pc'),context,()=>'ok');
    assert.equal(retried.receipt.result,'ok');

    // Concurrent confirmations with the same reference apply only once.
    const concurrent=await f.approvals.prepare(input);
    let concurrentApplies=0;
    const results=await Promise.allSettled([
      f.approvals.confirm(concurrent.approvalId,authenticationResponse(concurrent.options,'cred-phone'),context,()=>{concurrentApplies++;return 1;}),
      f.approvals.confirm(concurrent.approvalId,authenticationResponse(concurrent.options,'cred-phone'),context,()=>{concurrentApplies++;return 2;}),
    ]);
    assert.equal(concurrentApplies,1);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(results.filter(result=>result.status==='rejected').length,1);
  }finally{f.store.close();}
});

test('passkeys, second key, recovery codes and revocation are single-use and fail closed',async()=>{
  const f=setup();
  try{
    const owner={userId:'user-1',profileId:'personal'};
    const context=baseContext();
    await f.register('cred-one','Principal');
    await f.register('cred-two','Respaldo');
    assert.equal(f.approvals.passkeyCount(owner),2);
    const codes=f.approvals.generateRecoveryCodes(owner,4);
    assert.equal(codes.length,4);
    assert.equal(new Set(codes).size,4);
    assert.equal(f.approvals.recoveryCodeCount(owner),4);
    const raw=f.store.db.prepare('SELECT code_hash FROM recovery_codes').all() as Array<{code_hash:string}>;
    for(const row of raw){
      for(const code of codes)assert.equal(row.code_hash.includes(code),false,'only recovery code verifiers are stored');
    }
    const used=f.approvals.consumeRecoveryCode(owner,codes[0]);
    assert.equal(used.remaining,3);
    assert.throws(()=>f.approvals.consumeRecoveryCode(owner,codes[0]),error=>error instanceof ActionApprovalError&&error.code==='RECOVERY_CODE_INVALID');
    assert.throws(()=>f.approvals.consumeRecoveryCode(owner,'AAAA-BBBB-CCCC-DDDD'),error=>error instanceof ActionApprovalError&&error.code==='RECOVERY_CODE_INVALID');

    // Revoking a lost key can consume a recovery code; subsequent approvals only offer active keys.
    f.approvals.revokePasskey('cred-one',owner,{recoveryCode:codes[1]});
    assert.deepEqual(f.approvals.listPasskeys(owner).map(item=>item.id),['cred-two']);
    assert.equal(f.approvals.recoveryCodeCount(owner),2);
    const prepared=await f.approvals.prepare({context,action:'x',params:{a:1},summary:{}});
    assert.deepEqual((prepared.options.allowCredentials??[]).map(item=>item.id),['cred-two']);
    await assert.rejects(()=>f.approvals.confirm(prepared.approvalId,authenticationResponse(prepared.options,'cred-one'),context,()=>'bad'),error=>error instanceof ActionApprovalError&&error.code==='APPROVAL_INVALID');

    // New codes revoke previous unused codes.
    const replacement=f.approvals.generateRecoveryCodes(owner,2);
    assert.equal(f.approvals.recoveryCodeCount(owner),2);
    assert.throws(()=>f.approvals.consumeRecoveryCode(owner,codes[2]),error=>error instanceof ActionApprovalError&&error.code==='RECOVERY_CODE_INVALID');
    assert.equal(f.approvals.consumeRecoveryCode(owner,replacement[0]).remaining,1);

    // Revoking the last key blocks sensitive confirmations until another key is registered.
    f.approvals.revokePasskey('cred-two',owner);
    assert.equal(f.approvals.passkeyCount(owner),0);
    assert.equal(f.approvals.listPasskeys(owner).length,0);
    await assert.rejects(()=>f.approvals.prepare({context,action:'x',params:{},summary:{}}),error=>error instanceof ActionApprovalError&&error.code==='PASSKEY_REQUIRED');
    await f.register('cred-three','Nueva');
    const afterRecovery=await f.approvals.prepare({context,action:'x',params:{},summary:{}});
    assert.deepEqual((afterRecovery.options.allowCredentials??[]).map(item=>item.id),['cred-three']);
  }finally{f.store.close();}
});

test('approval HTTP flow blocks stale, expired and changed actions and supports receipt lookup and recovery codes',async()=>{
  const webauthn=new FakeWebAuthn();
  let now=Date.parse('2026-12-27T12:00:00Z');
  const api=await localApi({webauthn,approvalNow:()=>now});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    // Pause is allowed with session+CSRF only.
    const paused=await api.call('/emergency/pause','POST',{reason:'Prueba de pausa'},auth);
    assert.equal(paused.status,200);assert.equal(paused.body.paused,true);

    // Register the first passkey privately through WebAuthn.
    const options=await api.call('/security/passkeys/options','POST',{label:'Teléfono'},auth);
    assert.equal(options.status,200);assert.ok(options.body.registrationId);assert.ok(options.body.options?.challenge);
    const registered=await api.call('/security/passkeys','POST',{registrationId:options.body.registrationId,response:registrationResponse(options.body.options,'cred-http'),label:'Teléfono'},auth);
    assert.equal(registered.status,200);assert.equal(registered.body.label,'Teléfono');

    // Sensitive mutation without passkey returns the immutable approval challenge and does not execute.
    const missing=await api.call('/emergency/resume','POST',{},auth);
    assert.equal(missing.status,428);assert.equal(missing.body.code,'APPROVAL_REQUIRED');
    assert.ok(missing.body.approval.approvalId);assert.ok(missing.body.approval.options?.challenge);
    assert.equal((await api.call('/emergency','GET',undefined,auth)).body.paused,true);

    // A failed user-verification assertion does not execute the action.
    const failedVerify=await api.call('/emergency/resume','POST',{approvalId:missing.body.approval.approvalId,approvalResponse:{...authenticationResponse(missing.body.approval.options,'cred-http'),userVerified:false}},auth);
    assert.equal(failedVerify.status,403);assert.equal(failedVerify.body.code,'APPROVAL_FAILED');
    assert.equal((await api.call('/emergency','GET',undefined,auth)).body.paused,true);

    // Changed request body invalidates the prepared challenge.
    const changed=await api.call('/emergency/resume','POST',{approvalId:missing.body.approval.approvalId,approvalResponse:authenticationResponse(missing.body.approval.options,'cred-http'),extra:'changed'},auth);
    assert.equal(changed.status,409);assert.equal(changed.body.code,'APPROVAL_INVALID');
    assert.equal((await api.call('/emergency','GET',undefined,auth)).body.paused,true);

    // Correct confirmation executes once and leaves a queryable receipt.
    const fresh=await api.call('/emergency/resume','POST',{},auth);
    const confirmed=await api.call('/emergency/resume','POST',{approvalId:fresh.body.approval.approvalId,approvalResponse:authenticationResponse(fresh.body.approval.options,'cred-http')},auth);
    assert.equal(confirmed.status,200);assert.equal(confirmed.body.paused,false);
    const receipt=await api.call('/approvals/'+fresh.body.approval.approvalId,'GET',undefined,auth);
    assert.equal(receipt.status,200);assert.equal(receipt.body.status,'confirmed');assert.equal(receipt.body.action,'POST /api/emergency/resume');
    // Repeating the same confirmation returns the receipt without executing again.
    const replay=await api.call('/emergency/resume','POST',{approvalId:fresh.body.approval.approvalId,approvalResponse:authenticationResponse(fresh.body.approval.options,'cred-http')},auth);
    assert.equal(replay.status,409);assert.equal(replay.body.code,'APPROVAL_ALREADY_USED');
    assert.equal(replay.body.receipt.approvalId,fresh.body.approval.approvalId);
    assert.equal((await api.call('/emergency','GET',undefined,auth)).body.paused,false);

    // Expired approval is rejected and leaves the action unexecuted.
    await api.call('/emergency/pause','POST',{reason:'Otra pausa'},auth);
    const expiring=await api.call('/emergency/resume','POST',{},auth);
    now+=120_001;
    const expired=await api.call('/emergency/resume','POST',{approvalId:expiring.body.approval.approvalId,approvalResponse:authenticationResponse(expiring.body.approval.options,'cred-http')},auth);
    assert.equal(expired.status,409);assert.equal(expired.body.code,'APPROVAL_EXPIRED');
    assert.equal((await api.call('/emergency','GET',undefined,auth)).body.paused,true);

    // Recovery code generation requires passkey approval when a key exists; codes are one-use.
    const recoveryChallenge=await api.call('/security/recovery-codes','POST',{count:3},auth);
    assert.equal(recoveryChallenge.status,428);
    const recoveryReady=await api.call('/security/recovery-codes','POST',{count:3,approvalId:recoveryChallenge.body.approval.approvalId,approvalResponse:authenticationResponse(recoveryChallenge.body.approval.options,'cred-http')},auth);
    assert.equal(recoveryReady.status,200);assert.equal(recoveryReady.body.codes.length,3);
    assert.equal(JSON.stringify(recoveryReady.body.codes).includes('•'),false);
    const recoveryCodes=recoveryReady.body.codes as string[];
    const code=recoveryCodes[0];
    const redeemed=await api.call('/security/recovery-codes/redeem','POST',{code},auth);
    assert.equal(redeemed.status,200);assert.equal(redeemed.body.remaining,2);
    const reused=await api.call('/security/recovery-codes/redeem','POST',{code},auth);
    assert.equal(reused.status,400);assert.equal(reused.body.code,'RECOVERY_CODE_INVALID');

    // A second key requires passkey confirmation and can coexist with the first.
    const secondOptions=await api.call('/security/passkeys/options','POST',{label:'PC'},auth);
    assert.equal(secondOptions.status,200);
    const secondPayload={registrationId:secondOptions.body.registrationId,response:registrationResponse(secondOptions.body.options,'cred-pc'),label:'PC'};
    const secondChallenge=await api.call('/security/passkeys','POST',secondPayload,auth);
    assert.equal(secondChallenge.status,428);assert.equal(secondChallenge.body.code,'APPROVAL_REQUIRED');
    const second=await api.call('/security/passkeys','POST',{...secondPayload,approvalId:secondChallenge.body.approval.approvalId,approvalResponse:authenticationResponse(secondChallenge.body.approval.options,'cred-http')},auth);
    assert.equal(second.status,200);
    assert.equal((await api.call('/security/passkeys','GET',undefined,auth)).body.passkeys.length,2);
    // Revoking without recovery code needs passkey approval.
    const revokeChallenge=await api.call('/security/passkeys/cred-http/revoke','POST',{},auth);
    assert.equal(revokeChallenge.status,428);
    const revoked=await api.call('/security/passkeys/cred-http/revoke','POST',{approvalId:revokeChallenge.body.approval.approvalId,approvalResponse:authenticationResponse(revokeChallenge.body.approval.options,'cred-http')},auth);
    assert.equal(revoked.status,200);
    assert.deepEqual((await api.call('/security/passkeys','GET',undefined,auth)).body.passkeys.map((p:{id:string})=>p.id),['cred-pc']);

    // Losing the remaining device: a single-use recovery code revokes the lost key; with no
    // active key sensitive actions stay blocked until a replacement key is registered.
    const revokeLost=await api.call('/security/passkeys/cred-pc/revoke','POST',{recoveryCode:recoveryCodes[1]},auth);
    assert.equal(revokeLost.status,200);assert.equal(revokeLost.body.remaining,1);
    const reuseLost=await api.call('/security/passkeys/cred-pc/revoke','POST',{recoveryCode:recoveryCodes[1]},auth);
    assert.equal(reuseLost.status,404);
    const blockedResume=await api.call('/emergency/resume','POST',{},auth);
    assert.equal(blockedResume.status,409);assert.equal(blockedResume.body.code,'PASSKEY_REQUIRED');
    const newOptions=await api.call('/security/passkeys/options','POST',{label:'Nueva'},auth);
    assert.equal(newOptions.status,200);
    const replacement=await api.call('/security/passkeys','POST',{registrationId:newOptions.body.registrationId,response:registrationResponse(newOptions.body.options,'cred-new'),label:'Nueva'},auth);
    assert.equal(replacement.status,200);
    const resumeAfterRecovery=await api.call('/emergency/resume','POST',{},auth);
    assert.equal(resumeAfterRecovery.status,428);
    const resumed=await api.call('/emergency/resume','POST',{approvalId:resumeAfterRecovery.body.approval.approvalId,approvalResponse:authenticationResponse(resumeAfterRecovery.body.approval.options,'cred-new')},auth);
    assert.equal(resumed.status,200);assert.equal(resumed.body.paused,false);
  }finally{await api.close();}
});
