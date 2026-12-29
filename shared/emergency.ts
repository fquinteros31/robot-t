/**
 * M42: contrato portable de la pausa de emergencia de entradas.
 *
 * Es la forma pública que viaja entre servidor y navegador. No incluye el
 * actor (`by`), rutas, credenciales ni contadores internos: el adaptador
 * copia solo los campos de esta lista y descarta el resto.
 */
export interface EmergencyPublicState {
  paused: boolean;
  reason?: string;
  at?: string;
  manualPaused?: boolean;
  policyPending?: boolean;
  policyReason?: string;
  policyAt?: string;
  installationBlocked?: boolean;
  installationReason?: string;
  installationAt?: string;
  installationCheckedAt?: string;
  admitted?: boolean;
  openEntries?: number;
  queuedActivations?: number;
}

function boolField(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function timeField(value: unknown): string | undefined {
  const text = textField(value);
  return text && Number.isFinite(Date.parse(text)) ? text : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function textField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Adaptador runtime de la respuesta de emergencia. Exige un objeto con
 * `paused` booleano; cualquier otro campo desconocido se descarta.
 */
export function decodeEmergencyPublicState(value: unknown): EmergencyPublicState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.paused !== 'boolean') return null;
  const openEntries = nonNegativeInt(record.openEntries);
  const queuedActivations = nonNegativeInt(record.queuedActivations);
  const at = timeField(record.at);
  const manualPaused = boolField(record.manualPaused);
  const policyPending = boolField(record.policyPending);
  const installationBlocked = boolField(record.installationBlocked);
  const admitted = boolField(record.admitted);
  const policyReason = textField(record.policyReason);
  const installationReason = textField(record.installationReason);
  const policyAt = timeField(record.policyAt);
  const installationAt = timeField(record.installationAt);
  const installationCheckedAt = timeField(record.installationCheckedAt);
  return {
    paused: record.paused,
    ...(textField(record.reason) ? { reason: textField(record.reason) } : {}),
    ...(at ? { at } : {}),
    ...(manualPaused !== undefined ? { manualPaused } : {}),
    ...(policyPending !== undefined ? { policyPending } : {}),
    ...(policyReason ? { policyReason } : {}),
    ...(policyAt ? { policyAt } : {}),
    ...(installationBlocked !== undefined ? { installationBlocked } : {}),
    ...(installationReason ? { installationReason } : {}),
    ...(installationAt ? { installationAt } : {}),
    ...(installationCheckedAt ? { installationCheckedAt } : {}),
    ...(admitted !== undefined ? { admitted } : {}),
    ...(openEntries !== undefined ? { openEntries } : {}),
    ...(queuedActivations !== undefined ? { queuedActivations } : {}),
  };
}
