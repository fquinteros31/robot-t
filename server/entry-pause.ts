import type { Store } from './store';

export const ENTRY_PAUSE_KEY = 'entry-pause';
export const INSTALLATION_ACCREDITATION_KEY = 'installation-accreditation';
export const POLICY_CONFIRMATION_PENDING_KEY = 'policy-confirmation-pending';

export interface EntryPauseState {
  paused: boolean;
  reason?: string;
  at?: string;
  by?: string;
}

export class EntryPauseError extends Error {
  readonly code: string;
  readonly status = 423;
  constructor(message = 'Las entradas nuevas están pausadas. Las salidas y protecciones continúan; reanuda con verificación cuando quieras volver a operar.', code = 'ENTRY_PAUSED') {
    super(message);
    this.code = code;
  }
}

/** Bloqueo de admisión distinto de la pausa manual (instalación o política pendiente). */
export class AdmissionBlockedError extends EntryPauseError {
  constructor(code: 'INSTALLATION_BLOCKED' | 'POLICY_CONFIRMATION_PENDING', message: string) {
    super(message, code);
  }
}

export function isEntryPauseError(error: unknown): error is EntryPauseError {
  return error instanceof EntryPauseError || (error instanceof Error && (error as { code?: unknown }).code === 'ENTRY_PAUSED');
}

export function isAdmissionBlockedError(error: unknown): error is AdmissionBlockedError {
  return error instanceof AdmissionBlockedError
    || (error instanceof Error && ['INSTALLATION_BLOCKED', 'POLICY_CONFIRMATION_PENDING'].includes((error as { code?: unknown }).code as string));
}

export function entryPauseState(store: Pick<Store, 'get'>): EntryPauseState {
  const value = store.get<unknown>(ENTRY_PAUSE_KEY);
  if (value === undefined || value === null) return { paused: false };
  if (typeof value !== 'object' || Array.isArray(value) || typeof (value as { paused?: unknown }).paused !== 'boolean') {
    return { paused: true, reason: 'El estado de pausa no se pudo leer; reanuda explícitamente para volver a habilitar entradas.' };
  }
  const raw = value as Record<string, unknown>;
  return {
    paused: raw.paused === true,
    ...(typeof raw.reason === 'string' && raw.reason ? { reason: raw.reason } : {}),
    ...(typeof raw.at === 'string' && raw.at ? { at: raw.at } : {}),
    ...(typeof raw.by === 'string' && raw.by ? { by: raw.by } : {}),
  };
}

export function setEntryPause(store: Store, paused: boolean, details: { reason?: string; by?: string; now?: number } = {}): EntryPauseState {
  const at = new Date(details.now ?? Date.now()).toISOString();
  const state: EntryPauseState = paused
    ? { paused: true, at, reason: details.reason?.trim().slice(0, 300) || 'Pausa de emergencia de nuevas entradas', ...(details.by ? { by: details.by } : {}) }
    : { paused: false, at, ...(details.by ? { by: details.by } : {}) };
  store.transaction(() => {
    store.set(ENTRY_PAUSE_KEY, state);
    store.event(null, paused ? 'ENTRY_PAUSE_ENABLED' : 'ENTRY_PAUSE_DISABLED', { at, reason: state.reason, by: details.by });
  });
  return state;
}

export interface InstallationAccreditationState {
  blocked: boolean;
  reason?: string;
  at?: string;
  source?: string;
  checkedAt?: string;
  expiresAt?: string;
}

export interface PolicyConfirmationState {
  pending: boolean;
  reason?: string;
  at?: string;
}

const INSTALLATION_UNREADABLE_REASON = 'La acreditación de la instalación no se pudo leer; revisa la instalación antes de operar.';
const INSTALLATION_EXPIRED_REASON = 'La acreditación de la instalación venció; renueva la evidencia de la instalación antes de operar.';
const POLICY_UNREADABLE_REASON = 'La confirmación de la política no se pudo leer; confírmala con tu llave para volver a operar.';

function recordState<T>(store: Pick<Store, 'get'>, key: string): Record<string, unknown> | undefined | null {
  const value = store.get<unknown>(key);
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** Estado guardado de la acreditación; null cuando el registro está dañado. */
export function installationAccreditationState(store: Pick<Store, 'get'>): InstallationAccreditationState | null {
  const raw = recordState(store, INSTALLATION_ACCREDITATION_KEY);
  if (raw === undefined) return { blocked: false };
  if (raw === null || typeof raw.blocked !== 'boolean') return null;
  return {
    blocked: raw.blocked,
    ...(textOf(raw.reason) ? { reason: textOf(raw.reason) } : {}),
    ...(textOf(raw.at) ? { at: textOf(raw.at) } : {}),
    ...(textOf(raw.source) ? { source: textOf(raw.source) } : {}),
    ...(textOf(raw.checkedAt) ? { checkedAt: textOf(raw.checkedAt) } : {}),
    ...(textOf(raw.expiresAt) ? { expiresAt: textOf(raw.expiresAt) } : {}),
  };
}

export function policyConfirmationState(store: Pick<Store, 'get'>): PolicyConfirmationState | null {
  const raw = recordState(store, POLICY_CONFIRMATION_PENDING_KEY);
  if (raw === undefined) return { pending: false };
  if (raw === null || typeof raw.pending !== 'boolean') return null;
  return {
    pending: raw.pending,
    ...(textOf(raw.reason) ? { reason: textOf(raw.reason) } : {}),
    ...(textOf(raw.at) ? { at: textOf(raw.at) } : {}),
  };
}

function writeAdmissionState(store: Store, key: string, next: object, eventKind: string, event: Record<string, unknown>): void {
  const current = store.get<unknown>(key);
  if (JSON.stringify(current ?? null) === JSON.stringify(next)) return;
  store.transaction(() => {
    store.set(key, next);
    store.event(null, eventKind, event);
  });
}

export function setInstallationBlocked(store: Store, details: { reason?: string; source?: string; now?: number } = {}): InstallationAccreditationState {
  const at = new Date(details.now ?? Date.now()).toISOString();
  const state: InstallationAccreditationState = {
    blocked: true, at,
    reason: details.reason?.trim().slice(0, 300) || 'La instalación no está acreditada para recibir entradas.',
    ...(details.source ? { source: details.source } : {}),
  };
  writeAdmissionState(store, INSTALLATION_ACCREDITATION_KEY, state, 'INSTALLATION_BLOCKED', { at, reason: state.reason, source: state.source });
  return state;
}

export function setInstallationAccredited(store: Store, details: { checkedAt?: string; expiresAt?: string; source?: string; now?: number } = {}): InstallationAccreditationState {
  const at = new Date(details.now ?? Date.now()).toISOString();
  const state: InstallationAccreditationState = {
    blocked: false, at,
    ...(details.checkedAt ? { checkedAt: details.checkedAt } : {}),
    ...(details.expiresAt ? { expiresAt: details.expiresAt } : {}),
    ...(details.source ? { source: details.source } : {}),
  };
  writeAdmissionState(store, INSTALLATION_ACCREDITATION_KEY, state, 'INSTALLATION_ACCREDITED', { at, checkedAt: state.checkedAt, expiresAt: state.expiresAt, source: state.source });
  return state;
}

export function setPolicyConfirmationPending(store: Store, details: { reason?: string; now?: number } = {}): PolicyConfirmationState {
  const at = new Date(details.now ?? Date.now()).toISOString();
  const state: PolicyConfirmationState = {
    pending: true, at,
    reason: details.reason?.trim().slice(0, 300) || 'Confirma con tu llave la reanudación tras revisar la política vigente.',
  };
  writeAdmissionState(store, POLICY_CONFIRMATION_PENDING_KEY, state, 'POLICY_CONFIRMATION_PENDING', { at, reason: state.reason });
  return state;
}

export function clearPolicyConfirmationPending(store: Store, details: { now?: number } = {}): PolicyConfirmationState {
  const at = new Date(details.now ?? Date.now()).toISOString();
  const state: PolicyConfirmationState = { pending: false, at };
  writeAdmissionState(store, POLICY_CONFIRMATION_PENDING_KEY, state, 'POLICY_CONFIRMATION_CLEARED', { at });
  return state;
}

export interface EffectiveAdmission {
  admitted: boolean;
  manualPaused: boolean;
  policyPending: boolean;
  installationBlocked: boolean;
  code: 'ENTRY_PAUSED' | 'INSTALLATION_BLOCKED' | 'POLICY_CONFIRMATION_PENDING';
  reason: string;
  at?: string;
}

/**
 * Única consulta de admisión efectiva. Combina tres bloqueos independientes:
 * la pausa manual del operador, la confirmación de política pendiente y la
 * acreditación de la instalación. Las pausas heredadas con actor
 * `startup-lock` cuentan como bloqueo de instalación y las de actor `vps`
 * como política pendiente, para no perder bloqueos escritos por versiones
 * anteriores. Sin registro de instalación (ensayo local) no hay bloqueo.
 */
export function effectiveAdmission(store: Pick<Store, 'get'>, now: number = Date.now()): EffectiveAdmission {
  const rawPause = entryPauseState(store);
  const legacyInstallation = rawPause.paused && rawPause.by === 'startup-lock';
  const legacyPolicy = rawPause.paused && rawPause.by === 'vps';
  const manualPaused = rawPause.paused && !legacyInstallation && !legacyPolicy;

  const accreditation = installationAccreditationState(store);
  let installationBlocked = accreditation === null || accreditation.blocked || legacyInstallation;
  let installationReason: string | undefined;
  let installationAt: string | undefined;
  if (accreditation === null) {
    installationReason = INSTALLATION_UNREADABLE_REASON;
  } else if (accreditation.blocked) {
    installationReason = accreditation.reason;
    installationAt = accreditation.at;
  } else if (accreditation.expiresAt) {
    const expiresAt = Date.parse(accreditation.expiresAt);
    if (!Number.isFinite(expiresAt)) installationBlocked = true;
    else if (expiresAt <= now) installationBlocked = true;
    if (installationBlocked) {
      installationReason = INSTALLATION_EXPIRED_REASON;
      installationAt = accreditation.expiresAt;
    }
  }
  if (legacyInstallation && !installationReason) {
    installationReason = rawPause.reason;
    installationAt = rawPause.at;
  }

  const policy = policyConfirmationState(store);
  const policyPending = policy === null || policy.pending || legacyPolicy;
  const policyReason = policy === null ? POLICY_UNREADABLE_REASON : (policy.pending ? policy.reason : undefined) ?? (legacyPolicy ? rawPause.reason : undefined);
  const policyAt = policy?.pending ? policy.at : legacyPolicy ? rawPause.at : undefined;

  if (installationBlocked) {
    return { admitted: false, manualPaused, policyPending, installationBlocked: true, code: 'INSTALLATION_BLOCKED', reason: installationReason ?? 'La instalación no está acreditada para recibir entradas.', at: installationAt };
  }
  if (policyPending) {
    return { admitted: false, manualPaused, policyPending: true, installationBlocked: false, code: 'POLICY_CONFIRMATION_PENDING', reason: policyReason ?? 'Confirma con tu llave la reanudación tras revisar la política vigente.', at: policyAt };
  }
  return {
    admitted: !manualPaused, manualPaused, policyPending: false, installationBlocked: false, code: 'ENTRY_PAUSED',
    reason: rawPause.reason ?? 'Las entradas nuevas están pausadas.',
    ...(rawPause.at ? { at: rawPause.at } : {}),
  };
}

/**
 * Admisión efectiva para todos los puntos de entrada. Sustituye a la antigua
 * lectura exclusiva de la pausa manual: cualquier bloqueo (instalación,
 * política pendiente o pausa manual) impide enviar entradas nuevas.
 */
export function entriesPaused(store: Pick<Store, 'get'>, now?: number): boolean {
  return !effectiveAdmission(store, now).admitted;
}

export function assertEntriesAllowed(store: Pick<Store, 'get'>, now?: number): void {
  const admission = effectiveAdmission(store, now);
  if (admission.admitted) return;
  if (admission.installationBlocked) throw new AdmissionBlockedError('INSTALLATION_BLOCKED', admission.reason);
  if (admission.policyPending) throw new AdmissionBlockedError('POLICY_CONFIRMATION_PENDING', admission.reason);
  throw new EntryPauseError();
}

/**
 * Reanudación explícita del operador: levanta solo la pausa manual y la
 * confirmación de política pendiente. Nunca elimina un bloqueo de
 * instalación (incluida una pausa heredada del arranque). Devuelve la
 * admisión efectiva resultante para que la API informe si se puede operar.
 */
export function resumeEntries(store: Store, details: { by?: string; now?: number } = {}): EffectiveAdmission {
  const raw = entryPauseState(store);
  if (!(raw.paused && raw.by === 'startup-lock')) {
    setEntryPause(store, false, { by: details.by, now: details.now });
  }
  clearPolicyConfirmationPending(store, { now: details.now });
  return effectiveAdmission(store, details.now);
}

/** Vista pública segura: solo estado, motivo y hora de cada bloqueo. */
export function publicAdmissionState(store: Pick<Store, 'get'>, now?: number) {
  const admission = effectiveAdmission(store, now);
  const rawPause = entryPauseState(store);
  const accreditation = installationAccreditationState(store);
  const paused = admission.manualPaused || admission.policyPending;
  const reason = admission.manualPaused ? rawPause.reason : admission.policyPending ? admission.reason : admission.installationBlocked ? admission.reason : undefined;
  const at = admission.manualPaused ? rawPause.at : admission.policyPending ? admission.at : admission.installationBlocked ? admission.at : undefined;
  return {
    paused,
    ...(reason ? { reason } : {}),
    ...(at ? { at } : {}),
    manualPaused: admission.manualPaused,
    policyPending: admission.policyPending,
    ...(admission.policyPending && admission.reason ? { policyReason: admission.reason } : {}),
    ...(admission.policyPending && admission.at ? { policyAt: admission.at } : {}),
    installationBlocked: admission.installationBlocked,
    ...(admission.installationBlocked && admission.reason ? { installationReason: admission.reason } : {}),
    ...(admission.installationBlocked && admission.at ? { installationAt: admission.at } : {}),
    admitted: admission.admitted,
    ...(accreditation?.checkedAt ? { installationCheckedAt: accreditation.checkedAt } : {}),
  };
}
