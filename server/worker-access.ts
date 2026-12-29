import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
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

/**
 * M45 read contract: a read only runs for a *verified* actor (the web session
 * was authenticated before the signed envelope was built) and a purpose bound
 * to its command type. The account/credential version in `scope` is rechecked
 * against the scope the engine process resolved server-side at startup.
 */
export const verifiedEngineActorSchema = z.object({
  userId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).optional(),
  verified: z.literal(true),
}).strict();
export type VerifiedEngineActor = z.infer<typeof verifiedEngineActorSchema>;

const demoScopeSchema = z.object({
  profileId: z.string().min(1).max(128),
  environment: z.literal('demo'),
  accountId: z.string().min(1).max(128),
  credentialVersion: z.number().int().nonnegative(),
}).strict();

export const ENGINE_READ_PURPOSE = {
  positions: 'engine-read-positions-demo',
  dashboard: 'engine-read-dashboard',
  queue: 'engine-read-queue',
  configuration: 'engine-read-configuration',
} as const;
export type EngineReadPurpose = typeof ENGINE_READ_PURPOSE[keyof typeof ENGINE_READ_PURPOSE];

export const ENGINE_READ_MAX_PAGE = 100;
const readPageFields = {
  limit: z.number().int().min(1).max(ENGINE_READ_MAX_PAGE).optional(),
  cursor: z.uuid().optional(),
  correlationId: z.uuid(),
};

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
// M45 typed reads. No SQL, file paths, URLs/network parameters, free-form
// account selectors or generic secret requests exist in these shapes: the
// account and credential version come from the server-resolved scope and the
// engine rechecks them against its own startup scope.
const readPositionsCommand = z.object({
  type: z.literal('engine.read.positions'),
  scope: demoScopeSchema,
  actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.positions),
  ...readPageFields,
}).strict();
const readDashboardCommand = z.object({
  type: z.literal('engine.read.dashboard'),
  scope: engineScopeSchema,
  actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.dashboard),
  correlationId: z.uuid(),
}).strict();
const readQueueCommand = z.object({
  type: z.literal('engine.read.queue'),
  scope: engineScopeSchema,
  actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.queue),
  ...readPageFields,
}).strict();
const readConfigurationCommand = z.object({
  type: z.literal('engine.read.configuration'),
  scope: engineScopeSchema,
  actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.configuration),
  ...readPageFields,
}).strict();

/**
 * M46 mutating commands. Every one carries a persisted intention id
 * (`operationId`), an expected version/state where the target has one, a
 * verified actor and a purpose bound to its type. There is deliberately no
 * `confirmedBy*` boolean: the engine re-verifies authorization over the exact
 * command content (server/engine-commands.ts), and replays resolve through
 * the operation journal by id instead of repeating the effect.
 */
export const ENGINE_COMMAND_PURPOSE = {
  entryPause: 'engine-entry-pause',
  entryState: 'engine-entry-state',
  operationQuery: 'engine-operation-query',
  activationEnqueue: 'engine-activation-enqueue',
  activationCancel: 'engine-activation-cancel',
  activationCloseMissing: 'engine-activation-close-missing',
  afterSaleArm: 'engine-after-sale-arm',
  afterSaleCancel: 'engine-after-sale-cancel',
  protectionPause: 'engine-protection-pause',
  botReprotect: 'engine-bot-reprotect',
  entryResume: 'engine-entry-resume',
  protectionCreate: 'engine-protection-create',
  protectionResume: 'engine-protection-resume',
  presetWrite: 'engine-preset-write',
  credentialsRotate: 'credentials-rotate',
} as const;
export type EngineCommandPurpose = typeof ENGINE_COMMAND_PURPOSE[keyof typeof ENGINE_COMMAND_PURPOSE];

const entryPauseCommand = z.object({
  type: z.literal('engine.entry.pause'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.entryPause),
  operationId: z.uuid(), expectedVersion: z.number().int().nonnegative(),
  reason: z.string().max(300).optional(),
}).strict();
const entryStateCommand = z.object({
  type: z.literal('engine.entry.state'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.entryState),
  operationId: z.uuid().optional(),
}).strict();
const operationQueryCommand = z.object({
  type: z.literal('engine.operation.query'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.operationQuery),
  operationId: z.uuid(),
}).strict();
const activationEnqueueCommand = z.object({
  type: z.literal('engine.activation.enqueue'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.activationEnqueue),
  operationId: z.uuid(),
  presetIds: z.array(z.uuid()).min(1).max(50),
  expectedRevisions: z.record(z.uuid(), z.number().int().nonnegative()),
  startDeadlineAt: z.iso.datetime({ offset: true }).optional(),
  approvalId: z.uuid().optional(),
}).strict();
const activationCancelCommand = z.object({
  type: z.literal('engine.activation.cancel'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.activationCancel),
  operationId: z.uuid(), activationId: z.uuid(),
  expectedStatus: z.literal('queued'),
}).strict();
const activationCloseMissingCommand = z.object({
  type: z.literal('engine.activation.close-missing'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.activationCloseMissing),
  operationId: z.uuid(),
}).strict();
const afterSaleArmCommand = z.object({
  type: z.literal('engine.after-sale.arm'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.afterSaleArm),
  operationId: z.uuid(), presetId: z.uuid(), positionId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
}).strict();
const afterSaleCancelCommand = z.object({
  type: z.literal('engine.after-sale.cancel'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.afterSaleCancel),
  operationId: z.uuid(), presetId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
}).strict();
const protectionPauseCommand = z.object({
  type: z.literal('engine.protection.pause'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.protectionPause),
  operationId: z.uuid(), botId: z.uuid(),
}).strict();
const botReprotectCommand = z.object({
  type: z.literal('engine.bot.reprotect'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.botReprotect),
  operationId: z.uuid(), botId: z.uuid(),
  approvalId: z.uuid().optional(),
}).strict();
// M46 follow-up families. Same journal contract as the first families:
// operationId + expected version + verified actor + bound purpose. The
// credentials command never persists its secrets (see engine-commands.ts):
// the journal stores only a key fingerprint and a secret digest.
const entryResumeCommand = z.object({
  type: z.literal('engine.entry.resume'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.entryResume),
  operationId: z.uuid(), expectedVersion: z.number().int().nonnegative(),
  approvalId: z.uuid().optional(),
}).strict();
const manualStopFields = {
  existingExitId: z.number().int().positive().optional(),
  initialStop: z.string().regex(/^\d+(?:\.\d+)?$/).max(30).optional(),
  initialStopPercent: z.number().gt(-100).max(10000).optional(),
  acceptExistingQuantity: z.boolean().optional(),
  replaceExistingExit: z.boolean().optional(),
};
const protectionCreateCommand = z.object({
  type: z.literal('engine.protection.create'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.protectionCreate),
  operationId: z.uuid(),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}USDT$/),
  buyOrderId: z.number().int().positive(),
  profileId: z.uuid(),
  repeatPresetId: z.uuid().optional(),
  expectedRepeatRevision: z.number().int().nonnegative().optional(),
  approvalId: z.uuid().optional(),
  ...manualStopFields,
}).strict();
const protectionResumeCommand = z.object({
  type: z.literal('engine.protection.resume'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.protectionResume),
  operationId: z.uuid(), botId: z.uuid(),
  profileId: z.uuid().optional(),
  approvalId: z.uuid().optional(),
  ...manualStopFields,
}).strict();
const presetWriteCommand = z.object({
  type: z.literal('engine.preset.write'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.presetWrite),
  operationId: z.uuid(), presetId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
  config: configSchema,
  sortOrder: z.number().int().optional(),
  loopEnabled: z.boolean().optional(),
  approvalId: z.uuid().optional(),
}).strict();
const credentialsRotateCommand = z.object({
  type: z.literal('credentials.rotate'), scope: engineScopeSchema, actor: verifiedEngineActorSchema,
  purpose: z.literal(ENGINE_COMMAND_PURPOSE.credentialsRotate),
  operationId: z.uuid(), expectedVersion: z.number().int().nonnegative(),
  approvalId: z.uuid(),
  apiKey: z.string().min(16).max(256).regex(/^[A-Za-z0-9]+$/),
  apiSecret: z.string().min(16).max(256),
}).strict();

export const engineCommandSchema = z.discriminatedUnion('type', [
  statusCommand, createEntryCommand, cancelCommand, reconcileCommand, updatePolicyCommand,
  readPositionsCommand, readDashboardCommand, readQueueCommand, readConfigurationCommand,
  entryPauseCommand, entryStateCommand, operationQueryCommand,
  activationEnqueueCommand, activationCancelCommand, activationCloseMissingCommand,
  afterSaleArmCommand, afterSaleCancelCommand, protectionPauseCommand, botReprotectCommand,
  entryResumeCommand, protectionCreateCommand, protectionResumeCommand, presetWriteCommand, credentialsRotateCommand,
]);
export type EngineCommand = z.infer<typeof engineCommandSchema>;

export type EngineCommandType = EngineCommand['type'];

export type EngineReadCommand = Extract<EngineCommand, { type: `engine.read.${string}` }>;

/** M46 mutating/state commands (verified actor + bound purpose, like the reads). */
export type EngineMutatingCommand = Extract<EngineCommand, {
  type: 'engine.entry.pause' | 'engine.entry.state' | 'engine.operation.query' |
    'engine.activation.enqueue' | 'engine.activation.cancel' | 'engine.activation.close-missing' |
    'engine.after-sale.arm' | 'engine.after-sale.cancel' | 'engine.protection.pause' | 'engine.bot.reprotect' |
    'engine.entry.resume' | 'engine.protection.create' | 'engine.protection.resume' | 'engine.preset.write' | 'credentials.rotate';
}>;

export const ENGINE_COMMAND_PURPOSE_BY_TYPE = {
  'engine.entry.pause': ENGINE_COMMAND_PURPOSE.entryPause,
  'engine.entry.state': ENGINE_COMMAND_PURPOSE.entryState,
  'engine.operation.query': ENGINE_COMMAND_PURPOSE.operationQuery,
  'engine.activation.enqueue': ENGINE_COMMAND_PURPOSE.activationEnqueue,
  'engine.activation.cancel': ENGINE_COMMAND_PURPOSE.activationCancel,
  'engine.activation.close-missing': ENGINE_COMMAND_PURPOSE.activationCloseMissing,
  'engine.after-sale.arm': ENGINE_COMMAND_PURPOSE.afterSaleArm,
  'engine.after-sale.cancel': ENGINE_COMMAND_PURPOSE.afterSaleCancel,
  'engine.protection.pause': ENGINE_COMMAND_PURPOSE.protectionPause,
  'engine.bot.reprotect': ENGINE_COMMAND_PURPOSE.botReprotect,
  'engine.entry.resume': ENGINE_COMMAND_PURPOSE.entryResume,
  'engine.protection.create': ENGINE_COMMAND_PURPOSE.protectionCreate,
  'engine.protection.resume': ENGINE_COMMAND_PURPOSE.protectionResume,
  'engine.preset.write': ENGINE_COMMAND_PURPOSE.presetWrite,
  'credentials.rotate': ENGINE_COMMAND_PURPOSE.credentialsRotate,
} as const satisfies Record<EngineMutatingCommand['type'], EngineCommandPurpose>;

/** SHA-256 over the canonical JSON of an exact command payload. */
export function engineContentDigest(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

/** Purpose bound to each read type; the worker enforces it independently of the schema. */
export const ENGINE_READ_PURPOSE_BY_TYPE = {
  'engine.read.positions': ENGINE_READ_PURPOSE.positions,
  'engine.read.dashboard': ENGINE_READ_PURPOSE.dashboard,
  'engine.read.queue': ENGINE_READ_PURPOSE.queue,
  'engine.read.configuration': ENGINE_READ_PURPOSE.configuration,
} as const satisfies Record<EngineReadCommand['type'], EngineReadPurpose>;

const numericText = z.string().regex(/^-?\d+(\.\d+)?$/, 'numeric text expected').max(64);
const readMetaSchema = {
  correlationId: z.uuid(),
  scope: engineScopeSchema,
  actorUserId: z.string().min(1).max(128),
  generatedAt: z.iso.datetime({ offset: true }),
};

const demoReadMetaSchema = {
  ...readMetaSchema,
  scope: demoScopeSchema,
};

export const enginePositionViewSchema = z.looseObject({
  id: z.uuid(),
  presetId: z.uuid().optional(),
  environment: z.literal('demo'),
  config: z.looseObject({ symbol: z.string().regex(/^[A-Z0-9]{2,20}USDT$/) }),
  status: z.string().min(1).max(64),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  tradingDisabled: z.boolean().optional(),
  manualPosition: z.boolean().optional(),
  manualSaleWatch: z.boolean().optional(),
  buyCost: numericText.optional(),
  sellableQty: numericText.optional(),
  averageBuyPrice: numericText.optional(),
  price: numericText.optional(),
  priceUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  error: z.string().max(500).optional(),
});
export type EnginePositionView = z.infer<typeof enginePositionViewSchema>;

export const enginePositionsReadSchema = z.object({
  ...demoReadMetaSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.positions),
  positions: z.array(enginePositionViewSchema).max(ENGINE_READ_MAX_PAGE),
  nextCursor: z.uuid().nullable(),
  total: z.number().int().nonnegative(),
}).strict();
export type EnginePositionsRead = z.infer<typeof enginePositionsReadSchema>;

export const engineDashboardReadSchema = z.object({
  ...readMetaSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.dashboard),
  environment: z.enum(['demo', 'testnet', 'real']),
  connected: z.boolean(),
  stream: z.string().max(64),
  error: z.string().max(500).optional(),
  balanceError: z.string().max(500).optional(),
  balanceUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  balancePending: z.boolean().optional(),
  usdtTotal: numericText.optional(),
  usdtLocked: numericText.optional(),
  reserved: numericText,
  invested: numericText,
  available: numericText.optional(),
  openPnl: numericText,
  openPnlPercent: numericText,
  openPositionsCount: z.number().int().nonnegative().optional(),
  openPositionsUnpriced: z.number().int().nonnegative().optional(),
  openPositionsStale: z.number().int().nonnegative().optional(),
  utilization: z.number().finite().min(0).max(100),
  botsRevision: z.string().min(1).max(64),
}).strict();
export type EngineDashboardRead = z.infer<typeof engineDashboardReadSchema>;

export const engineQueueJobSchema = z.object({
  id: z.uuid(),
  presetId: z.uuid(),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}USDT$/),
  environment: z.enum(['demo', 'testnet', 'real']),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'expired']),
  createdAt: z.iso.datetime({ offset: true }),
  retryAt: z.iso.datetime({ offset: true }).optional(),
  retryCount: z.number().int().nonnegative().optional(),
  startDeadlineAt: z.iso.datetime({ offset: true }).optional(),
  finishedAt: z.iso.datetime({ offset: true }).optional(),
  error: z.string().max(500).optional(),
}).strict();
export type EngineQueueJobView = z.infer<typeof engineQueueJobSchema>;

export const engineQueueReadSchema = z.object({
  ...readMetaSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.queue),
  jobs: z.array(engineQueueJobSchema).max(ENGINE_READ_MAX_PAGE),
  nextCursor: z.uuid().nullable(),
  total: z.number().int().nonnegative(),
}).strict();
export type EngineQueueRead = z.infer<typeof engineQueueReadSchema>;

export const engineConfigurationPresetSchema = z.looseObject({
  id: z.uuid(),
  environment: z.enum(['demo', 'testnet', 'real']),
  revision: z.number().int().nonnegative().optional(),
  sortOrder: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  loopEnabled: z.boolean().optional(),
  waitingForSale: z.boolean(),
  config: configSchema,
});
export type EngineConfigurationPresetView = z.infer<typeof engineConfigurationPresetSchema>;

export const engineConfigurationReadSchema = z.object({
  ...readMetaSchema,
  purpose: z.literal(ENGINE_READ_PURPOSE.configuration),
  settings: z.object({
    environment: z.enum(['demo', 'testnet', 'real']),
    configured: z.boolean(),
    availableModes: z.object({ demo: z.boolean(), testnet: z.boolean(), real: z.boolean() }).strict(),
    profiles: z.array(z.object({
      environment: z.enum(['testnet', 'real']),
      configured: z.boolean(),
      activeBots: z.boolean(),
    }).strict()).max(2),
  }).strict(),
  presets: z.array(engineConfigurationPresetSchema).max(ENGINE_READ_MAX_PAGE),
  nextCursor: z.uuid().nullable(),
  total: z.number().int().nonnegative(),
}).strict();
export type EngineConfigurationRead = z.infer<typeof engineConfigurationReadSchema>;

export const ENGINE_READ_RESPONSE_SCHEMAS = {
  'engine.read.positions': enginePositionsReadSchema,
  'engine.read.dashboard': engineDashboardReadSchema,
  'engine.read.queue': engineQueueReadSchema,
  'engine.read.configuration': engineConfigurationReadSchema,
} as const;

export interface EngineCommandHandlers {
  status?(command: Extract<EngineCommand, { type: 'engine.status' }>): Promise<unknown> | unknown;
  createEntry?(command: Extract<EngineCommand, { type: 'engine.entry.create' }>): Promise<unknown> | unknown;
  cancelBot?(command: Extract<EngineCommand, { type: 'engine.cancel' }>): Promise<unknown> | unknown;
  reconcile?(command: Extract<EngineCommand, { type: 'engine.reconcile' }>): Promise<unknown> | unknown;
  updatePolicy?(command: Extract<EngineCommand, { type: 'engine.policy.update' }>): Promise<unknown> | unknown;
  readPositions?(command: Extract<EngineCommand, { type: 'engine.read.positions' }>): Promise<unknown> | unknown;
  readDashboard?(command: Extract<EngineCommand, { type: 'engine.read.dashboard' }>): Promise<unknown> | unknown;
  readQueue?(command: Extract<EngineCommand, { type: 'engine.read.queue' }>): Promise<unknown> | unknown;
  readConfiguration?(command: Extract<EngineCommand, { type: 'engine.read.configuration' }>): Promise<unknown> | unknown;
  pauseEntries?(command: Extract<EngineCommand, { type: 'engine.entry.pause' }>): Promise<unknown> | unknown;
  entryState?(command: Extract<EngineCommand, { type: 'engine.entry.state' }>): Promise<unknown> | unknown;
  operationQuery?(command: Extract<EngineCommand, { type: 'engine.operation.query' }>): Promise<unknown> | unknown;
  activationEnqueue?(command: Extract<EngineCommand, { type: 'engine.activation.enqueue' }>): Promise<unknown> | unknown;
  activationCancel?(command: Extract<EngineCommand, { type: 'engine.activation.cancel' }>): Promise<unknown> | unknown;
  activationCloseMissing?(command: Extract<EngineCommand, { type: 'engine.activation.close-missing' }>): Promise<unknown> | unknown;
  afterSaleArm?(command: Extract<EngineCommand, { type: 'engine.after-sale.arm' }>): Promise<unknown> | unknown;
  afterSaleCancel?(command: Extract<EngineCommand, { type: 'engine.after-sale.cancel' }>): Promise<unknown> | unknown;
  protectionPause?(command: Extract<EngineCommand, { type: 'engine.protection.pause' }>): Promise<unknown> | unknown;
  botReprotect?(command: Extract<EngineCommand, { type: 'engine.bot.reprotect' }>): Promise<unknown> | unknown;
  resumeEntries?(command: Extract<EngineCommand, { type: 'engine.entry.resume' }>): Promise<unknown> | unknown;
  protectionCreate?(command: Extract<EngineCommand, { type: 'engine.protection.create' }>): Promise<unknown> | unknown;
  protectionResume?(command: Extract<EngineCommand, { type: 'engine.protection.resume' }>): Promise<unknown> | unknown;
  presetWrite?(command: Extract<EngineCommand, { type: 'engine.preset.write' }>): Promise<unknown> | unknown;
  credentialsRotate?(command: Extract<EngineCommand, { type: 'credentials.rotate' }>): Promise<unknown> | unknown;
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
export const ENGINE_UNAVAILABLE_MESSAGE = 'Motor no disponible';

/** Same scope on all four identity fields; used to spot credential rotation. */
export function sameEngineScope(a: EngineScope, b: EngineScope): boolean {
  return a.profileId === b.profileId && a.environment === b.environment &&
    a.accountId === b.accountId && a.credentialVersion === b.credentialVersion;
}

/** Client-side validation of a read result: shape, correlation and scope must match the request. */
function validateEngineReadResult(command: EngineReadCommand, result: unknown): unknown {
  const schema = ENGINE_READ_RESPONSE_SCHEMAS[command.type];
  let parsed: { correlationId: string; purpose: string; scope: EngineScope; total?: number };
  try { parsed = schema.parse(result) as typeof parsed; }
  catch { throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una respuesta de lectura inválida.', 502); }
  if (parsed.correlationId !== command.correlationId || parsed.purpose !== command.purpose ||
    !sameEngineScope(parsed.scope, command.scope)) {
    throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La respuesta de lectura no corresponde a la solicitud enviada.', 502);
  }
  return parsed;
}

export class PrivateEngineClient {
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly transport: (message: string) => Promise<string>;
  private readonly secret: string;
  private readonly maxPendingCalls: number;
  private pendingCalls = 0;

  constructor(options: { secret: string; transport: (message: string) => Promise<string>; now?: () => number; ttlMs?: number; maxPendingCalls?: number }) {
    if (!options.secret || options.secret.length < 16) throw new Error('El secreto del canal del motor es demasiado corto');
    const maxPendingCalls = options.maxPendingCalls ?? 32;
    if (!Number.isInteger(maxPendingCalls) || maxPendingCalls < 1) throw new Error('El límite de llamadas pendientes del motor es inválido');
    this.secret = options.secret;
    this.transport = options.transport;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? ENGINE_COMMAND_TTL_MS;
    this.maxPendingCalls = maxPendingCalls;
  }

  async send(input: unknown): Promise<unknown> {
    const command = engineCommandSchema.parse(input);
    if (this.pendingCalls >= this.maxPendingCalls) {
      throw new EngineCommandError('TOO_MANY_PENDING_CALLS', `${ENGINE_UNAVAILABLE_MESSAGE}: límite de llamadas pendientes alcanzado.`, 503);
    }
    this.pendingCalls += 1;
    try {
      const now = this.now();
      const unsigned = { id: randomUUID(), issuedAt: now, expiresAt: now + this.ttlMs, command };
      const signature = signEngineEnvelope(this.secret, unsigned);
      let raw: string;
      try {
        raw = await this.transport(JSON.stringify({ ...unsigned, signature }));
      } catch (error) {
        // Channel closed/timed out before answering: never present stale or
        // invented data as a fresh result.
        if (error instanceof EngineCommandError) throw error;
        throw new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503);
      }
      if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > ENGINE_COMMAND_MAX_BYTES) {
        throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una respuesta inválida.', 502);
      }
      let parsed: z.infer<typeof responseSchema>;
      try { parsed = responseSchema.parse(JSON.parse(raw)); }
      catch { throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una respuesta inválida.', 502); }
      if (parsed.id !== unsigned.id) throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La respuesta no corresponde a la orden enviada.', 502);
      if (!parsed.ok) throw new EngineCommandError(parsed.code ?? 'ENGINE_COMMAND_FAILED', parsed.error ?? 'El motor rechazó la orden.', 403);
      if (command.type.startsWith('engine.read.')) return validateEngineReadResult(command as EngineReadCommand, parsed.result);
      // M46: a mutating result must echo the exact persisted operation id it
      // answers; anything else is a protocol mismatch, never a fresh result.
      if ('operationId' in command && command.operationId !== undefined) {
        const result = parsed.result as { operationId?: unknown } | undefined;
        if (!result || typeof result !== 'object' || result.operationId !== command.operationId) {
          throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La respuesta del motor no corresponde a la operación enviada.', 502);
        }
      }
      return parsed.result;
    } finally {
      this.pendingCalls -= 1;
    }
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
    const isRead = command.type.startsWith('engine.read.');
    const isMutating = command.type in ENGINE_COMMAND_PURPOSE_BY_TYPE;
    if (isMutating) {
      const mutating = command as EngineMutatingCommand;
      // Independent of the schema: verified actor and the purpose of its family.
      if (mutating.actor.verified !== true || mutating.purpose !== ENGINE_COMMAND_PURPOSE_BY_TYPE[mutating.type]) {
        return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'El comando exige actor verificado y el propósito propio de su familia.' });
      }
    }
    if (isRead) {
      const read = command as EngineReadCommand;
      // Independent of the schema: purpose bound to the type and verified actor.
      if (read.actor.verified !== true || read.purpose !== ENGINE_READ_PURPOSE_BY_TYPE[read.type]) {
        return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'La lectura exige actor verificado y el propósito propio de su familia.' });
      }
    }
    if (this.authorize) {
      let allowed = false;
      try { allowed = await this.authorize(command, this.scope); } catch { allowed = false; }
      if (allowed !== true) return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'El motor rechazó la autorización para esta orden.' });
    } else if (command.type === 'engine.policy.update') {
      return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'La actualización de límites requiere autorización expresa del motor.' });
    } else if (isRead) {
      return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'Las lecturas privadas requieren autorización expresa del motor.' });
    } else if (isMutating) {
      return this.response(envelope.id, false, { code: 'UNAUTHORIZED', error: 'Los comandos privados M46 requieren autorización expresa del motor.' });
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
        case 'engine.entry.pause':
          if (!this.handlers.pauseEntries) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite pausar entradas.');
          result = await this.handlers.pauseEntries(command);
          break;
        case 'engine.entry.state':
          if (!this.handlers.entryState) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite consultar la pausa de entradas.');
          result = await this.handlers.entryState(command);
          break;
        case 'engine.operation.query':
          if (!this.handlers.operationQuery) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite consultar operaciones.');
          result = await this.handlers.operationQuery(command);
          break;
        case 'engine.activation.enqueue':
          if (!this.handlers.activationEnqueue) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite encolar activaciones.');
          result = await this.handlers.activationEnqueue(command);
          break;
        case 'engine.activation.cancel':
          if (!this.handlers.activationCancel) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cancelar activaciones.');
          result = await this.handlers.activationCancel(command);
          break;
        case 'engine.activation.close-missing':
          if (!this.handlers.activationCloseMissing) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cerrar operaciones ausentes.');
          result = await this.handlers.activationCloseMissing(command);
          break;
        case 'engine.after-sale.arm':
          if (!this.handlers.afterSaleArm) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite armar la espera de venta.');
          result = await this.handlers.afterSaleArm(command);
          break;
        case 'engine.after-sale.cancel':
          if (!this.handlers.afterSaleCancel) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cancelar la espera de venta.');
          result = await this.handlers.afterSaleCancel(command);
          break;
        case 'engine.protection.pause':
          if (!this.handlers.protectionPause) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite pausar protecciones.');
          result = await this.handlers.protectionPause(command);
          break;
        case 'engine.bot.reprotect':
          if (!this.handlers.botReprotect) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite rearmar protecciones.');
          result = await this.handlers.botReprotect(command);
          break;
        case 'engine.entry.resume':
          if (!this.handlers.resumeEntries) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite reanudar entradas.');
          result = await this.handlers.resumeEntries(command);
          break;
        case 'engine.protection.create':
          if (!this.handlers.protectionCreate) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite crear protecciones.');
          result = await this.handlers.protectionCreate(command);
          break;
        case 'engine.protection.resume':
          if (!this.handlers.protectionResume) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite reanudar protecciones.');
          result = await this.handlers.protectionResume(command);
          break;
        case 'engine.preset.write':
          if (!this.handlers.presetWrite) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite escribir configuraciones.');
          result = await this.handlers.presetWrite(command);
          break;
        case 'credentials.rotate':
          if (!this.handlers.credentialsRotate) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite rotar credenciales.');
          result = await this.handlers.credentialsRotate(command);
          break;
        case 'engine.read.positions':
          if (!this.handlers.readPositions) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite leer posiciones.');
          result = await this.handlers.readPositions(command);
          break;
        case 'engine.read.dashboard':
          if (!this.handlers.readDashboard) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite leer el panel.');
          result = await this.handlers.readDashboard(command);
          break;
        case 'engine.read.queue':
          if (!this.handlers.readQueue) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite leer la cola.');
          result = await this.handlers.readQueue(command);
          break;
        case 'engine.read.configuration':
          if (!this.handlers.readConfiguration) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite leer la configuración.');
          result = await this.handlers.readConfiguration(command);
          break;
      }
      if (isRead) {
        // The engine validates its own read result before it leaves the process.
        const schema = ENGINE_READ_RESPONSE_SCHEMAS[(command as EngineReadCommand).type];
        try { result = schema.parse(result); }
        catch { return this.response(envelope.id, false, { code: 'ENGINE_PROTOCOL_ERROR', error: 'El motor produjo una respuesta de lectura inválida.' }); }
      }
      const serialized = this.response(envelope.id, true, { result });
      if (Buffer.byteLength(serialized, 'utf8') > ENGINE_COMMAND_MAX_BYTES) {
        return this.response(envelope.id, false, { code: 'RESPONSE_TOO_LARGE', error: 'La respuesta del motor supera el límite de tamaño del canal.' });
      }
      return serialized;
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
