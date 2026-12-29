import { decodeEmergencyPublicState, type EmergencyPublicState } from '../shared/emergency';

/**
 * M42: el contrato portable vive en `shared/emergency.ts`; este módulo
 * conserva la lectura de interfaz (loading/ready/error) y los nombres
 * existentes para no romper consumidores.
 */
export type EmergencyState = EmergencyPublicState;

export type EmergencyRead =
  | { phase: 'loading' }
  | { phase: 'ready'; value: EmergencyState; readAt: number }
  | { phase: 'error'; last?: EmergencyState; readAt?: number; message: string };

/** Decodifica la respuesta de emergencia. Exige objeto con `paused` booleano; omite `by`. */
export function decodeEmergencyState(value: unknown): EmergencyState | null {
  return decodeEmergencyPublicState(value);
}

export function emergencyReadFromUnknown(value: unknown, readAt: number): EmergencyRead {
  const decoded = decodeEmergencyState(value);
  if (!decoded) {
    return { phase: 'error', message: 'No se pudo confirmar el estado de las entradas' };
  }
  return { phase: 'ready', value: decoded, readAt };
}

export function emergencyErrorRead(previous: EmergencyRead, message: string): EmergencyRead {
  if (previous.phase === 'ready') {
    return { phase: 'error', last: previous.value, readAt: previous.readAt, message };
  }
  if (previous.phase === 'error') return { ...previous, message };
  return { phase: 'error', message };
}

export function emergencyConfirmedPaused(read: EmergencyRead): boolean {
  return read.phase === 'ready' && read.value.paused;
}
