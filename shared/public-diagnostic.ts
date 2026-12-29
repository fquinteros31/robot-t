import { apiErrorCode } from './request-errors';

/**
 * M42: diagnóstico público copiable (`Estado y copias → Copiar diagnóstico`).
 *
 * Contrato cerrado: código de error estable, requestId, modo y entorno.
 * Nunca incluye secretos, cuentas, importes, rutas ni contenido de órdenes.
 * Los valores que no cumplen el patrón se omiten o se muestran como
 * «no disponible»; el adaptador no lanza ante entradas inválidas.
 */
export interface PublicDiagnostic {
  code?: string;
  requestId?: string;
  mode?: string;
  environment?: string;
}

const REQUEST_ID_PATTERN=/^[A-Za-z0-9-]{1,64}$/;
const DIAGNOSTIC_TOKEN_PATTERN=/^[A-Za-z0-9_-]{1,40}$/;

export function sanitizeRequestId(value: unknown): string | undefined {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value) ? value : undefined;
}

export function sanitizeDiagnosticToken(value: unknown): string | undefined {
  return typeof value === 'string' && DIAGNOSTIC_TOKEN_PATTERN.test(value) ? value : undefined;
}

function pick(record: Record<string, unknown>, name: string): unknown {
  return record[name];
}

/** Adaptador runtime: lee solo los campos públicos de un objeto desconocido. */
export function decodePublicDiagnostic(value: unknown): PublicDiagnostic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const code = sanitizeDiagnosticToken(pick(record, 'code'));
  const requestId = sanitizeRequestId(pick(record, 'requestId'));
  const mode = sanitizeDiagnosticToken(pick(record, 'mode'));
  const environment = sanitizeDiagnosticToken(pick(record, 'environment'));
  return {
    ...(code ? { code } : {}),
    ...(requestId ? { requestId } : {}),
    ...(mode ? { mode } : {}),
    ...(environment ? { environment } : {}),
  };
}

/** Diagnóstico público derivado de un error ya presentado al usuario. */
export function publicDiagnosticFromError(error: unknown): PublicDiagnostic {
  const code = sanitizeDiagnosticToken(apiErrorCode(error));
  const requestId = error && typeof error === 'object'
    ? sanitizeRequestId((error as { requestId?: unknown }).requestId)
    : undefined;
  return {
    ...(code ? { code } : {}),
    ...(requestId ? { requestId } : {}),
  };
}

export function buildPublicDiagnosticText(input: PublicDiagnostic & { checkedAt: Date }): string {
  const diagnostic = decodePublicDiagnostic(input);
  const chile = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'medium' }).format(input.checkedAt);
  return [
    'Spot · Diagnóstico para compartir',
    `Código: ${diagnostic.code ?? 'no disponible'}`,
    `RequestId: ${diagnostic.requestId ?? 'no disponible'}`,
    `Hora (Chile): ${chile}`,
    `Hora (UTC): ${input.checkedAt.toISOString()}`,
    `Modo: ${diagnostic.mode ?? 'no disponible'}`,
    `Entorno: ${diagnostic.environment ?? 'no disponible'}`,
    'Sin secretos, cuentas, importes ni contenido de órdenes.',
  ].join('\n');
}
