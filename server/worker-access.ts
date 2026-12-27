import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolve, relative, isAbsolute } from 'node:path';
import { z } from 'zod';
import { configSchema } from './rules';
import type { Environment } from '../shared/types';

/** Web and engine processes share only this typed, authenticated boundary. */
export const ENGINE_COMMAND_TTL_MS = 60_000;
export const ENGINE_COMMAND_MAX_BYTES = 512 * 1024;

export const engineScopeSchema = z.object({
  profileId: z.string().min(1).max(128),
  environment: z.enum(['demo', 'testnet', 'real']),
  accountId: z.string().min(1).max(128),
  credentialVersion: z.number().int().nonnegative(),
}).strict();
export type EngineScope = z.infer<typeof engineScopeSchema>;

export const engineActorSchema = z.object({
  userId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).optional(),
}).strict();
export type EngineActor = z.infer<typeof engineActorSchema>;

const statusCommand = z.object({ type: z.literal('engine.status'), scope: engineScopeSchema, actor: engineActorSchema }).strict();
const createEntryCommand = z.object({
  type: z.literal('engine.entry.create'),
  scope: engineScopeSchema,
  actor: engineActorSchema,
  requestId: z.string().uuid(),
  config: configSchema,
  presetId: z.string().uuid().optional(),
}).strict();
const cancelCommand = z.object({
  type: z.literal('engine.cancel'),
  scope: engineScopeSchema,
  actor: engineActorSchema,
  botId: z.string().uuid(),
}).strict();
const reconcileCommand = z.object({
  type: z.literal('engine.reconcile'),
  scope: engineScopeSchema,
  actor: engineActorSchema,
  botId: z.string().uuid().optional(),
}).strict();
const updatePolicyCommand = z.object({
  type: z.literal('engine.policy.update'),
  scope: engineScopeSchema,
  actor: engineActorSchema,
  maxOrderUsdt: z.number().finite().positive(),
  maxExposureUsdt: z.number().finite().positive(),
  confirmedByPasskey: z.literal(true),
}).strict();

export const engineCommandSchema = z.discriminatedUnion('type', [
  statusCommand, createEntryCommand, cancelCommand, reconcileCommand, updatePolicyCommand,
]);
export type EngineCommand = z.infer<typeof engineCommandSchema>;

export type EngineCommandType = EngineCommand['type'];

export interface EngineCommandHandlers {
  status?(command: Extract<EngineCommand, { type: 'engine.status' }>): Promise<unknown> | unknown;
  createEntry?(command: Extract<EngineCommand, { type: 'engine.entry.create' }>): Promise<unknown> | unknown;
  cancelBot?(command: Extract<EngineCommand, { type: 'engine.cancel' }>): Promise<unknown> | unknown;
  reconcile?(command: Extract<EngineCommand, { type: 'engine.reconcile' }>): Promise<unknown> | unknown;
  updatePolicy?(command: Extract<EngineCommand, { type: 'engine.policy.update' }>): Promise<unknown> | unknown;
}

const envelopeSchema = z.object({
  id: z.string().uuid(),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  command: z.unknown(),
}).strict();
const responseSchema = z.object({
  id: z.string().uuid(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  code: z.string().optional(),
  error: z.string().optional(),
}).strict();

export class EngineCommandError extends Error {
  constructor(readonly code: string, message: string, readonly status = 403) {
    super(message);
  }
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

export function signEngineEnvelope(secret: string, envelope: { id: string; issuedAt: number; expiresAt: number; command: unknown }): string {
  if (!secret || secret.length < 16) throw new Error('El secreto del canal del motor es demasiado corto');
  return createHmac('sha256', secret).update(stableJson(envelope)).digest('hex');
}

function verifySignature(secret: string, envelope: { id: string; issuedAt: number; expiresAt: number; command: unknown; signature: string }): boolean {
  const expected = Buffer.from(signEngineEnvelope(secret, { id: envelope.id, issuedAt: envelope.issuedAt, expiresAt: envelope.expiresAt, command: envelope.command }), 'hex');
  let given: Buffer;
  try { given = Buffer.from(envelope.signature, 'hex'); } catch { return false; }
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * Authenticated typed channel client. It can only send allowlisted engine commands;
 * there is deliberately no generic URL/method/file/decrypt operation.
 */
export class PrivateEngineClient {
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly transport: (message: string) => Promise<string>;
  private readonly secret: string;

  constructor(options: { secret: string; transport: (message: string) => Promise<string>; now?: () => number; ttlMs?: number }) {
    if (!options.secret || options.secret.length < 16) throw new Error('El secreto del canal del motor es demasiado corto');
    this.secret = options.secret;
    this.transport = options.transport;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? ENGINE_COMMAND_TTL_MS;
  }

  async send(input: unknown): Promise<unknown> {
    const command = engineCommandSchema.parse(input);
    const now = this.now();
    const unsigned = { id: randomUUID(), issuedAt: now, expiresAt: now + this.ttlMs, command };
    const signature = signEngineEnvelope(this.secret, unsigned);
    const raw = await this.transport(JSON.stringify({ ...unsigned, signature }));
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > ENGINE_COMMAND_MAX_BYTES) {
      throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una respuesta inválida.', 502);
    }
    let parsed: z.infer<typeof responseSchema>;
    try { parsed = responseSchema.parse(JSON.parse(raw)); }
    catch { throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una respuesta inválida.', 502); }
    if (parsed.id !== unsigned.id) throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La respuesta no corresponde a la orden enviada.', 502);
    if (!parsed.ok) throw new EngineCommandError(parsed.code ?? 'ENGINE_COMMAND_FAILED', parsed.error ?? 'El motor rechazó la orden.', 403);
    return parsed.result;
  }
}

/**
 * Private engine-side boundary. It verifies the channel signature, expiry, replay,
 * exact scope/account/credential binding and an explicit authorization hook before
 * running an allowlisted typed command. Unknown properties, methods or URLs never parse.
 */
export class PrivateEngineWorker {
  private readonly secret: string;
  private readonly scope: EngineScope;
  private readonly handlers: EngineCommandHandlers;
  private readonly authorize?: (command: EngineCommand, scope: EngineScope) => boolean | Promise<boolean>;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly seen = new Map<string, number>();

  constructor(options: {
    secret: string;
    scope: EngineScope;
    handlers: EngineCommandHandlers;
    authorize?: (command: EngineCommand, scope: EngineScope) => boolean | Promise<boolean>;
    now?: () => number;
    ttlMs?: number;
  }) {
    if (!options.secret || options.secret.length < 16) throw new Error('El secreto del canal del motor es demasiado corto');
    this.secret = options.secret;
    this.scope = engineScopeSchema.parse(options.scope);
    this.handlers = options.handlers;
    this.authorize = options.authorize;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? ENGINE_COMMAND_TTL_MS;
  }

  private response(id: string, ok: boolean, value: { result?: unknown; code?: string; error?: string }): string {
    return JSON.stringify({ id, ok, ...(value.result !== undefined ? { result: value.result } : {}), ...(value.code ? { code: value.code } : {}), ...(value.error ? { error: value.error } : {}) });
  }

  async handle(raw: unknown): Promise<string> {
    let envelopeId = '00000000-0000-0000-0000-000000000000';
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > ENGINE_COMMAND_MAX_BYTES) {
      return this.response(envelopeId, false, { code: 'INVALID_ENVELOPE', error: 'Sobre de orden inválido o demasiado grande.' });
    }
    let envelope: z.infer<typeof envelopeSchema>;
    try {
      envelope = envelopeSchema.parse(JSON.parse(raw));
      envelopeId = envelope.id;
    } catch {
      return this.response(envelopeId, false, { code: 'INVALID_ENVELOPE', error: 'Sobre de orden inválido.' });
    }
    if (!verifySignature(this.secret, envelope)) {
      return this.response(envelope.id, false, { code: 'UNAUTHENTICATED', error: 'Firma del canal del motor inválida.' });
    }
    const now = this.now();
    if (envelope.expiresAt <= now || envelope.issuedAt > now + 5_000 || envelope.expiresAt - envelope.issuedAt > this.ttlMs + 5_000) {
      return this.response(envelope.id, false, { code: 'COMMAND_EXPIRED', error: 'La orden interna venció o tiene un plazo inválido.' });
    }
    if (this.seen.has(envelope.id)) {
      return this.response(envelope.id, false, { code: 'COMMAND_REPLAYED', error: 'La orden interna ya fue utilizada.' });
    }
    let command: EngineCommand;
    try {
      command = engineCommandSchema.parse(envelope.command);
    } catch {
      return this.response(envelope.id, false, { code: 'INVALID_COMMAND', error: 'Orden interna tipada inválida; se rechazan acciones, métodos, URL y parámetros arbitrarios.' });
    }
    if (command.scope.profileId !== this.scope.profileId || command.scope.environment !== this.scope.environment ||
      command.scope.accountId !== this.scope.accountId || command.scope.credentialVersion !== this.scope.credentialVersion) {
      return this.response(envelope.id, false, { code: 'OUT_OF_SCOPE', error: 'La orden pertenece a otro perfil, entorno, cuenta o versión de credencial.' });
    }
    if (this.authorize) {
      let allowed = false;
      try { allowed = await this.authorize(command, this.scope); } catch { allowed = false; }
      if (allowed !== true) return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'El motor rechazó la autorización para esta orden.' });
    } else if (command.type === 'engine.policy.update') {
      return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'La actualización de límites requiere autorización expresa del motor.' });
    }
    this.seen.set(envelope.id, envelope.expiresAt);
    if (this.seen.size > 500) {
      for (const [id, expiresAt] of this.seen) if (expiresAt <= now || this.seen.size > 500) this.seen.delete(id);
    }
    try {
      let result: unknown;
      switch (command.type) {
        case 'engine.status':
          result = this.handlers.status ? await this.handlers.status(command) : { scope: this.scope, ready: true };
          break;
        case 'engine.entry.create':
          if (!this.handlers.createEntry) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite crear entradas.');
          result = await this.handlers.createEntry(command);
          break;
        case 'engine.cancel':
          if (!this.handlers.cancelBot) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cancelar robots.');
          result = await this.handlers.cancelBot(command);
          break;
        case 'engine.reconcile':
          if (!this.handlers.reconcile) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite conciliar.');
          result = await this.handlers.reconcile(command);
          break;
        case 'engine.policy.update':
          if (!this.handlers.updatePolicy) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cambiar límites.');
          result = await this.handlers.updatePolicy(command);
          break;
      }
      return this.response(envelope.id, true, { result });
    } catch (error) {
      if (error instanceof EngineCommandError) return this.response(envelope.id, false, { code: error.code, error: error.message });
      return this.response(envelope.id, false, { code: 'ENGINE_ERROR', error: error instanceof Error ? error.message : 'Error del motor.' });
    }
  }
}

export class WebAccessDeniedError extends Error {
  readonly code = 'WEB_PROCESS_ACCESS_DENIED';
  constructor(message: string) { super(message); }
}

function inside(candidate: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Capability boundary for the public web role: it may only read its static build,
 * cannot open private data/vault/backup files and cannot request generic decryption.
 */
export class WebProcessBoundary {
  constructor(private readonly options: { dataDirectory: string; staticDirectory?: string }) {}

  assertCanOpen(targetPath: string, mode: 'read' | 'write' = 'read'): void {
    const resolved = resolve(targetPath);
    const dataDirectory = resolve(this.options.dataDirectory);
    const staticDirectory = this.options.staticDirectory ? resolve(this.options.staticDirectory) : undefined;
    const forbiddenName = /(?:^|[\\/])(?:\.env[^\\/]*|master-keys\.json|master\.(?:key|dpapi)|[^\\/]+\.sqlite(?:-wal|-shm)?)$/i.test(resolved);
    const privateArea = inside(resolved, dataDirectory) || /(?:^|[\\/])(?:data|\.logs|backups)(?:[\\/]|$)/i.test(resolved);
    if (forbiddenName || privateArea) {
      throw new WebAccessDeniedError('El proceso web no puede abrir archivos privados de datos, respaldo, sesiones o claves.');
    }
    if (staticDirectory && inside(resolved, staticDirectory) && mode === 'read') return;
    if (mode === 'write' || !staticDirectory) {
      throw new WebAccessDeniedError('El proceso web no tiene permiso para abrir rutas fuera de su compilación estática.');
    }
    throw new WebAccessDeniedError('El proceso web solo puede leer recursos de su compilación estática.');
  }

  requestDecrypt(_ciphertext: string): never {
    throw new WebAccessDeniedError('El proceso web no puede solicitar descifrado genérico; debe usar el canal interno autenticado.');
  }

  invokeEngine(client: PrivateEngineClient, command: unknown): Promise<unknown> {
    return client.send(command);
  }
}

export function isEngineEnvironment(value: unknown): value is Environment {
  return value === 'demo' || value === 'testnet' || value === 'real';
}
