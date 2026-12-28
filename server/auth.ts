import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import * as oidc from 'openid-client';
import type { AccessMode } from './access-mode';
import { ProfileAccountRegistry } from './account-registry';

export const AUTH_COOKIE_NAME = '__Host-spot_session';
export const AUTH_IDLE_MS = 30 * 60_000;
export const AUTH_MAX_AGE_MS = 12 * 60 * 60_000;
// Only an explicit opt-in creates a device cookie. Each new session replaces its verifier.
export const DEVICE_MAX_AGE_MS = 180 * 24 * 60 * 60_000;
export const DEVICE_COOKIE_NAME = '__Host-spot_device';
const AUTH_REQUEST_TTL_MS = 5 * 60_000;
const ENROLLMENT_TTL_MS = 10 * 60_000;
export const INVITATION_TTL_MS = 24 * 60 * 60_000;
const MAX_INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;

export class AuthError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

export interface GoogleIdentity {
  issuer: string;
  sub: string;
  email: string;
  emailVerified: boolean;
  name?: string;
}

export interface OidcProvider {
  authorizationUrl(input: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): Promise<string> | string;
  exchangeCode(input: { callbackUrl: string; state: string; expectedNonce: string; codeVerifier: string; redirectUri: string }): Promise<GoogleIdentity>;
}

/** Maintained OpenID Connect implementation backed by openid-client. */
export class GoogleOidcProvider implements OidcProvider {
  private configuration?: Promise<oidc.Configuration>;

  constructor(private readonly config: { issuer: string; clientId: string; clientSecret: string }) {}

  private configurationValue() {
    this.configuration ??= oidc.discovery(new URL(this.config.issuer), this.config.clientId, this.config.clientSecret)
      .catch(error => { this.configuration = undefined; throw error; });
    return this.configuration;
  }

  async authorizationUrl(input: { redirectUri: string; state: string; nonce: string; codeChallenge: string }) {
    const config = await this.configurationValue();
    return oidc.buildAuthorizationUrl(config, {
      redirect_uri: input.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state: input.state,
      nonce: input.nonce,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
  }

  async exchangeCode(input: { callbackUrl: string; state: string; expectedNonce: string; codeVerifier: string; redirectUri: string }) {
    const config = await this.configurationValue();
    const tokens = await oidc.authorizationCodeGrant(config, new URL(input.callbackUrl), {
      pkceCodeVerifier: input.codeVerifier,
      expectedState: input.state,
      expectedNonce: input.expectedNonce,
    });
    const claims = tokens.claims();
    if (!claims) throw new AuthError('AUTH_PROVIDER_RESPONSE_INVALID', 'Google no devolvió una identidad válida.', 401);
    return {
      issuer: typeof claims.iss === 'string' ? claims.iss : '',
      sub: typeof claims.sub === 'string' ? claims.sub : '',
      email: typeof claims.email === 'string' ? claims.email : '',
      emailVerified: claims.email_verified === true,
      name: typeof claims.name === 'string' ? claims.name : undefined,
    };
  }
}

export interface AuthSession {
  tokenHash: string;
  screenId: string;
  userId: string;
  profileId: string;
  profileName: string;
  email: string;
  csrf: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface AuthServiceOptions {
  mode: AccessMode;
  path: string;
  origin: string;
  redirectUri: string;
  issuer?: string;
  provider?: OidcProvider;
  now?: () => number;
  idleMs?: number;
  maxAgeMs?: number;
  primaryProfile?: { profileId: string; name: string };
  ownerEmail?: string;
  accountRegistry?: ProfileAccountRegistry;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export class AuthService {
  readonly mode: AccessMode;
  readonly origin: string;
  readonly redirectUri: string;
  readonly cookieName = AUTH_COOKIE_NAME;
  readonly accountRegistry: ProfileAccountRegistry;
  private readonly db: DatabaseSync;
  private readonly provider?: OidcProvider;
  private readonly issuer?: string;
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly ownerEmail?:string;
  private readonly maxAgeMs: number;

  constructor(options: AuthServiceOptions) {
    this.mode = options.mode;
    this.origin = options.origin.replace(/\/$/, '');
    this.redirectUri = options.redirectUri;
    this.provider = options.provider;
    this.issuer = options.issuer;
    this.now = options.now ?? Date.now;
    this.idleMs = options.idleMs ?? AUTH_IDLE_MS;
    this.ownerEmail=options.ownerEmail?.trim().toLowerCase();
    this.maxAgeMs = options.maxAgeMs ?? AUTH_MAX_AGE_MS;
    if (options.path !== ':memory:') mkdirSync(dirname(options.path), { recursive: true });
    this.db = new DatabaseSync(options.path);
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS users(
        user_id TEXT PRIMARY KEY, issuer TEXT NOT NULL, sub TEXT NOT NULL, email TEXT NOT NULL,
        created_at INTEGER NOT NULL, UNIQUE(issuer,sub)
      );
      CREATE TABLE IF NOT EXISTS profiles(
        profile_id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memberships(
        profile_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner')),
        created_at INTEGER NOT NULL, revoked_at INTEGER,
        PRIMARY KEY(profile_id,user_id)
      );
      CREATE TABLE IF NOT EXISTS sessions(
        token_hash TEXT PRIMARY KEY, screen_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL,
        profile_id TEXT NOT NULL, csrf_token TEXT NOT NULL, created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS auth_sessions_user ON sessions(user_id,revoked_at);
      CREATE TABLE IF NOT EXISTS auth_requests(
        state_hash TEXT PRIMARY KEY, nonce TEXT NOT NULL, code_verifier TEXT NOT NULL,
        redirect_uri TEXT NOT NULL, enrollment_id TEXT, created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, consumed_at INTEGER, invitation_id TEXT
      );
      CREATE TABLE IF NOT EXISTS enrollments(
        id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, used_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invitations(
        invitation_id TEXT PRIMARY KEY,
        invited_by_user_id TEXT NOT NULL,
        invited_by_profile_id TEXT NOT NULL,
        recipient_email TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        profile_name TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        revoked_at INTEGER,
        accepted_user_id TEXT,
        accepted_profile_id TEXT
      );
      CREATE INDEX IF NOT EXISTS invitations_owner ON invitations(invited_by_user_id,invited_by_profile_id,created_at);
    `);
    const requestColumns = this.db.prepare('PRAGMA table_info(auth_requests)').all() as Array<{ name: string }>;
    if (!requestColumns.some(column => column.name === 'invitation_id')) this.db.exec('ALTER TABLE auth_requests ADD COLUMN invitation_id TEXT');
    if (!requestColumns.some(column => column.name === 'remember')) this.db.exec('ALTER TABLE auth_requests ADD COLUMN remember INTEGER NOT NULL DEFAULT 0');
    const sessionColumns=this.db.prepare('PRAGMA table_info(sessions)').all();
    if(!sessionColumns.some(c=>c.name==='device_hash'))this.db.exec('ALTER TABLE sessions ADD COLUMN device_hash TEXT');
    if(!sessionColumns.some(c=>c.name==='device_expires_at'))this.db.exec('ALTER TABLE sessions ADD COLUMN device_expires_at INTEGER');
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS session_device ON sessions(device_hash) WHERE device_hash IS NOT NULL');
    this.accountRegistry = options.accountRegistry ?? new ProfileAccountRegistry(this.db, this.now);
    const profile = options.primaryProfile ?? { profileId: 'personal', name: 'Personal' };
    this.db.prepare('INSERT OR IGNORE INTO profiles(profile_id,name,created_at) VALUES(?,?,?)')
      .run(profile.profileId, profile.name, this.now());
  }

  close() { this.db.close(); }

  /** Consistent online snapshot of the access database (users, memberships, sessions). */
  async backupTo(destination: string) {
    if (destination !== ':memory:') mkdirSync(dirname(destination), { recursive: true });
    await sqliteBackup(this.db, destination);
  }

  private requireProvider() {
    if (!this.provider) throw new AuthError('AUTH_PROVIDER_UNAVAILABLE', 'El inicio de sesión con Google no está configurado.', 503);
    return this.provider;
  }

  private safeEqual(left: string, right: string) {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Private one-use enrollment window for the console owner. */
  createEnrollment(ttlMs = ENROLLMENT_TTL_MS) {
    if(this.mode==='vps'&&this.activeProfiles().some(profile=>profile.profileId===this.primaryProfileId())){
      throw new AuthError('OWNER_EXISTS','El propietario ya está registrado.',409);
    }
    const now = this.now();
    const id = randomUUID();
    const code = randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO enrollments(id,code_hash,created_at,expires_at,used_at) VALUES(?,?,?,?,NULL)')
      .run(id, sha256(code), now, now + ttlMs);
    return { id, code, expiresAt: now + ttlMs };
  }

  private normalizeRecipient(email: unknown): string {
    if (typeof email !== 'string') throw new AuthError('INVITATION_INVALID', 'Correo del destinatario inválido.', 400);
    const normalized = email.trim().toLowerCase();
    if (!normalized || normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new AuthError('INVITATION_INVALID', 'Correo del destinatario inválido.', 400);
    }
    return normalized;
  }

  private invitationView(row: Record<string, unknown>, now = this.now()) {
    const status = row.revoked_at != null ? 'revoked'
      : row.used_at != null ? 'accepted'
      : Number(row.expires_at) <= now ? 'expired' : 'pending';
    return {
      invitationId: String(row.invitation_id),
      recipient: String(row.recipient_email),
      profileName: row.profile_name ? String(row.profile_name) : undefined,
      status,
      createdAt: new Date(Number(row.created_at)).toISOString(),
      expiresAt: new Date(Number(row.expires_at)).toISOString(),
      ...(row.used_at !== null && row.used_at !== undefined ? { acceptedAt: new Date(Number(row.used_at)).toISOString() } : {}),
      ...(row.revoked_at !== null && row.revoked_at !== undefined ? { revokedAt: new Date(Number(row.revoked_at)).toISOString() } : {}),
    };
  }

  private requireOwner(owner: { userId: string; profileId: string }) {
    if (owner?.profileId !== this.primaryProfileId()) throw new AuthError('INVITATION_FORBIDDEN', 'Solo el administrador de la instalación puede gestionar invitaciones.', 403);
    if (!owner?.userId || !owner?.profileId) throw new AuthError('INVITATION_FORBIDDEN', 'Se requiere un propietario autenticado.', 403);
    const active = this.db.prepare('SELECT 1 AS present FROM memberships WHERE user_id=? AND profile_id=? AND revoked_at IS NULL')
      .get(owner.userId, owner.profileId);
    if (!active) throw new AuthError('INVITATION_FORBIDDEN', 'Se requiere un propietario autenticado.', 403);
  }

  private primaryProfileId(){
    return this.db.prepare('SELECT profile_id FROM profiles ORDER BY rowid LIMIT 1').get()?.profile_id;
  }

  canInvite(session:AuthSession){return session.profileId===this.primaryProfileId();}

  activeProfiles(){
    return this.db.prepare(`SELECT DISTINCT p.profile_id AS profileId,p.name FROM profiles p
      JOIN memberships m ON m.profile_id=p.profile_id WHERE m.revoked_at IS NULL`).all() as Array<{profileId:string;name:string}>;
  }

  /** Owner-generated private invitation. The plaintext token is returned once and stored only as a hash. */
  createInvitation(owner: { userId: string; profileId: string }, input: { email?: unknown; ttlMs?: number; profileName?: string } = {}) {
    this.requireOwner(owner);
    const now = this.now();
    const recipient = this.normalizeRecipient(input.email);
    const ttlMs = input.ttlMs ?? INVITATION_TTL_MS;
    if (!Number.isInteger(ttlMs) || ttlMs < 1_000 || ttlMs > MAX_INVITATION_TTL_MS) {
      throw new AuthError('INVITATION_INVALID', 'La caducidad de la invitación no es válida.', 400);
    }
    const profileName = typeof input.profileName === 'string' && input.profileName.trim()
      ? input.profileName.trim().slice(0, 80) : null;
    const invitationId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    this.db.prepare(`INSERT INTO invitations(invitation_id,invited_by_user_id,invited_by_profile_id,recipient_email,token_hash,profile_name,
      created_at,expires_at,used_at,revoked_at,accepted_user_id,accepted_profile_id)
      VALUES(?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)`)
      .run(invitationId, owner.userId, owner.profileId, recipient, sha256(token), profileName, now, now + ttlMs);
    const row = this.db.prepare('SELECT * FROM invitations WHERE invitation_id=?').get(invitationId) as Record<string, unknown>;
    return { ...this.invitationView(row, now), token };
  }

  listInvitations(owner: { userId: string; profileId: string }) {
    this.requireOwner(owner);
    const rows = this.db.prepare(`SELECT * FROM invitations WHERE invited_by_user_id=? AND invited_by_profile_id=?
      ORDER BY created_at DESC, invitation_id`).all(owner.userId, owner.profileId) as Array<Record<string, unknown>>;
    return rows.map(row => this.invitationView(row));
  }

  revokeInvitation(owner: { userId: string; profileId: string }, invitationId: string) {
    this.requireOwner(owner);
    const now = this.now();
    const row = this.db.prepare('SELECT * FROM invitations WHERE invitation_id=? AND invited_by_user_id=? AND invited_by_profile_id=?')
      .get(invitationId, owner.userId, owner.profileId) as Record<string, unknown> | undefined;
    if (!row) throw new AuthError('INVITATION_NOT_FOUND', 'La invitación no existe o no corresponde a este perfil.', 404);
    if (row.used_at !== null && row.used_at !== undefined) {
      throw new AuthError('INVITATION_ALREADY_ACCEPTED', 'La invitación ya fue aceptada.', 409);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (row.revoked_at === null || row.revoked_at === undefined) {
        this.db.prepare('UPDATE invitations SET revoked_at=? WHERE invitation_id=? AND revoked_at IS NULL AND used_at IS NULL').run(now, invitationId);
      }
      // Any login attempt already started with this token becomes unusable.
      this.db.prepare('UPDATE auth_requests SET consumed_at=? WHERE invitation_id=? AND consumed_at IS NULL').run(now, invitationId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.invitationView(this.db.prepare('SELECT * FROM invitations WHERE invitation_id=?').get(invitationId) as Record<string, unknown>, now);
  }

  profile(profileId: string): { profileId: string; name: string } | undefined {
    const row = this.db.prepare('SELECT profile_id,name FROM profiles WHERE profile_id=?').get(profileId) as { profile_id: string; name: string } | undefined;
    return row ? { profileId: row.profile_id, name: row.name } : undefined;
  }

  profilesForUser(userId: string): Array<{ profileId: string; name: string }> {
    return (this.db.prepare(`SELECT p.profile_id,p.name FROM profiles p JOIN memberships m ON m.profile_id=p.profile_id
      WHERE m.user_id=? AND m.revoked_at IS NULL ORDER BY m.created_at,p.rowid`).all(userId) as Array<{ profile_id: string; name: string }>)
      .map(row => ({ profileId: row.profile_id, name: row.name }));
  }

  private assertInvitationPending(row: Record<string, unknown>, now: number) {
    if (row.revoked_at !== null && row.revoked_at !== undefined) {
      throw new AuthError('INVITATION_REVOKED', 'La invitación fue revocada.', 403);
    }
    if (row.used_at !== null && row.used_at !== undefined) {
      throw new AuthError('INVITATION_ALREADY_USED', 'La invitación ya fue utilizada.', 409);
    }
    if (Number(row.expires_at) <= now) {
      throw new AuthError('INVITATION_EXPIRED', 'La invitación venció.', 410);
    }
  }

  async startLogin(options: { enrollmentCode?: string; invitationToken?: string; remember?:boolean } = {}) {
    this.cleanup();
    const now = this.now();
    const provider = this.requireProvider();
    if (options.enrollmentCode && options.invitationToken) {
      throw new AuthError('INVITATION_INVALID', 'No se pueden combinar dos formas de acceso.', 400);
    }
    let enrollmentId: string | null = null;
    let invitationId: string | null = null;
    if (options.enrollmentCode) {
      const row = this.db.prepare('SELECT id,expires_at,used_at FROM enrollments WHERE code_hash=?').get(sha256(options.enrollmentCode)) as { id: string; expires_at: number; used_at: number | null } | undefined;
      if (!row || row.used_at !== null || row.expires_at <= now) {
        throw new AuthError('ENROLLMENT_INVALID', 'El código de alta privada no es válido, venció o ya fue utilizado.', 403);
      }
      enrollmentId = row.id;
    }
    if (options.invitationToken) {
      const row = this.db.prepare('SELECT * FROM invitations WHERE token_hash=?').get(sha256(options.invitationToken)) as Record<string, unknown> | undefined;
      if (!row) throw new AuthError('INVITATION_INVALID', 'La invitación no es válida.', 403);
      this.assertInvitationPending(row, now);
      invitationId = String(row.invitation_id);
    }
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    this.db.prepare('INSERT INTO auth_requests(state_hash,nonce,code_verifier,redirect_uri,enrollment_id,created_at,expires_at,consumed_at,invitation_id,remember) VALUES(?,?,?,?,?,?,?,NULL,?,?)')
      .run(sha256(state), nonce, codeVerifier, this.redirectUri, enrollmentId, now, now + AUTH_REQUEST_TTL_MS, invitationId,options.remember?1:0);
    let url: string;
    try {
      url = await provider.authorizationUrl({ redirectUri: this.redirectUri, state, nonce, codeChallenge });
    } catch {
      this.db.prepare('DELETE FROM auth_requests WHERE state_hash=?').run(sha256(state));
      throw new AuthError('AUTH_PROVIDER_UNAVAILABLE', 'No se pudo iniciar sesión con Google. Inténtalo de nuevo más tarde.', 503);
    }
    return { url, state, expiresAt: now + AUTH_REQUEST_TTL_MS };
  }

  private userBySubject(issuer: string, sub: string) {
    return this.db.prepare('SELECT user_id,email FROM users WHERE issuer=? AND sub=?').get(issuer, sub) as { user_id: string; email: string } | undefined;
  }

  private activeProfileFor(userId: string) {
    return this.db.prepare(`SELECT p.profile_id,p.name FROM memberships m JOIN profiles p ON p.profile_id=m.profile_id
      WHERE m.user_id=? AND m.revoked_at IS NULL ORDER BY m.created_at,p.rowid LIMIT 1`).get(userId) as { profile_id: string; name: string } | undefined;
  }

  private createSession(userId: string, profileId: string, profileName: string, email: string, remember=false) {
    const now = this.now();
    const token = randomBytes(32).toString('base64url');
    const csrf = randomBytes(32).toString('base64url');
    const screenId = randomUUID();
    this.db.prepare(`INSERT INTO sessions(token_hash,screen_id,user_id,profile_id,csrf_token,created_at,last_seen_at,expires_at,revoked_at)
      VALUES(?,?,?,?,?,?,?,?,NULL)`).run(sha256(token), screenId, userId, profileId, csrf, now, now, now + this.maxAgeMs);
    const deviceToken=remember?randomBytes(32).toString('base64url'):undefined;
    if(deviceToken)this.db.prepare('UPDATE sessions SET device_hash=?,device_expires_at=? WHERE screen_id=?')
      .run(sha256(deviceToken),now+DEVICE_MAX_AGE_MS,screenId);
    return { token, deviceToken, session: { tokenHash: sha256(token), screenId, userId, profileId, profileName, email, csrf, createdAt: now, lastSeenAt: now, expiresAt: now + this.maxAgeMs } satisfies AuthSession };
  }

  resumeDevice(token:string|undefined){
    if(!token)return undefined;
    const now=this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const row=this.db.prepare(`SELECT s.screen_id,s.user_id,s.profile_id,p.name,u.email FROM sessions s
        JOIN users u ON u.user_id=s.user_id JOIN profiles p ON p.profile_id=s.profile_id
        JOIN memberships m ON m.user_id=s.user_id AND m.profile_id=s.profile_id AND m.revoked_at IS NULL
        WHERE s.device_hash=? AND s.revoked_at IS NULL AND s.device_expires_at>?`).get(sha256(token),now);
      if(!row){this.db.exec('COMMIT');return undefined;}
      this.db.prepare('UPDATE sessions SET revoked_at=?,device_hash=NULL WHERE screen_id=?').run(now,row.screen_id);
      const result=this.createSession(String(row.user_id),String(row.profile_id),String(row.name),String(row.email),true);
      this.db.exec('COMMIT');
      return result;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  remembersDevice(session:AuthSession){
    return !!this.db.prepare('SELECT 1 FROM sessions WHERE screen_id=? AND device_hash IS NOT NULL AND device_expires_at>? AND revoked_at IS NULL').get(session.screenId,this.now());
  }

  private acceptInvitation(invitationId: string, identity: GoogleIdentity, now: number, remember:boolean) {
    let row = this.db.prepare('SELECT * FROM invitations WHERE invitation_id=?').get(invitationId) as Record<string, unknown> | undefined;
    if (!row) throw new AuthError('INVITATION_INVALID', 'La invitación no es válida.', 403);
    this.assertInvitationPending(row, now);
    const recipient = this.normalizeRecipient(identity.email);
    if (recipient !== String(row.recipient_email)) {
      throw new AuthError('INVITATION_RECIPIENT_MISMATCH', 'La cuenta de Google no coincide con el destinatario de la invitación.', 403);
    }
    let user = this.userBySubject(identity.issuer, identity.sub);
    if(user && this.activeProfileFor(user.user_id))throw new AuthError('ALREADY_REGISTERED','Ya tienes un perfil. Inicia sesión sin usar la invitación.',409);
    const localPart = recipient.split('@')[0] || 'Invitado';
    const requestedName = row.profile_name && typeof row.profile_name === 'string' ? row.profile_name.trim() : '';
    const profileId = randomUUID();
    const profileName = (requestedName || `Perfil de ${identity.name?.trim() || localPart}`).slice(0, 80);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      row = this.db.prepare('SELECT * FROM invitations WHERE invitation_id=?').get(invitationId) as Record<string, unknown> | undefined;
      if (!row) throw new AuthError('INVITATION_INVALID', 'La invitación no es válida.', 403);
      this.assertInvitationPending(row, now);
      if (recipient !== String(row.recipient_email)) {
        throw new AuthError('INVITATION_RECIPIENT_MISMATCH', 'La cuenta de Google no coincide con el destinatario de la invitación.', 403);
      }
      if (!user) {
        const userId = randomUUID();
        this.db.prepare('INSERT INTO users(user_id,issuer,sub,email,created_at) VALUES(?,?,?,?,?)')
          .run(userId, identity.issuer, identity.sub, identity.email, now);
        user = { user_id: userId, email: identity.email };
      } else {
        this.db.prepare('UPDATE users SET email=? WHERE user_id=?').run(identity.email, user.user_id);
        user = { user_id: user.user_id, email: identity.email };
      }
      this.db.prepare('INSERT INTO profiles(profile_id,name,created_at) VALUES(?,?,?)').run(profileId, profileName, now);
      this.db.prepare("INSERT INTO memberships(profile_id,user_id,role,created_at,revoked_at) VALUES(?,?,'owner',?,NULL)")
        .run(profileId, user.user_id, now);
      const used = this.db.prepare(`UPDATE invitations SET used_at=?,accepted_user_id=?,accepted_profile_id=?
        WHERE invitation_id=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?`)
        .run(now, user.user_id, profileId, invitationId, now);
      if (Number(used.changes) !== 1) throw new AuthError('INVITATION_INVALID', 'La invitación cambió antes de completar el alta.', 409);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.createSession(user.user_id, profileId, profileName, user.email,remember);
  }

  async completeLogin(callbackUrl: string, options: { expectedRedirectUri?: string } = {}) {
    const provider = this.requireProvider();
    let url: URL;
    try { url = new URL(callbackUrl); } catch { throw new AuthError('AUTH_CALLBACK_INVALID', 'Retorno de Google inválido.', 400); }
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const providerError = url.searchParams.get('error');
    if (providerError) throw new AuthError('AUTH_PROVIDER_DENIED', 'Google rechazó o canceló el inicio de sesión.', 400);
    if (!state || !code) throw new AuthError('AUTH_CALLBACK_INVALID', 'Falta el código o el estado de Google.', 400);
    if (options.expectedRedirectUri && url.origin + url.pathname !== new URL(options.expectedRedirectUri).origin + new URL(options.expectedRedirectUri).pathname) {
      throw new AuthError('AUTH_CALLBACK_INVALID', 'El retorno no corresponde a la redirección registrada.', 400);
    }
    const now = this.now();
    const stateHash = sha256(state);
    const request = this.db.prepare('SELECT * FROM auth_requests WHERE state_hash=?').get(stateHash) as Record<string, unknown> | undefined;
    if (request && request.consumed_at !== null && typeof request.invitation_id === 'string') {
      const invitation = this.db.prepare('SELECT * FROM invitations WHERE invitation_id=?').get(request.invitation_id) as Record<string, unknown> | undefined;
      if (invitation) this.assertInvitationPending(invitation, now);
    }
    if (!request || request.consumed_at !== null || Number(request.expires_at) <= now) {
      throw new AuthError('AUTH_CALLBACK_INVALID', 'La solicitud de acceso venció o ya fue utilizada.', 400);
    }
    const consumed = this.db.prepare('UPDATE auth_requests SET consumed_at=? WHERE state_hash=? AND consumed_at IS NULL').run(now, stateHash);
    if (Number(consumed.changes) !== 1) throw new AuthError('AUTH_CALLBACK_INVALID', 'La solicitud de acceso ya fue utilizada.', 400);
    if (options.expectedRedirectUri && String(request.redirect_uri) !== options.expectedRedirectUri) {
      throw new AuthError('AUTH_CALLBACK_INVALID', 'La redirección no coincide con la solicitud.', 400);
    }
    let identity: GoogleIdentity;
    try {
      identity = await provider.exchangeCode({
        callbackUrl: url.toString(),
        state,
        expectedNonce: String(request.nonce),
        codeVerifier: String(request.code_verifier),
        redirectUri: String(request.redirect_uri),
      });
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError('AUTH_PROVIDER_UNAVAILABLE', 'No se pudo verificar la cuenta con Google. Inténtalo de nuevo más tarde.', 503);
    }
    if (!identity || !identity.sub || !identity.issuer || (this.issuer && identity.issuer !== this.issuer) || identity.emailVerified !== true) {
      throw new AuthError('AUTH_IDENTITY_INVALID', 'Google no entregó una identidad y correo verificados válidos.', 403);
    }
    if (typeof request.invitation_id === 'string' && request.invitation_id) {
      return this.acceptInvitation(request.invitation_id, identity, this.now(),request.remember===1);
    }
    let user = this.userBySubject(identity.issuer, identity.sub);
    let profile = user ? this.activeProfileFor(user.user_id) : undefined;
    if (!profile) {
      const enrollmentId = typeof request.enrollment_id === 'string' ? request.enrollment_id : null;
      if (!enrollmentId) throw new AuthError('AUTH_NOT_AUTHORIZED', 'La cuenta de Google no está autorizada para acceder a este perfil.', 403);
      if(this.ownerEmail&&this.normalizeRecipient(identity.email)!==this.ownerEmail){
        throw new AuthError('AUTH_NOT_AUTHORIZED','La cuenta de Google no coincide con el propietario configurado.',403);
      }
      const enrollment = this.db.prepare('SELECT expires_at,used_at FROM enrollments WHERE id=?').get(enrollmentId) as { expires_at: number; used_at: number | null } | undefined;
      if (!enrollment || enrollment.used_at !== null || enrollment.expires_at <= now) {
        throw new AuthError('AUTH_NOT_AUTHORIZED', 'El alta privada venció o ya fue utilizada.', 403);
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if(this.mode==='vps'&&this.activeProfiles().some(p=>p.profileId===this.primaryProfileId())){
          throw new AuthError('OWNER_EXISTS','El propietario ya está registrado.',409);
        }
        const used = this.db.prepare('UPDATE enrollments SET used_at=? WHERE id=? AND used_at IS NULL').run(now, enrollmentId);
        if (Number(used.changes) !== 1) throw new AuthError('AUTH_NOT_AUTHORIZED', 'El alta privada ya fue utilizada.', 403);
        if (!user) {
          const userId = randomUUID();
          this.db.prepare('INSERT INTO users(user_id,issuer,sub,email,created_at) VALUES(?,?,?,?,?)').run(userId, identity.issuer, identity.sub, identity.email, now);
          user = { user_id: userId, email: identity.email };
        }
        const primary = this.db.prepare('SELECT profile_id,name FROM profiles ORDER BY rowid LIMIT 1').get() as { profile_id: string; name: string };
        this.db.prepare(`INSERT INTO memberships(profile_id,user_id,role,created_at,revoked_at) VALUES(?,?,'owner',?,NULL)
          ON CONFLICT(profile_id,user_id) DO UPDATE SET revoked_at=NULL`).run(primary.profile_id, user.user_id, now);
        profile = { profile_id: primary.profile_id, name: primary.name };
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
    if (!user || !profile) throw new AuthError('AUTH_NOT_AUTHORIZED', 'La cuenta de Google no está autorizada para acceder a este perfil.', 403);
    return this.createSession(user.user_id, profile.profile_id, profile.name, user.email,request.remember===1);
  }

  validateSession(token: string | undefined): AuthSession | undefined {
    if (!token) return undefined;
    const now = this.now();
    const row = this.db.prepare(`SELECT s.*,u.email,p.name AS profile_name FROM sessions s
      JOIN users u ON u.user_id=s.user_id JOIN profiles p ON p.profile_id=s.profile_id
      JOIN memberships m ON m.user_id=s.user_id AND m.profile_id=s.profile_id AND m.revoked_at IS NULL
      WHERE s.token_hash=? AND s.revoked_at IS NULL`).get(sha256(token)) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const createdAt = Number(row.created_at), lastSeenAt = Number(row.last_seen_at), expiresAt = Number(row.expires_at);
    if (now >= expiresAt || (!row.device_hash && now - lastSeenAt > this.idleMs) || now - createdAt > this.maxAgeMs) return undefined;
    return {
      tokenHash: String(row.token_hash), screenId: String(row.screen_id), userId: String(row.user_id),
      profileId: String(row.profile_id), profileName: String(row.profile_name), email: String(row.email),
      csrf: String(row.csrf_token), createdAt, lastSeenAt, expiresAt,
    };
  }

  verifyCsrf(session: AuthSession, token: string | undefined) {
    return typeof token === 'string' && token.length > 0 && this.safeEqual(token, session.csrf);
  }

  /** Only explicit mutations count as interaction; polling reads never extend the idle timer. */
  touchSession(tokenHash: string, now = this.now()) {
    const session = this.db.prepare('SELECT last_seen_at,expires_at,revoked_at,device_hash FROM sessions WHERE token_hash=?').get(tokenHash) as { last_seen_at: number; expires_at: number; revoked_at: number | null; device_hash:string|null } | undefined;
    if (!session || session.revoked_at !== null || now >= session.expires_at || (!session.device_hash && now - session.last_seen_at > this.idleMs)) return false;
    this.db.prepare('UPDATE sessions SET last_seen_at=? WHERE token_hash=? AND revoked_at IS NULL').run(now, tokenHash);
    return true;
  }

  revokeMembership(userId: string, profileId: string, now = this.now()) {
    this.db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND profile_id=? AND revoked_at IS NULL').run(now,userId,profileId);
    return Number(this.db.prepare('UPDATE memberships SET revoked_at=? WHERE user_id=? AND profile_id=? AND revoked_at IS NULL').run(now, userId, profileId).changes);
  }

  logout(token: string | undefined) {
    if (!token) return 0;
    const now = this.now();
    return Number(this.db.prepare('UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').run(now, sha256(token)).changes);
  }

  logoutAll(userId: string) {
    const now = this.now();
    return Number(this.db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(now, userId).changes);
  }

  cleanup(now = this.now()) {
    this.db.prepare('DELETE FROM auth_requests WHERE expires_at<=? OR consumed_at IS NOT NULL AND consumed_at<=?').run(now, now - 24 * 60 * 60_000);
    this.db.prepare('DELETE FROM sessions WHERE expires_at<=? AND (revoked_at IS NOT NULL OR COALESCE(device_expires_at,0)<=?)').run(now - 24 * 60 * 60_000,now);
    this.db.prepare('DELETE FROM enrollments WHERE expires_at<=? AND used_at IS NOT NULL').run(now - 24 * 60 * 60_000);
  }
}

export const ACCESS_TABLES = ['users','profiles','memberships','sessions','auth_requests','enrollments','invitations','account_claims'] as const;

export interface AccessBackupReport {
  ok:boolean;
  integrity:string;
  users:number;
  profiles:number;
  memberships:number;
  sessions:number;
  activeSessions:number;
  problems:string[];
}

export function verifyAccessBackup(path: string): AccessBackupReport {
  const db = new DatabaseSync(path, { readOnly: true });
  const problems: string[] = [];
  try {
    let integrity = 'unknown';
    try {
      const rows = db.prepare('PRAGMA quick_check').all() as Array<{quick_check?:string}>;
      integrity = rows.map(row => String(row.quick_check ?? 'unknown')).join(', ') || 'unknown';
      if (integrity !== 'ok') problems.push(`quick_check=${integrity}`);
    } catch { problems.push('quick_check unavailable'); }
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>).map(row => row.name));
    for (const table of ACCESS_TABLES) if (!tables.has(table)) problems.push(`missing table ${table}`);
    const count = (table: string) => tables.has(table) ? Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n:number}).n) : 0;
    let activeSessions = 0;
    if (tables.has('sessions')) {
      activeSessions = Number((db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL').get() as {n:number}).n);
      const hashes = db.prepare('SELECT token_hash FROM sessions').all() as Array<{token_hash:string}>;
      if (hashes.some(row => !/^[a-f0-9]{64}$/.test(row.token_hash))) problems.push('invalid session token hash');
    }
    return {
      ok: problems.length === 0, integrity,
      users: count('users'), profiles: count('profiles'), memberships: count('memberships'), sessions: count('sessions'), activeSessions,
      problems,
    };
  } finally { db.close(); }
}

/**
 * A restored access copy is untrusted until every pre-existing session is revoked.
 * Returns counts so the rehearsal can report the revocation without starting services.
 */
export function revokeRestoredAccessSessions(path: string, now = Date.now()): { revoked:number; sessions:number; users:number; profiles:number } {
  const report = verifyAccessBackup(path);
  if (!report.ok) throw new Error(`Copia de acceso inválida: ${report.problems.join(', ')}`);
  const db = new DatabaseSync(path);
  try {
    const revoked = Number(db.prepare('UPDATE sessions SET revoked_at=? WHERE revoked_at IS NULL').run(now).changes);
    db.prepare('DELETE FROM auth_requests').run();
    db.prepare('UPDATE enrollments SET used_at=? WHERE used_at IS NULL').run(now);
    const invitationColumns = db.prepare('PRAGMA table_info(invitations)').all() as Array<{ name: string }>;
    if (invitationColumns.length) db.prepare('UPDATE invitations SET revoked_at=COALESCE(revoked_at,?) WHERE used_at IS NULL').run(now);
    return { revoked, sessions: report.sessions, users: report.users, profiles: report.profiles };
  } finally { db.close(); }
}

export interface AccessRestoreRehearsalReport {
  ok:boolean;
  code:'ok'|'source-missing'|'destination-exists'|'verification-failed'|'copy-failed';
  message:string;
  destination:string;
  access?:AccessBackupReport;
  revoked?:number;
}

/** Offline access-database restore rehearsal: exclusive copy, schema check and session revocation. */
export async function rehearseAccessRestore(options: { source:string; destination:string; now?:number }): Promise<AccessRestoreRehearsalReport> {
  const source = options.source;
  const destination = options.destination;
  if (!source || !destination) return { ok:false, code:'source-missing', message:'Falta la ruta de la copia de acceso o su destino.', destination };
  if (!existsSync(source)) return { ok:false, code:'source-missing', message:'La copia de acceso de origen no existe.', destination };
  if (existsSync(destination)) return { ok:false, code:'destination-exists', message:'El destino del ensayo ya existe; no se sobrescribió.', destination };
  let sourceDb: DatabaseSync;
  try { sourceDb = new DatabaseSync(source, { readOnly: true }); }
  catch { return { ok:false, code:'source-missing', message:'La copia de acceso de origen no se puede abrir.', destination }; }
  try {
    const sourceReport = verifyAccessBackup(source);
    if (!sourceReport.ok) return { ok:false, code:'verification-failed', message:'La copia de acceso de origen no superó la verificación.', destination, access:sourceReport };
    mkdirSync(dirname(destination), { recursive: true });
    try {
      await sqliteBackup(sourceDb, destination);
    } catch (error) {
      const exists = /exist/i.test(error instanceof Error ? error.message : '');
      return { ok:false, code: exists ? 'destination-exists' : 'copy-failed', message: exists ? 'El destino del ensayo ya existe; no se sobrescribió.' : 'No se pudo copiar el acceso al ensayo.', destination };
    }
    const access = verifyAccessBackup(destination);
    if (!access.ok) return { ok:false, code:'verification-failed', message:'La copia de acceso de ensayo no superó la verificación.', destination, access };
    const revocation = revokeRestoredAccessSessions(destination, options.now ?? Date.now());
    return { ok:true, code:'ok', message:'Copia de acceso restaurada, verificada y sesiones revocadas.', destination, access, revoked:revocation.revoked };
  } finally { sourceDb.close(); }
}
