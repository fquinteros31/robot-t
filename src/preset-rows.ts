import { activationPending, type ActivationJob } from '../shared/activations';
import { presetExecuting } from '../shared/execution-state';
import { DEFAULT_MARKET_OPENING_TIME } from '../shared/market-session';
import { openPositionPnl } from '../shared/open-pnl';
import type { RobotPresetView } from '../shared/types';
import { lastExecution } from './preset-details';

export type PresetSort = 'sortOrder' | 'symbol' | 'action' | 'start' | 'capital' | 'trailing' | 'activation' | 'pursuit' | 'exit' | 'status' | 'probability' | 'pnl' | 'session' | 'sessionLowDistance' | 'retorno_1d' | 'retorno_3d' | 'racha_roja' | 'movimiento_fuerte_5d' | 'repeatWindow' | 'repeatBuys' | 'active' | 'lastExecution' | 'cancelDrop' | 'cancelAfter';
export type PresetOrdering = { key: PresetSort; direction: 1 | -1 };

export interface PresetRowContext {
  pendingById: ReadonlyMap<string, ActivationJob>;
  openingTime: string;
}

/** Índice de trabajos pendientes por preset: gana el primero, como el `find` original. */
export function buildPendingJobIndex(jobs: readonly ActivationJob[]): Map<string, ActivationJob> {
  const index = new Map<string, ActivationJob>();
  for (const job of jobs) {
    if (activationPending(job) && !index.has(job.presetId)) index.set(job.presetId, job);
  }
  return index;
}

export function presetIsActiveIn(preset: RobotPresetView, context: Pick<PresetRowContext, 'pendingById'>): boolean {
  return presetExecuting(preset) || context.pendingById.has(preset.id);
}

/**
 * Clave de orden de una fila. Los valores centinela de «faltante» se conservan
 * tal como estaban en la tabla (-Infinity / +Infinity / '') para no cambiar el
 * orden visible; la dirección del orden decide qué extremo ocupan.
 */
export function presetSortKey(p: RobotPresetView, key: PresetSort, context: PresetRowContext): string | number {
  const active = p.activeRun;
  if (key === 'cancelDrop') return p.config.cancelOpenDropPercent ?? -Infinity;
  if (key === 'cancelAfter') return p.config.cancelAfterMinutes ?? Infinity;
  if (key === 'active') return Number(presetIsActiveIn(p, context));
  if (key === 'lastExecution') {
    const execution = lastExecution(p);
    const timestamp = execution ? Date.parse(execution) : NaN;
    return Number.isFinite(timestamp) ? timestamp : -Infinity;
  }
  if (key === 'sortOrder') return p.sortOrder;
  if (key === 'symbol') return p.config.symbol;
  if (key === 'action') return p.config.activationMode === 'none' ? 'Trailing BUY' : 'Activation Price';
  if (key === 'start') return p.config.scheduledLocal ?? '';
  if (key === 'capital') return p.config.capital;
  if (key === 'trailing') return p.config.entryTrailingPercent;
  if (key === 'activation') return p.config.activationMode === 'none' ? -Infinity : p.config.activationValue;
  if (key === 'pursuit') return p.config.loop ? 2 : p.config.pursuit ? 1 : 0;
  if (key === 'repeatWindow') return p.config.loopEntryTimeoutSeconds ?? Infinity;
  if (key === 'repeatBuys') return p.config.loopMaxBuys ?? Infinity;
  if (key === 'exit') return `${p.config.exitMode}:${p.config.exitPercent}`;
  if (key === 'status') return active?.status ?? p.lastRun?.status ?? 'NEW';
  if (key === 'probability') return p.probability?.probabilidad ?? -Infinity;
  if (key === 'retorno_1d' || key === 'retorno_3d' || key === 'racha_roja' || key === 'movimiento_fuerte_5d') {
    return p.probability ? Number(p.probability[key]) : -Infinity;
  }
  if (key === 'pnl') {
    return Number(openPositionPnl(active)?.percent ?? p.recentResults?.[0]?.realizedPercent ?? (p.lastRun?.status === 'COMPLETED' ? p.lastRun.realizedPercent : undefined) ?? -Infinity);
  }
  const hasCurrentSession = (p.marketOpeningTime ?? DEFAULT_MARKET_OPENING_TIME) === context.openingTime;
  return hasCurrentSession ? Number(p.changes[key] ?? -Infinity) : -Infinity;
}

/**
 * M16: en ≤700px la misma fila se renderiza como tarjeta. Estas columnas
 * quedan siempre visibles en la tarjeta; el resto vive en el panel
 * «Detalles». El CSS de workspace.css consume los mismos grupos vía
 * data-column, así que la lista es la fuente única de esa clasificación.
 */
export const PRESET_MOBILE_PRIMARY_COLUMNS = ['sortOrder', 'symbol', 'start', 'capital', 'exit', 'status', 'pnl', 'controls'] as const;
export const PRESET_MOBILE_DETAIL_COLUMNS = ['trailing', 'cancelDrop', 'pursuit', 'repeatWindow', 'active', 'probability', 'session', 'retorno_1d', 'racha_roja', 'lastExecution', 'detailsToggle'] as const;

export function isPresetMobileDetailColumn(key: string): boolean {
  return (PRESET_MOBILE_DETAIL_COLUMNS as readonly string[]).includes(key);
}

/** Alterna el panel «Detalles» de una fila sin mutar el conjunto anterior. */
export function togglePresetDetails(open: ReadonlySet<string>, presetId: string): Set<string> {
  const next = new Set(open);
  if (next.has(presetId)) next.delete(presetId); else next.add(presetId);
  return next;
}

export interface PresetMobileSelectionInput {
  pickedCount: number;
  selectedCount: number;
  selectionChanged: boolean;
  busy: boolean;
}

/**
 * Estado de la barra de selección fija (≤700px). Es visible mientras haya
 * robots marcados, aunque la selección haya caducado, para poder quitarla;
 * solo puede activar cuando quedan seleccionados válidos, sin cambios y
 * sin una acción en curso (las mismas condiciones que la barra de escritorio).
 */
export function presetMobileSelectionState(input: PresetMobileSelectionInput): { visible: boolean; canActivate: boolean; label: string } {
  const visible = input.pickedCount > 0;
  const canActivate = visible && input.selectedCount > 0 && !input.selectionChanged && !input.busy;
  const label = `${input.selectedCount} seleccionada${input.selectedCount === 1 ? '' : 's'}`;
  return { visible, canActivate, label };
}

export function comparePresetSortValues(a: string | number, b: string | number): number {
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'es');
}

export const PRESET_PAGE_SIZE = 50;

export interface PresetPage<T> {
  pageRows: T[];
  /** Página efectiva (1-based), recortada al rango válido. */
  page: number;
  totalPages: number;
  pageSize: number;
  /** Total de filas filtradas (todas las páginas), no solo la visible. */
  total: number;
}

/**
 * M33: ventana local de pintado. Solo recorta lo que se dibuja en el DOM;
 * el total filtrado sigue alimentando selección, lotes y exportaciones.
 */
export function paginatePresetRows<T>(rows: readonly T[], page: number, pageSize: number = PRESET_PAGE_SIZE): PresetPage<T> {
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : PRESET_PAGE_SIZE;
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const requested = Number.isFinite(page) ? Math.trunc(page) : 1;
  const current = Math.min(Math.max(1, requested), totalPages);
  const start = (current - 1) * size;
  return { pageRows: rows.slice(start, start + size), page: current, totalPages, pageSize: size, total };
}

/** Ordena calculando la clave una sola vez por fila visible; desempate por número. */
export function buildPresetRows(rows: readonly RobotPresetView[], sort: PresetOrdering, context: PresetRowContext): RobotPresetView[] {
  return rows
    .map(preset => {
      const key = presetSortKey(preset, sort.key, context);
      const recent = sort.key === 'active' && key === 0 ? presetSortKey(preset, 'lastExecution', context) : -Infinity;
      return { preset, key, recent };
    })
    .sort((a, b) => comparePresetSortValues(a.key, b.key) * sort.direction ||
      comparePresetSortValues(b.recent, a.recent) || a.preset.sortOrder - b.preset.sortOrder)
    .map(({ preset }) => preset);
}
