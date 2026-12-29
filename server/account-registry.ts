import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Central claim registry for verified Binance accounts. Only an irreversible
 * fingerprint is persisted: raw UIDs never leave the profile that verified them.
 */
export class AccountClaimError extends Error {
  readonly code = 'ACCOUNT_IN_USE';
  readonly status = 409;
  constructor() {
    super('Esta cuenta de Binance ya est\u00e1 asignada a otro perfil.');
  }
}

export interface AccountClaimInput {
  environment: 'testnet' | 'real';
  uid: string;
  profileId: string;
  accountId: string;
}

export interface AccountClaimResult {
  created: boolean;
}

export interface AccountClaimGuard {
  claim(input: AccountClaimInput): AccountClaimResult;
  release?(input: { environment: 'testnet' | 'real'; uid: string; profileId: string; accountId: string }): void;
  available?(input: AccountClaimInput): boolean;
  accountIdsForProfile?(profileId: string): string[];
}

export function accountFingerprint(environment: string, uid: string): string {
  if (environment !== 'testnet' && environment !== 'real') throw new Error('Entorno de cuenta inv\u00e1lido');
  if (typeof uid !== 'string' || !/^[1-9][0-9]{0,18}$/.test(uid)) throw new Error('UID de cuenta inv\u00e1lido requerido');
  return createHash('sha256').update(`robot-t|account-claim|${environment}|${uid}`).digest('hex');
}

export class ProfileAccountRegistry implements AccountClaimGuard {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS account_claims(
        environment TEXT NOT NULL CHECK(environment IN ('testnet','real')),
        fingerprint TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY(environment,fingerprint)
      );
      CREATE INDEX IF NOT EXISTS account_claims_profile ON account_claims(profile_id,account_id);
    `);
  }

  private owner(environment: string, fingerprint: string) {
    return this.db.prepare('SELECT profile_id,account_id FROM account_claims WHERE environment=? AND fingerprint=?')
      .get(environment, fingerprint) as { profile_id: string; account_id: string } | undefined;
  }

  available(input: AccountClaimInput): boolean {
    const row = this.owner(input.environment, accountFingerprint(input.environment, input.uid));
    return !row || (row.profile_id === input.profileId && row.account_id === input.accountId);
  }

  claim(input: AccountClaimInput): AccountClaimResult {
    if (!input.profileId || !input.accountId) throw new Error('Perfil o cuenta no disponibles');
    const fingerprint = accountFingerprint(input.environment, input.uid);
    const existing = this.owner(input.environment, fingerprint);
    if (existing) {
      if (existing.profile_id === input.profileId && existing.account_id === input.accountId) return { created: false };
      throw new AccountClaimError();
    }
    try {
      this.db.prepare('INSERT INTO account_claims(environment,fingerprint,profile_id,account_id,claimed_at) VALUES(?,?,?,?,?)')
        .run(input.environment, fingerprint, input.profileId, input.accountId, this.now());
      return { created: true };
    } catch (error) {
      const raced = this.owner(input.environment, fingerprint);
      if (raced && raced.profile_id === input.profileId && raced.account_id === input.accountId) return { created: false };
      if (raced) throw new AccountClaimError();
      throw error;
    }
  }

  release(input: { environment: 'testnet' | 'real'; uid: string; profileId: string; accountId: string }): void {
    const fingerprint = accountFingerprint(input.environment, input.uid);
    this.db.prepare('DELETE FROM account_claims WHERE environment=? AND fingerprint=? AND profile_id=? AND account_id=?')
      .run(input.environment, fingerprint, input.profileId, input.accountId);
  }

  /** Claimed account ids for a profile; used to bind the M46 instance lock to the verified accounts. */
  accountIdsForProfile(profileId: string): string[] {
    return (this.db.prepare('SELECT DISTINCT account_id FROM account_claims WHERE profile_id=? ORDER BY account_id')
      .all(profileId) as Array<{ account_id: string }>).map(row => row.account_id);
  }

  /** Public/internal view without fingerprints, raw UIDs or ledger scopes. */
  claims(profileId: string): Array<{ environment: 'testnet' | 'real'; accountId: string; claimedAt: string }> {
    return (this.db.prepare(`SELECT environment,account_id,claimed_at FROM account_claims WHERE profile_id=? ORDER BY environment,account_id`)
      .all(profileId) as Array<{ environment: 'testnet' | 'real'; account_id: string; claimed_at: number }>)
      .map(row => ({ environment: row.environment, accountId: row.account_id, claimedAt: new Date(row.claimed_at).toISOString() }));
  }
}
