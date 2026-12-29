import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AuthService, AuthError, type GoogleIdentity, type OidcProvider } from '../server/auth';
import { ProfileAccountRegistry } from '../server/account-registry';
import {
  CredentialRotationError,
  migrateProfileIdentity,
  personalAccountFor,
} from '../server/profile-identity';
import { CredentialRotation } from '../server/credential-rotation';
import { Runtime } from '../server/runtime';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import type { Gateway } from '../server/binance';
import type { Credentials } from '../server/security';
import type { WebAuthnAdapter } from '../server/action-approval';
import type { BotConfig } from '../shared/types';
import { startService } from '../server/service';
import { localApi } from './helpers/local-api';

class FakeGoogle implements OidcProvider {
  challenges = new Map<string, { nonce: string; challenge: string; redirectUri: string }>();
  identities = new Map<string, GoogleIdentity>();
  async authorizationUrl(input: { redirectUri: string; state: string; nonce: string; codeChallenge: string }) {
    this.challenges.set(input.state, { nonce: input.nonce, challenge: input.codeChallenge, redirectUri: input.redirectUri });
    return `https://accounts.google.test/o/oauth2/v2/auth?${new URLSearchParams({
      state: input.state, nonce: input.nonce, code_challenge: input.codeChallenge,
      code_challenge_method: 'S256', redirect_uri: input.redirectUri, response_type: 'code', scope: 'openid email',
    }).toString()}`;
  }
  async exchangeCode(input: { callbackUrl: string; state: string; expectedNonce: string; codeVerifier: string; redirectUri: string }) {
    const callback = new URL(input.callbackUrl);
    const recorded = this.challenges.get(input.state);
    const expectedChallenge = createHash('sha256').update(input.codeVerifier).digest('base64url');
    if (callback.searchParams.get('state') !== input.state || !recorded || recorded.nonce !== input.expectedNonce ||
      recorded.challenge !== expectedChallenge || recorded.redirectUri !== input.redirectUri) {
      throw new Error('PKCE, state, nonce o redirección no coinciden');
    }
    const identity = this.identities.get(callback.searchParams.get('code') ?? '');
    if (!identity) throw new Error('Código de autorización inválido');
    return identity;
  }
  identity(overrides: Partial<GoogleIdentity> = {}): GoogleIdentity {
    return { issuer: 'https://accounts.google.com', sub: 'owner-google-sub', email: 'owner@example.test', emailVerified: true, name: 'Owner', ...overrides };
  }
}

class FakeWebAuthn implements WebAuthnAdapter {
  sequence = 0;
  async generateRegistrationOptions(input: { rpName: string; rpID: string; userName: string; userID: string; excludeCredentials: Array<{ id: string; transports?: string[] }> }) {
    return {
      challenge: `reg-challenge-${++this.sequence}`, rp: { name: input.rpName, id: input.rpID },
      user: { id: 'dXNlcg', name: input.userName, displayName: input.userName },
      pubKeyCredParams: [{ alg: -7, type: 'public-key' as const }], timeout: 60_000, attestation: 'none' as const,
      excludeCredentials: input.excludeCredentials.map(item => ({ ...item, type: 'public-key' as const })),
      authenticatorSelection: { residentKey: 'preferred' as const, userVerification: 'required' as const },
    };
  }
  async verifyRegistration(input: { response: unknown; expectedChallenge: string; requireUserVerification: boolean }) {
    const response = input.response as { challenge?: string; credentialId?: string; userVerified?: boolean } | undefined;
    if (!response?.credentialId || response.challenge !== input.expectedChallenge || input.requireUserVerification !== true || response.userVerified === false) {
      return { verified: false, credentialId: '', publicKey: '', counter: 0 };
    }
    return { verified: true, credentialId: response.credentialId, publicKey: `public-key-${response.credentialId}`, counter: 0, transports: ['internal'], deviceType: 'singleDevice', backedUp: false, userVerified: true };
  }
  async generateAuthenticationOptions(input: { rpID: string; allowCredentials: Array<{ id: string; transports?: string[] }>; timeout: number }) {
    return {
      challenge: `auth-challenge-${++this.sequence}`, rpId: input.rpID,
      allowCredentials: input.allowCredentials.map(item => ({ ...item, type: 'public-key' as const })),
      timeout: input.timeout, userVerification: 'required' as const,
    };
  }
  async verifyAuthentication(input: { response: unknown; expectedChallenge: string; requireUserVerification: boolean; credential: { id: string; counter: number } }) {
    const response = input.response as { id?: string; challenge?: string; userVerified?: boolean } | undefined;
    if (!response || response.userVerified === false || response.id !== input.credential.id ||
      response.challenge !== input.expectedChallenge || input.requireUserVerification !== true) {
      return { verified: false, newCounter: input.credential.counter, userVerified: false };
    }
    return { verified: true, newCounter: input.credential.counter + 1, userVerified: true };
  }
}

const config: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 50, reservePercent: 0,
  entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
  exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};

async function authorize(auth: AuthService, provider: FakeGoogle, code: string, identity: GoogleIdentity, options: { enrollmentCode?: string; invitationToken?: string; remember?: boolean } = {}) {
  provider.identities.set(code, identity);
  const started = await auth.startLogin(options);
  const state = new URL(started.url).searchParams.get('state')!;
  const callback = `${auth.redirectUri}?${new URLSearchParams({ code, state })}`;
  return { started, state, callback };
}

test('invitations are owner-only, single-use, expiring, bound to the verified recipient and revocable while pending', async () => {
  const provider = new FakeGoogle();
  let now = Date.parse('2026-12-27T12:00:00Z');
  const auth = new AuthService({
    mode: 'vps', path: ':memory:', origin: 'https://panel.example', redirectUri: 'https://panel.example/auth/google/callback',
    issuer: 'https://accounts.google.com', provider, now: () => now, idleMs: 60_000, maxAgeMs: 10 * 60_000,
  });
  try {
    const ownerIdentity = provider.identity();
    const enrollment = auth.createEnrollment();
    const ownerLogin = await auth.completeLogin((await authorize(auth, provider, 'owner-code', ownerIdentity, { enrollmentCode: enrollment.code })).callback);
    const owner = { userId: ownerLogin.session.userId, profileId: ownerLogin.session.profileId };
    assert.equal(owner.profileId, 'personal');
    await assert.rejects(async () => auth.createInvitation({ userId: 'not-owner', profileId: 'personal' }, { email: 'x@example.test' }),
      error => error instanceof AuthError && error.code === 'INVITATION_FORBIDDEN');

    const created = auth.createInvitation(owner, { email: 'Invitee@Example.Test', profileName: 'Invitada', ttlMs: 60_000 });
    assert.match(created.token, /^[A-Za-z0-9_-]{32,}$/);
    assert.equal(created.status, 'pending');
    assert.equal(created.recipient, 'invitee@example.test');
    const listed = auth.listInvitations(owner);
    assert.equal(listed.length, 1);
    assert.equal(JSON.stringify(listed).includes(created.token), false, 'list never returns the plaintext token');
    // M28: listings expose no usable acceptance URL that could leak into
    // navigation URLs, analytics or diagnostics.
    assert.equal(JSON.stringify(listed).includes('/auth/google/start'), false, 'list never returns an accept path');

    // A wrong verified recipient cannot consume the invitation.
    const wrong = await authorize(auth, provider, 'wrong-code', provider.identity({ sub: 'invitee-sub', email: 'other@example.test' }), { invitationToken: created.token });
    await assert.rejects(() => auth.completeLogin(wrong.callback), error => error instanceof AuthError && error.code === 'INVITATION_RECIPIENT_MISMATCH');
    assert.equal(auth.listInvitations(owner)[0].status, 'pending');

    // An unverified email is rejected before creating a profile.
    const unverified = await authorize(auth, provider, 'unverified-code', provider.identity({ sub: 'invitee-sub', email: 'invitee@example.test', emailVerified: false }), { invitationToken: created.token });
    await assert.rejects(() => auth.completeLogin(unverified.callback), error => error instanceof AuthError && error.code === 'AUTH_IDENTITY_INVALID');

    const profilesBefore = auth.profilesForUser(owner.userId).length;
    const accepted = await authorize(auth, provider, 'invitee-code', provider.identity({ sub: 'invitee-sub', email: 'invitee@example.test', name: 'Invitada' }), { invitationToken: created.token, remember:true });
    const inviteeLogin = await auth.completeLogin(accepted.callback);
    assert.notEqual(inviteeLogin.session.profileId, owner.profileId);
    assert.equal(inviteeLogin.session.profileName, 'Invitada');
    assert.equal(inviteeLogin.session.userId === owner.userId, false, 'recipient is a distinct user');
    assert.equal(auth.validateSession(inviteeLogin.token)?.profileId, inviteeLogin.session.profileId);
    assert.equal(auth.profile(inviteeLogin.session.profileId)?.name, 'Invitada');
    assert.equal(auth.profilesForUser(inviteeLogin.session.userId).length, 1);
    assert.equal(auth.profilesForUser(owner.userId).length, profilesBefore, 'owner profile is not modified');
    assert.equal(auth.listInvitations(owner)[0].status, 'accepted');
    await assert.rejects(async () => auth.revokeInvitation(owner, created.invitationId), error => error instanceof AuthError && error.code === 'INVITATION_ALREADY_ACCEPTED');

    // Single use: a second callback or new login request with the same token fails.
    await assert.rejects(() => auth.completeLogin(accepted.callback), error => error instanceof AuthError && error.code === 'INVITATION_ALREADY_USED');
    await assert.rejects(() => auth.startLogin({ invitationToken: created.token }), error => error instanceof AuthError && error.code === 'INVITATION_ALREADY_USED');

    // Expired invitations cannot be started or accepted.
    const short = auth.createInvitation(owner, { email: 'late@example.test', ttlMs: 1000 });
    now += 1001;
    await assert.rejects(() => auth.startLogin({ invitationToken: short.token }), error => error instanceof AuthError && error.code === 'INVITATION_EXPIRED');
    assert.equal(auth.listInvitations(owner).find(item => item.invitationId === short.invitationId)?.status, 'expired');

    // Revoking invalidates an OIDC request that was already in flight.
    const revocable = auth.createInvitation(owner, { email: 'cancelled@example.test', ttlMs: 60_000 });
    const pending = await authorize(auth, provider, 'cancelled-code', provider.identity({ sub: 'cancelled-sub', email: 'cancelled@example.test' }), { invitationToken: revocable.token });
    const revoked = auth.revokeInvitation(owner, revocable.invitationId);
    assert.equal(revoked.status, 'revoked');
    await assert.rejects(() => auth.completeLogin(pending.callback), error => error instanceof AuthError && error.code === 'INVITATION_REVOKED');
    await assert.rejects(() => auth.startLogin({ invitationToken: revocable.token }), error => error instanceof AuthError && error.code === 'INVITATION_REVOKED');
    assert.equal(auth.profilesForUser(owner.userId).length, profilesBefore);
    assert.equal(ownerLogin.deviceToken,undefined);
    assert.equal(auth.canInvite(inviteeLogin.session),false);
    assert.throws(()=>auth.createInvitation(inviteeLogin.session,{email:'nested@example.test'}),/administrador/);
    const day=86_400_000;
    now+=90*day;
    assert.equal(auth.validateSession(inviteeLogin.token),undefined);
    const resumed=auth.resumeDevice(inviteeLogin.deviceToken)!;
    assert.equal(resumed.session.profileId,inviteeLogin.session.profileId);
    assert.notEqual(resumed.session.screenId,inviteeLogin.session.screenId);
    assert.equal(auth.resumeDevice(inviteeLogin.deviceToken),undefined);
    now+=100*day;
    const again=auth.resumeDevice(resumed.deviceToken)!;
    assert.equal(again.session.userId,inviteeLogin.session.userId);
    auth.logout(again.token);
    assert.equal(auth.resumeDevice(again.deviceToken),undefined);
    const returning=await authorize(auth,provider,'later',provider.identity({sub:'invitee-sub',email:'invitee@example.test'}),{remember:true});
    const login=await auth.completeLogin(returning.callback);
    assert.equal(login.session.profileId,inviteeLogin.session.profileId);
    now+=181*day;
    assert.equal(auth.resumeDevice(login.deviceToken),undefined);
    assert.equal(auth.profilesForUser(login.session.userId).length,1);
  } finally {
    auth.close();
  }
});

test('remote HTTP invitation flow requires passkey approval, provisions an isolated profile directory and revokes pending acceptance', async () => {
  const provider = new FakeGoogle();
  let authRef: AuthService | undefined;
  const webauthn = new FakeWebAuthn();
  const ownerPresetId = randomUUID();
  let telegramCode='';
  const api = await localApi({
    accessMode: 'local-google',
    externalResponse:async (_url,init)=>{
      const {text}=JSON.parse(String(init?.body)) as {text:string};
      telegramCode=text.match(/\b\d{6}\b/)?.[0]??'';
      return Response.json({ok:true});
    },
    webauthn,
    prepareStore: store => {
      migrateProfileIdentity(store, { profileName: 'Personal' });
      const now = new Date().toISOString();
      store.savePreset({ id: ownerPresetId, identity: 'normal|BTCUSDT|demo', revision: 0, sortOrder: 1, environment: 'demo', config: { ...config }, createdAt: now, updatedAt: now });
    },
    createAuth: origin => authRef = new AuthService({
      mode: 'local-google', path: ':memory:', origin, redirectUri: `${origin}/auth/google/callback`,
      issuer: 'https://accounts.google.com', provider, now: () => Date.now(), idleMs: 600_000, maxAgeMs: 3_600_000,
    }),
  });
  try {
    assert.ok(authRef);
    // Owner private enrollment.
    const enrollment = authRef.createEnrollment();
    provider.identities.set('owner-http-code', provider.identity());
    const ownerStart = await api.call(`/auth/google/start?enrollment=${encodeURIComponent(enrollment.code)}`);
    assert.equal(ownerStart.status, 302);
    const ownerState = new URL(ownerStart.location!).searchParams.get('state')!;
    const ownerCallback = await api.call(`/auth/google/callback?${new URLSearchParams({ code: 'owner-http-code', state: ownerState })}`);
    assert.equal(ownerCallback.status, 303);
    const ownerCookie = ownerCallback.cookie!;
    const ownerSession = await api.call('/session', 'GET', undefined, { Cookie: ownerCookie });
    assert.equal(ownerSession.status, 200);
    assert.equal(ownerSession.body.profileId, 'personal');
    const ownerHeaders = {
      Cookie: ownerCookie,
      'X-CSRF-Token': ownerSession.body.csrf as string,
      'X-Spot-Context': ownerSession.body.contextVersion as string,
    };

    // Without a passkey the owner cannot generate an invitation.
    const noPasskey = await api.call('/invitations', 'POST', { email: 'invitee@example.test' }, ownerHeaders);
    assert.equal(noPasskey.status, 409);
    assert.equal(noPasskey.body.code, 'PASSKEY_REQUIRED');

    const options = await api.call('/security/passkeys/options', 'POST', { label: 'Owner key' }, ownerHeaders);
    assert.equal(options.status, 200);
    const registered = await api.call('/security/passkeys', 'POST', {
      registrationId: options.body.registrationId,
      response: { challenge: options.body.options.challenge, credentialId: 'owner-passkey-http', userVerified: true },
      label: 'Owner key',
    }, ownerHeaders);
    assert.equal(registered.status, 200);

    // Creating an invitation still requires the passkey confirmation for that exact action.
    const firstAttempt = await api.call('/invitations', 'POST', { email: 'invitee@example.test', profileName: 'Invitado' }, ownerHeaders);
    assert.equal(firstAttempt.status, 428);
    assert.equal(firstAttempt.body.code, 'APPROVAL_REQUIRED');
    const createApproval = firstAttempt.body.approval;
    const created = await api.call('/invitations', 'POST', {
      email: 'invitee@example.test', profileName: 'Invitado',
      approvalId: createApproval.approvalId,
      approvalResponse: { id: 'owner-passkey-http', challenge: createApproval.options.challenge, userVerified: true },
    }, ownerHeaders);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'pending');
    const invitationToken = created.body.token as string;
    assert.ok(invitationToken);
    assert.match(created.body.acceptPath, /^\/auth\/google\/start\?invitation=/);
    const listed = await api.call('/invitations', 'GET', undefined, { Cookie: ownerCookie });
    assert.equal(listed.status, 200);
    assert.equal(JSON.stringify(listed.body).includes(invitationToken), false);

    // Wrong verified recipient is refused at callback.
    provider.identities.set('wrong-http-code', provider.identity({ sub: 'invitee-http-sub', email: 'wrong@example.test' }));
    const wrongStart = await api.call(`/auth/google/start?invitation=${encodeURIComponent(invitationToken)}`);
    assert.equal(wrongStart.status, 302);
    const wrongState = new URL(wrongStart.location!).searchParams.get('state')!;
    const wrongCallback = await api.call(`/auth/google/callback?${new URLSearchParams({ code: 'wrong-http-code', state: wrongState })}`);
    assert.equal(wrongCallback.status, 403);
    assert.equal(wrongCallback.body.code, 'INVITATION_RECIPIENT_MISMATCH');

    // The recipient accepts with Google and gets a separate profile context and directory.
    provider.identities.set('invitee-http-code', provider.identity({ sub: 'invitee-http-sub', email: 'invitee@example.test', name: 'Invitado' }));
    const inviteStart = await api.call(`/auth/google/start?remember=1&invitation=${encodeURIComponent(invitationToken)}`);
    assert.equal(inviteStart.status, 302);
    const inviteState = new URL(inviteStart.location!).searchParams.get('state')!;
    const inviteCallback = await api.call(`/auth/google/callback?${new URLSearchParams({ code: 'invitee-http-code', state: inviteState })}`);
    assert.equal(inviteCallback.status, 303);
    const inviteCookie = inviteCallback.cookie!;
    const inviteSession = await api.call('/session', 'GET', undefined, { Cookie: inviteCookie });
    assert.equal(inviteSession.status, 200);
    assert.equal(inviteSession.body.profileId, inviteSession.body.profile.profileId);
    assert.notEqual(inviteSession.body.profileId, 'personal');
    assert.equal(inviteSession.body.profile.name, 'Invitado');
    assert.equal(inviteSession.body.email, 'invitee@example.test');
    assert.equal(ownerSession.body.canInvite,true);
    assert.equal(inviteSession.body.canInvite,false);
    assert.equal(inviteSession.body.remembered,true);
    assert.equal((await api.call('/invitations','GET',undefined,{Cookie:inviteCookie})).status,403);
    const newProfileId = inviteSession.body.profileId as string;
    const inviteContext = api.service.context(newProfileId);
    assert.ok(inviteContext, 'acceptance provisions a dedicated profile context');
    assert.notEqual(inviteContext.store, api.store);
    assert.notEqual(inviteContext.runtime, api.service.context('personal')!.runtime);
    assert.equal(inviteContext.store.presets().length, 0, 'new profile starts empty');
    assert.equal(api.store.presets().length, 1, 'owner data stays in the owner profile');
    assert.equal(api.service.context('personal')!.store.bots().length, 0);
    assert.equal(api.store.bots().length, 0);
    assert.equal((await api.call('/presets', 'GET', undefined, { Cookie: inviteCookie })).body.length, 0);
    assert.equal((await api.call('/presets', 'GET', undefined, { Cookie: ownerCookie })).body.length, 1);
    assert.equal(await stat(join(api.directory, 'profiles', newProfileId, 'spot.sqlite')).then(() => true), true);
    assert.equal(await stat(join(api.directory, 'profiles', newProfileId, 'keys', 'master-keys.json')).then(() => true), true);

    const device=inviteCallback.setCookies.find(entry=>entry.startsWith('__Host-spot_device='))!;
    assert.match(device,/Secure/);
    assert.match(device,/HttpOnly/);
    assert.match(device,/SameSite=Strict/);
    const deviceCookie=device.split(';')[0];
    const renewed=await api.call('/session','GET',undefined,{Cookie:deviceCookie});
    assert.equal(renewed.status,307);
    assert.equal(renewed.location,'/api/session');
    assert.equal((await api.call('/session','GET',undefined,{Cookie:deviceCookie})).status,401);
    assert.equal((await api.call('/session','GET',undefined,{Cookie:inviteCookie})).status,401);
    const sameProfile=await api.call('/session','GET',undefined,{Cookie:renewed.cookie!});
    assert.equal(sameProfile.body.contextVersion,inviteSession.body.contextVersion);
    assert.equal(sameProfile.body.profileId,newProfileId);
    assert.notEqual(sameProfile.body.csrf,inviteSession.body.csrf);
    const guestHeaders={Cookie:renewed.cookie!,'x-csrf-token':sameProfile.body.csrf};
    const guestRobot=await api.call('/presets','POST',{id:randomUUID(),preset:{environment:'demo',sortOrder:2,config}},guestHeaders);
    assert.equal(guestRobot.status,201);
    assert.equal(inviteContext.store.presets().length,1);
    assert.equal(api.store.presets()[0].id,ownerPresetId);
    const key=await api.call('/security/passkeys/options','POST',{},guestHeaders);
    const enrollGuest=await api.call('/security/passkeys','POST',{
      registrationId:key.body.registrationId,
      response:{challenge:key.body.options.challenge,credentialId:'guest-key',userVerified:true},
      label:'Tablet',
    },guestHeaders);
    assert.equal(enrollGuest.status,200);
    const verified=async(path:string,data:object,method='POST')=>{
      const response=await api.call(path,method,data,guestHeaders);
      assert.equal(response.status,428);
      const {approvalId,options}=response.body.approval;
      return api.call(path,method,{...data,approvalId,approvalResponse:{
        id:'guest-key',challenge:options.challenge,userVerified:true,
      }},guestHeaders);
    };
    const telegramPath='/settings/telegram';
    const destination={token:'12345678:fakeTestTelegramToken00000',chatId:'456789123'};
    assert.equal((await verified(telegramPath,{...destination,stepPercent:3},'PUT')).body.code,'TELEGRAM_PAIRING_REQUIRED');
    const pairing=await verified(telegramPath+'/pair',destination);
    assert.equal(pairing.status,200);
    assert.ok(telegramCode);
    const paired=await verified(telegramPath+'/pair/confirm',{pairingId:pairing.body.pairingId,code:telegramCode,stepPercent:3});
    assert.equal(paired.status,200);
    assert.equal(paired.body.configured,true);
    assert.equal(JSON.stringify(paired.body).includes(destination.chatId),false);
    assert.equal(JSON.stringify(paired.body).includes(destination.token),false);
    assert.equal((await api.call('/security/passkeys','GET',undefined,ownerHeaders)).body.passkeys.length,1);
    const forgotten=renewed.setCookies.find(cookie=>cookie.startsWith('__Host-spot_device='))!.split(';')[0];
    assert.equal((await api.call('/logout','POST',{},guestHeaders)).status,200);
    assert.equal((await api.call('/session','GET',undefined,{Cookie:forgotten})).status,401);

    // A second invitation whose OIDC login is already in flight can be revoked with passkey.
    const secondAttempt = await api.call('/invitations', 'POST', { email: 'revoked@example.test' }, ownerHeaders);
    const secondApproval = secondAttempt.body.approval;
    const second = await api.call('/invitations', 'POST', {
      email: 'revoked@example.test', approvalId: secondApproval.approvalId,
      approvalResponse: { id: 'owner-passkey-http', challenge: secondApproval.options.challenge, userVerified: true },
    }, ownerHeaders);
    assert.equal(second.status, 201);
    provider.identities.set('revoked-http-code', provider.identity({ sub: 'revoked-http-sub', email: 'revoked@example.test' }));
    const pendingStart = await api.call(`/auth/google/start?invitation=${encodeURIComponent(second.body.token)}`);
    const pendingState = new URL(pendingStart.location!).searchParams.get('state')!;
    const revokeAttempt = await api.call(`/invitations/${second.body.invitationId}/revoke`, 'POST', {}, ownerHeaders);
    assert.equal(revokeAttempt.status, 428);
    const revokeApproval = revokeAttempt.body.approval;
    const revoked = await api.call(`/invitations/${second.body.invitationId}/revoke`, 'POST', {
      approvalId: revokeApproval.approvalId,
      approvalResponse: { id: 'owner-passkey-http', challenge: revokeApproval.options.challenge, userVerified: true },
    }, ownerHeaders);
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.status, 'revoked');
    const pendingCallback = await api.call(`/auth/google/callback?${new URLSearchParams({ code: 'revoked-http-code', state: pendingState })}`);
    assert.equal(pendingCallback.status, 403);
    assert.equal(pendingCallback.body.code, 'INVITATION_REVOKED');

    // Revoking every session never abandons an open bot: protective work keeps running.
    const ownerContext = api.service.context('personal')!;
    const engine = ownerContext.runtime.get('demo');
    const opened = await engine.create({ ...config }, randomUUID());
    const demo = engine.gateway as Demo;
    await demo.inject(opened.entryClientId, 'filled');
    await engine.reconcile();
    assert.equal(ownerContext.store.bot(opened.id).status, 'MONITORING_ONLY');
    const logoutAll = await api.call('/logout-all', 'POST', {}, ownerHeaders);
    assert.equal(logoutAll.status, 200);
    assert.ok(logoutAll.body.revoked >= 1);
    assert.equal((await api.call('/session', 'GET', undefined, { Cookie: ownerCookie })).status, 401);
    const afterLogout = ownerContext.store.bot(opened.id);
    assert.equal(afterLogout.status, 'MONITORING_ONLY');
    assert.equal(afterLogout.exitOrder?.side, 'SELL');
    await demo.inject(afterLogout.exitClientId, 'sell');
    await engine.reconcile();
    assert.equal(ownerContext.store.bot(opened.id).status, 'COMPLETED', 'protective workflow survives session revocation');

    // Restart with the same private directories, without any session or incoming request.
    await api.service.close();
    const restarted=await startService({
      port:0,backgroundTasks:false,backupDirectory:api.directory,accessMode:'local-google',auth:authRef,
      request:async()=>{throw new Error('No external requests in this test');},
      openStore:()=>new Store(':memory:'),
      createRuntime:store=>new Runtime(store,{encrypt:value=>JSON.stringify(value),decrypt:text=>JSON.parse(text)}),
      credentialGateway:()=>{throw new Error('No external trading in this test');},
    });
    try{
      const restored=restarted.context(newProfileId);
      assert.ok(restored,'the profile starts independently from the session');
      assert.equal(restored.store.presets()[0].id,guestRobot.body.id);
      assert.equal(restarted.context('personal')!.store.presets().length,0);
    }finally{await restarted.close();}
  } finally {
    await api.close();
    authRef?.close();
  }
});

function fakeVault() {
  const wrap = (value: string) => Buffer.from(`enc:${value}`, 'utf8').toString('base64');
  const unwrap = (value: string) => {
    const raw = Buffer.from(value, 'base64').toString('utf8');
    if (!raw.startsWith('enc:')) throw new Error('bad cipher');
    return raw.slice(4);
  };
  return {
    encrypt: (value: Credentials) => wrap(JSON.stringify(value)),
    decrypt: (value: string) => JSON.parse(unwrap(value)) as Credentials,
    encryptText: wrap,
    decryptText: unwrap,
  };
}

function accountGatewayFactory(store: Store, uid: string) {
  return (credentials: Credentials): Gateway => {
    const demo = new Demo(store);
    return {
      environment: credentials.environment, streamStatus: 'fixture',
      apiRestrictions: async () => ({
        enableReading: true, enableSpotAndMarginTrading: true, ipRestrict: true,
        enableWithdrawals: false, enableInternalTransfer: false, permitsUniversalTransfer: false,
        enableMargin: false, enableFutures: false, enableVanillaOptions: false,
        enablePortfolioMarginTrading: false, enableFixApiTrade: false,
      }),
      account: async () => ({
        canTrade: true, accountType: 'SPOT', permissions: ['SPOT'], uid,
        balances: [{ asset: 'USDT', free: '1000', locked: '0' }],
      }),
      symbols: demo.symbols.bind(demo), ticker: demo.ticker.bind(demo), order: demo.order.bind(demo),
      fills: demo.fills.bind(demo), cancel: demo.cancel.bind(demo), place: demo.place.bind(demo),
      start: () => {}, stop: () => {},
    } as Gateway;
  };
}

test('verified account claims are unique per environment across profiles without storing or exposing UIDs', async () => {
  const uid = '9007199254740993';
  const now = Date.parse('2026-12-27T12:00:00Z');
  const central = new DatabaseSync(':memory:');
  const registry = new ProfileAccountRegistry(central, () => now);
  const storeA = new Store(':memory:');
  const storeB = new Store(':memory:');
  try {
    migrateProfileIdentity(storeA, { profileName: 'A', profileId: 'profile-a' });
    migrateProfileIdentity(storeB, { profileName: 'B', profileId: 'profile-b' });
    const factoryA = accountGatewayFactory(storeA, uid);
    const factoryB = accountGatewayFactory(storeB, uid);
    const runtimeA = new Runtime(storeA, fakeVault(), factoryA);
    const runtimeB = new Runtime(storeB, fakeVault(), factoryB);
    runtimeA.setAccountGuard(registry, 'profile-a');
    runtimeB.setAccountGuard(registry, 'profile-b');

    await runtimeA.save({ environment: 'real', apiKey: 'ProfileAKey0000001', apiSecret: 'ProfileASecret00001' }, { intent: 'initial' });
    assert.equal(registry.claims('profile-a').length, 1);
    assert.equal(registry.claims('profile-a')[0].environment, 'real');
    assert.equal(JSON.stringify(registry.claims('profile-a')).includes(uid), false);
    const storedRows = central.prepare('SELECT * FROM account_claims').all();
    assert.equal(JSON.stringify(storedRows).includes(uid), false, 'central registry persists only an irreversible fingerprint');

    // Same profile can keep using the same verified account; a second profile cannot claim it.
    await runtimeA.save({ environment: 'real', apiKey: 'ProfileAKey0000002', apiSecret: 'ProfileASecret00002' }, { intent: 'replace' });
    await assert.rejects(
      () => runtimeB.save({ environment: 'real', apiKey: 'ProfileBKey0000001', apiSecret: 'ProfileBSecret00001' }, { intent: 'initial' }),
      error => error instanceof CredentialRotationError && error.code === 'ACCOUNT_IN_USE',
    );
    assert.equal(runtimeB.credentials('real'), undefined);
    assert.equal(personalAccountFor(storeB.db, 'real')?.verifiedUidCiphertext, undefined);
    assert.deepEqual(registry.claims('profile-b'), []);

    // Same UID is still available for another environment in the other profile.
    await runtimeB.save({ environment: 'testnet', apiKey: 'ProfileBKey0000002', apiSecret: 'ProfileBSecret00002' }, { intent: 'initial' });
    assert.deepEqual(registry.claims('profile-b').map(row => row.environment), ['testnet']);

    // Credential rotation also rejects at preparation time with the same opaque error.
    const rotationB = new CredentialRotation({
      store: storeB, runtime: runtimeB, createGateway: factoryB, verifyApproval: async () => true,
      accountRegistry: registry, registryProfileId: 'profile-b', now: () => now,
    });
    await assert.rejects(
      () => rotationB.prepare({ environment: 'real', intent: 'initial', apiKey: 'ProfileBKey0000003', apiSecret: 'ProfileBSecret00003' }),
      error => error instanceof CredentialRotationError && error.code === 'ACCOUNT_IN_USE',
    );
    assert.equal(JSON.stringify(await rotationB.prepare({ environment: 'testnet', intent: 'replace', apiKey: 'ProfileBKey0000004', apiSecret: 'ProfileBSecret00004' }).catch(error => String(error))).includes(uid), false);
    runtimeA.stop();
    runtimeB.stop();
  } finally {
    storeA.close();
    storeB.close();
    central.close();
  }
});
