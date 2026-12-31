import { z } from 'zod';
import {
  SCALE_KEYS,
  decodeSnapshotV2,
  type Scale,
  type SnapshotV2,
} from './market-snapshot';
export type { Scale, SnapshotV2 } from './market-snapshot';

/**
 * Contratos públicos v2 entre servidor y cliente para catálogo, trabajos,
 * progreso, resultados y biblioteca de capturas. Todos los objetos son
 * estrictos: cualquier llave desconocida se rechaza.
 */

export const SNAPSHOT_PHASES = [
  'catalog', 'clock', ...SCALE_KEYS, 'assemble', 'depth', 'benchmark', 'extended', 'save', 'done',
] as const;
export type SnapshotPhase = (typeof SNAPSHOT_PHASES)[number];

export const SNAPSHOT_JOB_STATUSES = [
  'queued', 'running', 'paused', 'completed', 'failed', 'cancelled',
] as const;
export type SnapshotJobStatus = (typeof SNAPSHOT_JOB_STATUSES)[number];

export const SNAPSHOT_PAUSE_REASONS = ['TRADING_PRIORITY', 'RATE_LIMIT', 'QUEUE'] as const;
export type SnapshotPauseReason = (typeof SNAPSHOT_PAUSE_REASONS)[number];

export const SNAPSHOT_TERMINAL_STATUSES: readonly SnapshotJobStatus[] = ['completed', 'failed', 'cancelled'];
export const SNAPSHOT_TEMPORARY_TTL_MS = 30 * 60_000;
export const MAX_SNAPSHOT_TEMPORARY_RESULTS = 5;
export const MAX_SNAPSHOT_JOBS_WAITING = 2;
export const MAX_SNAPSHOT_FILE_IDS = 500;

const ASSET_PATTERN = /^[A-Z0-9]{1,40}$/;
const SAFE_SYMBOL_PATTERN = /^[A-Za-z0-9]{1,24}(?:\/[A-Za-z0-9]{1,16})?$/;
const FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.json$/;
const CURSOR_PATTERN = /^[A-Za-z0-9._:~+=-]{1,256}$/;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/;

const integer = (min: number, max: number) => z.number().int().min(min).max(max);
const timestamp = z.number().int().min(1).max(8_640_000_000_000_000);

export const scaleSchema = z.enum(SCALE_KEYS);
export const snapshotSymbolSchema = z.string()
  .trim()
  .min(1, 'Escribe una moneda o un par Spot válido.')
  .max(40, 'El símbolo es demasiado largo.')
  .regex(/^[A-Z0-9]{1,40}$/, 'El símbolo resuelto no es válido.');

export const snapshotSymbolInputSchema = z.string()
  .trim()
  .min(1, 'Escribe una moneda o un par Spot válido.')
  .max(32, 'El símbolo es demasiado largo.')
  .regex(SAFE_SYMBOL_PATTERN, 'Escribe una moneda o un par Spot público válido.');

export const snapshotCatalogItemSchema = z.object({
  symbol: snapshotSymbolSchema,
  baseAsset: z.string().regex(ASSET_PATTERN, 'Activo base inválido.'),
  quoteAsset: z.string().regex(ASSET_PATTERN, 'Cotización inválida.'),
  robotCompatible: z.boolean(),
}).strict().refine(
  item => item.symbol === `${item.baseAsset}${item.quoteAsset}`,
  'El símbolo del catálogo no coincide con sus activos.',
);

export const snapshotCatalogResponseSchema = z.object({
  at: timestamp,
  stale: z.boolean(),
  items: z.array(snapshotCatalogItemSchema).max(10_000),
  warning: z.string().trim().min(1).max(500).optional(),
}).strict();

export const snapshotJobRequestSchema = z.object({
  requestId: z.uuid(),
  symbol: snapshotSymbolInputSchema,
  save: z.boolean(),
  extended: z.boolean().optional(),
  asOf: timestamp.optional(),
}).strict();

export const snapshotJobResponseSchema = z.object({
  jobId: z.uuid(),
  status: z.enum(SNAPSHOT_JOB_STATUSES),
}).strict();

export const snapshotProgressErrorSchema = z.object({
  code: z.string().regex(ERROR_CODE_PATTERN),
  message: z.string().trim().min(1).max(500),
}).strict();

export const snapshotProgressSchema = z.object({
  jobId: z.uuid(),
  symbol: snapshotSymbolSchema,
  status: z.enum(SNAPSHOT_JOB_STATUSES),
  phase: z.enum(SNAPSHOT_PHASES),
  ready: z.array(z.enum(SCALE_KEYS)).max(SCALE_KEYS.length).refine(
    values => new Set(values).size === values.length,
    'Las escalas listas no pueden repetirse.',
  ),
  pagesRead: integer(0, Number.MAX_SAFE_INTEGER),
  pagesPlanned: integer(0, Number.MAX_SAFE_INTEGER),
  reason: z.enum(SNAPSHOT_PAUSE_REASONS).optional(),
  retryAt: timestamp.optional(),
  snapshotId: z.uuid().optional(),
  error: snapshotProgressErrorSchema.optional(),
}).strict();

const snapshotValueSchema = z.custom<SnapshotV2>(
  value => decodeSnapshotV2(value) !== null,
  'La captura de mercado no cumple el contrato v2.',
);

export const snapshotFileNameSchema = z.string().regex(FILE_NAME_PATTERN, 'Nombre de archivo inválido.');

export const snapshotResultSchema = z.object({
  snapshot: snapshotValueSchema,
  saved: z.boolean(),
  fileName: snapshotFileNameSchema.optional(),
  saveError: z.string().trim().min(1).max(500).optional(),
}).strict().superRefine((value, context) => {
  if (value.saved && !value.fileName) {
    context.addIssue({ code: 'custom', path: ['fileName'], message: 'Un resultado guardado debe incluir el nombre del archivo.' });
  }
  if (!value.saved && value.fileName) {
    context.addIssue({ code: 'custom', path: ['fileName'], message: 'Un resultado temporal no debe incluir nombre de archivo.' });
  }
});

export const snapshotEmptyBodySchema = z.object({}).strict();

export const snapshotFilesQuerySchema = z.object({
  cursor: z.string().regex(CURSOR_PATTERN, 'Cursor de biblioteca inválido.').optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  symbol: snapshotSymbolInputSchema.optional(),
}).strict();

const snapshotScaleCountsSchema = z.object({
  bars: integer(0, Number.MAX_SAFE_INTEGER),
  expected: integer(1, Number.MAX_SAFE_INTEGER),
  gaps: integer(0, Number.MAX_SAFE_INTEGER),
  status: z.enum(['complete', 'partial', 'unavailable']),
}).strict();

export const snapshotFileMetadataSchema = z.object({
  id: z.uuid(),
  symbol: snapshotSymbolSchema,
  baseAsset: z.string().regex(ASSET_PATTERN, 'Activo base inválido.'),
  quoteAsset: z.string().regex(ASSET_PATTERN, 'Cotización inválida.'),
  asOf: timestamp,
  generatedAt: timestamp,
  quality: z.enum(['complete', 'partial', 'unavailable']),
  counts: z.object({
    micro: snapshotScaleCountsSchema,
    short: snapshotScaleCountsSchema,
    day: snapshotScaleCountsSchema,
    week: snapshotScaleCountsSchema,
    macro: snapshotScaleCountsSchema,
  }).strict(),
  fileName: snapshotFileNameSchema,
}).strict().refine(
  item => item.symbol === `${item.baseAsset}${item.quoteAsset}`,
  'El símbolo del archivo no coincide con sus activos.',
);

/** Archivo presente en disco cuyo contenido no se pudo validar. */
export const snapshotCorruptFileMetadataSchema = z.object({
  id: z.uuid(),
  symbol: z.null(),
  baseAsset: z.null(),
  quoteAsset: z.null(),
  asOf: z.null(),
  generatedAt: z.null(),
  quality: z.literal('corrupt'),
  counts: z.null(),
  fileName: snapshotFileNameSchema,
}).strict();

export const snapshotLibraryEntrySchema = z.union([
  snapshotFileMetadataSchema,
  snapshotCorruptFileMetadataSchema,
]);

export const snapshotFileListSchema = z.object({
  items: z.array(snapshotLibraryEntrySchema).max(100),
  nextCursor: z.string().regex(CURSOR_PATTERN, 'Cursor de biblioteca inválido.').optional(),
  total: integer(0, Number.MAX_SAFE_INTEGER),
}).strict();

export const snapshotFileSchema = z.object({
  snapshot: snapshotValueSchema,
  saved: z.literal(true),
  fileName: snapshotFileNameSchema,
}).strict();

export const snapshotDeleteRequestSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(MAX_SNAPSHOT_FILE_IDS),
}).strict();

export const snapshotDeleteResultSchema = z.object({
  deleted: z.array(z.uuid()).max(MAX_SNAPSHOT_FILE_IDS),
  missing: z.array(z.uuid()).max(MAX_SNAPSHOT_FILE_IDS),
  failed: z.array(z.uuid()).max(MAX_SNAPSHOT_FILE_IDS),
  caseWarning: z.string().optional(),
}).strict();

export type SnapshotCatalogItem = z.infer<typeof snapshotCatalogItemSchema>;
export type SnapshotCatalogResponse = z.infer<typeof snapshotCatalogResponseSchema>;
export type SnapshotJobRequest = z.infer<typeof snapshotJobRequestSchema>;
export type SnapshotJobResponse = z.infer<typeof snapshotJobResponseSchema>;
export type SnapshotProgress = z.infer<typeof snapshotProgressSchema>;
export type SnapshotResult = z.infer<typeof snapshotResultSchema>;
export type SnapshotFilesQuery = z.infer<typeof snapshotFilesQuerySchema>;
export type SnapshotScaleCounts = z.infer<typeof snapshotScaleCountsSchema>;
export type SnapshotFileMetadata = z.infer<typeof snapshotFileMetadataSchema>;
export type SnapshotCorruptFileMetadata = z.infer<typeof snapshotCorruptFileMetadataSchema>;
export type SnapshotLibraryEntry = z.infer<typeof snapshotLibraryEntrySchema>;
export type SnapshotFileList = z.infer<typeof snapshotFileListSchema>;
export type SnapshotFile = z.infer<typeof snapshotFileSchema>;
export type SnapshotDeleteRequest = z.infer<typeof snapshotDeleteRequestSchema>;
export type SnapshotDeleteResult = z.infer<typeof snapshotDeleteResultSchema>;

function decodeWith<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function decodeSnapshotCatalogResponse(value: unknown): SnapshotCatalogResponse | null {
  return decodeWith(snapshotCatalogResponseSchema, value);
}

export function decodeSnapshotJobResponse(value: unknown): SnapshotJobResponse | null {
  return decodeWith(snapshotJobResponseSchema, value);
}

export function decodeSnapshotProgress(value: unknown): SnapshotProgress | null {
  return decodeWith(snapshotProgressSchema, value);
}

export function decodeSnapshotResult(value: unknown): SnapshotResult | null {
  const parsed = decodeWith(snapshotResultSchema, value);
  if (!parsed) return null;
  const snapshot = decodeSnapshotV2(parsed.snapshot);
  return snapshot ? { ...parsed, snapshot } : null;
}

export function decodeSnapshotFileList(value: unknown): SnapshotFileList | null {
  return decodeWith(snapshotFileListSchema, value);
}

export function decodeSnapshotFile(value: unknown): SnapshotFile | null {
  const parsed = decodeWith(snapshotFileSchema, value);
  if (!parsed) return null;
  const snapshot = decodeSnapshotV2(parsed.snapshot);
  return snapshot ? { ...parsed, snapshot } : null;
}

export function decodeSnapshotDeleteResult(value: unknown): SnapshotDeleteResult | null {
  return decodeWith(snapshotDeleteResultSchema, value);
}

// Alias cortos para consumidores que ya usan los nombres de las respuestas.
export const decodeCatalogResponse = decodeSnapshotCatalogResponse;
export const decodeJobAccepted = decodeSnapshotJobResponse;
export const decodeSnapshotSaveResult = decodeSnapshotResult;

export function snapshotPhaseLabel(phase: SnapshotPhase): string {
  const labels: Record<Scale, string> = {
    micro: '4 h · 15 s',
    short: '12 h · 1 min',
    day: '24 h · 5 min',
    week: '7 días · 1 h',
    macro: '2 meses · 4 h',
  };
  if (SCALE_KEYS.includes(phase as Scale)) return labels[phase as Scale];
  return ({
    catalog: 'Catálogo público',
    clock: 'Reloj de Binance',
    assemble: 'Armando la captura',
    depth: 'Consultando el libro de órdenes',
    benchmark: 'Comparando con BTC/USDT',
    extended: 'Ampliando a 12 h de velas de 15 s',
    save: 'Guardando en la biblioteca',
    done: 'Terminado',
  } as const)[phase as Exclude<SnapshotPhase, Scale>];
}
