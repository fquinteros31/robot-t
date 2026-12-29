import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * M46 unique engine ownership. Before any runtime/store/timer starts, the
 * engine process (and the monolith in server/index.ts) must own a singleton
 * row in a dedicated SQLite lock database bound to (installation, operational
 * database, profile, claimed accounts). Ownership is proven by a random
 * credential whose SHA-256 is stored — never by a PID file alone. The holder
 * heartbeats while running; a takeover is only possible after the heartbeat
 * is stale (or the recorded PID is provably dead past a grace), and release
 * requires the credential. A second live holder fails acquisition, so the
 * loser exits before starting timers.
 */
export class EngineInstanceLockError extends Error {
  readonly code = 'ENGINE_INSTANCE_LOCKED';
  constructor(message: string) { super(message); }
}
export class EngineInstanceLockBindingError extends Error {
  readonly code = 'ENGINE_INSTANCE_LOCK_BINDING_MISMATCH';
  constructor() { super('El registro de instancia única pertenece a otra instalación o base operativa.'); }
}
export class EngineInstanceLockLostError extends Error {
  readonly code = 'ENGINE_INSTANCE_LOCK_LOST';
  constructor() { super('Se perdió la propiedad única de la instancia del motor.'); }
}

export function engineInstanceFingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface EngineInstanceLockInput {
  /** Dedicated lock database file (kept next to the operational data). */
  lockPath: string;
  /** Installation identity; only its fingerprint is persisted. */
  installationId: string;
  /** Operational SQLite file this instance will open. Fingerprinted. */
  operationalDatabasePath: string;
  profileId: string;
  /** Verified account ids claimed for this profile (account-registry). */
  accountIds?: readonly string[];
  instanceId?: string;
  now?: () => number;
  heartbeatMs?: number;
  staleAfterMs?: number;
}

export interface EngineInstanceLockState {
  instanceId: string;
  profileId: string;
  pid: number;
  state: 'held' | 'released';
  acquiredAt: string;
  heartbeatAt: string;
}

interface LockRow {
  installation_id: string;
  operational_db: string;
  profile_id: string;
  account_fingerprint: string;
  instance_id: string;
  token_hash: string;
  pid: number;
  state: string;
  acquired_at: number;
  heartbeat_at: number;
  released_at: number | null;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) {
    // EPERM: process exists but is not ours. ESRCH: definitively gone.
    return (error as { code?: unknown }).code === 'EPERM';
  }
}

/** Read-only inspection (rollback tooling): never acquires or mutates ownership. */
export function inspectEngineInstanceLock(lockPath: string): EngineInstanceLockState | undefined {
  const db = new DatabaseSync(resolve(lockPath), { readOnly: true });
  try {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='engine_instance_lock'").get();
    if (!exists) return undefined;
    const row = db.prepare('SELECT instance_id,profile_id,pid,state,acquired_at,heartbeat_at FROM engine_instance_lock WHERE singleton=1')
      .get() as { instance_id: string; profile_id: string; pid: number; state: string; acquired_at: number; heartbeat_at: number } | undefined;
    if (!row) return undefined;
    return {
      instanceId: row.instance_id, profileId: row.profile_id, pid: Number(row.pid),
      state: row.state === 'released' ? 'released' : 'held',
      acquiredAt: new Date(Number(row.acquired_at)).toISOString(),
      heartbeatAt: new Date(Number(row.heartbeat_at)).toISOString(),
    };
  } finally { db.close(); }
}

export class EngineInstanceLock {
  readonly instanceId: string;
  /** Instance that previously held the lock and was displaced after going stale, if any. */
  readonly recoveredFrom?: string;
  private readonly db: DatabaseSync;
  private readonly tokenHash: string;
  private readonly heartbeatMs: number;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private released = false;
  private lost = false;

  private constructor(options: {
    db: DatabaseSync; instanceId: string; tokenHash: string; recoveredFrom?: string;
    heartbeatMs: number; now: () => number;
  }) {
    this.db = options.db;
    this.instanceId = options.instanceId;
    this.tokenHash = options.tokenHash;
    this.recoveredFrom = options.recoveredFrom;
    this.heartbeatMs = options.heartbeatMs;
    this.now = options.now;
  }

  get isReleased(): boolean { return this.released; }
  get isLost(): boolean { return this.lost; }

  assertOwned(): void {
    if (this.lost) throw new EngineInstanceLockLostError();
    if (this.released) throw new EngineInstanceLockLostError();
  }

  heartbeat(): void {
    if (this.released || this.lost) return;
    try {
      const result = this.db.prepare(
        "UPDATE engine_instance_lock SET heartbeat_at=? WHERE singleton=1 AND instance_id=? AND token_hash=? AND state='held'",
      ).run(this.now(), this.instanceId, this.tokenHash);
      if (Number(result.changes) !== 1) {
        this.lost = true;
        this.stopTimer();
      }
    } catch {
      this.lost = true;
      this.stopTimer();
    }
  }

  /** Idempotent: only the credential holder can move the row to released. */
  release(): void {
    if (this.released) return;
    this.stopTimer();
    const result = this.db.prepare(
      "UPDATE engine_instance_lock SET state='released',released_at=? WHERE singleton=1 AND instance_id=? AND token_hash=? AND state='held'",
    ).run(this.now(), this.instanceId, this.tokenHash);
    this.released = true;
    if (Number(result.changes) !== 1) {
      // Already released by us (replay) is fine; somebody else holding means we lost it.
      const row = this.readRow();
      if (row && !(row.instance_id === this.instanceId && row.state === 'released')) this.lost = true;
    }
    this.db.close();
  }

  /**
   * Stops heartbeat and closes the handle WITHOUT releasing: simulates a
   * crashed holder in tests and diagnostics. Production shutdown uses release().
   */
  abandon(): void {
    this.stopTimer();
    try { this.db.close(); } catch { /* already closed */ }
  }

  private stopTimer(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
  }

  private readRow(): LockRow | undefined {
    return this.db.prepare('SELECT * FROM engine_instance_lock WHERE singleton=1').get() as LockRow | undefined;
  }

  private startHeartbeat(): void {
    const timer = setInterval(() => { try { this.heartbeat(); } catch { /* lost flag records it */ } }, this.heartbeatMs);
    timer.unref?.();
    this.timer = timer;
  }

  static acquire(input: EngineInstanceLockInput): EngineInstanceLock {
    const now = input.now ?? Date.now;
    const heartbeatMs = input.heartbeatMs ?? 2_000;
    const staleAfterMs = input.staleAfterMs ?? 15_000;
    if (!Number.isInteger(heartbeatMs) || heartbeatMs < 10) throw new Error('El intervalo de latido de la instancia única es inválido');
    if (!Number.isInteger(staleAfterMs) || staleAfterMs < heartbeatMs) throw new Error('La antigüedad máxima de la instancia única es inválida');
    const lockPath = resolve(input.lockPath);
    mkdirSync(dirname(lockPath), { recursive: true });
    const installationFingerprint = engineInstanceFingerprint(input.installationId);
    const operationalFingerprint = engineInstanceFingerprint(resolve(input.operationalDatabasePath));
    const accountFingerprint = engineInstanceFingerprint(
      `accounts|${[...(input.accountIds ?? [])].sort().join('|')}`,
    );
    const db = new DatabaseSync(lockPath);
    let recoveredFrom: string | undefined;
    try {
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;');
      db.exec(`
        CREATE TABLE IF NOT EXISTS engine_instance_lock(
          singleton INTEGER PRIMARY KEY CHECK(singleton=1),
          installation_id TEXT NOT NULL,
          operational_db TEXT NOT NULL,
          profile_id TEXT NOT NULL,
          account_fingerprint TEXT NOT NULL,
          instance_id TEXT NOT NULL,
          token_hash TEXT NOT NULL,
          pid INTEGER NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('held','released')),
          acquired_at INTEGER NOT NULL,
          heartbeat_at INTEGER NOT NULL,
          released_at INTEGER
        );
      `);
      const instanceId = input.instanceId ?? randomUUID();
      const token = randomBytes(32).toString('hex');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const at = now();
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.prepare('SELECT * FROM engine_instance_lock WHERE singleton=1').get() as LockRow | undefined;
        if (row && (row.installation_id !== installationFingerprint || row.operational_db !== operationalFingerprint ||
          row.profile_id !== input.profileId)) {
          throw new EngineInstanceLockBindingError();
        }
        if (row && row.state === 'held') {
          const heartbeatAge = at - Number(row.heartbeat_at);
          const deadPid = row.instance_id !== instanceId && !pidAlive(Number(row.pid));
          const stale = heartbeatAge > staleAfterMs;
          const deadPastGrace = deadPid && heartbeatAge > Math.max(heartbeatMs * 2, 1_000);
          if (!stale && !deadPastGrace) {
            throw new EngineInstanceLockError(
              `Ya hay una instancia del motor activa para esta instalación y base operativa (instancia ${row.instance_id}, proceso ${row.pid}, desde ${new Date(Number(row.acquired_at)).toISOString()}). La segunda instancia se detiene antes de abrir el runtime.`,
            );
          }
          recoveredFrom = row.instance_id;
        }
        if (row) {
          db.prepare(`UPDATE engine_instance_lock SET account_fingerprint=?,instance_id=?,token_hash=?,pid=?,state='held',
            acquired_at=?,heartbeat_at=?,released_at=NULL WHERE singleton=1`)
            .run(accountFingerprint, instanceId, tokenHash, process.pid, at, at);
        } else {
          db.prepare(`INSERT INTO engine_instance_lock(singleton,installation_id,operational_db,profile_id,account_fingerprint,
            instance_id,token_hash,pid,state,acquired_at,heartbeat_at,released_at) VALUES(1,?,?,?,?,?,?,?,'held',?,?,NULL)`)
            .run(installationFingerprint, operationalFingerprint, input.profileId, accountFingerprint, instanceId, tokenHash, process.pid, at, at);
        }
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* transaction may already be closed */ }
        throw error;
      }
      const lock = new EngineInstanceLock({ db, instanceId, tokenHash, recoveredFrom, heartbeatMs, now });
      lock.startHeartbeat();
      return lock;
    } catch (error) {
      try { db.close(); } catch { /* best effort */ }
      if (error instanceof EngineInstanceLockError || error instanceof EngineInstanceLockBindingError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (/busy|locked/i.test(message)) {
        throw new EngineInstanceLockError('Ya hay una instancia del motor activa para esta instalación y base operativa. La segunda instancia se detiene antes de abrir el runtime.');
      }
      throw error;
    }
  }
}

export function acquireEngineInstanceLock(input: EngineInstanceLockInput): EngineInstanceLock {
  return EngineInstanceLock.acquire(input);
}
