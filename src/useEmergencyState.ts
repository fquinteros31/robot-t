import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { emergencyConfirmedPaused, emergencyErrorRead, emergencyReadFromUnknown, type EmergencyRead } from './emergency-state';
import { startVisualPolling } from './visual-polling';

export interface EmergencyStateController {
  read: EmergencyRead;
  busy: boolean;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  reload: () => Promise<void>;
}

/**
 * Único propietario del estado de pausa de entradas por sesión/perfil.
 * La política sigue en el servidor; aquí solo se lee, se confirma una vez
 * tras un POST incierto y nunca se repite ese POST.
 */
export function useEmergencyState(sessionKey?: string): EmergencyStateController {
  const [read, setRead] = useState<EmergencyRead>({ phase: 'loading' });
  const readRef = useRef<EmergencyRead>(read);
  const generationRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const apply = useCallback((next: EmergencyRead) => {
    readRef.current = next;
    setRead(next);
  }, []);
  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    try {
      const next = emergencyReadFromUnknown(await api<unknown>('/emergency'), Date.now());
      if (generation !== generationRef.current) return;
      if (next.phase === 'error') apply(emergencyErrorRead(readRef.current, next.message));
      else apply(next);
    } catch (failure) {
      if (generation !== generationRef.current) return;
      apply(emergencyErrorRead(readRef.current, (failure as Error).message || 'No se pudo confirmar el estado de las entradas'));
    }
  }, [apply]);

  useEffect(() => {
    generationRef.current++;
    apply({ phase: 'loading' });
    const stop = startVisualPolling({
      intervalMs: 15_000,
      run: async () => {
        await load();
        return readRef.current.phase === 'ready';
      },
    });
    const onFocus = () => { if (!document.hidden) void load(); };
    window.addEventListener('focus', onFocus);
    return () => {
      stop();
      window.removeEventListener('focus', onFocus);
    };
  }, [apply, load, sessionKey]);

  const confirmFromGet = useCallback(async (generation: number): Promise<boolean> => {
    try {
      const next = emergencyReadFromUnknown(await api<unknown>('/emergency'), Date.now());
      if (generation !== generationRef.current) return false;
      if (next.phase === 'ready') { apply(next); return true; }
      apply(emergencyErrorRead(readRef.current, next.phase === 'error' ? next.message : 'No se pudo confirmar el estado de las entradas'));
      return false;
    } catch {
      if (generation !== generationRef.current) return false;
      apply(emergencyErrorRead(readRef.current, 'No se pudo confirmar el estado de las entradas'));
      return false;
    }
  }, [apply]);

  const pause = useCallback(async () => {
    const generation = ++generationRef.current;
    setBusy(true);
    try {
      const next = emergencyReadFromUnknown(await api<unknown>('/emergency/pause', { reason: 'Pausa de emergencia desde Configuración' }, 'POST'), Date.now());
      if (generation !== generationRef.current) return;
      if (next.phase === 'ready') {
        apply(next);
        if (next.value.paused) window.dispatchEvent(new Event('spot-robot-lock'));
        return;
      }
      if (await confirmFromGet(generation) && readRef.current.phase === 'ready' && readRef.current.value.paused) {
        window.dispatchEvent(new Event('spot-robot-lock'));
      }
    } catch {
      if (generation !== generationRef.current) return;
      if (await confirmFromGet(generation) && readRef.current.phase === 'ready' && readRef.current.value.paused) {
        window.dispatchEvent(new Event('spot-robot-lock'));
      }
    }
    finally { if (generation === generationRef.current) setBusy(false); }
  }, [apply, confirmFromGet]);

  const resume = useCallback(async () => {
    if (!emergencyConfirmedPaused(readRef.current)) return;
    const generation = ++generationRef.current;
    setBusy(true);
    try {
      const next = emergencyReadFromUnknown(await api<unknown>('/emergency/resume', {}, 'POST'), Date.now());
      if (generation !== generationRef.current) return;
      if (next.phase === 'ready') { apply(next); return; }
      await confirmFromGet(generation);
    } catch {
      if (generation !== generationRef.current) return;
      await confirmFromGet(generation);
    }
    finally { if (generation === generationRef.current) setBusy(false); }
  }, [apply, confirmFromGet]);

  return { read, busy, pause, resume, reload: load };
}
