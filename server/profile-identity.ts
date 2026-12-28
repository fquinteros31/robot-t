import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Environment, Bot, Fill, Order } from '../shared/types';
import { PERSONAL_PROFILE_NAME, type ConnectionView, type ProfileView } from '../shared/profiles';
import type { Store } from './store';

/** Version written in settings once the profile/account identity migration is committed. */
export const PROFILE_IDENTITY_SCHEMA_KEY = 'profile_identity_schema_version';
export const CURRENT_PROFILE_IDENTITY_VERSION = 1;
export const ENVIRONMENTS: readonly Environment[] = ['demo', 'testnet', 'real'];

/**
 * Private trading account record. Never return this object directly to clients:
 * ledgerScope is the internal historical attribution key and must stay on the server.
 */
export interface AccountRecord {
  accountId: string;
  profileId: string;
  environment: Environment;
  ledgerScope: string;
  credentialVersion: number;
  verifiedUidCiphertext?: string;
}

export interface ProfileRecord {
  profileId: string;
  name: string;
  createdAt: string;
}

export interface ProfileIdentityMigrationOptions {
  profileName?: string;
  /** Stable profile identifier assigned by the central access registry for a new profile. */
  profileId?: string;
  /** Verified legacy B04 scopes to preserve, keyed by environment. */
  legacyScopes?: Partial<Record<Environment, string>>;
  /** Test-only fault injection executed immediately before writing the version. */
  beforeVersionCommit?: () => void;
}

export interface ProfileIdentityMigrationResult {
  migrated: boolean;
  profile: ProfileView;
  accounts: AccountRecord[];
}

const ACCOUNT_LABELS: Record<Environment, string> = {
  demo: 'Prueba local',
  testnet: 'Binance Testnet',
  real: 'Binance Real',
};

export class ProfileIdentityError extends Error {
  readonly code = 'PROFILE_IDENTITY_UNAVAILABLE';
  constructor(message = 'Cuenta no disponible') {
    super(message);
  }
}

export class CredentialRotationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** Canonical decimal text for Binance's signed 64-bit account UID. */
export function canonicalUid(input: unknown): string {
  if (typeof input === 'number' && !Number.isSafeInteger(input)) throw new Error('UID impreciso');
  if (typeof input !== 'number' && typeof input !== 'bigint' && typeof input !== 'string') throw new Error('UID ausente');
  const uid = String(input);
  if (!/^[1-9][0-9]{0,18}$/.test(uid) || BigInt(uid) > 9223372036854775807n) {
    throw new Error('UID inválido');
  }
  return uid;
}

export type VerifiedIdentity = {
  environment: 'testnet' | 'real';
  uid: string;
};

export function canReplace(previous: VerifiedIdentity | undefined, next: VerifiedIdentity): boolean {
  if (!previous || previous.environment !== next.environment) return false;
  return canonicalUid(previous.uid) === canonicalUid(next.uid);
}

export function maskedAccountLabel(environment: Environment, uid: string): string {
  const canonical = canonicalUid(uid);
  return `${ACCOUNT_LABELS[environment]} · UID ••••${canonical.slice(-4)}`;
}

function identityVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(PROFILE_IDENTITY_SCHEMA_KEY) as { value: string } | undefined;
  if (!row) return 0;
  const value = Number(JSON.parse(String(row.value)));
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

export function profileIdentityVersion(db: DatabaseSync): number {
  return identityVersion(db);
}

/** True once the new account-identity schema is active. Legacy stores keep B04 behavior. */
export function identityActive(db: DatabaseSync): boolean {
  return identityVersion(db) >= CURRENT_PROFILE_IDENTITY_VERSION;
}

export function knownLedgerScope(db: DatabaseSync, scope: string | undefined): scope is string {
  if (!scope) return false;
  return !!db.prepare('SELECT 1 FROM trading_accounts WHERE ledger_scope=?').get(scope);
}

function accountFromRow(row: Record<string, unknown>): AccountRecord {
  const record: AccountRecord = {
    accountId: String(row.account_id),
    profileId: String(row.profile_id),
    environment: String(row.environment) as Environment,
    ledgerScope: String(row.ledger_scope),
    credentialVersion: Number(row.credential_version),
  };
  if (row.verified_uid_ciphertext !== null && row.verified_uid_ciphertext !== undefined) {
    record.verifiedUidCiphertext = String(row.verified_uid_ciphertext);
  }
  return record;
}

function profileFromRow(row: Record<string, unknown>): ProfileRecord {
  return {
    profileId: String(row.profile_id),
    name: String(row.name),
    createdAt: String(row.created_at),
  };
}

function profileRecordsOrEmpty(db: DatabaseSync): ProfileRecord[] {
  try {
    return (db.prepare('SELECT profile_id,name,created_at FROM profiles ORDER BY rowid').all() as Array<Record<string, unknown>>).map(profileFromRow);
  } catch {
    return [];
  }
}

export function profileRecord(db: DatabaseSync, profileId: string): ProfileRecord | undefined {
  const row = db.prepare('SELECT profile_id,name,created_at FROM profiles WHERE profile_id=?').get(profileId) as Record<string, unknown> | undefined;
  return row ? profileFromRow(row) : undefined;
}

export function profileRecords(db: DatabaseSync): ProfileRecord[] {
  return profileRecordsOrEmpty(db);
}

export function personalProfileRecord(db: DatabaseSync): ProfileRecord | undefined {
  const records=profileRecordsOrEmpty(db);
  return records.find(profile => profile.name === PERSONAL_PROFILE_NAME) ?? records[0];
}

export function accountRecord(db: DatabaseSync, accountId: string): AccountRecord | undefined {
  const row = db.prepare('SELECT * FROM trading_accounts WHERE account_id=?').get(accountId) as Record<string, unknown> | undefined;
  return row ? accountFromRow(row) : undefined;
}

export function accountRecords(db: DatabaseSync, profileId?: string): AccountRecord[] {
  const rows = profileId === undefined
    ? db.prepare('SELECT * FROM trading_accounts ORDER BY environment,account_id').all()
    : db.prepare('SELECT * FROM trading_accounts WHERE profile_id=? ORDER BY environment,account_id').all(profileId);
  return (rows as Array<Record<string, unknown>>).map(accountFromRow);
}

export function accountFor(db: DatabaseSync, profileId: string, environment: Environment): AccountRecord | undefined {
  const row = db.prepare('SELECT * FROM trading_accounts WHERE profile_id=? AND environment=?').get(profileId, environment) as Record<string, unknown> | undefined;
  return row ? accountFromRow(row) : undefined;
}

export function accountByScope(db: DatabaseSync, ledgerScope: string): AccountRecord | undefined {
  const row = db.prepare('SELECT * FROM trading_accounts WHERE ledger_scope=?').get(ledgerScope) as Record<string, unknown> | undefined;
  return row ? accountFromRow(row) : undefined;
}

export function personalAccountFor(db: DatabaseSync, environment: Environment): AccountRecord | undefined {
  const profile = personalProfileRecord(db);
  return profile ? accountFor(db, profile.profileId, environment) : undefined;
}

export function requireScope(account: AccountRecord | undefined, ownerProfile: string, environment: Environment): string {
  if (!account?.ledgerScope || account.profileId !== ownerProfile || account.environment !== environment) {
    throw new ProfileIdentityError('Cuenta no disponible');
  }
  return account.ledgerScope;
}

export function profileView(record: ProfileRecord): ProfileView {
  return { profileId: record.profileId, name: record.name, role: 'owner' };
}

export function connectionSelectionVersion(account: AccountRecord): string {
  return createHash('sha256')
    .update(`${account.profileId}:${account.accountId}:${account.credentialVersion}:${account.ledgerScope}:selection`)
    .digest('hex')
    .slice(0, 16);
}

export function connectionView(account: AccountRecord, configured: boolean): ConnectionView {
  return {
    environment: account.environment,
    configured,
    ...(account.verifiedUidCiphertext ? { linked: true } : {}),
    accountLabel: ACCOUNT_LABELS[account.environment],
    selectionVersion: connectionSelectionVersion(account),
  };
}

/** Stable fingerprint of profile/account identity and credential versions for cache keys. */
export function identityCacheStamp(db: DatabaseSync): string {
  const version = identityVersion(db);
  if (version < CURRENT_PROFILE_IDENTITY_VERSION) return '';
  const rows = db.prepare(`SELECT account_id,profile_id,environment,ledger_scope,credential_version
    FROM trading_accounts ORDER BY profile_id,environment,account_id`).all() as Array<Record<string, unknown>>;
  return JSON.stringify([version, rows.map(row => [
    String(row.account_id), String(row.profile_id), String(row.environment),
    String(row.ledger_scope), Number(row.credential_version),
  ])]);
}

function b04Version(store: Store): number {
  return store.get<number>('profile_schema_version') ?? 0;
}

function assertIdentitySchemaWritable(store: Store): void {
  const identity = identityVersion(store.db);
  if (identity > CURRENT_PROFILE_IDENTITY_VERSION) {
    throw new Error(`La base de datos usa una versión de identidad de perfiles más nueva (${identity}) que esta aplicación (${CURRENT_PROFILE_IDENTITY_VERSION}).`);
  }
  const b04 = b04Version(store);
  if (b04 > 1) {
    throw new Error(`La base de datos usa una versión de perfiles B04 más nueva (${b04}) que esta aplicación (1).`);
  }
}

function b04Counts(db: DatabaseSync) {
  const count = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  return {
    bots: count('bots'),
    orders: count('orders_profile'),
    fills: count('fills_profile'),
    reports: count('confirmed_buy_reports_profile'),
    managed: count('manual_pnl_managed_profile'),
  };
}

/**
 * Initializes the single owner profile ("Personal") and one stable account per environment.
 * The migration only runs when explicitly invoked (for now from the test bench). It is
 * transactional and idempotent; the version is written last.
 */
export function migrateProfileIdentity(store: Store, options: ProfileIdentityMigrationOptions = {}): ProfileIdentityMigrationResult {
  assertIdentitySchemaWritable(store);
  const existingVersion = identityVersion(store.db);
  if (existingVersion === CURRENT_PROFILE_IDENTITY_VERSION) {
    const profile = personalProfileRecord(store.db);
    if (!profile) throw new Error('La identidad de perfiles está marcada como migrada pero falta el perfil Personal.');
    return { migrated: false, profile: profileView(profile), accounts: accountRecords(store.db, profile.profileId) };
  }
  if (b04Version(store) !== 1) {
    throw new Error('La migración B04 debe estar aplicada antes de crear las cuentas del perfil.');
  }
  const beforeCounts = b04Counts(store.db);
  return store.transaction(() => {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles(profile_id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trading_accounts(
        account_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        environment TEXT NOT NULL CHECK (environment IN ('demo','testnet','real')),
        ledger_scope TEXT NOT NULL UNIQUE CHECK (length(ledger_scope) > 0),
        verified_uid_ciphertext TEXT,
        credential_version INTEGER NOT NULL DEFAULT 0 CHECK (credential_version >= 0),
        UNIQUE (profile_id, environment)
      );
      CREATE INDEX IF NOT EXISTS trading_accounts_profile ON trading_accounts(profile_id);
    `);
    const profileName = options.profileName ?? PERSONAL_PROFILE_NAME;
    const existingProfiles = profileRecords(store.db);
    let profile = existingProfiles.find(item => item.name === profileName) ?? existingProfiles[0];
    if (!profile) {
      if (options.profileId && existingProfiles.length) throw new Error('El perfil nuevo ya contiene otro perfil distinto.');
      if (options.profileId && profileRecord(store.db, options.profileId)) throw new Error('El identificador de perfil ya existe.');
      profile = { profileId: options.profileId ?? randomUUID(), name: profileName, createdAt: new Date().toISOString() };
      store.db.prepare('INSERT INTO profiles(profile_id,name,created_at) VALUES(?,?,?)').run(profile.profileId, profile.name, profile.createdAt);
    } else if (options.profileId && profile.profileId !== options.profileId) {
      throw new Error('El perfil existente no coincide con el identificador asignado.');
    }
    for (const environment of ENVIRONMENTS) {
      const existing = accountFor(store.db, profile.profileId, environment);
      const requestedScope = options.legacyScopes?.[environment];
      if (existing) {
        if (requestedScope !== undefined && requestedScope !== existing.ledgerScope) {
          throw new Error(`La cuenta ${environment} ya tiene un ámbito vinculado distinto.`);
        }
        continue;
      }
      const ledgerScope = requestedScope ?? (environment === 'demo' ? (existingProfiles.length === 0 ? 'demo' : `demo:${profile.profileId}`) : randomUUID());
      if (!ledgerScope || typeof ledgerScope !== 'string') throw new Error('El ámbito histórico debe ser un texto no vacío.');
      const used = accountByScope(store.db, ledgerScope);
      if (used) throw new Error('El ámbito histórico ya está vinculado a otra cuenta.');
      const account: AccountRecord = {
        accountId: randomUUID(),
        profileId: profile.profileId,
        environment,
        ledgerScope,
        credentialVersion: 0,
      };
      store.db.prepare(`INSERT INTO trading_accounts
        (account_id,profile_id,environment,ledger_scope,verified_uid_ciphertext,credential_version)
        VALUES(?,?,?,?,?,?)`).run(account.accountId, account.profileId, account.environment, account.ledgerScope, null, account.credentialVersion);
    }
    const afterCounts = b04Counts(store.db);
    if (JSON.stringify(beforeCounts) !== JSON.stringify(afterCounts)) {
      throw new Error('La migración de identidad no conservó los recuentos de B04.');
    }
    options.beforeVersionCommit?.();
    store.set(PROFILE_IDENTITY_SCHEMA_KEY, CURRENT_PROFILE_IDENTITY_VERSION);
    return { migrated: true, profile: profileView(profile), accounts: accountRecords(store.db, profile.profileId) };
  });
}

/** Server-internal creation helpers used by later phases and isolated synthetic tests. */
export function createProfileRecord(store: Store, name: string): ProfileView {
  const record: ProfileRecord = { profileId: randomUUID(), name, createdAt: new Date().toISOString() };
  store.transaction(() => {
    store.db.prepare('INSERT INTO profiles(profile_id,name,created_at) VALUES(?,?,?)').run(record.profileId, record.name, record.createdAt);
  });
  return profileView(record);
}

export function createAccountRecord(store: Store, profileId: string, environment: Environment, ledgerScope: string = randomUUID()): AccountRecord {
  if (!profileRecord(store.db, profileId)) throw new Error('Perfil no disponible');
  if (!ledgerScope || typeof ledgerScope !== 'string') throw new Error('El ámbito debe ser un texto no vacío.');
  if (accountByScope(store.db, ledgerScope)) throw new Error('El ámbito ya está vinculado a otra cuenta.');
  const account: AccountRecord = { accountId: randomUUID(), profileId, environment, ledgerScope, credentialVersion: 0 };
  store.transaction(() => {
    store.db.prepare(`INSERT INTO trading_accounts
      (account_id,profile_id,environment,ledger_scope,verified_uid_ciphertext,credential_version)
      VALUES(?,?,?,?,?,?)`).run(account.accountId, account.profileId, account.environment, account.ledgerScope, null, account.credentialVersion);
  });
  return account;
}

export function setCredentialVersion(store: Store, accountId: string, version: number): AccountRecord {
  if (!Number.isInteger(version) || version < 0) throw new Error('Versión de credencial inválida');
  const result = store.db.prepare('UPDATE trading_accounts SET credential_version=? WHERE account_id=?').run(version, accountId);
  if (Number(result.changes) !== 1) throw new Error('Cuenta no disponible');
  return accountRecord(store.db, accountId)!;
}

export function incrementCredentialVersion(store: Store, accountId: string): AccountRecord {
  return store.transaction(() => {
    const account = accountRecord(store.db, accountId);
    if (!account) throw new Error('Cuenta no disponible');
    return setCredentialVersion(store, accountId, account.credentialVersion + 1);
  });
}

export function setVerifiedUidCiphertext(store: Store, accountId: string, ciphertext: string): AccountRecord {
  if (!ciphertext) throw new Error('UID verificado vacío');
  const result = store.db.prepare('UPDATE trading_accounts SET verified_uid_ciphertext=? WHERE account_id=?').run(ciphertext, accountId);
  if (Number(result.changes) !== 1) throw new Error('Cuenta no disponible');
  return accountRecord(store.db, accountId)!;
}

export interface LegacyArchiveCounts {
  bots: number;
  orders: number;
  fills: number;
  buyReports: number;
  managedOrders: number;
  manualFills: number;
  manualSegments: number;
}

/**
 * Explicit, private, read-only view over unattributed B04 legacy rows. It exposes no
 * mutation methods and is never selected by normal profile-scoped queries.
 */
export function legacyArchive(store: Store) {
  const db = store.db;
  const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
  return Object.freeze({
    readOnly: true as const,
    counts(): LegacyArchiveCounts {
      return {
        bots: count("SELECT COUNT(*) AS n FROM bots b WHERE NOT EXISTS (SELECT 1 FROM bot_profiles p WHERE p.bot_id=b.id AND p.profile_id<>'')"),
        orders: count("SELECT COUNT(*) AS n FROM orders_profile WHERE profile_id=''"),
        fills: count("SELECT COUNT(*) AS n FROM fills_profile WHERE profile_id=''"),
        buyReports: count("SELECT COUNT(*) AS n FROM confirmed_buy_reports_profile WHERE profile_id=''"),
        managedOrders: count("SELECT COUNT(*) AS n FROM manual_pnl_managed_profile WHERE scope=''"),
        manualFills: count("SELECT COUNT(*) AS n FROM manual_pnl_fills WHERE scope=''"),
        manualSegments: count("SELECT COUNT(*) AS n FROM manual_pnl_segments WHERE scope=''"),
      };
    },
    bots(): Bot[] {
      return (db.prepare(`SELECT b.data FROM bots b WHERE NOT EXISTS (
        SELECT 1 FROM bot_profiles p WHERE p.bot_id=b.id AND p.profile_id<>''
      ) ORDER BY b.rowid`).all() as Array<{ data: string }>).map(row => JSON.parse(row.data) as Bot);
    },
    orders(environment?: Environment): Order[] {
      const rows = environment === undefined
        ? db.prepare("SELECT data FROM orders_profile WHERE profile_id='' ORDER BY rowid").all()
        : db.prepare("SELECT data FROM orders_profile WHERE profile_id='' AND environment=? ORDER BY rowid").all(environment);
      return (rows as Array<{ data: string }>).map(row => JSON.parse(row.data) as Order);
    },
    fills(environment?: Environment, symbol?: string): Fill[] {
      const conditions = ["profile_id=''"];
      const params: string[] = [];
      if (environment !== undefined) { conditions.push('environment=?'); params.push(environment); }
      if (symbol !== undefined) { conditions.push('symbol=?'); params.push(symbol); }
      const rows = db.prepare(`SELECT data FROM fills_profile WHERE ${conditions.join(' AND ')} ORDER BY rowid`).all(...params);
      return (rows as Array<{ data: string }>).map(row => JSON.parse(row.data) as Fill);
    },
    orderFills(environment: string, symbol: string, orderId: number): Fill[] {
      return (db.prepare(`SELECT data FROM fills_profile
        WHERE profile_id='' AND environment=? AND symbol=? AND json_extract(data,'$.orderId')=? ORDER BY rowid`)
        .all(environment, symbol, orderId) as Array<{ data: string }>).map(row => JSON.parse(row.data) as Fill);
    },
    buyReports(environment?: Environment): Order[] {
      const rows = environment === undefined
        ? db.prepare("SELECT data FROM confirmed_buy_reports_profile WHERE profile_id='' ORDER BY rowid").all()
        : db.prepare("SELECT data FROM confirmed_buy_reports_profile WHERE profile_id='' AND environment=? ORDER BY rowid").all(environment);
      return (rows as Array<{ data: string }>).map(row => JSON.parse(row.data) as Order);
    },
  });
}
