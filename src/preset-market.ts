import type { Environment, MarketChanges, RobotPresetView, SessionProbability } from '../shared/types';

/**
 * Fila de la proyección de mercado de M35 (`/presets?view=market`): solo la
 * identidad necesaria para validar el complemento y los campos de mercado
 * de M04. No trae configuración operativa ni historial.
 */
export interface PresetMarketRow {
  id: string;
  environment: Environment;
  revision?: number;
  updatedAt?: string;
  config: { symbol: string; loop?: boolean };
  changes?: MarketChanges;
  marketOpeningTime?: string;
  probability?: SessionProbability;
  probabilityError?: string;
  marketError?: string;
}

type MarketIdentityRow = {
  environment: Environment;
  revision?: number;
  updatedAt?: string;
  config: { symbol: string; loop?: boolean };
};

/**
 * Combina la vista operativa (quién manda: existencia, configuración, cuenta,
 * revisión, vínculos y permisos) con el complemento de mercado de otra lectura.
 * Solo se copian campos de mercado cuando ambas filas son la misma identidad:
 * id, entorno, símbolo, modalidad de repetición y revisión (o `updatedAt` si
 * alguna versión no trae revisión comparable). Nunca se propagan campos
 * operativos desde la fila de mercado.
 */
export function mergePresetMarket(
  operational: readonly RobotPresetView[],
  market: readonly PresetMarketRow[],
): RobotPresetView[] {
  const marketById = new Map(market.map(row => [row.id, row]));
  return operational.map(row => {
    const candidate = marketById.get(row.id);
    if (!candidate || !samePresetIdentity(row, candidate)) {
      return { ...row, changes: {}, probability: undefined, probabilityError: undefined, marketError: undefined, marketOpeningTime: undefined };
    }
    return {
      ...row,
      changes: candidate.changes ?? {},
      marketOpeningTime: candidate.marketOpeningTime,
      probability: candidate.probability,
      probabilityError: candidate.probabilityError,
      marketError: candidate.marketError,
    };
  });
}

function samePresetIdentity(a: MarketIdentityRow, b: MarketIdentityRow): boolean {
  if (a.environment !== b.environment) return false;
  if (a.config.symbol !== b.config.symbol) return false;
  if (Boolean(a.config.loop) !== Boolean(b.config.loop)) return false;
  const aRevision = comparableRevision(a.revision);
  const bRevision = comparableRevision(b.revision);
  if (aRevision !== undefined && bRevision !== undefined) return aRevision === bRevision;
  return Boolean(a.updatedAt) && a.updatedAt === b.updatedAt;
}

function comparableRevision(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

export interface HeldMarketVersion { profile: string; version: string }

export type VersionedMarketDecision =
  | { action: 'keep'; held: HeldMarketVersion }
  | { action: 'replace'; held: HeldMarketVersion | undefined; rows: PresetMarketRow[] }
  | { action: 'reload'; held: undefined };

function validVersion(value: unknown): string | undefined {
  return typeof value === 'string' && value.length >= 1 && value.length <= 256 ? value : undefined;
}

export function versionedMarketPath(held: HeldMarketVersion | undefined, profile: string): string {
  const base = '/presets?view=market';
  return held && held.profile === profile ? `${base}&since=${encodeURIComponent(held.version)}` : base;
}

/**
 * Decisión ante una respuesta de la lectura versionada de mercado. Una
 * respuesta sin filas solo conserva lo retenido si trae exactamente la
 * versión retenida para el mismo perfil; cualquier otra versión sin filas
 * es desconocida y obliga a recargar completa. Una lista presente (aunque
 * esté vacía) reemplaza lo retenido. La lista directa de la API anterior
 * también reemplaza las filas y deja la siguiente consulta sin `since`.
 */
export function applyVersionedMarket(
  held: HeldMarketVersion | undefined,
  profile: string,
  result: unknown,
): VersionedMarketDecision {
  if (Array.isArray(result)) {
    if (!result.every(row => typeof row?.id === 'string' && typeof row.environment === 'string' && typeof row.config?.symbol === 'string')) {
      return { action: 'reload', held: undefined };
    }
    return { action: 'replace', held: undefined, rows: result };
  }
  if (!result || typeof result !== 'object') return { action: 'reload', held: undefined };
  const version = validVersion((result as { version?: unknown }).version);
  if (!version) return { action: 'reload', held: undefined };
  const rows = (result as { presets?: unknown }).presets;
  if (rows !== undefined) {
    if (!Array.isArray(rows)) return { action: 'reload', held: undefined };
    return { action: 'replace', held: { profile, version }, rows: rows as PresetMarketRow[] };
  }
  if (held && held.profile === profile && held.version === version) return { action: 'keep', held };
  return { action: 'reload', held: undefined };
}
