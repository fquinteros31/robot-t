import { createHash } from 'node:crypto';
import type { ActivationJob, ActivationReceiptRow } from '../shared/activations';
import type { ActivationSelection } from '../shared/activations';
import { activationPending } from '../shared/activations';
import { isActiveRun } from '../shared/execution-state';
import { withoutInactiveRise } from '../shared/config-dependencies';
import { chileStartTime, todayChileSchedule } from '../shared/schedule';
import {
  STOP_PROFILES_KEY, expandProtectionTiers, type StopProtectionProfile,
} from '../shared/stop-protection';
import type { Bot, BotConfig, RobotPreset } from '../shared/types';
import { approvalRequestDigest } from './action-approval';
import { assertActivationDeadline } from './activation-deadline';
import { ENTRY_PAUSE_KEY, entryPauseState, setEntryPause } from './entry-pause';
import { personalAccountFor } from './profile-identity';
import { isTransientError } from './transient-error';
import { configSchema } from './rules';
import {
  CURRENT_PROFILE_SCHEMA_VERSION, CURRENT_ROBOT_CONFIG_VERSION, CURRENT_ROBOT_TYPE_VERSION,
  type Store,
} from './store';
import { updateTradingPolicy } from './trading-policy';
import {
  ENGINE_COMMAND_PURPOSE_BY_TYPE, ENGINE_READ_PURPOSE_BY_TYPE,
  EngineCommandError, engineContentDigest,
  type EngineCommand, type EngineCommandHandlers, type EngineMutatingCommand, type EngineScope,
} from './worker-access';
import type { ActivationOperations } from './activation-operations';
import type { ActivationQueue } from './activation-queue';
import type { AfterSaleStarts } from './after-sale';
import type { Runtime } from './runtime';

/**
 * M46 engine-side command handlers. The intention is persisted in
 * `engine_command_operations` BEFORE any effect; the effect then commits and
 * the journal is marked applied. A crash between effect and acknowledgement
 * leaves the row pending/uncertain: `engine.operation.query` (and
 * `engine.entry.state` with an operation id) resolves it from objective
 * evidence (queue job, bot, preset, pause version) instead of repeating the
 * effect. Replays of the same operation id + exact content return the stored
 * result; the same id with different content is a conflict. Authorization is
 * re-verified here over the exact payload — no web boolean is trusted. For
 * Real monetary effects a confirmed passkey approval bound to the canonical
 * payload digest is required.
 */
export type EngineOperationState = 'pending' | 'applied' | 'uncertain' | 'failed';

export interface EngineOperationRecord {
  operationId: string;
  commandType: string;
  digest: string;
  state: EngineOperationState;
  actorUserId: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

interface JournalRow {
  operation_id: string; command_type: string; digest: string;
  actor_user_id: string; state: string; payload: string;
  result: string | null; error_code: string | null; error_message: string | null;
  created_at: string; updated_at: string;
}

export class EngineCommandJournal {
  constructor(private readonly store: Store, private readonly now: () => number = Date.now) {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS engine_command_operations(
        operation_id TEXT PRIMARY KEY,
        command_type TEXT NOT NULL,
        digest TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        account_id TEXT NOT NULL,
        credential_version INTEGER NOT NULL,
        actor_user_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','applied','uncertain','failed')),
        payload TEXT NOT NULL,
        result TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS engine_command_operations_state
        ON engine_command_operations(state,updated_at);
    `);
  }

  private toRecord(row: JournalRow): EngineOperationRecord {
    return {
      operationId: row.operation_id, commandType: row.command_type, digest: row.digest,
      state: row.state as EngineOperationState, actorUserId: row.actor_user_id,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
      ...(row.result ? { result: JSON.parse(row.result) as Record<string, unknown> } : {}),
      ...(row.error_code ? { errorCode: row.error_code } : {}),
      ...(row.error_message ? { errorMessage: row.error_message } : {}),
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  get(operationId: string): EngineOperationRecord | undefined {
    const row = this.store.db.prepare('SELECT * FROM engine_command_operations WHERE operation_id=?')
      .get(operationId) as unknown as JournalRow | undefined;
    return row ? this.toRecord(row) : undefined;
  }

  /** Returns the existing record when the id was already persisted (replay path). */
  begin(input: {
    operationId: string; commandType: string; digest: string; scope: EngineScope;
    actorUserId: string; payload: Record<string, unknown>;
  }): { record: EngineOperationRecord; created: boolean } {
    const existing = this.get(input.operationId);
    if (existing) return { record: existing, created: false };
    const at = new Date(this.now()).toISOString();
    try {
      this.store.db.prepare(`INSERT INTO engine_command_operations(operation_id,command_type,digest,profile_id,environment,
        account_id,credential_version,actor_user_id,state,payload,result,error_code,error_message,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?, 'pending',?,NULL,NULL,NULL,?,?)`)
        .run(input.operationId, input.commandType, input.digest, input.scope.profileId, input.scope.environment,
          input.scope.accountId, input.scope.credentialVersion, input.actorUserId,
          JSON.stringify(input.payload), at, at);
    } catch {
      // Concurrent replay of the same intention: the first writer owns the row.
      const raced = this.get(input.operationId);
      if (!raced) throw new Error('No se pudo persistir la intención de la operación.');
      return { record: raced, created: false };
    }
    return { record: this.get(input.operationId)!, created: true };
  }

  private update(operationId: string, state: EngineOperationState, fields: { result?: Record<string, unknown>; errorCode?: string; errorMessage?: string }): void {
    this.store.db.prepare('UPDATE engine_command_operations SET state=?,result=?,error_code=?,error_message=?,updated_at=? WHERE operation_id=?')
      .run(state,
        fields.result !== undefined ? JSON.stringify(fields.result) : null,
        fields.errorCode ?? null, fields.errorMessage ?? null,
        new Date(this.now()).toISOString(), operationId);
  }

  markApplied(operationId: string, result: Record<string, unknown>): void {
    this.update(operationId, 'applied', { result });
  }

  markFailed(operationId: string, code: string, message: string): void {
    this.update(operationId, 'failed', { errorCode: code, errorMessage: message.slice(0, 500) });
  }

  markUncertain(operationId: string, result: Record<string, unknown>): void {
    this.update(operationId, 'uncertain', { result });
  }

  listUncertain(): EngineOperationRecord[] {
    const rows = this.store.db.prepare(
      "SELECT * FROM engine_command_operations WHERE state IN ('pending','uncertain') ORDER BY updated_at",
    ).all() as unknown as JournalRow[];
    return rows.map(row => this.toRecord(row));
  }
}

export interface ExactApprovalContext {
  userId: string; profileId: string; accountId: string; environment: string; credentialVersion: number;
}

interface ApprovalRow {
  approval_id: string; user_id: string; profile_id: string; account_id: string;
  environment: string; credential_version: number; action: string; digest: string; status: string;
}

/**
 * Verifies a confirmed passkey approval bound to the exact canonical payload.
 * The web prepares the approval with action + params (snapshot = params); the
 * engine recomputes the digest from the command it received and also requires
 * an active passkey for the same user/profile. Missing tables fail closed.
 */
export function verifyExactContentApproval(store: Pick<Store, 'db'>, input: {
  approvalId: string; action: string; params: unknown; context: ExactApprovalContext;
}): boolean {
  try {
    const row = store.db.prepare('SELECT * FROM action_approvals WHERE approval_id=?')
      .get(input.approvalId) as unknown as ApprovalRow | undefined;
    if (!row || row.status !== 'confirmed' || row.action !== input.action) return false;
    if (row.user_id !== input.context.userId || row.profile_id !== input.context.profileId ||
      row.account_id !== input.context.accountId || row.environment !== input.context.environment ||
      row.credential_version !== input.context.credentialVersion) return false;
    if (row.digest !== approvalRequestDigest([input.action, input.params, input.params])) return false;
    const active = store.db.prepare(
      'SELECT 1 AS present FROM passkeys WHERE user_id=? AND profile_id=? AND revoked_at IS NULL LIMIT 1',
    ).get(input.context.userId, input.context.profileId);
    return !!active;
  } catch { return false; }
}

function findConfirmedApproval(store: Pick<Store, 'db'>, input: {
  action: string; params: unknown; context: ExactApprovalContext;
}): boolean {
  try {
    const expected = approvalRequestDigest([input.action, input.params, input.params]);
    const rows = store.db.prepare(
      "SELECT * FROM action_approvals WHERE action=? AND status='confirmed' AND digest=? AND user_id=? AND profile_id=? AND account_id=? AND environment=? AND credential_version=? ORDER BY confirmed_at DESC",
    ).all(input.action, expected, input.context.userId, input.context.profileId,
      input.context.accountId, input.context.environment, input.context.credentialVersion) as unknown as ApprovalRow[];
    if (!rows.length) return false;
    const active = store.db.prepare(
      'SELECT 1 AS present FROM passkeys WHERE user_id=? AND profile_id=? AND revoked_at IS NULL LIMIT 1',
    ).get(input.context.userId, input.context.profileId);
    return !!active;
  } catch { return false; }
}

/** Canonical payloads the web must bind passkey approvals to (shared contract). */
export function activationEnqueueApprovalParams(input: {
  operationId: string; presetIds: string[]; expectedRevisions: Record<string, number>; startDeadlineAt?: string;
}): Record<string, unknown> {
  return {
    operationId: input.operationId, presetIds: [...input.presetIds],
    expectedRevisions: { ...input.expectedRevisions },
    ...(input.startDeadlineAt ? { startDeadlineAt: input.startDeadlineAt } : {}),
  };
}
export function botReprotectApprovalParams(input: { operationId: string; botId: string }): Record<string, unknown> {
  return { operationId: input.operationId, botId: input.botId };
}
export function tradingPolicyApprovalParams(input: { maxOrderUsdt: number; maxExposureUsdt: number }): Record<string, unknown> {
  return { maxOrderUsdt: input.maxOrderUsdt, maxExposureUsdt: input.maxExposureUsdt };
}
export function entryResumeApprovalParams(input: { operationId: string; expectedVersion: number }): Record<string, unknown> {
  return { operationId: input.operationId, expectedVersion: input.expectedVersion };
}
export function manualStopApprovalFields(input: {
  existingExitId?: number; initialStop?: string; initialStopPercent?: number;
  acceptExistingQuantity?: boolean; replaceExistingExit?: boolean;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.existingExitId !== undefined) out.existingExitId = input.existingExitId;
  if (input.initialStop !== undefined) out.initialStop = input.initialStop;
  if (input.initialStopPercent !== undefined) out.initialStopPercent = input.initialStopPercent;
  if (input.acceptExistingQuantity !== undefined) out.acceptExistingQuantity = input.acceptExistingQuantity;
  if (input.replaceExistingExit !== undefined) out.replaceExistingExit = input.replaceExistingExit;
  return out;
}
export function protectionCreateApprovalParams(input: {
  operationId: string; symbol: string; buyOrderId: number; profileId: string;
  repeatPresetId?: string; expectedRepeatRevision?: number;
  existingExitId?: number; initialStop?: string; initialStopPercent?: number;
  acceptExistingQuantity?: boolean; replaceExistingExit?: boolean;
}): Record<string, unknown> {
  return {
    operationId: input.operationId, symbol: input.symbol, buyOrderId: input.buyOrderId, profileId: input.profileId,
    ...(input.repeatPresetId ? { repeatPresetId: input.repeatPresetId } : {}),
    ...(input.expectedRepeatRevision !== undefined ? { expectedRepeatRevision: input.expectedRepeatRevision } : {}),
    ...manualStopApprovalFields(input),
  };
}
export function protectionResumeApprovalParams(input: {
  operationId: string; botId: string; profileId?: string;
  existingExitId?: number; initialStop?: string; initialStopPercent?: number;
  acceptExistingQuantity?: boolean; replaceExistingExit?: boolean;
}): Record<string, unknown> {
  return {
    operationId: input.operationId, botId: input.botId,
    ...(input.profileId ? { profileId: input.profileId } : {}),
    ...manualStopApprovalFields(input),
  };
}
export function presetWriteApprovalParams(input: {
  operationId: string; presetId: string; expectedRevision: number; config: BotConfig;
  sortOrder?: number; loopEnabled?: boolean;
}): Record<string, unknown> {
  return {
    operationId: input.operationId, presetId: input.presetId, expectedRevision: input.expectedRevision,
    config: input.config,
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    ...(input.loopEnabled !== undefined ? { loopEnabled: input.loopEnabled } : {}),
  };
}
/** Non-secret fingerprint of an API key: the only key material ever persisted. */
export function credentialApiKeyFingerprint(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}
export function credentialSecretDigest(apiKey: string, apiSecret: string): string {
  return createHash('sha256').update(`${apiKey}\0${apiSecret}`).digest('hex');
}
export function credentialsRotateApprovalParams(input: {
  operationId: string; environment: string; expectedVersion: number; apiKeyFingerprint: string;
}): Record<string, unknown> {
  return {
    operationId: input.operationId, environment: input.environment,
    expectedVersion: input.expectedVersion, apiKeyFingerprint: input.apiKeyFingerprint,
  };
}
/** Stored preset representation, mirroring app.ts storedConfig. */
function storedPresetConfig(config: BotConfig): BotConfig {
  return {
    ...withoutInactiveRise(config), reservePercent: 0,
    cancelDropPercent: config.loop ? undefined : config.cancelDropPercent,
    scheduledLocal: config.scheduledLocal ? chileStartTime(config.scheduledLocal) : undefined,
  };
}

/**
 * Limits hardening (family 4, partial): the command's `confirmedByPasskey`
 * boolean is never trusted. Elevation only proceeds when a confirmed
 * approval bound to the exact limits exists; reductions remain session-only,
 * exactly as updateTradingPolicy already enforces.
 */
export function updatePolicyWithVerifiedApproval(store: Store, command: Extract<EngineCommand, { type: 'engine.policy.update' }>) {
  const params = tradingPolicyApprovalParams(command);
  const confirmed = findConfirmedApproval(store, {
    action: 'engine.policy.update', params,
    context: {
      userId: command.actor.userId, profileId: command.scope.profileId,
      accountId: command.scope.accountId, environment: command.scope.environment,
      credentialVersion: command.scope.credentialVersion,
    },
  });
  return updateTradingPolicy(store, { maxOrderUsdt: command.maxOrderUsdt, maxExposureUsdt: command.maxExposureUsdt }, { confirmedByPasskey: confirmed, actorUserId: command.actor.userId });
}

export interface EntryControlState { paused: boolean; version: number; reason?: string; at?: string; by?: string }

/** Versioned pause state. The extra `version` field is ignored by entryPauseState readers. */
export function entryControlState(store: Pick<Store, 'get'>): EntryControlState {
  const base = entryPauseState(store);
  const raw = store.get<unknown>(ENTRY_PAUSE_KEY) as { version?: unknown } | undefined;
  const version = typeof raw?.version === 'number' && Number.isInteger(raw.version) && raw.version >= 0 ? raw.version : 0;
  return {
    paused: base.paused, version,
    ...(base.reason ? { reason: base.reason } : {}), ...(base.at ? { at: base.at } : {}),
    ...(base.paused && typeof (raw as { by?: unknown })?.by === 'string' ? { by: (raw as { by: string }).by } : {}),
  };
}

export function writeEntryPause(store: Store, paused: boolean, details: { reason?: string; by?: string; now?: number }): EntryControlState {
  const version = entryControlState(store).version + 1;
  const at = new Date(details.now ?? Date.now()).toISOString();
  const state: Record<string, unknown> = {
    paused, version, at,
    ...(paused ? { reason: details.reason?.trim().slice(0, 300) || 'Pausa de emergencia de nuevas entradas' } : {}),
    ...(details.by ? { by: details.by } : {}),
  };
  store.transaction(() => {
    store.set(ENTRY_PAUSE_KEY, state);
    store.event(null, paused ? 'ENTRY_PAUSE_ENABLED' : 'ENTRY_PAUSE_DISABLED',
      { at, reason: state.reason, by: details.by });
  });
  return entryControlState(store);
}

const executionConfig = (config: BotConfig): BotConfig => ({
  ...withoutInactiveRise(config), reservePercent: 0,
  cancelDropPercent: config.loop ? undefined : config.cancelDropPercent,
  scheduledLocal: config.scheduledLocal ? todayChileSchedule(config.scheduledLocal) : undefined,
});

function commandPayload(command: EngineMutatingCommand): Record<string, unknown> {
  switch (command.type) {
    case 'engine.entry.pause': return { expectedVersion: command.expectedVersion, ...(command.reason ? { reason: command.reason } : {}) };
    case 'engine.activation.enqueue': return activationEnqueueApprovalParams(command);
    case 'engine.activation.cancel': return { activationId: command.activationId, expectedStatus: command.expectedStatus };
    case 'engine.activation.close-missing': return {};
    case 'engine.after-sale.arm': return { presetId: command.presetId, positionId: command.positionId, expectedRevision: command.expectedRevision };
    case 'engine.after-sale.cancel': return { presetId: command.presetId, expectedRevision: command.expectedRevision };
    case 'engine.protection.pause': return { botId: command.botId };
    case 'engine.bot.reprotect': return { botId: command.botId, ...(command.approvalId ? { approvalId: command.approvalId } : {}) };
    case 'engine.entry.resume': return { ...entryResumeApprovalParams(command), ...(command.approvalId ? { approvalId: command.approvalId } : {}) };
    case 'engine.protection.create': return { ...protectionCreateApprovalParams(command), ...(command.approvalId ? { approvalId: command.approvalId } : {}) };
    case 'engine.protection.resume': return { ...protectionResumeApprovalParams(command), ...(command.approvalId ? { approvalId: command.approvalId } : {}) };
    case 'engine.preset.write': return { ...presetWriteApprovalParams(command), ...(command.approvalId ? { approvalId: command.approvalId } : {}) };
    // Redacted: secrets never enter the persisted payload. The secret itself
    // is bound only through execute()'s digestExtra (a hash, never stored raw
    // beyond that digest) and the key fingerprint above.
    case 'credentials.rotate': return {
      ...credentialsRotateApprovalParams({
        operationId: command.operationId, environment: command.scope.environment,
        expectedVersion: command.expectedVersion,
        apiKeyFingerprint: credentialApiKeyFingerprint(command.apiKey),
      }),
      approvalId: command.approvalId,
    };
    default: return {};
  }
}

interface RawActivationReceipt { digest: string; receipt: { rows: ActivationReceiptRow[] } }

function rawActivationReceipt(store: Store, operationId: string): RawActivationReceipt | undefined {
  const row = store.db.prepare('SELECT digest,receipt FROM activation_operations WHERE id=?').get(operationId) as
    { digest: string; receipt: string } | undefined;
  if (!row) return undefined;
  try { return { digest: row.digest, receipt: JSON.parse(row.receipt) as RawActivationReceipt['receipt'] }; }
  catch { return undefined; }
}

/**
 * Engine-side authorization hook (shared by the real worker and tests):
 * exact scope binding plus, for reads and M46 commands, a verified actor
 * with the purpose bound to the command type. Handler-level exact-content
 * approvals (Real) are verified separately in the handlers.
 */
export function authorizeEngineCommand(command: EngineCommand, scope: EngineScope): boolean {
  if (command.scope.profileId !== scope.profileId || command.scope.environment !== scope.environment ||
    command.scope.accountId !== scope.accountId || command.scope.credentialVersion !== scope.credentialVersion) return false;
  if (command.type.startsWith('engine.read.')) {
    const read = command as Extract<EngineCommand, { type: `engine.read.${string}` }>;
    return read.actor.verified === true && read.purpose === ENGINE_READ_PURPOSE_BY_TYPE[read.type];
  }
  if (command.type in ENGINE_COMMAND_PURPOSE_BY_TYPE) {
    const mutating = command as Extract<EngineCommand, { type: keyof typeof ENGINE_COMMAND_PURPOSE_BY_TYPE }>;
    return mutating.actor.verified === true && mutating.purpose === ENGINE_COMMAND_PURPOSE_BY_TYPE[mutating.type];
  }
  return true;
}

export interface EngineCommandDeps {
  store: Store;
  runtime: Runtime;
  scope: EngineScope;
  activationQueue: ActivationQueue;
  activationOperations?: ActivationOperations;
  afterSaleStarts?: AfterSaleStarts;
  now?: () => number;
}

export function createEngineCommandHandlers(deps: EngineCommandDeps): Pick<EngineCommandHandlers,
  'pauseEntries' | 'resumeEntries' | 'entryState' | 'operationQuery' | 'activationEnqueue' | 'activationCancel' |
  'activationCloseMissing' | 'afterSaleArm' | 'afterSaleCancel' | 'protectionPause' | 'botReprotect' |
  'protectionCreate' | 'protectionResume' | 'presetWrite' | 'credentialsRotate'> {
  const { store, runtime, scope, activationQueue: queue } = deps;
  const now = deps.now ?? Date.now;
  const journal = new EngineCommandJournal(store, deps.now);
  const operations = deps.activationOperations;
  const afterSaleStarts = deps.afterSaleStarts;

  const pauseResult = (state: EntryControlState, operationId: string): Record<string, unknown> => ({
    operationId, state: 'applied', paused: state.paused, version: state.version,
    ...(state.reason ? { reason: state.reason } : {}), ...(state.at ? { at: state.at } : {}),
  });
  const reprotectSummary = (bot: Bot, operationId: string): Record<string, unknown> => ({
    operationId, botId: bot.id, status: bot.status, exitClientId: bot.exitClientId,
    ...(bot.exitOrder ? { exitOrderId: bot.exitOrder.orderId } : {}),
    tradingDisabled: bot.tradingDisabled,
    ...(bot.error ? { error: bot.error.slice(0, 500) } : {}),
  });
  const protectionSummary = (bot: Bot, operationId: string, extra?: {
    repeatAfterSaleStart?: { presetId: string; sortOrder: number }; repeatAfterSaleError?: string;
  }): Record<string, unknown> => ({
    ...reprotectSummary(bot, operationId),
    ...(extra?.repeatAfterSaleStart ? { repeatAfterSaleStart: extra.repeatAfterSaleStart } : {}),
    ...(extra?.repeatAfterSaleError ? { repeatAfterSaleError: extra.repeatAfterSaleError.slice(0, 500) } : {}),
  });

  /** Objective evidence that a pending/uncertain effect actually landed. */
  async function evidenceFor(record: EngineOperationRecord): Promise<Record<string, unknown> | undefined> {
    const payload = record.payload;
    switch (record.commandType) {
      case 'engine.entry.pause': {
        const control = entryControlState(store);
        const expected = typeof payload.expectedVersion === 'number' ? payload.expectedVersion : -1;
        return control.paused && control.version > expected ? pauseResult(control, record.operationId) : undefined;
      }
      case 'engine.activation.enqueue': {
        const raw = rawActivationReceipt(store, record.operationId);
        const rows = raw?.receipt.rows ?? [];
        const jobIds = new Set(queue.list().map(job => job.id));
        const landed = rows.some(row => ['queued', 'existing', 'waitingSale'].includes(row.state) ||
          jobIds.has(row.activationId) || store.hasBot(row.activationId));
        if (!landed) return undefined;
        return {
          operationId: record.operationId, state: 'applied', recovered: true,
          jobs: queue.list().filter(job => rows.some(row => row.activationId === job.id)),
          ...(raw ? { receipt: operations?.get(record.operationId) ?? raw.receipt } : {}),
        };
      }
      case 'engine.activation.cancel': {
        const job = queue.list().find(item => item.id === payload.activationId);
        return job?.status === 'cancelled' ? { operationId: record.operationId, state: 'applied', recovered: true, job } : undefined;
      }
      case 'engine.activation.close-missing': {
        const raw = rawActivationReceipt(store, record.operationId);
        return raw?.digest === 'closed' ? { operationId: record.operationId, state: 'applied', recovered: true } : undefined;
      }
      case 'engine.after-sale.arm': {
        try {
          const preset = store.preset(String(payload.presetId));
          return preset.afterSale?.activationId === record.operationId
            ? { operationId: record.operationId, state: 'applied', recovered: true, presetId: payload.presetId, positionId: payload.positionId, activationId: record.operationId, armedAt: preset.afterSale.armedAt }
            : undefined;
        } catch { return undefined; }
      }
      case 'engine.after-sale.cancel': {
        if (!payload.beforeActivationId) return undefined;
        try {
          const preset = store.preset(String(payload.presetId));
          return !preset.afterSale
            ? { operationId: record.operationId, state: 'applied', recovered: true, presetId: payload.presetId, cancelledActivationId: payload.beforeActivationId }
            : undefined;
        } catch { return undefined; }
      }
      case 'engine.protection.pause': {
        const bot = store.findBot(String(payload.botId));
        return bot?.stopProtection?.userPaused
          ? { operationId: record.operationId, state: 'applied', recovered: true, botId: bot.id, paused: true, status: bot.status }
          : undefined;
      }
      case 'engine.bot.reprotect': {
        const bot = store.findBot(String(payload.botId));
        return bot && payload.beforeExitClientId && bot.exitClientId !== payload.beforeExitClientId
          ? { ...reprotectSummary(bot, record.operationId), state: 'applied', recovered: true }
          : undefined;
      }
      case 'engine.entry.resume': {
        const control = entryControlState(store);
        const expected = typeof payload.expectedVersion === 'number' ? payload.expectedVersion : -1;
        return !control.paused && control.version > expected ? pauseResult(control, record.operationId) : undefined;
      }
      case 'engine.protection.create': {
        const bot = store.bots().find(item => item.environment === scope.environment && item.manualPosition === true &&
          item.entryOrder?.orderId === payload.buyOrderId);
        return bot
          ? { ...protectionSummary(bot, record.operationId), state: 'applied', recovered: true }
          : undefined;
      }
      case 'engine.protection.resume': {
        const bot = store.findBot(String(payload.botId));
        if (!bot) return undefined;
        const landed = (payload.beforeUserPaused === true && !bot.stopProtection?.userPaused) ||
          (!!payload.beforeExitClientId && bot.exitClientId !== payload.beforeExitClientId) ||
          (payload.beforeResumedAfterStop !== true && bot.stopProtection?.resumedAfterStop === true);
        return landed
          ? { ...reprotectSummary(bot, record.operationId), state: 'applied', recovered: true, paused: false }
          : undefined;
      }
      case 'engine.preset.write': {
        let presetRow: RobotPreset;
        try { presetRow = store.preset(String(payload.presetId)); } catch { return undefined; }
        if (engineContentDigest(presetRow.config) !== engineContentDigest(storedPresetConfig(payload.config as BotConfig))) return undefined;
        const expected = typeof payload.expectedRevision === 'number' ? payload.expectedRevision : -1;
        const revision = presetRow.revision ?? 0;
        const landed = payload.existedBefore === false ? revision === expected : revision === expected + 1;
        return landed
          ? {
            operationId: record.operationId, state: 'applied', recovered: true, presetId: presetRow.id,
            revision, updatedAt: presetRow.updatedAt, environment: presetRow.environment,
            created: payload.existedBefore === false,
          }
          : undefined;
      }
      case 'credentials.rotate': {
        const environment = payload.environment;
        if (environment !== 'testnet' && environment !== 'real') return undefined;
        const expected = typeof payload.expectedVersion === 'number' ? payload.expectedVersion : -1;
        let currentVersion: number | undefined;
        try {
          if (store.usesProfileIdentity()) {
            const account = personalAccountFor(store.db, environment);
            currentVersion = account?.credentialVersion;
            if (account && currentVersion === expected + 1) {
              return { operationId: record.operationId, state: 'applied', recovered: true, environment, credentialVersion: currentVersion, rotated: true };
            }
          }
          const credentials = runtime.credentials(environment);
          if (credentials && credentialApiKeyFingerprint(credentials.apiKey) === payload.apiKeyFingerprint) {
            return {
              operationId: record.operationId, state: 'applied', recovered: true, environment,
              ...(currentVersion !== undefined ? { credentialVersion: currentVersion } : {}), rotated: true,
            };
          }
        } catch { return undefined; }
        return undefined;
      }
      default: return undefined;
    }
  }

  async function resolveRecord(record: EngineOperationRecord): Promise<Record<string, unknown>> {
    if (record.state === 'applied') return { ...(record.result ?? {}), operationId: record.operationId, state: 'applied' };
    if (record.state === 'failed') {
      return { operationId: record.operationId, state: 'failed', code: record.errorCode ?? 'COMMAND_FAILED', error: record.errorMessage ?? 'El comando falló.' };
    }
    const evidence = await evidenceFor(record).catch(() => undefined);
    if (evidence) {
      journal.markApplied(record.operationId, evidence);
      return evidence;
    }
    return {
      ...(record.result ?? {}), operationId: record.operationId, state: record.state, commandType: record.commandType,
    };
  }

  type JournaledCommand = Exclude<EngineMutatingCommand, { type: 'engine.entry.state' | 'engine.operation.query' }>;

  interface ExecuteSpec {
    command: JournaledCommand;
    /** Deterministic command-derived payload: this is what the digest covers. */
    payload: Record<string, unknown>;
    /**
     * State snapshot captured at the first attempt (e.g. previous exit id).
     * Stored with the intention for evidence resolution, but deliberately
     * outside the digest so a replay after the effect still matches.
     */
    snapshot?: Record<string, unknown>;
    /**
     * Extra digest-only material (e.g. a credential secret digest). Included
     * in the exact-content digest so replays with different secrets conflict,
     * but never written to the journal payload.
     */
    digestExtra?: unknown;
    safeRetry: boolean;
    effect: () => Promise<Record<string, unknown>>;
  }

  async function execute(spec: ExecuteSpec): Promise<Record<string, unknown>> {
    const { command, payload } = spec;
    const digest = engineContentDigest({
      type: command.type, scope: command.scope, actorUserId: command.actor.userId, payload,
      ...(spec.digestExtra !== undefined ? { digestExtra: spec.digestExtra } : {}),
    });
    const { record, created } = journal.begin({
      operationId: command.operationId, commandType: command.type, digest, scope: command.scope,
      actorUserId: command.actor.userId,
      payload: spec.snapshot ? { ...payload, ...spec.snapshot } : payload,
    });
    void record;
    const existing = journal.get(command.operationId)!;
    // Exact-content guard: same operation id with different content conflicts.
    if (!created && existing.digest !== digest) {
      throw new EngineCommandError('OPERATION_CONFLICT', 'Este identificador ya corresponde a otra operación con contenido distinto.', 409);
    }
    if (existing.state === 'applied') return { ...(existing.result ?? {}), operationId: existing.operationId, state: 'applied', replayed: true };
    if (existing.state === 'failed') {
      throw new EngineCommandError(existing.errorCode ?? 'COMMAND_FAILED', existing.errorMessage ?? 'El comando falló.', 409);
    }
    if (!created) {
      const evidence = await evidenceFor(existing).catch(() => undefined);
      if (evidence) { journal.markApplied(existing.operationId, evidence); return evidence; }
      if (!spec.safeRetry) {
        return {
          ...(existing.result ?? {}), operationId: existing.operationId,
          commandType: existing.commandType, state: 'uncertain',
          recovery: 'Consulta la operación por su id; el efecto no se repetirá a ciegas.',
        };
      }
    }
    try {
      const result = { ...(await spec.effect()), operationId: command.operationId, state: 'applied' };
      journal.markApplied(command.operationId, result);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'El comando falló.';
      if (isTransientError(error)) {
        const uncertain: Record<string, unknown> = {
          operationId: command.operationId, commandType: command.type, state: 'uncertain',
          code: 'UNCERTAIN_EFFECT', error: message.slice(0, 500),
          recovery: 'Consulta la operación por su id antes de reintentar; el motor recuperará el resultado sin duplicar el efecto.',
        };
        journal.markUncertain(command.operationId, uncertain);
        return uncertain;
      }
      const code = error instanceof EngineCommandError ? error.code
        : typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code
        : 'COMMAND_FAILED';
      journal.markFailed(command.operationId, code, message);
      if (error instanceof EngineCommandError) throw error;
      throw new EngineCommandError(code, message, 409);
    }
  }

  const approvalContext = (command: EngineMutatingCommand): ExactApprovalContext => ({
    userId: command.actor.userId, profileId: scope.profileId, accountId: scope.accountId,
    environment: scope.environment, credentialVersion: scope.credentialVersion,
  });
  const requireRealApproval = (command: EngineMutatingCommand, action: string, params: Record<string, unknown>, approvalId?: string): void => {
    if (scope.environment !== 'real') return;
    if (!approvalId || !verifyExactContentApproval(store, { approvalId, action, params, context: approvalContext(command) })) {
      throw new EngineCommandError('APPROVAL_REQUIRED', 'Este comando en Real exige una confirmación verificada sobre su contenido exacto.', 403);
    }
  };
  const presetOrFail = (id: string): RobotPreset => {
    try { return store.preset(id); }
    catch { throw new EngineCommandError('COMMAND_FAILED', 'Configuración de robot no encontrada.', 409); }
  };
  const stopProfileOrFail = (profileId: string): StopProtectionProfile => {
    const profiles = (store.get<StopProtectionProfile[]>(STOP_PROFILES_KEY) ?? [])
      .map(profile => ({ ...profile, tiers: expandProtectionTiers(profile.tiers) }));
    const profile = profiles.find(item => item.id === profileId);
    if (!profile) throw new EngineCommandError('COMMAND_FAILED', 'El perfil de tramos ya no está disponible.', 409);
    return profile;
  };
  const currentCredentialVersion = (environment: 'testnet' | 'real'): number | undefined => {
    try {
      return store.usesProfileIdentity() ? personalAccountFor(store.db, environment)?.credentialVersion : undefined;
    } catch { return undefined; }
  };

  return {
    pauseEntries: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        const current = entryControlState(store);
        if (command.expectedVersion !== current.version) {
          throw new EngineCommandError('VERSION_CONFLICT', 'La pausa de entradas cambió mientras se preparaba el comando. Consulta el estado y reintenta con la versión actual.', 409);
        }
        const written = writeEntryPause(store, true, { reason: command.reason, by: command.actor.userId });
        return pauseResult(written, command.operationId);
      },
    }),

    entryState: async command => {
      const control = entryControlState(store);
      const base: Record<string, unknown> = {
        paused: control.paused, version: control.version,
        ...(control.reason ? { reason: control.reason } : {}), ...(control.at ? { at: control.at } : {}),
        queuedActivations: queue.list().filter(activationPending).length,
        openEntries: store.liveBots().filter(bot => bot.entrySubmitted && !bot.buyCost &&
          (!bot.entryOrder || !['FILLED', 'CANCELED', 'REJECTED', 'EXPIRED', 'EXPIRED_IN_MATCH'].includes(bot.entryOrder.status))).length,
        uncertainOperations: journal.listUncertain().length,
      };
      if (!command.operationId) return base;
      const record = journal.get(command.operationId);
      if (!record) return { ...base, operationId: command.operationId, operation: { operationId: command.operationId, state: 'not-found' } };
      return { ...base, operationId: command.operationId, operation: await resolveRecord(record) };
    },

    operationQuery: async command => {
      const record = journal.get(command.operationId);
      if (!record) return { operationId: command.operationId, state: 'not-found' };
      const resolved = await resolveRecord(record);
      if (resolved.state === 'applied' && record.commandType === 'engine.activation.enqueue' && operations) {
        const receipt = operations.get(command.operationId);
        if (receipt) return { ...resolved, receipt };
      }
      return resolved;
    },

    activationEnqueue: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        if (!operations) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite encolar activaciones.');
        requireRealApproval(command, 'engine.activation.enqueue', activationEnqueueApprovalParams(command), command.approvalId);
        const ids = [...new Set(command.presetIds)];
        if (ids.length !== command.presetIds.length) {
          throw new EngineCommandError('COMMAND_FAILED', 'La solicitud de activación repite un robot.', 409);
        }
        assertActivationDeadline(command.startDeadlineAt);
        const presets = ids.map(presetOrFail);
        for (const preset of presets) {
          if(preset.config.marketStrategy)
            throw new EngineCommandError('UNSUPPORTED_COMMAND','La activación de estrategias está disponible solo en modo local revisado.',409);
          if (preset.environment !== scope.environment) {
            throw new EngineCommandError('OUT_OF_SCOPE', 'La activación pertenece a otro entorno del asignado a este motor.', 403);
          }
          if (command.expectedRevisions[preset.id] === undefined || command.expectedRevisions[preset.id] !== (preset.revision ?? 0)) {
            throw new EngineCommandError('VERSION_CONFLICT', 'La configuración del robot cambió mientras se preparaba la activación.', 409);
          }
          if (preset.afterSale || preset.afterSalePositionId || preset.afterSaleExternal) {
            throw new EngineCommandError('COMMAND_FAILED', 'Este robot espera una venta vinculada; ármalo con el comando de espera de venta.', 409);
          }
        }
        const activeIds = new Set(store.liveBots().filter(isActiveRun).map(bot => bot.presetId));
        for (const preset of presets) {
          if (!queue.pending(preset.id) && (preset.loopEnabled || activeIds.has(preset.id))) {
            throw new EngineCommandError('COMMAND_FAILED', `${preset.config.symbol} ya tiene una ejecución o repetición activa; detén el robot antes de otro Play.`, 409);
          }
        }
        const selection: ActivationSelection = { ids: command.presetIds };
        if (!rawActivationReceipt(store, command.operationId)) {
          operations.begin(command.operationId, selection, undefined, presets);
        }
        const raw = rawActivationReceipt(store, command.operationId)!;
        const rowsByPreset = new Map(raw.receipt.rows.map(row => [row.presetId, row]));
        const existingJobs = new Map<string, ActivationJob>();
        for (const preset of presets) {
          const job = queue.pending(preset.id);
          if (job) existingJobs.set(preset.id, job);
        }
        operations.write(command.operationId, presets.flatMap(preset => {
          const existing = existingJobs.get(preset.id);
          const row = rowsByPreset.get(preset.id);
          return existing && row ? [{ ...row, state: 'existing' as const, activationId: existing.id }] : [];
        }));
        const prepared = presets.filter(preset => !existingJobs.has(preset.id))
          .map(preset => ({ ...preset, config: executionConfig(preset.config) }));
        const accepted: ActivationJob[] = presets.flatMap(preset => {
          const job = existingJobs.get(preset.id);
          return job ? [job] : [];
        });
        try {
          if (prepared.length) {
            accepted.push(...queue.enqueue(prepared, command.startDeadlineAt, undefined, {
              ids: new Map(prepared.map(preset => [preset.id, rowsByPreset.get(preset.id)!.activationId])),
              reservation: command.operationId,
              write: jobs => operations.write(command.operationId, jobs.map((job): ActivationReceiptRow => {
                const row = rowsByPreset.get(job.presetId)!;
                return { ...row, activationId: job.id, state: job.id === row.activationId ? 'queued' : 'existing' };
              })),
            }));
          }
        } finally {
          operations.finish(command.operationId);
        }
        return { jobs: accepted, receipt: operations.get(command.operationId) };
      },
    }),

    activationCancel: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        const job = queue.list().find(item => item.id === command.activationId);
        if (!job) throw new EngineCommandError('COMMAND_FAILED', 'Activación no encontrada.', 409);
        if (job.status === 'cancelled') return { job };
        if (job.status !== 'queued') {
          throw new EngineCommandError('COMMAND_CONFLICT', 'La activación ya comenzó; detén el robot cuando aparezca su ejecución.', 409);
        }
        return { job: queue.cancel(job.id) };
      },
    }),

    activationCloseMissing: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        if (!operations) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cerrar operaciones ausentes.');
        return { receipt: operations.closeMissing(command.operationId) };
      },
    }),

    afterSaleArm: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        if (!afterSaleStarts) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite armar la espera de venta.');
        const preset = presetOrFail(command.presetId);
        if ((preset.revision ?? 0) !== command.expectedRevision) {
          throw new EngineCommandError('VERSION_CONFLICT', 'La configuración del robot cambió mientras se preparaba la espera.', 409);
        }
        const armed = afterSaleStarts.arm(command.positionId, command.presetId, {
          activationId: command.operationId, write: () => {},
        });
        return {
          presetId: command.presetId, positionId: command.positionId, activationId: command.operationId,
          armedAt: armed.afterSale?.armedAt,
        };
      },
    }),

    afterSaleCancel: command => {
      let beforeActivationId: string | null = null;
      try { beforeActivationId = store.preset(command.presetId).afterSale?.activationId ?? null; } catch { /* effect reports it */ }
      return execute({
        command, payload: commandPayload(command), snapshot: { beforeActivationId }, safeRetry: true,
        effect: async () => {
          if (!afterSaleStarts) throw new EngineCommandError('UNSUPPORTED_COMMAND', 'El motor no admite cancelar la espera de venta.');
          const preset = presetOrFail(command.presetId);
          if ((preset.revision ?? 0) !== command.expectedRevision) {
            throw new EngineCommandError('VERSION_CONFLICT', 'La configuración del robot cambió mientras se preparaba la cancelación.', 409);
          }
          const cancelledActivationId = preset.afterSale?.activationId ?? beforeActivationId;
          afterSaleStarts.cancel(command.presetId);
          return { presetId: command.presetId, cancelledActivationId };
        },
      });
    },

    protectionPause: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        const bot = store.findBot(command.botId);
        if (!bot) throw new EngineCommandError('COMMAND_FAILED', 'Posición no encontrada.', 409);
        if (bot.environment !== scope.environment) throw new EngineCommandError('OUT_OF_SCOPE', 'La posición pertenece a otro entorno.', 403);
        const updated = await runtime.botEngine(command.botId).pauseProtection(command.botId);
        return { botId: command.botId, paused: true, status: updated.status };
      },
    }),

    botReprotect: command => {
      const beforeExitClientId = store.findBot(command.botId)?.exitClientId ?? null;
      return execute({
        command, payload: commandPayload(command), snapshot: { beforeExitClientId }, safeRetry: false,
        effect: async () => {
          const bot = store.findBot(command.botId);
          if (!bot) throw new EngineCommandError('COMMAND_FAILED', 'Posición no encontrada.', 409);
          if (bot.environment !== scope.environment) throw new EngineCommandError('OUT_OF_SCOPE', 'La posición pertenece a otro entorno.', 403);
          requireRealApproval(command, 'engine.bot.reprotect', botReprotectApprovalParams({
            operationId: command.operationId, botId: command.botId,
          }), command.approvalId);
          const updated = await runtime.botEngine(command.botId).reprotect(command.botId);
          return reprotectSummary(updated, command.operationId);
        },
      });
    },

    resumeEntries: command => execute({
      command, payload: commandPayload(command), safeRetry: true,
      effect: async () => {
        requireRealApproval(command, 'engine.entry.resume', entryResumeApprovalParams(command), command.approvalId);
        const current = entryControlState(store);
        if (command.expectedVersion !== current.version) {
          throw new EngineCommandError('VERSION_CONFLICT', 'La pausa de entradas cambió mientras se preparaba el comando. Consulta el estado y reintenta con la versión actual.', 409);
        }
        const written = writeEntryPause(store, false, { by: command.actor.userId });
        queue.resume();
        afterSaleStarts?.tick();
        return pauseResult(written, command.operationId);
      },
    }),

    protectionCreate: command => execute({
      command, payload: commandPayload(command), safeRetry: false,
      effect: async () => {
        const profile = stopProfileOrFail(command.profileId);
        if (command.repeatPresetId) {
          const repeat = presetOrFail(command.repeatPresetId);
          if (repeat.environment !== scope.environment) {
            throw new EngineCommandError('OUT_OF_SCOPE', 'El robot de repetición pertenece a otro entorno.', 403);
          }
          if (command.expectedRepeatRevision === undefined || command.expectedRepeatRevision !== (repeat.revision ?? 0)) {
            throw new EngineCommandError('VERSION_CONFLICT', 'La configuración de la repetición cambió; vuelve a confirmar esa versión.', 409);
          }
        }
        requireRealApproval(command, 'engine.protection.create', protectionCreateApprovalParams(command), command.approvalId);
        const engine = runtime.get(scope.environment);
        const protect = () => engine.addManualProtection({
          symbol: command.symbol, buyOrderId: command.buyOrderId, profile,
          ...(command.existingExitId !== undefined ? { existingExitId: command.existingExitId } : {}),
          ...(command.initialStop !== undefined ? { initialStop: command.initialStop } : {}),
          ...(command.initialStopPercent !== undefined ? { initialStopPercent: command.initialStopPercent } : {}),
          ...(command.acceptExistingQuantity !== undefined ? { acceptExistingQuantity: command.acceptExistingQuantity } : {}),
          ...(command.replaceExistingExit !== undefined ? { replaceExistingExit: command.replaceExistingExit } : {}),
        });
        const result = afterSaleStarts
          ? await afterSaleStarts.protectAndArm(scope.environment, command.symbol, command.repeatPresetId, protect)
          : await protect();
        const manualResult = result as Bot & {
          repeatAfterSaleStart?: { presetId: string; sortOrder: number }; repeatAfterSaleError?: string;
        };
        return protectionSummary(manualResult, command.operationId, manualResult);
      },
    }),

    protectionResume: command => {
      const before = store.findBot(command.botId);
      return execute({
        command, payload: commandPayload(command), safeRetry: false,
        snapshot: {
          beforeExitClientId: before?.exitClientId ?? null,
          beforeUserPaused: before?.stopProtection?.userPaused ?? false,
          beforeResumedAfterStop: before?.stopProtection?.resumedAfterStop ?? false,
        },
        effect: async () => {
          const bot = store.findBot(command.botId);
          if (!bot) throw new EngineCommandError('COMMAND_FAILED', 'Posición no encontrada.', 409);
          if (bot.environment !== scope.environment) throw new EngineCommandError('OUT_OF_SCOPE', 'La posición pertenece a otro entorno.', 403);
          const profile = command.profileId ? stopProfileOrFail(command.profileId) : undefined;
          requireRealApproval(command, 'engine.protection.resume', protectionResumeApprovalParams(command), command.approvalId);
          const updated = await runtime.botEngine(command.botId).resumeProtection(command.botId, {
            profile,
            ...(command.existingExitId !== undefined ? { existingExitId: command.existingExitId } : {}),
            ...(command.initialStop !== undefined ? { initialStop: command.initialStop } : {}),
            ...(command.initialStopPercent !== undefined ? { initialStopPercent: command.initialStopPercent } : {}),
            ...(command.acceptExistingQuantity !== undefined ? { acceptExistingQuantity: command.acceptExistingQuantity } : {}),
            ...(command.replaceExistingExit !== undefined ? { replaceExistingExit: command.replaceExistingExit } : {}),
          });
          return { ...reprotectSummary(updated, command.operationId), paused: false };
        },
      });
    },

    presetWrite: command => {
      let existedBefore = false;
      try { store.preset(command.presetId); existedBefore = true; } catch { existedBefore = false; }
      return execute({
        command, payload: commandPayload(command), snapshot: { existedBefore }, safeRetry: true,
        effect: async () => {
          requireRealApproval(command, 'engine.preset.write', presetWriteApprovalParams(command), command.approvalId);
          let existing: RobotPreset | undefined;
          try { existing = store.preset(command.presetId); } catch { existing = undefined; }
          if (existing) {
            if (existing.environment !== scope.environment) {
              throw new EngineCommandError('OUT_OF_SCOPE', 'La configuración pertenece a otro entorno.', 403);
            }
            if ((existing.revision ?? 0) !== command.expectedRevision) {
              throw new EngineCommandError('VERSION_CONFLICT', 'La configuración del robot cambió mientras se preparaba el comando.', 409);
            }
            if (existing.afterSale) {
              throw new EngineCommandError('COMMAND_FAILED', 'Este robot espera una venta vinculada; cancela la espera antes de editarlo.', 409);
            }
            if (queue.pending(command.presetId)) {
              throw new EngineCommandError('COMMAND_FAILED', 'Este robot tiene una activación en cola; cancélala antes de editarlo.', 409);
            }
            const saved = store.updatePreset(command.presetId, fresh => ({
              ...fresh,
              config: storedPresetConfig(command.config),
              ...(command.sortOrder !== undefined ? { sortOrder: command.sortOrder } : {}),
              ...(command.loopEnabled !== undefined ? { loopEnabled: command.loopEnabled } : {}),
            }), { expectedRevision: command.expectedRevision, bumpRevision: true });
            return {
              presetId: saved.id, revision: saved.revision ?? 0, updatedAt: saved.updatedAt,
              environment: saved.environment, created: false,
            };
          }
          if (command.expectedRevision !== 0) {
            throw new EngineCommandError('VERSION_CONFLICT', 'Una configuración nueva exige la versión esperada 0.', 409);
          }
          const at = new Date(now()).toISOString();
          const saved = store.createPreset({
            id: command.presetId,
            sortOrder: command.sortOrder ?? (store.presets().reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1),
            environment: scope.environment,
            config: storedPresetConfig(command.config),
            revision: 0,
            ...(command.loopEnabled !== undefined ? { loopEnabled: command.loopEnabled } : {}),
            createdAt: at, updatedAt: at,
          });
          return {
            presetId: saved.id, revision: saved.revision ?? 0, updatedAt: saved.updatedAt,
            environment: saved.environment, created: true,
          };
        },
      });
    },

    credentialsRotate: command => execute({
      command, payload: commandPayload(command), safeRetry: false,
      digestExtra: { secretDigest: credentialSecretDigest(command.apiKey, command.apiSecret) },
      effect: async () => {
        if (scope.environment === 'demo') {
          throw new EngineCommandError('COMMAND_FAILED', 'Demo no admite rotación de credenciales de Binance.', 409);
        }
        const environment = scope.environment;
        const params = credentialsRotateApprovalParams({
          operationId: command.operationId, environment,
          expectedVersion: command.expectedVersion,
          apiKeyFingerprint: credentialApiKeyFingerprint(command.apiKey),
        });
        if (!verifyExactContentApproval(store, {
          approvalId: command.approvalId, action: 'credentials.rotate', params,
          context: approvalContext(command),
        })) {
          throw new EngineCommandError('APPROVAL_REQUIRED', 'La rotación exige una confirmación verificada sobre su contenido exacto (sin el secreto).', 403);
        }
        await runtime.save(
          { environment, apiKey: command.apiKey, apiSecret: command.apiSecret },
          { expectedVersion: command.expectedVersion },
        );
        const credentialVersion = currentCredentialVersion(environment);
        return {
          environment, rotated: true,
          ...(credentialVersion !== undefined ? { credentialVersion } : {}),
        };
      },
    }),
  };
}

/**
 * Queue runner for the separated engine, mirroring app.ts playPreset for an
 * already-prepared preset. Recovery by request id is checked first: a bot
 * persisted for this id is returned, never re-created.
 */
export function createEngineActivationRunner(deps: {
  store: Store; runtime: Runtime; queue?: () => ActivationQueue;
}): (preset: RobotPreset, requestId: string, startDeadlineAt?: string) => Promise<Bot> {
  const { store, runtime } = deps;
  return async (preset, requestId, startDeadlineAt) => {
    const recovered = store.findBot(requestId);
    if (recovered) return recovered;
    const fresh = store.preset(preset.id);
    if(fresh.config.marketStrategy||preset.config.marketStrategy)throw new Error('La cola del motor separado no admite estrategias.');
    const waiting = fresh.afterSale;
    if (waiting && waiting.activationId !== requestId) {
      throw new Error('Este robot espera la venta de una compra manual. Cancela la espera antes de otro Play');
    }
    const pending = deps.queue?.().pending(preset.id);
    if (pending && pending.id !== requestId) throw new Error('Este robot ya tiene una activación en cola');
    if (fresh.loopEnabled || store.liveBots().some(bot => bot.presetId === preset.id && isActiveRun(bot))) {
      throw new Error('Este robot ya tiene una ejecución o repetición activa; detén el robot antes de otro Play');
    }
    store.event(preset.id, 'PRESET_PLAY_REQUESTED');
    if (fresh.config.loop) {
      store.updatePresetState(preset.id, current => ({
        ...current, loopEnabled: true, loopStartingActivationId: requestId,
        loopRetryAt: undefined, loopRetryCount: undefined, loopError: undefined,
      }), 'ROBOT_LOOP_ENABLED');
    }
    try {
      return await runtime.get(fresh.environment).create(
        configSchema.parse(withoutInactiveRise(preset.config)), requestId, preset.id, undefined, undefined, startDeadlineAt,
      );
    } catch (error) {
      if (fresh.config.loop && !store.findBot(requestId)) {
        try {
          store.updatePresetState(preset.id, current => current.loopStartingActivationId === requestId
            ? { ...current, loopEnabled: false, loopStartingActivationId: undefined } : current, 'ROBOT_LOOP_START_FAILED');
        } catch { /* preset may be gone */ }
      }
      store.event(preset.id, 'PRESET_PLAY_FAILED');
      throw error;
    }
  };
}

export interface RollbackReadiness {
  ok: boolean;
  reasons: string[];
  uncertainOperations: number;
  uncertainEntries: number;
}

/**
 * Rollback gate (M46 point 4): reverting drains first (the caller stops the
 * units), then this verifies single ownership was credited by the caller,
 * database schema compatibility with this build, and the absence of uncertain
 * operations/entries. When it cannot be credited, entries stay paused and
 * the caller must escalate — prepareRollback applies that pause itself.
 */
export function assessRollbackReadiness(store: Store, options: { lockOwned?: boolean } = {}): RollbackReadiness {
  const reasons: string[] = [];
  if (options.lockOwned === false) reasons.push('No se acredita la propiedad única de la instancia.');
  const configVersion = store.get<number>('robot_config_version') ?? 0;
  const typeVersion = store.get<number>('robot_type_version') ?? 0;
  const profileVersion = store.get<number>('profile_schema_version') ?? 0;
  if (configVersion > CURRENT_ROBOT_CONFIG_VERSION || typeVersion > CURRENT_ROBOT_TYPE_VERSION ||
    profileVersion > CURRENT_PROFILE_SCHEMA_VERSION) {
    reasons.push('La base operativa usa un esquema más nuevo que esta versión; la reversión no es compatible.');
  }
  const journal = new EngineCommandJournal(store);
  const uncertainOperations = journal.listUncertain().length;
  if (uncertainOperations > 0) reasons.push(`Hay ${uncertainOperations} operación(es) del motor sin resultado acreditado.`);
  const uncertainEntries = store.liveBots().filter(bot => bot.entrySubmitted && !bot.buyCost &&
    (!bot.entryOrder || !['FILLED', 'CANCELED', 'REJECTED', 'EXPIRED', 'EXPIRED_IN_MATCH'].includes(bot.entryOrder.status))).length;
  if (uncertainEntries > 0) reasons.push(`Hay ${uncertainEntries} entrada(s) enviadas sin recibo acreditado.`);
  return { ok: reasons.length === 0, reasons, uncertainOperations, uncertainEntries };
}

export function prepareRollback(store: Store, options: { lockOwned?: boolean } = {}): RollbackReadiness {
  const readiness = assessRollbackReadiness(store, options);
  if (!readiness.ok) {
    try {
      setEntryPause(store, true, {
        by: 'rollback',
        reason: 'Reversión no acreditada: entradas pausadas hasta verificar propiedad única, compatibilidad de base y estado de órdenes.',
      });
    } catch { /* escalation path reports the reasons regardless */ }
  }
  return readiness;
}
