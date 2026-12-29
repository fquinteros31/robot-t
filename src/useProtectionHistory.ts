import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProtectionHistoryRead } from '../shared/protection-activity';
import type { Environment } from '../shared/types';
import { api } from './api';
import { currentProfileScope } from './profile-scope';

export const PROTECTION_HISTORY_PAGE_SIZE = 200;

export interface ProtectionHistoryView {
  data?: ProtectionHistoryRead;
  status: 'loading' | 'ready' | 'error';
  error: string;
  loading: boolean;
  canPrev: boolean;
  canNext: boolean;
  rangeLabel?: string;
  markersByDay?: Array<{ day: string; count: number }>;
  markersPartial: boolean;
  stale: boolean;
  goNext: () => void;
  goPrev: () => void;
  retry: () => void;
  resetToFirst: () => void;
}

/**
 * Recorre el historial de tramos por cursores opacos del servidor.
 * La pila de inicios pertenece a una clave base (perfil, entorno, símbolo y
 * rango); al cambiarla se reinicia y se aborta la lectura anterior. Un cambio
 * de versión de historial no salta a la primera página: marca `stale`.
 */
export function useProtectionHistory(options: {
  environment: Environment;
  symbol: string;
  from?: string;
  to?: string;
  paused: boolean;
  historyVersion?: string;
  reload: number;
  enabled: boolean;
}): ProtectionHistoryView {
  const { environment, symbol, from, to, paused, historyVersion, reload, enabled } = options;
  const baseParams = enabled && symbol && from && to
    ? new URLSearchParams({ environment, symbol, from, to, size: String(PROTECTION_HISTORY_PAGE_SIZE) })
    : null;
  const baseKey = baseParams ? `${currentProfileScope()}:${baseParams.toString()}` : '';

  const [stack, setStack] = useState<{ baseKey: string; starts: Array<string | undefined>; index: number }>(
    { baseKey: '', starts: [undefined], index: 0 },
  );
  const effective = stack.baseKey === baseKey ? stack : { starts: [undefined] as Array<string | undefined>, index: 0 };
  const { starts, index } = effective;
  const start = starts[index];

  const [read, setRead] = useState<{ baseKey: string; index: number; data: ProtectionHistoryRead }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [stale, setStale] = useState(false);
  const [markersState, setMarkersState] = useState<{ baseKey: string; markers?: Array<{ day: string; count: number }> }>();

  const displayed = read && read.baseKey === baseKey ? read : undefined;
  const markersKnown = markersState?.baseKey === baseKey;
  const markersByDay = markersKnown ? markersState?.markers : undefined;

  const refreshSignature = `${historyVersion ?? ''}|${reload}`;
  const lastSignatureRef = useRef(refreshSignature);

  useEffect(() => {
    if (refreshSignature !== lastSignatureRef.current) {
      lastSignatureRef.current = refreshSignature;
      if (index > 0) {
        setStale(true);
        return;
      }
    }
    if (!baseKey || paused) return;
    if (index > 0 && stale) return;
    const params = new URLSearchParams(baseParams!);
    if (start) params.set('cursor', start);
    else params.set('markers', '1');
    const controller = new AbortController();
    setLoading(true);
    api<ProtectionHistoryRead>('/stop-protection/history?' + params.toString(), undefined, 'GET', undefined, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setRead({ baseKey, index, data });
        setError('');
        setLoading(false);
        if (!start) {
          setMarkersState({ baseKey, markers: data.markersByDay });
          setStale(false);
        }
      })
      .catch(failure => {
        if (controller.signal.aborted || (failure as Error).name === 'AbortError') return;
        setError((failure as Error).message || 'No se pudo cargar el historial de tramos');
        setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseKey, index, start, paused, retryTick, stale, refreshSignature]);

  const goNext = useCallback(() => {
    if (!displayed?.data.next) return;
    const target = displayed.index + 1;
    const cursor = displayed.data.next;
    setStack(previous => {
      const base = previous.baseKey === baseKey ? previous : { starts: [undefined] as Array<string | undefined>, index: 0 };
      const nextStarts = [...base.starts];
      nextStarts[target] = cursor;
      nextStarts.length = target + 1;
      return { baseKey, starts: nextStarts, index: target };
    });
    setStale(false);
  }, [baseKey, displayed]);

  const goPrev = useCallback(() => {
    if (!displayed || displayed.index === 0) return;
    const target = displayed.index - 1;
    setStack(previous => {
      const base = previous.baseKey === baseKey ? previous : { starts: [undefined] as Array<string | undefined>, index: 0 };
      return { baseKey, starts: base.starts, index: target };
    });
    setStale(false);
  }, [baseKey, displayed]);

  const retry = useCallback(() => setRetryTick(tick => tick + 1), []);
  const resetToFirst = useCallback(() => {
    setStale(false);
    setStack({ baseKey, starts: [undefined], index: 0 });
    setRetryTick(tick => tick + 1);
  }, [baseKey]);

  const data = displayed?.data;
  const rangeLabel = displayed && data && data.count > 0
    ? `${displayed.index * PROTECTION_HISTORY_PAGE_SIZE + 1}–${displayed.index * PROTECTION_HISTORY_PAGE_SIZE + data.entries.length} de ${data.count}`
    : undefined;

  return {
    data,
    status: data ? 'ready' : error ? 'error' : 'loading',
    error,
    loading,
    canPrev: !!displayed && displayed.index > 0,
    canNext: !!data?.next,
    rangeLabel,
    markersByDay,
    markersPartial: !!data && markersKnown && markersByDay === undefined && data.count > data.entries.length,
    stale,
    goNext,
    goPrev,
    retry,
    resetToFirst,
  };
}
