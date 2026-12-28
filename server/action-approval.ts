import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  generateAuthenticationOptions as swaGenerateAuthenticationOptions,
  generateRegistrationOptions as swaGenerateRegistrationOptions,
  verifyAuthenticationResponse as swaVerifyAuthenticationResponse,
  verifyRegistrationResponse as swaVerifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import type { Environment } from '../shared/types';
import type { Store } from './store';

export const APPROVAL_TTL_MS = 2 * 60_000;
const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_PASSKEYS = 10;
const MAX_APPROVAL_ATTEMPTS = 5;

export class ActionApprovalError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

export interface ApprovalContext {
  sessionId: string;
  userId: string;
  profileId: string;
  accountId: string;
  environment: Environment;
  credentialVersion: number;
  origin: string;
  rpID: string;
  userName?: string;
}

export interface PasskeyOwner {
  userId: string;
  profileId: string;
}

export interface VerifiedRegistration {
  verified: boolean;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports?: string[];
  deviceType?: string;
  backedUp?: boolean;
  userVerified?: boolean;
}

export interface VerifiedAuthentication {
  verified: boolean;
  newCounter: number;
  userVerified?: boolean;
}

/** Substitutable WebAuthn boundary. Production uses @simplewebauthn/server. */
export interface WebAuthnAdapter {
  generateRegistrationOptions(input: {
    rpName: string; rpID: string; userName: string; userID: string;
    excludeCredentials: Array<{ id: string; transports?: string[] }>;
  }): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistration(input: {
    response: unknown; expectedChallenge: string; expectedOrigin: string; expectedRPID: string; requireUserVerification: boolean;
  }): Promise<VerifiedRegistration>;
  generateAuthenticationOptions(input: {
    rpID: string; allowCredentials: Array<{ id: string; transports?: string[] }>; timeout: number;
  }): Promise<PublicKeyCredentialRequestOptionsJSON>;
  verifyAuthentication(input: {
    response: unknown; expectedChallenge: string; expectedOrigin: string; expectedRPID: string;
    credential: { id: string; publicKey: string; counter: number; transports?: string[] };
    requireUserVerification: boolean;
  }): Promise<VerifiedAuthentication>;
}

export const simpleWebAuthnAdapter: WebAuthnAdapter = {
  async generateRegistrationOptions(input) {
    return swaGenerateRegistrationOptions({
      rpName: input.rpName,
      rpID: input.rpID,
      userName: input.userName,
      userID: new TextEncoder().encode(input.userID),
      excludeCredentials: input.excludeCredentials,
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
  },
  async verifyRegistration(input) {
    const result = await swaVerifyRegistrationResponse({
      response: input.response as never,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: input.expectedOrigin,
      expectedRPID: input.expectedRPID,
      requireUserVerification: input.requireUserVerification,
    });
    if (!result.verified || !result.registrationInfo) return { verified: false, credentialId: '', publicKey: '', counter: 0 };
    const info = result.registrationInfo;
    return {
      verified: true,
      credentialId: String(info.credential.id),
      publicKey: isoBase64URL.fromBuffer(info.credential.publicKey),
      counter: info.credential.counter,
      transports: info.credential.transports,
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      userVerified: info.userVerified,
    };
  },
  async generateAuthenticationOptions(input) {
    return swaGenerateAuthenticationOptions({
      rpID: input.rpID,
      allowCredentials: input.allowCredentials,
      timeout: input.timeout,
      userVerification: 'required',
    });
  },
  async verifyAuthentication(input) {
    const result = await swaVerifyAuthenticationResponse({
      response: input.response as never,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: input.expectedOrigin,
      expectedRPID: input.expectedRPID,
      credential: {
        id: input.credential.id,
        publicKey: isoBase64URL.toBuffer(input.credential.publicKey),
        counter: input.credential.counter,
        transports: input.credential.transports as never,
      },
      requireUserVerification: input.requireUserVerification,
    });
    return {
      verified: result.verified,
      newCounter: result.authenticationInfo.newCounter,
      userVerified: result.authenticationInfo.userVerified,
    };
  },
};

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`;
}
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export function approvalRequestDigest(value: unknown) { return sha256(stable(value)); }

export interface ActionApprovalOptions {
  store: Store;
  rpName?: string;
  webauthn?: WebAuthnAdapter;
  now?: () => number;
  ttlMs?: number;
}

export interface PreparedActionApproval {
  approvalId: string;
  action: string;
  expiresAt: string;
  summary: Record<string, unknown>;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export interface ActionApprovalReceipt {
  approvalId: string;
  action: string;
  status: 'confirmed';
  confirmedAt: string;
  summary: Record<string, unknown>;
  result?: unknown;
}

interface StoredApproval {
  approval_id: string;
  session_id: string;
  user_id: string;
  profile_id: string;
  account_id: string;
  environment: string;
  credential_version: number;
  action: string;
  digest: string;
  snapshot: string;
  summary: string;
  challenge: string;
  origin: string;
  rp_id: string;
  status: 'pending' | 'confirmed' | 'invalidated' | 'expired';
  attempts: number;
  created_at: number;
  expires_at: number;
  confirmed_at: number | null;
  receipt: string | null;
}

interface StoredPasskey {
  credential_id: string;
  user_id: string;
  profile_id: string;
  label: string;
  public_key: string;
  counter: number;
  transports: string;
  device_type: string;
  backed_up: number;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface PasskeyView {
  id: string;
  label: string;
  createdAt: string;
  deviceType: string;
  backedUp: boolean;
  lastUsedAt?: string;
}

export class ActionApproval {
  private readonly store: Store;
  private readonly db: Store['db'];
  private readonly rpName: string;
  private readonly webauthn: WebAuthnAdapter;
  private readonly now: () => number;
  private readonly ttlMs: number;

  // Grants are per browser session, never shared with another profile or persisted.
  private readonly robotGrants = new Map<string, { binding: string; until: number }>();

  robotUnlockUntil(context: ApprovalContext) {
    const grant = this.robotGrants.get(context.sessionId);
    if (!grant) return;
    if (this.now() >= grant.until || grant.binding !== approvalRequestDigest(context)) {
      this.lockRobots(context.sessionId);
      return;
    }
    return grant.until;
  }

  unlockRobots(context: ApprovalContext) {
    const now = this.now();
    for (const [id, grant] of this.robotGrants) if (grant.until <= now) this.robotGrants.delete(id);
    const until = this.robotUnlockUntil(context) ?? now + 60 * 60_000;
    this.robotGrants.set(context.sessionId, { binding: approvalRequestDigest(context), until });
    return until;
  }

  lockRobots(sessionId?: string) {
    if (sessionId) this.robotGrants.delete(sessionId);
    else this.robotGrants.clear();
  }

  constructor(options: ActionApprovalOptions) {
    this.store = options.store;
    this.db = options.store.db;
    this.rpName = options.rpName ?? 'robot-t';
    this.webauthn = options.webauthn ?? simpleWebAuthnAdapter;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? APPROVAL_TTL_MS;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS passkeys(
        credential_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, profile_id TEXT NOT NULL, label TEXT NOT NULL,
        public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]',
        device_type TEXT NOT NULL DEFAULT 'singleDevice', backed_up INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS passkeys_owner ON passkeys(user_id,profile_id,revoked_at);
      CREATE TABLE IF NOT EXISTS passkey_challenges(
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL, profile_id TEXT NOT NULL,
        challenge TEXT NOT NULL, origin TEXT NOT NULL, rp_id TEXT NOT NULL, created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, consumed_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS action_approvals(
        approval_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL, profile_id TEXT NOT NULL,
        account_id TEXT NOT NULL, environment TEXT NOT NULL, credential_version INTEGER NOT NULL,
        action TEXT NOT NULL, digest TEXT NOT NULL, snapshot TEXT NOT NULL, summary TEXT NOT NULL,
        challenge TEXT NOT NULL, origin TEXT NOT NULL, rp_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','confirmed','invalidated','expired')),
        attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        confirmed_at INTEGER, receipt TEXT
      );
      CREATE INDEX IF NOT EXISTS action_approvals_owner ON action_approvals(user_id,profile_id,status);
      CREATE TABLE IF NOT EXISTS recovery_codes(
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, profile_id TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER
      );
    `);
  }

  private ownerKey(owner: PasskeyOwner) { return [owner.userId, owner.profileId]; }
  private activePasskeys(owner: PasskeyOwner): StoredPasskey[] {
    return this.db.prepare('SELECT * FROM passkeys WHERE user_id=? AND profile_id=? AND revoked_at IS NULL ORDER BY created_at,credential_id')
      .all(...this.ownerKey(owner)) as unknown as StoredPasskey[];
  }
  hasActivePasskeys(owner: PasskeyOwner): boolean {
    return this.activePasskeys(owner).length > 0;
  }
  hasEnrolledPasskeys(owner: PasskeyOwner): boolean {
    return !!this.db.prepare('SELECT 1 AS present FROM passkeys WHERE user_id=? AND profile_id=? LIMIT 1').get(...this.ownerKey(owner));
  }
  passkeyCount(owner: PasskeyOwner): number {
    return this.activePasskeys(owner).length;
  }
  listPasskeys(owner: PasskeyOwner): PasskeyView[] {
    return this.activePasskeys(owner).map(row => ({
      id: row.credential_id, label: row.label, createdAt: new Date(row.created_at).toISOString(),
      deviceType: row.device_type, backedUp: !!row.backed_up,
      ...(row.last_used_at !== null ? { lastUsedAt: new Date(row.last_used_at).toISOString() } : {}),
    }));
  }

  private normalizedCode(code: string) { return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  async beginRegistration(owner: PasskeyOwner & { sessionId: string; origin: string; rpID: string; userName?: string }) {
    const existing = this.activePasskeys(owner);
    if (existing.length >= MAX_PASSKEYS) throw new ActionApprovalError('PASSKEY_LIMIT', `Puedes registrar hasta ${MAX_PASSKEYS} llaves de acceso.`, 409);
    const options = await this.webauthn.generateRegistrationOptions({
      rpName: this.rpName, rpID: owner.rpID,
      userName: owner.userName ?? `${owner.profileId}@${owner.rpID}`,
      userID: owner.userId,
      excludeCredentials: existing.map(row => ({ id: row.credential_id, transports: JSON.parse(row.transports) as string[] })),
    });
    const now = this.now();
    const registrationId = randomUUID();
    this.db.prepare(`INSERT INTO passkey_challenges(id,session_id,user_id,profile_id,challenge,origin,rp_id,created_at,expires_at,consumed_at)
      VALUES(?,?,?,?,?,?,?,?,?,NULL)`).run(registrationId, owner.sessionId, owner.userId, owner.profileId, String(options.challenge), owner.origin, owner.rpID, now, now + PASSKEY_CHALLENGE_TTL_MS);
    return { registrationId, options, expiresAt: new Date(now + PASSKEY_CHALLENGE_TTL_MS).toISOString() };
  }

  async finishRegistration(registrationId: string, response: unknown, owner: PasskeyOwner & { sessionId: string; origin: string; rpID: string }, label?: string): Promise<PasskeyView> {
    const now = this.now();
    const challenge = this.db.prepare('SELECT * FROM passkey_challenges WHERE id=?').get(registrationId) as Record<string, unknown> | undefined;
    if (!challenge || challenge.consumed_at !== null || Number(challenge.expires_at) <= now) {
      throw new ActionApprovalError('PASSKEY_REGISTRATION_EXPIRED', 'La solicitud de registro de la llave venció o ya fue utilizada.', 400);
    }
    if (challenge.user_id !== owner.userId || challenge.profile_id !== owner.profileId || challenge.session_id !== owner.sessionId || challenge.origin !== owner.origin || challenge.rp_id !== owner.rpID) {
      throw new ActionApprovalError('PASSKEY_REGISTRATION_INVALID', 'La llave no corresponde a esta sesión, usuario, perfil u origen.', 403);
    }
    const consumed = this.db.prepare('UPDATE passkey_challenges SET consumed_at=? WHERE id=? AND consumed_at IS NULL').run(now, registrationId);
    if (Number(consumed.changes) !== 1) throw new ActionApprovalError('PASSKEY_REGISTRATION_EXPIRED', 'La solicitud de registro ya fue utilizada.', 400);
    let verified: VerifiedRegistration;
    try {
      verified = await this.webauthn.verifyRegistration({
        response, expectedChallenge: String(challenge.challenge), expectedOrigin: owner.origin, expectedRPID: owner.rpID, requireUserVerification: true,
      });
    } catch {
      throw new ActionApprovalError('PASSKEY_REGISTRATION_FAILED', 'No se pudo verificar la llave de acceso.', 400);
    }
    if (!verified.verified || !verified.userVerified || !verified.credentialId || !verified.publicKey) {
      throw new ActionApprovalError('PASSKEY_REGISTRATION_FAILED', 'La llave de acceso no completó la verificación del usuario.', 400);
    }
    if (this.db.prepare('SELECT 1 AS present FROM passkeys WHERE credential_id=? LIMIT 1').get(verified.credentialId)) {
      throw new ActionApprovalError('PASSKEY_DUPLICATE', 'Esta llave de acceso ya está registrada.', 409);
    }
    const cleanLabel = (label?.trim() || `Llave ${this.passkeyCount(owner) + 1}`).slice(0, 60);
    this.db.prepare(`INSERT INTO passkeys(credential_id,user_id,profile_id,label,public_key,counter,transports,device_type,backed_up,created_at,last_used_at,revoked_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL)`).run(
      verified.credentialId, owner.userId, owner.profileId, cleanLabel, verified.publicKey, verified.counter,
      JSON.stringify(verified.transports ?? []), verified.deviceType ?? 'singleDevice', verified.backedUp ? 1 : 0, now,
    );
    return { id: verified.credentialId, label: cleanLabel, createdAt: new Date(now).toISOString(), deviceType: verified.deviceType ?? 'singleDevice', backedUp: !!verified.backedUp };
  }

  revokePasskey(credentialId: string, owner: PasskeyOwner, options: { recoveryCode?: string } = {}) {
    return this.store.transaction(() => {
      const existing = this.db.prepare('SELECT 1 AS present FROM passkeys WHERE credential_id=? AND user_id=? AND profile_id=? AND revoked_at IS NULL')
        .get(credentialId, owner.userId, owner.profileId);
      if (!existing) throw new ActionApprovalError('PASSKEY_NOT_FOUND', 'La llave de acceso no existe o ya fue retirada.', 404);
      if (options.recoveryCode) this.consumeRecoveryCode(owner, options.recoveryCode);
      const now = this.now();
      const changes = this.db.prepare('UPDATE passkeys SET revoked_at=? WHERE credential_id=? AND user_id=? AND profile_id=? AND revoked_at IS NULL')
        .run(now, credentialId, owner.userId, owner.profileId);
      if (Number(changes.changes) !== 1) throw new ActionApprovalError('PASSKEY_NOT_FOUND', 'La llave de acceso no existe o ya fue retirada.', 404);
      this.db.prepare("UPDATE action_approvals SET status='invalidated' WHERE user_id=? AND profile_id=? AND status='pending'")
        .run(owner.userId, owner.profileId);
      this.lockRobots();
      return { id: credentialId, revokedAt: new Date(now).toISOString(), remaining: this.recoveryCodeCount(owner) };
    });
  }

  generateRecoveryCodes(owner: PasskeyOwner, count = 8) {
    const total = Math.min(10, Math.max(1, Math.trunc(count)));
    const now = this.now();
    const codes: string[] = [];
    this.store.transaction(() => {
      this.db.prepare('UPDATE recovery_codes SET revoked_at=? WHERE user_id=? AND profile_id=? AND used_at IS NULL AND revoked_at IS NULL').run(now, owner.userId, owner.profileId);
      const insert = this.db.prepare('INSERT INTO recovery_codes(id,user_id,profile_id,code_hash,created_at,used_at,revoked_at) VALUES(?,?,?,?,?,NULL,NULL)');
      for (let index = 0; index < total; index++) {
        const raw = randomBytes(8).toString('hex').toUpperCase();
        const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
        codes.push(code);
        insert.run(randomUUID(), owner.userId, owner.profileId, sha256(this.normalizedCode(code)), now);
      }
    });
    return codes;
  }

  recoveryCodeCount(owner: PasskeyOwner): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id=? AND profile_id=? AND used_at IS NULL AND revoked_at IS NULL')
      .get(...this.ownerKey(owner)) as { n: number }).n);
  }

  consumeRecoveryCode(owner: PasskeyOwner, code: string) {
    return this.store.transaction(() => {
      const hash = sha256(this.normalizedCode(code));
      const row = this.db.prepare('SELECT id FROM recovery_codes WHERE user_id=? AND profile_id=? AND code_hash=? AND used_at IS NULL AND revoked_at IS NULL')
        .get(...this.ownerKey(owner), hash) as { id: string } | undefined;
      if (!row) throw new ActionApprovalError('RECOVERY_CODE_INVALID', 'El código de recuperación no es válido o ya fue utilizado.', 400);
      const now = this.now();
      const update = this.db.prepare('UPDATE recovery_codes SET used_at=? WHERE id=? AND used_at IS NULL').run(now, row.id);
      if (Number(update.changes) !== 1) throw new ActionApprovalError('RECOVERY_CODE_INVALID', 'El código de recuperación ya fue utilizado.', 400);
      return { usedAt: new Date(now).toISOString(), remaining: this.recoveryCodeCount(owner) };
    });
  }

  private digestOf(action: string, params: unknown, snapshot: unknown) {
    return sha256(stable([action, params, snapshot]));
  }

  private row(approvalId: string): StoredApproval | undefined {
    return this.db.prepare('SELECT * FROM action_approvals WHERE approval_id=?').get(approvalId) as unknown as StoredApproval | undefined;
  }

  private sameContext(row: StoredApproval, context: ApprovalContext) {
    return row.session_id === context.sessionId && row.user_id === context.userId && row.profile_id === context.profileId &&
      row.account_id === context.accountId && row.environment === context.environment && row.credential_version === context.credentialVersion &&
      row.origin === context.origin && row.rp_id === context.rpID;
  }

  private invalidate(approvalId: string) {
    this.db.prepare("UPDATE action_approvals SET status='invalidated' WHERE approval_id=? AND status='pending'").run(approvalId);
  }

  async prepare(input: {
    context: ApprovalContext;
    action: string;
    params: unknown;
    snapshot?: unknown;
    summary: Record<string, unknown>;
  }): Promise<PreparedActionApproval> {
    const now = this.now();
    this.db.prepare("UPDATE action_approvals SET status='expired' WHERE status='pending' AND expires_at<=?").run(now);
    const owner = { userId: input.context.userId, profileId: input.context.profileId };
    const passkeys = this.activePasskeys(owner);
    if (!passkeys.length) throw new ActionApprovalError('PASSKEY_REQUIRED', 'Abre Configuración → Llaves de acceso y registra tu primera llave antes de continuar.', 409);
    const snapshot = input.snapshot === undefined ? input.params : input.snapshot;
    const options = await this.webauthn.generateAuthenticationOptions({
      rpID: input.context.rpID,
      allowCredentials: passkeys.map(row => ({ id: row.credential_id, transports: JSON.parse(row.transports) as string[] })),
      timeout: this.ttlMs,
    });
    const approvalId = randomUUID();
    const digest = this.digestOf(input.action, input.params, snapshot);
    const summary = JSON.parse(JSON.stringify(input.summary)) as Record<string, unknown>;
    this.db.prepare(`INSERT INTO action_approvals(approval_id,session_id,user_id,profile_id,account_id,environment,credential_version,
      action,digest,snapshot,summary,challenge,origin,rp_id,status,attempts,created_at,expires_at,confirmed_at,receipt)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',0,?,?,NULL,NULL)`).run(
      approvalId, input.context.sessionId, input.context.userId, input.context.profileId, input.context.accountId, input.context.environment,
      input.context.credentialVersion, input.action, digest, JSON.stringify(snapshot), JSON.stringify(summary), String(options.challenge),
      input.context.origin, input.context.rpID, now, now + this.ttlMs,
    );
    return { approvalId, action: input.action, expiresAt: new Date(now + this.ttlMs).toISOString(), summary, options };
  }

  receipt(approvalId: string, context: ApprovalContext) {
    const row = this.row(approvalId);
    if (!row || !this.sameContext(row, context)) return undefined;
    const now = this.now();
    const status = row.status === 'pending' && now >= row.expires_at ? 'expired' : row.status;
    const base = {
      approvalId: row.approval_id, action: row.action, status,
      expiresAt: new Date(row.expires_at).toISOString(), summary: JSON.parse(row.summary) as Record<string, unknown>,
      ...(row.confirmed_at !== null ? { confirmedAt: new Date(row.confirmed_at).toISOString() } : {}),
    };
    if (row.status === 'confirmed' && row.receipt) {
      const receipt = JSON.parse(row.receipt) as ActionApprovalReceipt;
      return { ...base, ...receipt, status: 'confirmed' as const };
    }
    return base;
  }

  cancel(approvalId: string, context: ApprovalContext) {
    const row = this.row(approvalId);
    if (!row || !this.sameContext(row, context)) throw new ActionApprovalError('APPROVAL_NOT_FOUND', 'La confirmación no existe o no corresponde a esta sesión.', 404);
    if (row.status === 'pending') this.invalidate(approvalId);
    return this.receipt(approvalId, context)!;
  }

  async confirm<T = unknown>(
    approvalId: string,
    response: unknown,
    context: ApprovalContext,
    apply: (snapshot: unknown) => T,
    options: { action?: string; params?: unknown; snapshot?: unknown } = {},
  ): Promise<{ receipt: ActionApprovalReceipt; replayed: boolean; result?: T }> {
    const row = this.row(approvalId);
    if (!row || !this.sameContext(row, context)) throw new ActionApprovalError('APPROVAL_NOT_FOUND', 'La confirmación no existe o no corresponde a esta sesión.', 404);
    const now = this.now();
    if (row.status === 'confirmed') {
      if (options.action !== undefined && options.action !== row.action) throw new ActionApprovalError('APPROVAL_INVALID', 'La confirmación pertenece a otra acción.', 409);
      if (options.params !== undefined) {
        const digest = this.digestOf(row.action, options.params, options.snapshot === undefined ? JSON.parse(row.snapshot) : options.snapshot);
        if (digest !== row.digest) throw new ActionApprovalError('APPROVAL_INVALID', 'Los datos de la acción cambiaron y la confirmación ya no es válida.', 409);
      }
      const stored = JSON.parse(row.receipt!) as ActionApprovalReceipt;
      return { receipt: stored, replayed: true, result: stored.result as T };
    }
    if (row.status === 'expired' || now >= row.expires_at) {
      this.db.prepare("UPDATE action_approvals SET status='expired' WHERE approval_id=? AND status='pending'").run(approvalId);
      throw new ActionApprovalError('APPROVAL_EXPIRED', 'La confirmación venció. Vuelve a preparar la acción.', 409);
    }
    if (row.status !== 'pending') throw new ActionApprovalError('APPROVAL_INVALID', 'La confirmación fue invalidada por un cambio.', 409);
    if (options.action !== undefined && options.action !== row.action) { this.invalidate(approvalId); throw new ActionApprovalError('APPROVAL_INVALID', 'La confirmación pertenece a otra acción.', 409); }
    if (options.params !== undefined) {
      const digest = this.digestOf(row.action, options.params, options.snapshot === undefined ? JSON.parse(row.snapshot) : options.snapshot);
      if (digest !== row.digest) { this.invalidate(approvalId); throw new ActionApprovalError('APPROVAL_INVALID', 'Los datos de la acción cambiaron. Prepara una nueva confirmación.', 409); }
    }
    const passkeys = this.activePasskeys({ userId: row.user_id, profileId: row.profile_id });
    const credentialId = response && typeof response === 'object' && 'id' in response ? String((response as { id: unknown }).id) : '';
    const credential = passkeys.find(item => item.credential_id === credentialId);
    if (!credential) { this.invalidate(approvalId); throw new ActionApprovalError('APPROVAL_INVALID', 'La llave de acceso no corresponde a este usuario o perfil.', 403); }
    let verified: VerifiedAuthentication;
    try {
      verified = await this.webauthn.verifyAuthentication({
        response, expectedChallenge: row.challenge, expectedOrigin: row.origin, expectedRPID: row.rp_id,
        credential: { id: credential.credential_id, publicKey: credential.public_key, counter: credential.counter, transports: JSON.parse(credential.transports) as string[] },
        requireUserVerification: true,
      });
    } catch {
      verified = { verified: false, newCounter: credential.counter };
    }
    if (!verified.verified || verified.userVerified !== true) {
      const attempts = row.attempts + 1;
      if (attempts >= MAX_APPROVAL_ATTEMPTS) this.invalidate(approvalId);
      else this.db.prepare('UPDATE action_approvals SET attempts=? WHERE approval_id=? AND status=?').run(attempts, approvalId, 'pending');
      throw new ActionApprovalError('APPROVAL_FAILED', 'No se pudo verificar la llave de acceso con verificación de usuario.', 403);
    }
    const snapshot = JSON.parse(row.snapshot) as unknown;
    const summary = JSON.parse(row.summary) as Record<string, unknown>;
    const result = this.store.transaction(() => {
      const fresh = this.row(approvalId);
      if (!fresh || fresh.status !== 'pending') throw new ActionApprovalError('APPROVAL_INVALID', 'La confirmación ya fue utilizada o invalidada.', 409);
      if (this.now() >= fresh.expires_at) {
        this.db.prepare("UPDATE action_approvals SET status='expired' WHERE approval_id=?").run(approvalId);
        throw new ActionApprovalError('APPROVAL_EXPIRED', 'La confirmación venció. Vuelve a preparar la acción.', 409);
      }
      const currentCredential = this.db.prepare('SELECT * FROM passkeys WHERE credential_id=? AND user_id=? AND profile_id=? AND revoked_at IS NULL')
        .get(credential.credential_id, fresh.user_id, fresh.profile_id) as unknown as StoredPasskey | undefined;
      if (!currentCredential) throw new ActionApprovalError('APPROVAL_INVALID', 'La llave de acceso fue retirada antes de confirmar.', 409);
      if (fresh.digest !== row.digest || !this.sameContext(fresh, context)) throw new ActionApprovalError('APPROVAL_INVALID', 'La confirmación ya no corresponde a la sesión o cuenta actual.', 409);
      const applied = apply(snapshot);
      const confirmedAt = this.now();
      this.db.prepare('UPDATE passkeys SET counter=?,last_used_at=? WHERE credential_id=?').run(Math.max(currentCredential.counter, verified.newCounter), confirmedAt, credential.credential_id);
      const receipt: ActionApprovalReceipt = {
        approvalId, action: fresh.action, status: 'confirmed', confirmedAt: new Date(confirmedAt).toISOString(), summary, result: applied,
      };
      const update = this.db.prepare("UPDATE action_approvals SET status='confirmed',confirmed_at=?,receipt=? WHERE approval_id=? AND status='pending'")
        .run(confirmedAt, JSON.stringify(receipt), approvalId);
      if (Number(update.changes) !== 1) throw new ActionApprovalError('APPROVAL_INVALID', 'La confirmación ya fue utilizada.', 409);
      return applied;
    });
    const stored = JSON.parse(this.row(approvalId)!.receipt!) as ActionApprovalReceipt;
    return { receipt: stored, replayed: false, result };
  }
}
