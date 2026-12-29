import type { Environment } from './types';

/**
 * M42: contrato público de `GET /api/system` consumido por Estado y copias.
 *
 * Adaptador runtime en el borde de consumo: exige los campos críticos que la
 * vista usa sin guarda y normaliza el resto campo a campo, descartando lo
 * desconocido (nombres de archivo de respaldo, rutas y otros internos).
 * Devuelve null cuando el cuerpo no permite interpretar el diagnóstico;
 * en ese caso la vista conserva los datos anteriores y avisa.
 */
export interface PublicEnvironmentHealth {
  environment: Environment;
  configured: boolean;
  engineReady: boolean;
  stream: string;
  streamUpdatedAt?: string;
  streamAgeMs?: number;
  lastReconcileAt?: string;
  lastReconcileOk?: boolean;
  lastReconcileError?: string;
  lastReconcileDurationMs?: number;
  lastBalanceAt?: string;
  lastBalanceError?: string;
  lastBalancePending?: boolean;
  readsPaused: boolean;
  pauseReason?: string;
  pendingJobs: number;
  unconfirmedSales: number;
}

/**
 * M49: las cuatro marcas de copia que nunca deben confundirse. La etiqueta de
 * restauración la fija el adaptador según el estado (nunca texto libre del
 * payload), y solo se aceptan fechas parseables; todo lo demás se descarta.
 */
export interface PublicBackupMarks {
  localVerifiedAt?: string;
  localVerifiedOk: boolean;
  externalUploadAt?: string;
  externalUploadOk: boolean;
  rehearsedAt?: string;
  rehearsalProven: boolean;
  rehearsalStatus: 'proven' | 'pending-or-failed';
  rehearsalLabel: string;
  lastAlertDeliveredAt?: string;
}

export interface PublicInstallationStatus {
  status: 'accredited' | 'blocked';
  admitted: boolean;
  reason?: string;
  at?: string;
  checkedAt?: string;
  policyPending: boolean;
  policyReason?: string;
  policyAt?: string;
}

export interface PublicSystemStatus {
  installation?: PublicInstallationStatus;
  activationQueueFaulted?: boolean;
  telegram?: { counts: Record<string, number>; pending?: number; last?: { status: string; reason: string; at: number } };
  mode: string;
  uptimeSeconds: number;
  environment: Environment;
  stream: string;
  denied: Environment[];
  priority: { paused: boolean; reason?: string };
  eventLoop: { maxMs: number; p99Ms: number; utilization: number };
  server?: { responding: boolean; time?: string };
  environments?: PublicEnvironmentHealth[];
  storage: {
    running: boolean;
    deferred: boolean;
    deferredAt?: string;
    deferredReason?: string;
    error?: string;
    count: number;
    databaseBytes: number;
    walBytes: number;
    freeBytes: number;
    last?: { time: number; auto: boolean };
    checkpoint?: { log: number; checkpointed: number };
    verification?: { at: string; integrityOk: boolean; logicalOk: boolean; problems: Array<{ code: string; message: string }> };
    rehearsal?: { at?: string; ok?: boolean; code?: string; keyStatus?: string };
    backupMarks?: PublicBackupMarks;
  };
}

const ENVIRONMENTS: ReadonlySet<string> = new Set(['demo', 'testnet', 'real']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}
function environment(value: unknown): Environment | undefined {
  return typeof value === 'string' && ENVIRONMENTS.has(value) ? value as Environment : undefined;
}

function decodeEnvironmentHealth(value: unknown): PublicEnvironmentHealth | undefined {
  if (!isRecord(value)) return undefined;
  const env = environment(value.environment);
  if (!env || typeof value.configured !== 'boolean' || typeof value.engineReady !== 'boolean'
    || typeof value.stream !== 'string' || typeof value.readsPaused !== 'boolean') return undefined;
  const pendingJobs = nonNegativeInt(value.pendingJobs);
  const unconfirmedSales = nonNegativeInt(value.unconfirmedSales);
  if (pendingJobs === undefined || unconfirmedSales === undefined) return undefined;
  const streamUpdatedAt = text(value.streamUpdatedAt);
  const lastReconcileAt = text(value.lastReconcileAt);
  const lastBalanceAt = text(value.lastBalanceAt);
  const streamAgeMs = finiteNumber(value.streamAgeMs);
  const lastReconcileDurationMs = finiteNumber(value.lastReconcileDurationMs);
  return {
    environment: env,
    configured: value.configured,
    engineReady: value.engineReady,
    stream: value.stream,
    ...(streamUpdatedAt ? { streamUpdatedAt } : {}),
    ...(streamAgeMs !== undefined && streamAgeMs >= 0 ? { streamAgeMs } : {}),
    ...(lastReconcileAt ? { lastReconcileAt } : {}),
    ...(typeof value.lastReconcileOk === 'boolean' ? { lastReconcileOk: value.lastReconcileOk } : {}),
    ...(text(value.lastReconcileError) ? { lastReconcileError: text(value.lastReconcileError) } : {}),
    ...(lastReconcileDurationMs !== undefined && lastReconcileDurationMs >= 0 ? { lastReconcileDurationMs } : {}),
    ...(lastBalanceAt ? { lastBalanceAt } : {}),
    ...(text(value.lastBalanceError) ? { lastBalanceError: text(value.lastBalanceError) } : {}),
    ...(typeof value.lastBalancePending === 'boolean' ? { lastBalancePending: value.lastBalancePending } : {}),
    readsPaused: value.readsPaused,
    ...(text(value.pauseReason) ? { pauseReason: text(value.pauseReason) } : {}),
    pendingJobs,
    unconfirmedSales,
  };
}

function decodeBackupMarks(value: unknown): PublicBackupMarks | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.localVerifiedOk !== 'boolean' || typeof value.externalUploadOk !== 'boolean'
    || typeof value.rehearsalProven !== 'boolean') return undefined;
  if (value.rehearsalStatus !== 'proven' && value.rehearsalStatus !== 'pending-or-failed') return undefined;
  const dateField = (field: string) => {
    const parsed = text(value[field]);
    return parsed && Number.isFinite(Date.parse(parsed)) ? parsed : undefined;
  };
  const localVerifiedAt = dateField('localVerifiedAt');
  const externalUploadAt = dateField('externalUploadAt');
  const rehearsedAt = dateField('rehearsedAt');
  const lastAlertDeliveredAt = dateField('lastAlertDeliveredAt');
  // Both signals must agree: a proven label without the proven flag (or the
  // reverse) is normalized down to pending-or-failed, never up.
  const proven = value.rehearsalStatus === 'proven' && value.rehearsalProven === true;
  const status: PublicBackupMarks['rehearsalStatus'] = proven ? 'proven' : 'pending-or-failed';
  return {
    ...(localVerifiedAt ? { localVerifiedAt } : {}),
    localVerifiedOk: value.localVerifiedOk,
    ...(externalUploadAt ? { externalUploadAt } : {}),
    externalUploadOk: value.externalUploadOk,
    ...(rehearsedAt ? { rehearsedAt } : {}),
    rehearsalProven: proven,
    rehearsalStatus: status,
    rehearsalLabel: proven ? 'Restauración probada' : 'Restauración pendiente o fallida',
    ...(lastAlertDeliveredAt ? { lastAlertDeliveredAt } : {}),
  };
}

function decodeStorage(value: unknown): PublicSystemStatus['storage'] | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.running !== 'boolean' || typeof value.deferred !== 'boolean') return undefined;
  const count = nonNegativeInt(value.count);
  const databaseBytes = finiteNumber(value.databaseBytes);
  const walBytes = finiteNumber(value.walBytes);
  const freeBytes = finiteNumber(value.freeBytes);
  if (count === undefined || databaseBytes === undefined || databaseBytes < 0
    || walBytes === undefined || walBytes < 0 || freeBytes === undefined || freeBytes < 0) return undefined;
  let last: PublicSystemStatus['storage']['last'];
  if (isRecord(value.last)) {
    const time = finiteNumber(value.last.time);
    if (time !== undefined && typeof value.last.auto === 'boolean') last = { time, auto: value.last.auto };
  }
  let checkpoint: PublicSystemStatus['storage']['checkpoint'];
  if (isRecord(value.checkpoint)) {
    const log = finiteNumber(value.checkpoint.log);
    const checkpointed = finiteNumber(value.checkpoint.checkpointed);
    if (log !== undefined && checkpointed !== undefined) checkpoint = { log, checkpointed };
  }
  let verification: PublicSystemStatus['storage']['verification'];
  if (isRecord(value.verification)) {
    const at = text(value.verification.at);
    if (at && typeof value.verification.integrityOk === 'boolean' && typeof value.verification.logicalOk === 'boolean'
      && Array.isArray(value.verification.problems)) {
      const problems = value.verification.problems.flatMap(problem => isRecord(problem)
        && typeof problem.code === 'string' && typeof problem.message === 'string'
        ? [{ code: problem.code, message: problem.message }] : []);
      verification = { at, integrityOk: value.verification.integrityOk, logicalOk: value.verification.logicalOk, problems };
    }
  }
  let rehearsal: PublicSystemStatus['storage']['rehearsal'];
  if (isRecord(value.rehearsal)) {
    const candidate: NonNullable<PublicSystemStatus['storage']['rehearsal']> = {};
    const at = text(value.rehearsal.at);
    if (at) candidate.at = at;
    if (typeof value.rehearsal.ok === 'boolean') candidate.ok = value.rehearsal.ok;
    const code = text(value.rehearsal.code);
    if (code) candidate.code = code;
    const keyStatus = text(value.rehearsal.keyStatus);
    if (keyStatus) candidate.keyStatus = keyStatus;
    if (Object.keys(candidate).length) rehearsal = candidate;
  }
  const backupMarks = decodeBackupMarks(value.backupMarks);
  const deferredAt = text(value.deferredAt);
  const deferredReason = text(value.deferredReason);
  const error = text(value.error);
  return {
    running: value.running,
    deferred: value.deferred,
    ...(deferredAt ? { deferredAt } : {}),
    ...(deferredReason ? { deferredReason } : {}),
    ...(error ? { error } : {}),
    count,
    databaseBytes,
    walBytes,
    freeBytes,
    ...(last ? { last } : {}),
    ...(checkpoint ? { checkpoint } : {}),
    ...(verification ? { verification } : {}),
    ...(rehearsal ? { rehearsal } : {}),
    ...(backupMarks ? { backupMarks } : {}),
  };
}

function decodeTelegram(value: unknown): PublicSystemStatus['telegram'] {
  if (!isRecord(value)) return undefined;
  const counts: Record<string, number> = {};
  if (isRecord(value.counts)) {
    for (const [key, entry] of Object.entries(value.counts)) {
      const parsed = finiteNumber(entry);
      if (parsed !== undefined) counts[key] = parsed;
    }
  }
  const pending = nonNegativeInt(value.pending);
  let last: { status: string; reason: string; at: number } | undefined;
  if (isRecord(value.last) && typeof value.last.status === 'string' && typeof value.last.reason === 'string') {
    const at = finiteNumber(value.last.at);
    if (at !== undefined) last = { status: value.last.status, reason: value.last.reason, at };
  }
  return { counts, ...(pending !== undefined ? { pending } : {}), ...(last ? { last } : {}) };
}

function decodeInstallation(value: unknown): PublicInstallationStatus | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status !== 'accredited' && value.status !== 'blocked') return undefined;
  if (typeof value.admitted !== 'boolean' || typeof value.policyPending !== 'boolean') return undefined;
  const reason = text(value.reason);
  const at = text(value.at);
  const checkedAt = text(value.checkedAt);
  const policyReason = text(value.policyReason);
  const policyAt = text(value.policyAt);
  return {
    status: value.status, admitted: value.admitted,
    ...(reason ? { reason } : {}),
    ...(at && Number.isFinite(Date.parse(at)) ? { at } : {}),
    ...(checkedAt && Number.isFinite(Date.parse(checkedAt)) ? { checkedAt } : {}),
    policyPending: value.policyPending,
    ...(policyReason ? { policyReason } : {}),
    ...(policyAt && Number.isFinite(Date.parse(policyAt)) ? { policyAt } : {}),
  };
}

export function decodePublicSystemStatus(value: unknown): PublicSystemStatus | null {
  if (!isRecord(value)) return null;
  const mode = text(value.mode);
  const uptimeSeconds = finiteNumber(value.uptimeSeconds);
  const env = environment(value.environment);
  if (!mode || uptimeSeconds === undefined || uptimeSeconds < 0 || !env || typeof value.stream !== 'string') return null;
  if (!Array.isArray(value.denied)) return null;
  const denied = value.denied.flatMap(entry => {
    const parsed = environment(entry);
    return parsed ? [parsed] : [];
  });
  if (!isRecord(value.priority) || typeof value.priority.paused !== 'boolean') return null;
  if (!isRecord(value.eventLoop)) return null;
  const maxMs = finiteNumber(value.eventLoop.maxMs);
  const p99Ms = finiteNumber(value.eventLoop.p99Ms);
  const utilization = finiteNumber(value.eventLoop.utilization);
  if (maxMs === undefined || p99Ms === undefined || utilization === undefined) return null;
  const storage = decodeStorage(value.storage);
  if (!storage) return null;
  const priorityReason = text(value.priority.reason);
  let server: PublicSystemStatus['server'];
  if (isRecord(value.server) && typeof value.server.responding === 'boolean') {
    const time = text(value.server.time);
    server = { responding: value.server.responding, ...(time ? { time } : {}) };
  }
  const environments = Array.isArray(value.environments)
    ? value.environments.flatMap(entry => {
        const decoded = decodeEnvironmentHealth(entry);
        return decoded ? [decoded] : [];
      })
    : undefined;
  const telegram = decodeTelegram(value.telegram);
  const installation = decodeInstallation(value.installation);
  return {
    ...(installation ? { installation } : {}),
    ...(typeof value.activationQueueFaulted === 'boolean' ? { activationQueueFaulted: value.activationQueueFaulted } : {}),
    ...(telegram ? { telegram } : {}),
    mode,
    uptimeSeconds,
    environment: env,
    stream: value.stream,
    denied,
    priority: { paused: value.priority.paused, ...(priorityReason ? { reason: priorityReason } : {}) },
    eventLoop: { maxMs, p99Ms, utilization },
    ...(server ? { server } : {}),
    ...(environments ? { environments } : {}),
    storage,
  };
}
