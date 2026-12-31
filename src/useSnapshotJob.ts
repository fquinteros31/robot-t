import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SNAPSHOT_TERMINAL_STATUSES,
  decodeSnapshotJobResponse,
  decodeSnapshotProgress,
  decodeSnapshotResult,
  type SnapshotJobStatus,
  type SnapshotProgress,
  type SnapshotResult,
} from '../shared/snapshot-api';
import { api, subscribeClientSession } from './api';

const STORAGE_KEY = 'spot.market-snapshot-job';
const POLL_VISIBLE_MS = 1_500;
const POLL_HIDDEN_MS = 10_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface SnapshotJobError {
  message: string;
  code?: string;
  retryable: boolean;
}

export interface SnapshotJobIntent {
  requestId: string;
  symbol: string;
  save: boolean;
  extended?: boolean;
  asOf?: number;
}

export interface SnapshotJobOptions {
  profileKey: string;
  onResult?: (result: SnapshotResult, jobId: string) => void;
}

export interface SnapshotJobController {
  progress?: SnapshotProgress;
  pendingSymbol?: string;
  starting: boolean;
  active: boolean;
  cancelling: boolean;
  saving: boolean;
  error?: SnapshotJobError;
  notice?: string;
  saveError?: string;
  start: (symbol: string, save: boolean, extended?: boolean, asOf?: number) => void;
  cancel: () => void;
  retry: () => void;
  saveNow: (jobId: string) => Promise<SnapshotResult | null>;
  clearError: () => void;
  clearNotice: () => void;
  clearSaveError: () => void;
}

function isTerminal(status: SnapshotJobStatus): boolean {
  return SNAPSHOT_TERMINAL_STATUSES.includes(status);
}

function errorCode(reason: unknown): string | undefined {
  const code = (reason as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function errorStatus(reason: unknown): number | undefined {
  const status = (reason as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  return 'No se pudo completar la generación del informe.';
}

function describeResultError(reason: unknown): string {
  const code = errorCode(reason);
  const status = errorStatus(reason);
  if (code === 'RESULT_EXPIRED' || status === 410) return 'El informe temporal expiró. Genera uno nuevo.';
  if (code === 'RESULT_NOT_READY' || status === 409) return 'El informe todavía no está listo. Se seguirá consultando.';
  if (status === 404) return 'El trabajo ya no está disponible para este perfil.';
  return errorMessage(reason);
}

function isValidJobId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function readStoredJob(profileKey: string): string | undefined {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !('profile' in record) || !('jobId' in record)) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return undefined;
    }
    if (record.profile !== profileKey) {
      // Nunca reanudar el trabajo de otro perfil.
      window.sessionStorage.removeItem(STORAGE_KEY);
      return undefined;
    }
    if (!isValidJobId(record.jobId)) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return undefined;
    }
    return record.jobId;
  } catch {
    return undefined;
  }
}

function writeStoredJob(profileKey: string, jobId: string): void {
  try {
    // Única información persistida: referencia del trabajo y perfil de aplicación.
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({profile: profileKey, jobId}));
  } catch {
    /* El almacenamiento puede estar bloqueado; el seguimiento sigue en memoria. */
  }
}

function clearStoredJob(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* Sin almacenamiento disponible. */
  }
}

function syntheticProgress(intent: SnapshotJobIntent, jobId: string, status: SnapshotJobStatus): SnapshotProgress {
  return {
    jobId,
    symbol: intent.symbol,
    status,
    phase: 'catalog',
    ready: [],
    pagesRead: 0,
    pagesPlanned: 0,
  };
}

export function useSnapshotJob({profileKey, onResult}: SnapshotJobOptions): SnapshotJobController {
  const [progress, setProgress] = useState<SnapshotProgress>();
  const [pendingSymbol, setPendingSymbol] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SnapshotJobError>();
  const [notice, setNotice] = useState<string>();
  const [saveError, setSaveError] = useState<string>();

  const mountedRef = useRef(true);
  const profileRef = useRef(profileKey);
  const onResultRef = useRef(onResult);
  profileRef.current = profileKey;
  onResultRef.current = onResult;

  const generationRef = useRef(0);
  const jobIdRef = useRef<string | undefined>(undefined);
  const pendingIntentRef = useRef<SnapshotJobIntent | undefined>(undefined);
  const retrySpecRef = useRef<Omit<SnapshotJobIntent, 'requestId'> | undefined>(undefined);
  const activeRef = useRef(false);
  const immediateRef = useRef(false);
  const creatingRef = useRef(false);
  const cancellingRef = useRef(false);
  const savingRef = useRef(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const createControllerRef = useRef<AbortController | undefined>(undefined);
  const pollControllerRef = useRef<AbortController | undefined>(undefined);
  const cancelControllerRef = useRef<AbortController | undefined>(undefined);
  const saveControllerRef = useRef<AbortController | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
  }, []);

  const abortTrackingControllers = useCallback(() => {
    createControllerRef.current?.abort();
    pollControllerRef.current?.abort();
    cancelControllerRef.current?.abort();
    createControllerRef.current = undefined;
    pollControllerRef.current = undefined;
    cancelControllerRef.current = undefined;
  }, []);

  const handleTerminal = useCallback(async (
    state: SnapshotProgress,
    jobId: string,
    generation: number,
    signal: AbortSignal,
  ) => {
    clearTimer();
    if (state.status === 'completed') {
      try {
        const raw = await api<unknown>(
          '/market-snapshots/jobs/' + encodeURIComponent(jobId) + '/result',
          undefined,
          'GET',
          undefined,
          signal,
        );
        const result = decodeSnapshotResult(raw);
        if (!result) throw new Error('El resultado del informe no cumple el contrato v2.');
        if (
          signal.aborted ||
          !mountedRef.current ||
          generation !== generationRef.current ||
          jobIdRef.current !== jobId
        ) return;
        setProgress(undefined);
        setPendingSymbol(undefined);
        setStarting(false);
        activeRef.current = false;
        creatingRef.current = false;
        cancellingRef.current = false;
        setError(undefined);
        setNotice(undefined);
        // El trabajo completado permanece referenciado para poder recuperar su
        // resultado temporal si se vuelve a la pestaña (sin guardar JSON de mercado).
        writeStoredJob(profileRef.current, jobId);
        onResultRef.current?.(result, jobId);
      } catch (reason) {
        if (
          signal.aborted ||
          !mountedRef.current ||
          generation !== generationRef.current ||
          jobIdRef.current !== jobId
        ) return;
        const code = errorCode(reason);
        const status = errorStatus(reason);
        const expired = code === 'RESULT_EXPIRED' || status === 410 || status === 404;
        setStarting(false);
        setError({message: describeResultError(reason), code, retryable: !expired});
        if (expired) {
          clearStoredJob();
          jobIdRef.current = undefined;
          activeRef.current = false;
          setProgress(undefined);
        }
      }
      return;
    }
    if (state.status === 'failed') {
      clearStoredJob();
      jobIdRef.current = undefined;
      activeRef.current = false;
      creatingRef.current = false;
      cancellingRef.current = false;
      setProgress(undefined);
      setPendingSymbol(undefined);
      setStarting(false);
      setError({
        message: state.error?.message ?? 'No se pudo generar el informe.',
        code: state.error?.code,
        retryable: true,
      });
      return;
    }
    // cancelled
    clearStoredJob();
    jobIdRef.current = undefined;
    activeRef.current = false;
    creatingRef.current = false;
    cancellingRef.current = false;
    setProgress(undefined);
    setPendingSymbol(undefined);
    setStarting(false);
    setNotice('Generación cancelada. Se conserva el informe anterior.');
  }, [clearTimer]);

  const pollOnce = useCallback(async (jobId: string, generation: number, initial = false) => {
    if (!mountedRef.current || generation !== generationRef.current || jobIdRef.current !== jobId) return;
    if (pollControllerRef.current) return;
    const controller = new AbortController();
    pollControllerRef.current = controller;
    activeRef.current = true;
    try {
      const raw = await api<unknown>(
        '/market-snapshots/jobs/' + encodeURIComponent(jobId),
        undefined,
        'GET',
        undefined,
        controller.signal,
      );
      const state = decodeSnapshotProgress(raw);
      if (!state || state.jobId !== jobId) throw new Error('El estado del trabajo no es válido.');
      if (controller.signal.aborted || !mountedRef.current || generation !== generationRef.current || jobIdRef.current !== jobId) return;
      setStarting(false);
      setProgress(state);
      if (isTerminal(state.status)) {
        await handleTerminal(state, jobId, generation, controller.signal);
        return;
      }
      clearTimer();
      if (!mountedRef.current || generation !== generationRef.current || jobIdRef.current !== jobId) return;
      const delay = immediateRef.current
        ? 0
        : document.visibilityState === 'visible'
          ? POLL_VISIBLE_MS
          : POLL_HIDDEN_MS;
      immediateRef.current = false;
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined;
        void pollOnce(jobId, generation);
      }, delay);
    } catch (reason) {
      if (controller.signal.aborted || !mountedRef.current || generation !== generationRef.current || jobIdRef.current !== jobId) return;
      const code = errorCode(reason);
      const status = errorStatus(reason);
      if (initial && (code === 'RESULT_EXPIRED' || status === 404 || status === 410)) {
        clearStoredJob();
        jobIdRef.current = undefined;
        activeRef.current = false;
        setProgress(undefined);
        setPendingSymbol(undefined);
        setStarting(false);
        setNotice('El seguimiento anterior ya no está disponible. Genera un informe nuevo.');
        return;
      }
      setStarting(false);
      setError({message: describeResultError(reason), code, retryable: true});
    } finally {
      if (pollControllerRef.current === controller) pollControllerRef.current = undefined;
    }
  }, [clearTimer, handleTerminal]);

  const createJob = useCallback(async (intent: SnapshotJobIntent) => {
    if (!mountedRef.current) return;
    if (creatingRef.current || activeRef.current) return;
    creatingRef.current = true;
    clearTimer();
    abortTrackingControllers();
    const generation = ++generationRef.current;
    jobIdRef.current = undefined;
    activeRef.current = false;
    immediateRef.current = false;
    setStarting(true);
    setPendingSymbol(intent.symbol);
    setProgress(undefined);
    setError(undefined);
    setNotice(undefined);
    setSaveError(undefined);
    const controller = new AbortController();
    createControllerRef.current = controller;
    try {
      const raw = await api<unknown>('/market-snapshots/jobs', intent, 'POST', undefined, controller.signal);
      const accepted = decodeSnapshotJobResponse(raw);
      if (!accepted) throw new Error('El servidor devolvió una respuesta de trabajo inválida.');
      if (controller.signal.aborted || !mountedRef.current || generation !== generationRef.current) return;
      // El servidor aceptó la intención: un reintento posterior será una
      // intención nueva, pero una pérdida de respuesta antes de aceptar reutiliza
      // exactamente el mismo requestId.
      pendingIntentRef.current = undefined;
      jobIdRef.current = accepted.jobId;
      activeRef.current = true;
      writeStoredJob(profileRef.current, accepted.jobId);
      setStarting(false);
      setProgress(syntheticProgress(intent, accepted.jobId, accepted.status));
      void pollOnce(accepted.jobId, generation);
    } catch (reason) {
      if (controller.signal.aborted || !mountedRef.current || generation !== generationRef.current) return;
      setStarting(false);
      setProgress(undefined);
      setError({message: errorMessage(reason), code: errorCode(reason), retryable: true});
    } finally {
      if (createControllerRef.current === controller) createControllerRef.current = undefined;
      if (generation === generationRef.current) creatingRef.current = false;
    }
  }, [abortTrackingControllers, clearTimer, pollOnce]);

  const start = useCallback((symbol: string, save: boolean, extended = false, asOf?: number) => {
    if (creatingRef.current || activeRef.current || cancellingRef.current) return;
    const trimmed = symbol.trim();
    if (!trimmed) return;
    const spec = {
      symbol: trimmed,
      save,
      ...(extended ? {extended} : {}),
      ...(asOf === undefined ? {} : {asOf}),
    };
    const intent = {requestId: crypto.randomUUID(), ...spec};
    pendingIntentRef.current = intent;
    retrySpecRef.current = spec;
    void createJob(intent);
  }, [createJob]);

  const retry = useCallback(() => {
    if (creatingRef.current || cancellingRef.current) return;
    if (jobIdRef.current) {
      const jobId = jobIdRef.current;
      const generation = generationRef.current;
      setError(undefined);
      clearTimer();
      if (!pollControllerRef.current) {
        activeRef.current = true;
        void pollOnce(jobId, generation);
      } else {
        immediateRef.current = true;
      }
      return;
    }
    if (pendingIntentRef.current) {
      const intent = pendingIntentRef.current;
      void createJob(intent);
      return;
    }
    const spec = retrySpecRef.current;
    if (!spec) return;
    const intent: SnapshotJobIntent = {
      requestId: crypto.randomUUID(),
      ...spec,
    };
    pendingIntentRef.current = intent;
    void createJob(intent);
  }, [clearTimer, createJob, pollOnce]);

  const cancel = useCallback(() => {
    if (cancellingRef.current) return;
    if (!jobIdRef.current) {
      if (!creatingRef.current) return;
      // La creación aún no confirmó jobId: se descarta la respuesta en vuelo.
      generationRef.current++;
      createControllerRef.current?.abort();
      creatingRef.current = false;
      activeRef.current = false;
      setStarting(false);
      setProgress(undefined);
      setPendingSymbol(undefined);
      setNotice('Generación cancelada.');
      return;
    }
    const jobId = jobIdRef.current;
    const generation = generationRef.current;
    cancellingRef.current = true;
    setCancelling(true);
    setError(undefined);
    const controller = new AbortController();
    cancelControllerRef.current = controller;
    void (async () => {
      try {
        const raw = await api<unknown>(
          '/market-snapshots/jobs/' + encodeURIComponent(jobId) + '/cancel',
          {},
          'POST',
          undefined,
          controller.signal,
        );
        const state = decodeSnapshotProgress(raw);
        if (!state || state.jobId !== jobId) throw new Error('La cancelación devolvió un estado inválido.');
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          generation !== generationRef.current ||
          jobIdRef.current !== jobId
        ) return;
        if (isTerminal(state.status)) {
          await handleTerminal(state, jobId, generation, controller.signal);
        } else {
          setProgress(state);
          clearTimer();
          if (!pollControllerRef.current) {
            void pollOnce(jobId, generation);
          } else {
            immediateRef.current = true;
          }
        }
      } catch (reason) {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          generation !== generationRef.current ||
          jobIdRef.current !== jobId
        ) return;
        setError({message: errorMessage(reason), code: errorCode(reason), retryable: true});
      } finally {
        if (cancelControllerRef.current === controller) cancelControllerRef.current = undefined;
        if (mountedRef.current && generation === generationRef.current) {
          cancellingRef.current = false;
          setCancelling(false);
        }
      }
    })();
  }, [clearTimer, handleTerminal, pollOnce]);

  const saveNow = useCallback(async (jobId: string): Promise<SnapshotResult | null> => {
    if (savingRef.current) return null;
    savingRef.current = true;
    setSaving(true);
    setSaveError(undefined);
    const controller = new AbortController();
    saveControllerRef.current = controller;
    try {
      const raw = await api<unknown>(
        '/market-snapshots/jobs/' + encodeURIComponent(jobId) + '/save',
        {},
        'POST',
        undefined,
        controller.signal,
      );
      const result = decodeSnapshotResult(raw);
      if (!result) throw new Error('La respuesta de guardado no cumple el contrato v2.');
      if (result.saveError) setSaveError(result.saveError);
      return result;
    } catch (reason) {
      if (controller.signal.aborted) return null;
      const message = errorMessage(reason);
      setSaveError(message);
      return null;
    } finally {
      if (saveControllerRef.current === controller) saveControllerRef.current = undefined;
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const generation = ++generationRef.current;
    const stored = readStoredJob(profileKey);
    if (stored) {
      jobIdRef.current = stored;
      activeRef.current = true;
      setStarting(true);
      void pollOnce(stored, generation, true);
    }
    return () => {
      mountedRef.current = false;
      clearTimer();
      abortTrackingControllers();
      saveControllerRef.current?.abort();
      saveControllerRef.current = undefined;
      // Desmontar solo aborta el sondeo; el trabajo sigue en el servidor y se
      // recupera al volver porque su jobId permanece en sessionStorage.
    };
  }, [profileKey, abortTrackingControllers, clearTimer, pollOnce]);

  useEffect(() => subscribeClientSession(state => {
    if (state.status !== 'unauthenticated') return;
    clearStoredJob();
    if (!mountedRef.current) return;
    clearTimer();
    abortTrackingControllers();
    saveControllerRef.current?.abort();
    saveControllerRef.current = undefined;
    generationRef.current++;
    jobIdRef.current = undefined;
    activeRef.current = false;
    creatingRef.current = false;
    cancellingRef.current = false;
    savingRef.current = false;
    pendingIntentRef.current = undefined;
    setProgress(undefined);
    setPendingSymbol(undefined);
    setStarting(false);
    setCancelling(false);
    setSaving(false);
  }), [abortTrackingControllers, clearTimer]);

  useEffect(() => {
    const onVisibility = () => {
      if (!activeRef.current || !jobIdRef.current) return;
      const jobId = jobIdRef.current;
      const generation = generationRef.current;
      if (document.visibilityState === 'visible') {
        if (pollControllerRef.current) {
          immediateRef.current = true;
          return;
        }
        clearTimer();
        immediateRef.current = false;
        void pollOnce(jobId, generation);
      } else {
        if (pollControllerRef.current) return;
        clearTimer();
        timerRef.current = setTimeout(() => {
          timerRef.current = undefined;
          void pollOnce(jobId, generation);
        }, POLL_HIDDEN_MS);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [clearTimer, pollOnce]);

  const active = starting || cancelling || (
    progress !== undefined && !isTerminal(progress.status)
  );

  return {
    progress,
    pendingSymbol,
    starting,
    active,
    cancelling,
    saving,
    error,
    notice,
    saveError,
    start,
    cancel,
    retry,
    saveNow,
    clearError: () => setError(undefined),
    clearNotice: () => setNotice(undefined),
    clearSaveError: () => setSaveError(undefined),
  };
}
