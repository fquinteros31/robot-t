import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AuthError, AuthService, AUTH_COOKIE_NAME, type GoogleIdentity, type OidcProvider } from '../server/auth';
import { ServiceLifecycle } from '../server/service-drain';
import { localApi } from './helpers/local-api';
import { api, getClientSession, markClientLoggedOut } from '../src/api';

class FakeGoogle implements OidcProvider{
  challenges=new Map<string,{nonce:string;challenge:string;redirectUri:string}>();
  identities=new Map<string,GoogleIdentity>();
  failStart=false;
  failExchange=false;
  async authorizationUrl(input:{redirectUri:string;state:string;nonce:string;codeChallenge:string}){
    if(this.failStart)throw new Error('Google temporalmente caído');
    this.challenges.set(input.state,{nonce:input.nonce,challenge:input.codeChallenge,redirectUri:input.redirectUri});
    return `https://accounts.google.test/o/oauth2/v2/auth?${new URLSearchParams({
      state:input.state,nonce:input.nonce,code_challenge:input.codeChallenge,
      code_challenge_method:'S256',redirect_uri:input.redirectUri,response_type:'code',scope:'openid email',
    }).toString()}`;
  }
  async exchangeCode(input:{callbackUrl:string;state:string;expectedNonce:string;codeVerifier:string;redirectUri:string}){
    if(this.failExchange)throw new Error('Google temporalmente caído');
    const callback=new URL(input.callbackUrl);
    const recorded=this.challenges.get(input.state);
    const expectedChallenge=createHash('sha256').update(input.codeVerifier).digest('base64url');
    if(callback.searchParams.get('state')!==input.state||!recorded||recorded.nonce!==input.expectedNonce||recorded.challenge!==expectedChallenge||recorded.redirectUri!==input.redirectUri){
      throw new Error('PKCE, state, nonce o redirección no coinciden');
    }
    const identity=this.identities.get(callback.searchParams.get('code')??'');
    if(!identity)throw new Error('Código de autorización inválido');
    return identity;
  }
  identity(overrides:Partial<GoogleIdentity>={}):GoogleIdentity{
    return {issuer:'https://accounts.google.com',sub:'google-sub-1',email:'owner@example.test',emailVerified:true,name:'Owner',...overrides};
  }
}

async function authorize(auth:AuthService,provider:FakeGoogle,code:string,identity:GoogleIdentity,enrollmentCode?:string){
  provider.identities.set(code,identity);
  const started=await auth.startLogin({enrollmentCode});
  const state=new URL(started.url).searchParams.get('state')!;
  const callback=`${auth.redirectUri}?${new URLSearchParams({code,state})}`;
  return {started,state,callback};
}

test('private enrollment authorizes only the linked Google identity and sessions are revocable hashed records',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-auth-'));
  const path=join(dir,'access.sqlite');
  const provider=new FakeGoogle();
  let now=Date.parse('2026-12-27T12:00:00Z');
  const auth=new AuthService({mode:'vps',path,origin:'https://panel.example',redirectUri:'https://panel.example/auth/google/callback',issuer:'https://accounts.google.com',provider,now:()=>now,idleMs:60_000,maxAgeMs:10*60_000});
  try{
    const owner=provider.identity();
    // The first visitor never becomes administrator automatically.
    const first=await authorize(auth,provider,'code-first',owner);
    await assert.rejects(()=>auth.completeLogin(first.callback),error=>error instanceof AuthError&&error.code==='AUTH_NOT_AUTHORIZED'&&error.status===403);

    const enrollment=auth.createEnrollment();
    const enrolled=await authorize(auth,provider,'code-owner',owner,enrollment.code);
    const firstLogin=await auth.completeLogin(enrolled.callback);
    assert.equal(firstLogin.session.profileId,'personal');
    assert.equal(firstLogin.session.profileName,'Personal');
    assert.equal(firstLogin.session.email,owner.email);
    assert.ok(firstLogin.session.csrf.length>=32);
    assert.ok(firstLogin.session.screenId);
    assert.equal(auth.validateSession(firstLogin.token)?.userId,firstLogin.session.userId);
    assert.equal(auth.verifyCsrf(firstLogin.session,firstLogin.session.csrf),true);
    assert.equal(auth.verifyCsrf(firstLogin.session,'wrong-csrf'),false);
    assert.equal(auth.validateSession('wrong-session-token'),undefined);

    const raw=new DatabaseSync(path,{readOnly:true});
    try{
      const rows=raw.prepare('SELECT token_hash,csrf_token FROM sessions').all() as Array<{token_hash:string;csrf_token:string}>;
      assert.equal(rows.length,1);
      assert.equal(rows[0].token_hash,createHash('sha256').update(firstLogin.token).digest('hex'));
      assert.notEqual(rows[0].token_hash,firstLogin.token,'only the session token hash is stored');
    }finally{raw.close();}

    // Replayed callback and reused enrollment code are rejected.
    await assert.rejects(()=>auth.completeLogin(enrolled.callback),error=>error instanceof AuthError&&error.code==='AUTH_CALLBACK_INVALID');
    await assert.rejects(()=>auth.startLogin({enrollmentCode:enrollment.code}),error=>error instanceof AuthError&&error.code==='ENROLLMENT_INVALID');
    await assert.rejects(()=>auth.completeLogin('https://panel.example/auth/google/callback?state=unknown&code=x'),error=>error instanceof AuthError&&error.code==='AUTH_CALLBACK_INVALID');

    // Subsequent login of the same issuer+sub is authorized without a new enrollment.
    const second=await authorize(auth,provider,'code-second',owner);
    const secondLogin=await auth.completeLogin(second.callback);
    assert.notEqual(secondLogin.session.screenId,firstLogin.session.screenId);
    assert.equal(secondLogin.session.userId,firstLogin.session.userId);

    // Same email with another Google sub is still a foreign identity.
    const foreign=await authorize(auth,provider,'code-foreign',provider.identity({sub:'google-sub-other'}));
    await assert.rejects(()=>auth.completeLogin(foreign.callback),error=>error instanceof AuthError&&error.code==='AUTH_NOT_AUTHORIZED');

    // Revoking one stolen/closed session leaves the other device active; logout-all revokes both.
    assert.equal(auth.logout(firstLogin.token),1);
    assert.equal(auth.validateSession(firstLogin.token),undefined);
    assert.equal(auth.validateSession(secondLogin.token)?.userId,firstLogin.session.userId);
    assert.equal(auth.logoutAll(firstLogin.session.userId),1);
    assert.equal(auth.validateSession(secondLogin.token),undefined);

    // Provider outage does not invalidate already authorized sessions.
    const third=await authorize(auth,provider,'code-third',owner);
    const thirdLogin=await auth.completeLogin(third.callback);
    provider.failStart=true;
    await assert.rejects(()=>auth.startLogin(),error=>error instanceof AuthError&&error.code==='AUTH_PROVIDER_UNAVAILABLE'&&error.status===503);
    assert.equal(auth.validateSession(thirdLogin.token)?.userId,firstLogin.session.userId);
    provider.failStart=false;provider.failExchange=true;
    const fourth=await authorize(auth,provider,'code-fourth',owner);
    await assert.rejects(()=>auth.completeLogin(fourth.callback),error=>error instanceof AuthError&&error.code==='AUTH_PROVIDER_UNAVAILABLE'&&error.status===503);
    assert.equal(auth.validateSession(thirdLogin.token)?.userId,firstLogin.session.userId,'provider failure never breaks an existing session');
    await assert.rejects(()=>auth.completeLogin(fourth.callback),error=>error instanceof AuthError&&error.code==='AUTH_CALLBACK_INVALID');
    provider.failExchange=false;

    // Unverified email is rejected.
    const unverified=await authorize(auth,provider,'code-unverified',provider.identity({emailVerified:false}));
    await assert.rejects(()=>auth.completeLogin(unverified.callback),error=>error instanceof AuthError&&error.code==='AUTH_IDENTITY_INVALID');

    // Expired request state, idle expiry and max age.
    const stale=await authorize(auth,provider,'code-stale',owner);
    now+=5*60_000+1;
    await assert.rejects(()=>auth.completeLogin(stale.callback),error=>error instanceof AuthError&&error.code==='AUTH_CALLBACK_INVALID');
    now+=10_000;
    const idle=await authorize(auth,provider,'code-idle',owner);
    const idleLogin=await auth.completeLogin(idle.callback);
    for(let i=0;i<10;i++){now+=5_500;assert.ok(auth.validateSession(idleLogin.token),'polling validation must not extend interaction');}
    now+=5_001;
    assert.equal(auth.validateSession(idleLogin.token),undefined,'idle session expires after 60 seconds without interaction');
    const active=await authorize(auth,provider,'code-active',owner);
    const activeLogin=await auth.completeLogin(active.callback);
    now+=50_000;
    assert.equal(auth.touchSession(activeLogin.session.tokenHash),true,'a mutation counts as interaction');
    now+=50_000;
    assert.ok(auth.validateSession(activeLogin.token));
    for(let elapsed=0;elapsed<=10*60_000;elapsed+=40_000){now+=40_000;auth.touchSession(activeLogin.session.tokenHash);}
    assert.equal(auth.validateSession(activeLogin.token),undefined,'absolute maximum session age cannot be extended by touches');

    // Revoked membership blocks existing sessions and new logins.
    const revoke=await authorize(auth,provider,'code-revoke',owner);
    const revokeLogin=await auth.completeLogin(revoke.callback);
    assert.equal(auth.revokeMembership(revokeLogin.session.userId,'personal'),1);
    assert.equal(auth.validateSession(revokeLogin.token),undefined);
    const afterRevoke=await authorize(auth,provider,'code-after-revoke',owner);
    await assert.rejects(()=>auth.completeLogin(afterRevoke.callback),error=>error instanceof AuthError&&error.code==='AUTH_NOT_AUTHORIZED');
  }finally{auth.close();await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('remote HTTP access requires Google session, private enrollment, CSRF and keeps maintenance separate',async()=>{
  const provider=new FakeGoogle();
  const lifecycle=new ServiceLifecycle({controlToken:'control-secret-test'});
  let authRef:AuthService|undefined;
  const api=await localApi({
    accessMode:'local-google',lifecycle,
    createAuth:(origin)=>{
      authRef=new AuthService({mode:'local-google',path:':memory:',origin,redirectUri:`${origin}/auth/google/callback`,issuer:'https://accounts.google.com',provider});
      return authRef;
    },
  });
  try{
    assert.ok(authRef);
    const owner=provider.identity();
    const unauth=await api.call('/session');
    assert.equal(unauth.status,401);assert.equal(unauth.body.code,'AUTH_REQUIRED');
    assert.equal((await api.call('/settings')).status,401);

    // No enrollment: Google identity is not authorized and no cookie is issued.
    provider.identities.set('foreign-code',provider.identity({sub:'other-sub'}));
    const foreignStart=await api.call('/auth/google/start');
    assert.equal(foreignStart.status,302);
    const foreignState=new URL(foreignStart.location!).searchParams.get('state')!;
    const foreignCallback=await api.call(`/auth/google/callback?${new URLSearchParams({code:'foreign-code',state:foreignState})}`);
    assert.equal(foreignCallback.status,403);assert.equal(foreignCallback.body.code,'AUTH_NOT_AUTHORIZED');

    // Private one-use enrollment authorizes the owner and sets a __Host- session cookie.
    const enrollment=authRef.createEnrollment();
    provider.identities.set('owner-code',owner);
    const started=await api.call(`/auth/google/start?enrollment=${encodeURIComponent(enrollment.code)}`);
    assert.equal(started.status,302);
    const state=new URL(started.location!).searchParams.get('state')!;
    const callbackPath=`/auth/google/callback?${new URLSearchParams({code:'owner-code',state})}`;
    const callback=await api.call(callbackPath);
    assert.equal(callback.status,303);
    assert.ok(callback.setCookie);
    assert.match(callback.setCookie!,new RegExp(`^${AUTH_COOKIE_NAME}=`));
    assert.match(callback.setCookie!,new RegExp(`Secure`));
    assert.match(callback.setCookie!,new RegExp(`HttpOnly`));
    assert.match(callback.setCookie!,new RegExp(`SameSite=Lax`));
    assert.match(callback.setCookie!,new RegExp(`Path=/`));
    assert.equal(callback.setCookie!.includes('Domain='),false);
    const cookie=callback.cookie!;
    const replay=await api.call(callbackPath);
    assert.equal(replay.status,400);assert.equal(replay.body.code,'AUTH_CALLBACK_INVALID');

    const session=await api.call('/session','GET',undefined,{Cookie:cookie});
    assert.equal(session.status,200);
    assert.equal(session.body.mode,'local-google');
    assert.equal(session.body.profileId,'personal');
    assert.equal(session.body.profile.name,'Personal');
    assert.ok(session.body.screenId);assert.ok(session.body.csrf);assert.ok(session.body.contextVersion);
    const csrf=session.body.csrf as string;
    assert.equal((await api.call('/settings','GET',undefined,{Cookie:cookie})).status,200);
    assert.equal((await api.call('/environment','POST',{environment:'demo'},{Cookie:cookie})).status,403);
    const wrongCsrf=await api.call('/environment','POST',{environment:'demo'},{Cookie:cookie,'X-CSRF-Token':'wrong'});
    assert.equal(wrongCsrf.status,403);assert.equal(wrongCsrf.body.code,'INVALID_CSRF');
    const staleContext=await api.call('/environment','POST',{environment:'demo'},{Cookie:cookie,'X-CSRF-Token':csrf,'X-Spot-Context':'stale'});
    assert.equal(staleContext.status,409);assert.equal(staleContext.body.code,'PROFILE_CONTEXT_CHANGED');
    const mutation=await api.call('/environment','POST',{environment:'demo'},{Cookie:cookie,'X-CSRF-Token':csrf,'X-Spot-Context':session.body.contextVersion});
    assert.equal(mutation.status,200);

    // A web session never authorizes maintenance routes.
    const maintenance=await api.call('/service/drain','POST',{timeoutMs:100},{Cookie:cookie,'X-CSRF-Token':csrf});
    assert.equal(maintenance.status,401);assert.equal(maintenance.body.code,'INVALID_CONTROL_TOKEN');

    // Two devices: logout revokes only the stolen/closed device; logout-all revokes every session.
    provider.identities.set('device-two-code',owner);
    const startTwo=await api.call('/auth/google/start','GET',undefined,{});
    const stateTwo=new URL(startTwo.location!).searchParams.get('state')!;
    const callbackTwo=await api.call(`/auth/google/callback?${new URLSearchParams({code:'device-two-code',state:stateTwo})}`);
    assert.equal(callbackTwo.status,303);
    const cookieTwo=callbackTwo.cookie!;
    const sessionTwo=await api.call('/session','GET',undefined,{Cookie:cookieTwo});
    assert.equal(sessionTwo.status,200);
    const logout=await api.call('/logout','POST',{},{Cookie:cookie,'X-CSRF-Token':csrf});
    assert.equal(logout.status,200);assert.equal(logout.body.revoked,1);
    assert.equal((await api.call('/session','GET',undefined,{Cookie:cookie})).status,401);
    assert.equal((await api.call('/settings','GET',undefined,{Cookie:cookie})).status,401);
    assert.equal((await api.call('/session','GET',undefined,{Cookie:cookieTwo})).status,200,'other device remains active');
    const logoutAll=await api.call('/logout-all','POST',{},{Cookie:cookieTwo,'X-CSRF-Token':sessionTwo.body.csrf});
    assert.equal(logoutAll.status,200);assert.ok(logoutAll.body.revoked>=1);
    assert.equal((await api.call('/session','GET',undefined,{Cookie:cookieTwo})).status,401);

    // Provider outage denies new access without interrupting an existing session.
    provider.identities.set('active-code',owner);
    const activeStart=await api.call('/auth/google/start');
    const activeState=new URL(activeStart.location!).searchParams.get('state')!;
    const activeCallback=await api.call(`/auth/google/callback?${new URLSearchParams({code:'active-code',state:activeState})}`);
    assert.equal(activeCallback.status,303);
    const activeCookie=activeCallback.cookie!;
    provider.failStart=true;
    const downStart=await api.call('/auth/google/start');
    assert.equal(downStart.status,503);assert.equal(downStart.body.code,'AUTH_PROVIDER_UNAVAILABLE');
    provider.failStart=false;provider.failExchange=true;
    const downLoginStart=await api.call('/auth/google/start');
    const downState=new URL(downLoginStart.location!).searchParams.get('state')!;
    const downCallback=await api.call(`/auth/google/callback?${new URLSearchParams({code:'road-code',state:downState})}`);
    assert.equal(downCallback.status,503);
    assert.equal((await api.call('/session','GET',undefined,{Cookie:activeCookie})).status,200,'existing session survives provider outage');
    provider.failExchange=false;
  }finally{
    await api.close();
    authRef?.close();
  }
});

test('client distinguishes local renewal from invalid remote access and never renews remote silently',async()=>{
  const original=globalThis.fetch;
  let sessions=0,dashboard=0;
  markClientLoggedOut();
  globalThis.fetch=async input=>{
    const url=String(input);
    if(url==='/api/session'){sessions++;return Response.json({code:'AUTH_REQUIRED',error:'Inicia sesión con Google para continuar.',mode:'vps'},{status:401});}
    dashboard++;return Response.json({ok:true});
  };
  try{
    await assert.rejects(()=>api('/dashboard'),error=>{
      const coded=error as Error&{code?:string;status?:number};
      return coded.code==='AUTH_REQUIRED'&&coded.status===401;
    });
    assert.equal(sessions,1,'one session check only');
    assert.equal(dashboard,0,'no API call or silent retry is attempted without a remote session');
    assert.equal(getClientSession().status,'unauthenticated');
    assert.equal(getClientSession().mode,'vps');
  }finally{globalThis.fetch=original;}
});
test('VPS private enrollment is bound to the owner email and cannot reopen after signup',async()=>{
  const provider=new FakeGoogle();
  const auth=new AuthService({mode:'vps',path:':memory:',origin:'https://panel.example',redirectUri:'https://panel.example/auth/google/callback',issuer:'https://accounts.google.com',provider,ownerEmail:'owner@example.test'});
  try{
    const other=await authorize(auth,provider,'other',provider.identity({email:'other@example.test',sub:'other'}),auth.createEnrollment().code);
    await assert.rejects(()=>auth.completeLogin(other.callback),{code:'AUTH_NOT_AUTHORIZED'});
    const owner=await authorize(auth,provider,'owner',provider.identity(),auth.createEnrollment().code);
    assert.equal((await auth.completeLogin(owner.callback)).session.profileId,'personal');
    assert.throws(()=>auth.createEnrollment(),{code:'OWNER_EXISTS'});
  }finally{auth.close();}
});
