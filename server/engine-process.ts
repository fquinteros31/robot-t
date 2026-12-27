import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { EngineScope } from './worker-access';

export interface PrivateEngineProcessOptions {
  secret: string;
  scope: EngineScope;
  dataDirectory?: string;
  env?: Record<string, string>;
  startupTimeoutMs?: number;
}

/** Parent-side supervisor for the private engine OS process over authenticated IPC. */
export class PrivateEngineProcess {
  private readonly child: ChildProcess;
  private readonly pending = new Map<string, (raw: string) => void>();
  private readonly ready: Promise<void>;
  private readonly stderrChunks: string[] = [];
  private closed = false;

  constructor(options: PrivateEngineProcessOptions) {
    const workerPath = fileURLToPath(new URL('./engine-worker.ts', import.meta.url));
    this.child = fork(workerPath, [], {
      cwd: process.cwd(),
      execArgv: ['--import', 'tsx'],
      env: {
        ...process.env,
        SPOT_ENGINE_CHANNEL_SECRET: options.secret,
        SPOT_ENGINE_SCOPE_JSON: JSON.stringify(options.scope),
        ...(options.dataDirectory ? { SPOT_ENGINE_DATA_DIR: options.dataDirectory } : {}),
        ...(options.env ?? {}),
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', chunk => { if (this.stderrChunks.join('').length < 4000) this.stderrChunks.push(String(chunk)); });
    this.ready = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!this.closed) {
          this.child.kill();
          reject(new Error(`El proceso privado del motor no inició a tiempo. ${this.stderrSummary()}`));
        }
      }, options.startupTimeoutMs ?? 20_000);
      const cleanup = () => clearTimeout(timeout);
      this.child.once('error', error => { cleanup(); reject(error); });
      this.child.once('exit', (code, signal) => {
        cleanup();
        if (!this.closed) reject(new Error(`El proceso privado del motor terminó inesperadamente (${code ?? signal ?? 'sin código'}). ${this.stderrSummary()}`));
      });
      this.child.on('message', message => {
        if (message && typeof message === 'object' && (message as {ready?:unknown}).ready === true) {
          cleanup();
          resolve();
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
        if (waiter) { this.pending.delete(id); waiter(message); }
      });
    });
  }

  private stderrSummary() {
    const text = this.stderrChunks.join('').trim().split(/\r?\n/).slice(-3).join(' | ');
    return text ? `Detalle: ${text}` : '';
  }

  async send(raw: string): Promise<string> {
    await this.ready;
    if (this.closed) throw new Error('El proceso privado del motor está cerrado.');
    let id: string;
    try { id = String((JSON.parse(raw) as {id?:unknown}).id ?? ''); } catch { throw new Error('Mensaje de canal inválido'); }
    if (!id) throw new Error('Mensaje de canal sin identificador');
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('El proceso privado del motor no respondió a tiempo.'));
      }, 30_000);
      this.pending.set(id, response => { clearTimeout(timer); resolve(response); });
      this.child.send(raw, error => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) waiter(JSON.stringify({ id: 'closed', ok: false, code: 'ENGINE_CLOSED', error: 'El motor se está cerrando.' }));
    this.pending.clear();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { this.child.kill(); resolve(); }, 3_000);
      this.child.once('exit', () => { clearTimeout(timer); resolve(); });
      this.child.kill();
    });
  }
}
