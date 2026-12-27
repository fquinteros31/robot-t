import type { Store } from './store';

export const ENTRY_PAUSE_KEY = 'entry-pause';

export interface EntryPauseState {
  paused: boolean;
  reason?: string;
  at?: string;
  by?: string;
}

export class EntryPauseError extends Error {
  readonly code = 'ENTRY_PAUSED';
  readonly status = 423;
  constructor(message = 'Las entradas nuevas están pausadas. Las salidas y protecciones continúan; reanuda con verificación cuando quieras volver a operar.') {
    super(message);
  }
}

export function isEntryPauseError(error: unknown): error is EntryPauseError {
  return error instanceof EntryPauseError || (error instanceof Error && (error as { code?: unknown }).code === 'ENTRY_PAUSED');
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

export function entriesPaused(store: Pick<Store, 'get'>): boolean {
  return entryPauseState(store).paused;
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

export function assertEntriesAllowed(store: Pick<Store, 'get'>): void {
  if (entriesPaused(store)) throw new EntryPauseError();
}
