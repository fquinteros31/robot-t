import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENGINE_UNAVAILABLE_MESSAGE, EngineCommandError, type EngineScope } from './worker-access';

export interface PrivateEngineProcessOptions {
  secret: string;
  scope: EngineScope;
  dataDirectory?: string;
  /** Dedicated instance-lock database; defaults to <dataDirectory>/engine-instance.sqlite in the worker. */
  instanceLockPath?: string;
  installationId?: string;
  env?: Record<string, string>;
  startupTimeoutMs?: number;
  /** Bounded in-flight calls; excess calls fail immediately instead of queueing unboundedly. */
  maxPendingCalls?: number;
  responseTimeoutMs?: number;
}

/**
 * The engine child never inherits the web process environment wholesale
 * (M46 separation): only platform/runtime basics pass through, then the
 * explicit channel/scope/data/lock variables, then caller-provided extras.
 */
const INHERITED_ENV_KEYS = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'ComSpec',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'LANG', 'LC_ALL',
] as const;

function sanitizedEngineEnv(options: PrivateEngineProcessOptions): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const key of INHERITED_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) inherited[key] = value;
  }
  return {
    ...inherited,
    ...(options.env ?? {}),
    SPOT_ENGINE_CHANNEL_SECRET: options.secret,
    SPOT_ENGINE_SCOPE_JSON: JSON.stringify(options.scope),
    ...(options.dataDirectory ? { SPOT_ENGINE_DATA_DIR: options.dataDirectory } : {}),
    ...(options.instanceLockPath ? { SPOT_ENGINE_INSTANCE_LOCK_PATH: options.instanceLockPath } : {}),
    ...(options.installationId ? { SPOT_ENGINE_INSTALLATION_ID: options.installationId } : {}),
  };
}

export class PrivateEngineProcess {
  private readonly child: ChildProcess;
  private readonly pending = new Map<string, { resolve: (raw: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly ready: Promise<void>;
  private readonly stderrChunks: string[] = [];
  private readonly maxPendingCalls: number;
  private readonly responseTimeoutMs: number;
  private closed = false;

  constructor(options: PrivateEngineProcessOptions) {
    const maxPendingCalls = options.maxPendingCalls ?? 32;
    if (!Number.isInteger(maxPendingCalls) || maxPendingCalls < 1) throw new Error('El límite de llamadas pendientes del motor es inválido');
    this.maxPendingCalls = maxPendingCalls;
    this.responseTimeoutMs = options.responseTimeoutMs ?? 30_000;
    const workerPath = fileURLToPath(new URL('./engine-worker.ts', import.meta.url));
    this.child = fork(workerPath, [], {
      cwd: process.cwd(),
      execArgv: ['--import', 'tsx'],
      env: sanitizedEngineEnv(options),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', chunk => { if (this.stderrChunks.join('').length < 4000) this.stderrChunks.push(String(chunk)); });
    this.ready = new Promise<void>((resolve, reject) => {
      // Settlement is guarded locally: 'disconnect' (registered below via
      // failPending) fires before 'exit' when a child dies, so checking
      // this.closed here would leave ready pending forever.
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      };
      const timeout = setTimeout(() => {
        if (settled) return;
        this.child.kill();
        fail(new Error(`El proceso privado del motor no inició a tiempo. ${this.stderrSummary()}`));
      }, options.startupTimeoutMs ?? 20_000);
      this.child.once('error', fail);
      this.child.once('exit', (code, signal) => {
        fail(new Error(`El proceso privado del motor terminó inesperadamente (${code ?? signal ?? 'sin código'}). ${this.stderrSummary()}`));
      });
      this.child.once('disconnect', () => {
        fail(new Error(`El proceso privado del motor se desconectó antes de iniciar. ${this.stderrSummary()}`));
      });
      this.child.on('message', message => {
        if (message && typeof message === 'object' && (message as {ready?:unknown}).ready === true) {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          return;
        }
        if (typeof message !== 'string') return;
        let id: string | undefined;
        try {
          const parsed = JSON.parse(message) as {id?:unknown};
          if (typeof parsed.id === 'string') id = parsed.id;
        } catch { return; }
        if (!id) return;
        const waiter = this.pending.get(id);
        if (waiter) {
          this.pending.delete(id);
          clearTimeout(waiter.timer);
          waiter.resolve(message);
        }
      });
    });
    // Registered after `ready` so an early exit still rejects startup first.
    // Any later channel loss rejects every pending call; none is left hanging
    // and none resolves with invented data.
    const failPending = () => {
      this.closed = true;
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503));
      }
      this.pending.clear();
    };
    this.child.on('exit', () => failPending());
    this.child.on('error', () => failPending());
    this.child.on('disconnect', () => failPending());
  }

  /**
   * Once closed (including after a crash), the web side never starts another
   * engine on demand (M46 point 4): sends fail as ENGINE_UNAVAILABLE and a
   * new process is only ever started explicitly by the host/supervisor.
   */
  get isClosed(): boolean { return this.closed; }

  private stderrSummary() {
    const text = this.stderrChunks.join('').trim().split(/\r?\n/).slice(-3).join(' | ');
    return text ? `Detalle: ${text}` : '';
  }

  async send(raw: string): Promise<string> {
    await this.ready;
    if (this.closed) throw new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503);
    if (this.pending.size >= this.maxPendingCalls) {
      throw new EngineCommandError('TOO_MANY_PENDING_CALLS', `${ENGINE_UNAVAILABLE_MESSAGE}: límite de llamadas pendientes alcanzado.`, 503);
    }
    let id: string;
    try { id = String((JSON.parse(raw) as {id?:unknown}).id ?? ''); } catch { throw new Error('Mensaje de canal inválido'); }
    if (!id) throw new Error('Mensaje de canal sin identificador');
    if (this.pending.has(id)) throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'Identificador de llamada duplicado en el canal.', 502);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new EngineCommandError('ENGINE_UNAVAILABLE', `${ENGINE_UNAVAILABLE_MESSAGE}: el motor no respondió a tiempo.`, 503));
      }, this.responseTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.send(raw, error => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503));
        }
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503));
    }
    this.pending.clear();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { this.child.kill(); resolve(); }, 3_000);
      this.child.once('exit', () => { clearTimeout(timer); resolve(); });
      this.child.kill();
    });
  }
}
