import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Decimal from 'decimal.js';
import {
  MAX_SNAPSHOT_BYTES,
  SCALE_KEYS,
  SCALE_SPECS,
  bounds,
  buildSeries,
  decodeSnapshotV2,
  type Bar,
  type Gap,
  type Scale,
  type Series,
  type SnapshotV2,
} from '../shared/market-bars';
import {
  MAX_SNAPSHOT_FILE_IDS,
  MAX_SNAPSHOT_JOBS_WAITING,
  MAX_SNAPSHOT_TEMPORARY_RESULTS,
  SNAPSHOT_TEMPORARY_TTL_MS,
  snapshotDeleteRequestSchema,
  snapshotDeleteResultSchema,
  snapshotFileListSchema,
  snapshotFileMetadataSchema,
  snapshotFileNameSchema,
  snapshotFileSchema,
  snapshotJobRequestSchema,
  snapshotJobResponseSchema,
  snapshotCatalogResponseSchema,
  snapshotFilesQuerySchema,
  snapshotProgressSchema,
  snapshotResultSchema,
  type Scale as ApiScale,
  type SnapshotCatalogItem,
  type SnapshotCatalogResponse,
  type SnapshotDeleteResult,
  type SnapshotFile,
  type SnapshotFileList,
  type SnapshotFileMetadata,
  type SnapshotFilesQuery,
  type SnapshotJobRequest,
  type SnapshotJobResponse,
  type SnapshotPauseReason,
  type SnapshotPhase,
  type SnapshotProgress,
  type SnapshotResult,
} from '../shared/snapshot-api';
import type { BacktestWorkQueue } from './backtest-work';
import { diagnostics } from './diagnostics';
import { PublicSpotCatalog, resolveCatalogSymbol as resolvePublicCatalogSymbol } from './public-spot-catalog';
import { SnapshotCache } from './snapshot-cache';
import { buildInsights, emptyInputs } from '../shared/snapshot-insights';
import { collectReportContext } from './snapshot-context';
import { SnapshotLibrary, SnapshotLibraryError } from './snapshot-library';
import {
  SnapshotBudgetError,
  SnapshotRateLimitError,
  SnapshotSource,
  type GenerateFiveSeriesResult,
  type SnapshotGenerationProgress,
} from './snapshot-source';
import type { BackgroundGate } from './trading-priority';

const CATALOG_FRESH_MS = 15 * 60_000;
const CATALOG_STALE_MS = 24 * 60 * 60_000;
const PUBLIC_DATA_URL = 'https://data-api.binance.vision';

export class SnapshotJobError extends Error {
  readonly name = 'SnapshotJobError';
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface SnapshotSaveReceipt {
  fileName: string;
}

export interface SnapshotRepository {
  save(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotSaveReceipt>;
}

export interface SnapshotFileLibrary extends SnapshotRepository {
  list(query: SnapshotFilesQuery): Promise<SnapshotFileList>;
  read(id: string): Promise<SnapshotFile | undefined>;
  remove(ids: readonly string[]): Promise<SnapshotDeleteResult>;
}

export interface SnapshotCatalogPort {
  read(signal?: AbortSignal): Promise<SnapshotCatalogResponse>;
  resolve?(input: string, catalog: SnapshotCatalogResponse): SnapshotCatalogItem;
}

export interface SnapshotSourceProgress {
  phase?: SnapshotPhase;
  ready?: ApiScale[];
  pagesRead?: number;
  pagesPlanned?: number;
  reason?: SnapshotPauseReason | null;
  retryAt?: number | null;
}

export interface SnapshotSourceInput {
  extended?: boolean;
  asOf?: number;
  id: string;
  symbol: string;
  item: SnapshotCatalogItem;
  catalog: SnapshotCatalogResponse;
  signal: AbortSignal;
  onProgress(update: SnapshotSourceProgress): void;
  onRetry?(): void;
}

export interface SnapshotSourcePort {
  generate(input: SnapshotSourceInput): Promise<SnapshotV2>;
}

export interface SnapshotJobsOptions {
  request: typeof fetch;
  backgroundGate: BackgroundGate;
  backtestQueue: BacktestWorkQueue;
  reportDirectory: string;
  profileId?: string;
  catalog?: SnapshotCatalogPort;
  source?: SnapshotSourcePort;
  library?: SnapshotFileLibrary | null;
  now?: () => number;
  createId?: () => string;
  temporaryTtlMs?: number;
  maxTemporaryResults?: number;
  maxWaiting?: number;
}

interface JobRecord {
  id: string;
  requestId: string;
  digest: string;
  symbolInput: string;
  symbol: string;
  saveRequested: boolean;
  extended: boolean;
  asOf?: number;
  status: SnapshotProgress['status'];
  phase: SnapshotPhase;
  ready: ApiScale[];
  pagesRead: number;
  pagesPlanned: number;
  reason?: SnapshotPauseReason;
  retryAt?: number;
  snapshotId?: string;
  error?: { code: string; message: string };
  controller: AbortController;
  cancelRequested: boolean;
  published: boolean;
  savedFileName?: string;
  saveError?: string;
  result?: SnapshotResult;
  savePromise?: Promise<SnapshotResult>;
  expiresAt?: number;
  expired: boolean;
  terminalOrder?: number;
  startedAt?: number;
  finishedAt?: number;
  retries: number;
  promise?: Promise<void>;
}

function validateCutoff(asOf: number | undefined, now: number): void {
  if (asOf === undefined) return;
  if (asOf > now) {
    throw new SnapshotJobError(400, 'INVALID_SNAPSHOT_CUTOFF', 'La fecha «Hasta» no puede estar en el futuro.');
  }
  try {
    bounds('macro', asOf);
  } catch {
    throw new SnapshotJobError(400, 'INVALID_SNAPSHOT_CUTOFF', 'La fecha «Hasta» no admite la ventana de dos meses.');
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('La operación fue cancelada.', 'AbortError');
}

function safeMessage(error: unknown, fallback: string): string {
  if (error instanceof SnapshotJobError) return error.message;
  if (error instanceof Error && error.message && error.message.length <= 300 && !/[\\/][A-Za-z0-9_.-]+/.test(error.message)) {
    return error.message;
  }
  return fallback;
}

function assertUuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new SnapshotJobError(400, 'VALIDATION_ERROR', 'El identificador debe ser un UUID válido.');
  }
  return value;
}

function canonicalSymbolFilter(input: string): string {
  const trimmed = input.trim().toUpperCase();
  if (trimmed.includes('/')) return trimmed.replaceAll('/', '');
  if (trimmed.endsWith('USDT')) return trimmed;
  return `${trimmed}USDT`;
}

function compactUtc(ms: number): string {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)}T${iso.slice(11, 19).replaceAll(':', '')}Z`;
}

function downloadFileName(snapshot: SnapshotV2): string {
  const fileName = `${snapshot.symbol}_${compactUtc(snapshot.asOf)}_${snapshot.id.slice(0, 8)}.json`;
  return snapshotFileNameSchema.parse(fileName);
}

function metadataFromSnapshot(snapshot: SnapshotV2): SnapshotFileMetadata {
  const counts = Object.fromEntries(SCALE_KEYS.map(key => {
    const series = snapshot.series[key];
    return [key, { bars: series.bars.length, expected: series.expected, gaps: series.gaps.length, status: series.status }];
  })) as SnapshotFileMetadata['counts'];
  const quality = SCALE_KEYS.every(key => snapshot.series[key].status === 'complete')
    ? 'complete'
    : SCALE_KEYS.every(key => snapshot.series[key].status === 'unavailable') ? 'unavailable' : 'partial';
  return snapshotFileMetadataSchema.parse({
    id: snapshot.id,
    symbol: snapshot.symbol,
    baseAsset: snapshot.baseAsset,
    quoteAsset: snapshot.quoteAsset,
    asOf: snapshot.asOf,
    generatedAt: snapshot.generatedAt,
    quality,
    counts,
    fileName: downloadFileName(snapshot),
  });
}

/** Resuelve el símbolo escrito por el usuario por pertenencia exacta al catálogo. */
export function resolveCatalogSymbol(input: string, catalog: SnapshotCatalogResponse): SnapshotCatalogItem {
  const text = input.trim();
  if (!text || /[:\\?#\s]/.test(text) || text.includes('..')) {
    throw new SnapshotJobError(400, 'VALIDATION_ERROR', 'Escribe una moneda o un par Spot público válido.');
  }
  if (text.includes('/')) {
    const [base, quote, extra] = text.split('/');
    if (!base || !quote || extra !== undefined) {
      throw new SnapshotJobError(400, 'VALIDATION_ERROR', 'Escribe una moneda o un par Spot público válido.');
    }
    const symbol = `${base.toUpperCase()}${quote.toUpperCase()}`;
    const item = catalog.items.find(candidate => candidate.symbol === symbol);
    if (!item) throw new SnapshotJobError(404, 'SYMBOL_NOT_FOUND', 'Ese par no está disponible en Binance Spot público.');
    return item;
  }
  const upper = text.toUpperCase().replaceAll('_', '');
  const exact = catalog.items.find(item => item.symbol === upper);
  if (exact) return exact;
  const normalized = upper.endsWith('USDT') ? upper : `${upper}USDT`;
  const preferred = catalog.items.find(item => item.symbol === normalized);
  if (preferred) return preferred;
  const byBase = catalog.items.filter(item => item.baseAsset === upper);
  if (byBase.length === 1) return byBase[0];
  if (byBase.length > 1) {
    const usdt = byBase.filter(item => item.quoteAsset === 'USDT');
    if (usdt.length === 1) return usdt[0];
    throw new SnapshotJobError(409, 'SYMBOL_AMBIGUOUS', 'Hay varios pares para esa moneda. Selecciona el par completo.');
  }
  throw new SnapshotJobError(404, 'SYMBOL_NOT_FOUND', 'Esa moneda no está disponible en Binance Spot público.');
}

function decimalString(value: unknown, allowZero: boolean): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  try {
    const number = new Decimal(String(value));
    if (!number.isFinite()) return undefined;
    if (allowZero ? number.isNegative() : number.lte(0)) return undefined;
    return number.toFixed();
  } catch {
    return undefined;
  }
}

function parseKlinePage(raw: unknown, cursor: number, edge: number, sourceStepMs: number): Bar[] {
  if (!Array.isArray(raw)) throw new Error('La respuesta de velas no es una lista.');
  const rows: Bar[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 11) continue;
    const t = Number(entry[0]);
    const closeTime = Number(entry[6]);
    if (!Number.isSafeInteger(t) || t < cursor || t >= edge || t % sourceStepMs !== 0) continue;
    if (closeTime !== t + sourceStepMs - 1) continue;
    const o = decimalString(entry[1], false);
    const h = decimalString(entry[2], false);
    const l = decimalString(entry[3], false);
    const c = decimalString(entry[4], false);
    const baseVolume = decimalString(entry[5], true);
    const quoteVolume = decimalString(entry[7], true);
    const trades = Number(entry[8]);
    const takerBuyBase = decimalString(entry[9], true);
    const takerBuyQuote = decimalString(entry[10], true);
    if (o === undefined || h === undefined || l === undefined || c === undefined ||
        baseVolume === undefined || quoteVolume === undefined ||
        takerBuyBase === undefined || takerBuyQuote === undefined ||
        !Number.isSafeInteger(trades) || trades < 0) {
      // Conservar la apertura inválida permite que buildSeries marque solo esa celda.
      rows.push({ t } as Bar);
      continue;
    }
    rows.push({ t, o, h, l, c, baseVolume, quoteVolume, trades, takerBuyBase, takerBuyQuote });
  }
  return rows;
}

interface CatalogCache {
  value?: SnapshotCatalogResponse;
  ageAt?: number;
  inFlight?: Promise<SnapshotCatalogResponse>;
}

/** Adaptador mínimo de catálogo público mientras se integra el catálogo B02. */
export class MinimalPublicSpotCatalog implements SnapshotCatalogPort {
  private cache: CatalogCache = {};
  constructor(
    private readonly request: typeof fetch,
    private readonly backgroundGate: BackgroundGate,
    private readonly now: () => number = Date.now,
  ) {}

  private async fetchCatalog(signal?: AbortSignal): Promise<SnapshotCatalogResponse> {
    const timeout = AbortSignal.timeout(15_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.request(`${PUBLIC_DATA_URL}/api/v3/exchangeInfo?permissions=SPOT`, { signal: combined });
    if (!response.ok) throw new Error(`Catálogo HTTP ${response.status}`);
    const raw = await response.json() as { symbols?: unknown };
    if (!raw || !Array.isArray(raw.symbols)) throw new Error('Catálogo público inválido.');
    const items: SnapshotCatalogItem[] = [];
    for (const entry of raw.symbols) {
      if (!entry || typeof entry !== 'object') continue;
      const row = entry as Record<string, unknown>;
      if (row.status !== 'TRADING' || row.isSpotTradingAllowed !== true) continue;
      const symbol = typeof row.symbol === 'string' ? row.symbol : '';
      const baseAsset = typeof row.baseAsset === 'string' ? row.baseAsset : '';
      const quoteAsset = typeof row.quoteAsset === 'string' ? row.quoteAsset : '';
      if (!/^[A-Z0-9]{1,40}$/.test(symbol) || !/^[A-Z0-9]{1,30}$/.test(baseAsset) || !/^[A-Z0-9]{1,20}$/.test(quoteAsset)) continue;
      if (symbol !== `${baseAsset}${quoteAsset}`) continue;
      const robotCompatible = quoteAsset === 'USDT' && /^[A-Z0-9]+USDT$/.test(symbol);
      items.push({ symbol, baseAsset, quoteAsset, robotCompatible });
    }
    if (!items.length) throw new Error('El catálogo público no contiene pares Spot.');
    const parsed = snapshotCatalogResponseSchema.parse({
      at: Math.max(1, Math.floor(this.now())), stale: false, items,
    });
    this.cache = { value: parsed, ageAt: this.now() };
    return parsed;
  }

  async read(signal?: AbortSignal): Promise<SnapshotCatalogResponse> {
    const now = this.now();
    const cached = this.cache.value;
    if (cached && this.cache.ageAt !== undefined && now - this.cache.ageAt < CATALOG_FRESH_MS) {
      return cached;
    }
    if (this.cache.inFlight) return this.cache.inFlight;
    const load = (async () => {
      try {
        if (!this.backgroundGate.allowed()) await this.backgroundGate.wait(signal);
        const fresh = await this.fetchCatalog(signal);
        this.cache.inFlight = undefined;
        return fresh;
      } catch (error) {
        this.cache.inFlight = undefined;
        if (isAbortError(error) || signal?.aborted) throw error;
        const previous = this.cache.value;
        if (previous && this.cache.ageAt !== undefined && now - this.cache.ageAt < CATALOG_STALE_MS) {
          const stale = snapshotCatalogResponseSchema.parse({
            at: previous.at, stale: true, items: previous.items,
            warning: 'Se usa el catálogo anterior de Binance Spot; la actualización falló.',
          });
          return stale;
        }
        throw new SnapshotJobError(503, 'SNAPSHOT_CATALOG_UNAVAILABLE', 'No se pudo consultar el catálogo público de Binance Spot.');
      }
    })();
    this.cache.inFlight = load;
    return load;
  }
}

/** Fuente mínima de descarga/ensamblado para B03; B02 puede reemplazarla por su fachada. */
export class MinimalSnapshotSource implements SnapshotSourcePort {
  constructor(
    private readonly request: typeof fetch,
    private readonly backgroundGate: BackgroundGate,
    private readonly now: () => number = Date.now,
  ) {}

  private async gate(input: SnapshotSourceInput, phase: SnapshotPhase): Promise<void> {
    if (!this.backgroundGate.allowed()) {
      input.onProgress({ phase, reason: 'TRADING_PRIORITY', retryAt: Math.max(1, this.now() + 1000) });
    }
    await this.backgroundGate.wait(input.signal);
    input.onProgress({ phase, reason: null, retryAt: null });
  }

  private async requestPage(
    input: SnapshotSourceInput,
    phase: Scale,
    url: string,
    retryAt: number,
  ): Promise<unknown> {
    let attempt = 0;
    while (true) {
      await this.gate(input, phase);
      input.signal.throwIfAborted();
      const timeout = AbortSignal.timeout(15_000);
      const signal = AbortSignal.any([input.signal, timeout]);
      let response: Response;
      try {
        response = await this.request(url, { signal });
      } catch (error) {
        if (input.signal.aborted || isAbortError(error) && input.signal.aborted) throw abortReason(input.signal);
        if (attempt < 2) {
          attempt++;
          input.onRetry?.();
          const wait = (attempt === 1 ? 1000 : 3000) + Math.floor(Math.random() * 150);
          input.onProgress({ phase, reason: 'RATE_LIMIT', retryAt: Math.max(1, this.now() + wait) });
          await delay(wait, undefined, { signal: input.signal });
          input.onProgress({ phase, reason: null, retryAt: null });
          continue;
        }
        throw error;
      }
      if (response.ok) return response.json();
      const status = response.status;
      if (status === 429 || status === 418 || status >= 500) {
        if (attempt < 2) {
          attempt++;
          input.onRetry?.();
          const retryAfter = Number(response.headers.get('retry-after'));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(60_000, Math.ceil(retryAfter * 1000))
            : (attempt === 1 ? 1000 : 3000) + Math.floor(Math.random() * 150);
          input.onProgress({ phase, reason: 'RATE_LIMIT', retryAt: Math.max(1, this.now() + wait) });
          await delay(wait, undefined, { signal: input.signal });
          input.onProgress({ phase, reason: null, retryAt: null });
          continue;
        }
      }
      throw new Error(`Klines HTTP ${status}`);
    }
  }

  async generate(input: SnapshotSourceInput): Promise<SnapshotV2> {
    const { signal } = input;
    const warnings: SnapshotV2['warnings'] = [];
    if (input.catalog.stale) {
      warnings.push({
        code: 'CATALOG_STALE',
        message: input.catalog.warning ?? 'Se usa un catálogo anterior de Binance Spot.',
      });
    }
    input.onProgress({ phase: 'clock', ready: [], pagesRead: 0, pagesPlanned: 0, reason: null, retryAt: null });
    let asOf: number;
    let clockSource: SnapshotV2['clockSource'];
    try {
      await this.gate(input, 'clock');
      signal.throwIfAborted();
      const response = await this.request(`${PUBLIC_DATA_URL}/api/v3/time`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) throw new Error(`Reloj HTTP ${response.status}`);
      const body = await response.json() as { serverTime?: unknown };
      const serverTime = Number(body?.serverTime);
      if (!Number.isSafeInteger(serverTime) || serverTime <= 0) throw new Error('Reloj inválido.');
      asOf = serverTime;
      clockSource = 'exchange';
    } catch (error) {
      if (signal.aborted || isAbortError(error) && signal.aborted) throw abortReason(signal);
      const fallback = Math.floor(this.now());
      if (!Number.isSafeInteger(fallback) || fallback <= 0) throw error;
      asOf = fallback;
      clockSource = 'local-estimate';
      warnings.push({
        code: 'CLOCK_LOCAL_ESTIMATE',
        message: 'No se pudo consultar el reloj de Binance; el corte usa la hora local estimada.',
      });
    }
    validateCutoff(input.asOf, asOf);
    asOf = input.asOf ?? asOf;
    const rangeByScale = Object.fromEntries(SCALE_KEYS.map(key => [key, bounds(key, asOf)])) as Record<Scale, ReturnType<typeof bounds>>;
    const rowsByScale = new Map<Scale, Bar[]>();
    const problemsByScale = new Map<Scale, Gap[]>();
    const plannedByScale = new Map<Scale, number>();
    let pagesPlanned = 0;
    for (const key of SCALE_KEYS) {
      const sourceStepMs = SCALE_SPECS[key].sourceStepMs;
      const sourceRows = key === 'micro' ? rangeByScale[key].expected * 15 : rangeByScale[key].expected;
      const pages = Math.ceil(sourceRows / 1000);
      plannedByScale.set(key, pages);
      pagesPlanned += pages;
    }
    let pagesRead = 0;
    let ready: ApiScale[] = [];
    input.onProgress({ phase: 'clock', pagesPlanned, pagesRead });
    const series: Partial<Record<Scale, Series>> = {};
    for (const key of SCALE_KEYS) {
      const spec = SCALE_SPECS[key];
      const { from, toExclusive } = rangeByScale[key];
      const rows: Bar[] = [];
      const problems: Gap[] = [];
      input.onProgress({ phase: key, ready, pagesRead, pagesPlanned });
      for (let cursor = from; cursor < toExclusive;) {
        signal.throwIfAborted();
        const edge = Math.min(toExclusive, cursor + 1000 * spec.sourceStepMs);
        const query = new URLSearchParams({
          symbol: input.symbol,
          interval: spec.source,
          startTime: String(cursor),
          endTime: String(edge - 1),
          limit: '1000',
        });
        try {
          const raw = await this.requestPage(input, key, `${PUBLIC_DATA_URL}/api/v3/klines?${query}`, cursor);
          pagesRead++;
          rows.push(...parseKlinePage(raw, cursor, edge, spec.sourceStepMs));
        } catch (error) {
          if (signal.aborted || isAbortError(error) && signal.aborted) throw abortReason(signal);
          pagesRead++;
          problems.push({ from: cursor, toExclusive: edge, reason: 'unavailable' });
        }
        input.onProgress({ phase: key, ready, pagesRead, pagesPlanned });
        await new Promise<void>(resolve => setImmediate(resolve));
        signal.throwIfAborted();
        cursor = edge;
      }
      rowsByScale.set(key, rows);
      problemsByScale.set(key, problems);
      await new Promise<void>(resolve => setImmediate(resolve));
      signal.throwIfAborted();
      series[key] = buildSeries(key, asOf, rows, problems);
      ready = [...ready, key];
      input.onProgress({ phase: key, ready, pagesRead, pagesPlanned });
    }
    input.onProgress({ phase: 'assemble', ready, pagesRead, pagesPlanned });
    await new Promise<void>(resolve => setImmediate(resolve));
    signal.throwIfAborted();
    const generatedAt = Math.max(Math.floor(this.now()), asOf, input.catalog.at);
    const candidate: SnapshotV2 = {
      version: 2,
      id: input.id,
      source: 'binance-spot-public',
      symbol: input.item.symbol,
      baseAsset: input.item.baseAsset,
      quoteAsset: input.item.quoteAsset,
      asOf,
      generatedAt,
      clockSource,
      catalogAt: input.catalog.at,
      series: {
        micro: series.micro!,
        short: series.short!,
        day: series.day!,
        week: series.week!,
        macro: series.macro!,
      },
      warnings,
    };
    const decoded = decodeSnapshotV2(candidate);
    if (!decoded) throw new Error('La captura ensamblada no cumple el contrato v2.');
    return decoded;
  }
}

function missingError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

/** Biblioteca local mínima para las rutas B04 mientras se integra SnapshotLibrary. */
export class MinimalSnapshotLibrary implements SnapshotFileLibrary {
  constructor(private readonly folder: string) {}

  private async ready(create: boolean): Promise<void> {
    if (create) await mkdir(this.folder, { recursive: true });
    const info = await lstat(this.folder);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new SnapshotJobError(503, 'SNAPSHOT_LIBRARY_UNAVAILABLE', 'La carpeta de la biblioteca no es válida.');
    }
  }

  private pathFor(id: string): string {
    return join(this.folder, `${assertUuid(id)}.json`);
  }

  async save(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotSaveReceipt> {
    const decoded = decodeSnapshotV2(snapshot);
    if (!decoded) throw new SnapshotJobError(400, 'VALIDATION_ERROR', 'La captura no cumple el contrato v2.');
    await this.ready(true);
    const path = this.pathFor(decoded.id);
    const existing = await readFile(path, 'utf8').catch(error => {
      if (missingError(error)) return undefined;
      throw error;
    });
    if (existing !== undefined) {
      const previous = decodeSnapshotV2(existing);
      if (previous && JSON.stringify(previous) === JSON.stringify(decoded)) {
        return { fileName: downloadFileName(decoded) };
      }
      throw new SnapshotJobError(409, 'SNAPSHOT_FILE_CONFLICT', 'Ya existe una captura distinta con ese identificador.');
    }
    signal?.throwIfAborted();
    const temporary = join(this.folder, `${decoded.id}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(decoded), { flag: 'wx', signal });
      signal?.throwIfAborted();
      await rename(temporary, path);
      return { fileName: downloadFileName(decoded) };
    } catch (error) {
      if (missingError(error) === false && !(error as NodeJS.ErrnoException)?.code) {
        throw error;
      }
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST' || (error as NodeJS.ErrnoException)?.code === 'EPERM') {
        throw new SnapshotJobError(409, 'SNAPSHOT_FILE_CONFLICT', 'No se pudo publicar la captura sin sobrescribir otro archivo.');
      }
      throw error;
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  private async readValidated(id: string): Promise<{ snapshot: SnapshotV2; metadata: SnapshotFileMetadata } | undefined> {
    const path = this.pathFor(id);
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      if (missingError(error)) return undefined;
      throw new SnapshotJobError(422, 'SNAPSHOT_FILE_CORRUPT', 'No se pudo abrir la captura guardada.');
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_SNAPSHOT_BYTES) {
      throw new SnapshotJobError(422, 'SNAPSHOT_FILE_CORRUPT', 'No se pudo abrir la captura guardada.');
    }
    const raw = await readFile(path, 'utf8').catch(() => {
      throw new SnapshotJobError(422, 'SNAPSHOT_FILE_CORRUPT', 'No se pudo abrir la captura guardada.');
    });
    const snapshot = decodeSnapshotV2(raw);
    if (!snapshot || snapshot.id !== id) {
      throw new SnapshotJobError(422, 'SNAPSHOT_FILE_CORRUPT', 'No se pudo abrir la captura guardada.');
    }
    return { snapshot, metadata: metadataFromSnapshot(snapshot) };
  }

  async list(query: SnapshotFilesQuery): Promise<SnapshotFileList> {
    try {
      await this.ready(false);
    } catch (error) {
      if (missingError(error)) return { items: [], total: 0 };
      throw error;
    }
    const entries = await readdir(this.folder, { withFileTypes: true });
    const items: SnapshotFileMetadata[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/i.exec(entry.name);
      if (!match) continue;
      try {
        const read = await this.readValidated(match[1]);
        if (read) items.push(read.metadata);
      } catch {
        // Un archivo dañado se puede borrar por ID, pero no entra como metadato válido.
      }
    }
    const filtered = query.symbol
      ? items.filter(item => item.symbol === canonicalSymbolFilter(query.symbol!))
      : items;
    filtered.sort((a, b) => b.generatedAt - a.generatedAt || b.id.localeCompare(a.id));
    const total = filtered.length;
    let start = 0;
    if (query.cursor) {
      let decodedCursor: string;
      try {
        decodedCursor = Buffer.from(query.cursor, 'base64url').toString('utf8');
      } catch {
        throw new SnapshotJobError(400, 'VALIDATION_ERROR', 'Cursor de biblioteca inválido.');
      }
      const [cursorTime, cursorId] = decodedCursor.split(':');
      const index = filtered.findIndex(item => `${item.generatedAt}:${item.id}` === `${cursorTime}:${cursorId}`);
      if (index < 0) throw new SnapshotJobError(400, 'VALIDATION_ERROR', 'Cursor de biblioteca inválido.');
      start = index + 1;
    }
    const page = filtered.slice(start, start + query.limit);
    const last = page.at(-1);
    const hasMore = start + page.length < total;
    const nextCursor = hasMore && last
      ? Buffer.from(`${last.generatedAt}:${last.id}`, 'utf8').toString('base64url')
      : undefined;
    const parsed = snapshotFileListSchema.parse({
      items: page,
      ...(nextCursor ? { nextCursor } : {}),
      total,
    });
    return parsed;
  }

  async read(id: string): Promise<SnapshotFile | undefined> {
    const found = await this.readValidated(assertUuid(id));
    if (!found) return undefined;
    return snapshotFileSchema.parse({
      snapshot: found.snapshot,
      saved: true,
      fileName: found.metadata.fileName,
    });
  }

  async remove(ids: readonly string[]): Promise<SnapshotDeleteResult> {
    const unique = [...new Set(ids.map(assertUuid))].slice(0, MAX_SNAPSHOT_FILE_IDS);
    const deleted: string[] = [];
    const missing: string[] = [];
    const failed: string[] = [];
    try {
      await this.ready(false);
    } catch (error) {
      if (missingError(error)) return { deleted, missing: [...unique], failed };
      throw new SnapshotJobError(503, 'SNAPSHOT_LIBRARY_UNAVAILABLE', 'No se pudo acceder a la biblioteca de capturas.');
    }
    for (const id of unique) {
      const path = this.pathFor(id);
      try {
        const info = await lstat(path);
        if (!info.isFile() || info.isSymbolicLink()) {
          failed.push(id);
          continue;
        }
        await unlink(path);
        deleted.push(id);
      } catch (error) {
        if (missingError(error)) missing.push(id);
        else failed.push(id);
      }
    }
    return snapshotDeleteResultSchema.parse({ deleted, missing, failed });
  }
}

class PublicSpotCatalogAdapter implements SnapshotCatalogPort {
  constructor(private readonly catalog: PublicSpotCatalog) {}
  async read(signal?: AbortSignal): Promise<SnapshotCatalogResponse> {
    const snapshot = await this.catalog.read(signal);
    const parsed = snapshotCatalogResponseSchema.safeParse(snapshot);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      diagnostics.log('warn', 'SNAPSHOT_CATALOG_SCHEMA_INVALID', {
        path: issue?.path.join('.') ?? '',
        code: issue?.code ?? 'invalid',
        message: (issue?.message ?? 'invalid catalog').slice(0, 200),
        items: Array.isArray(snapshot?.items) ? snapshot.items.length : 0,
      });
      throw new SnapshotJobError(502, 'SNAPSHOT_CATALOG_INVALID', 'El catálogo público no cumple el contrato esperado.');
    }
    return parsed.data;
  }
  resolve(input: string, catalog: SnapshotCatalogResponse): SnapshotCatalogItem {
    const resolution = resolvePublicCatalogSymbol(catalog.items, input);
    if (resolution.status === 'resolved') return resolution.item;
    if (resolution.status === 'ambiguous') {
      throw new SnapshotJobError(409, 'SYMBOL_AMBIGUOUS', resolution.message);
    }
    throw new SnapshotJobError(404, 'SYMBOL_NOT_FOUND', resolution.message);
  }
}

class SnapshotSourceAdapter implements SnapshotSourcePort {
  constructor(private readonly options: {
    request: typeof fetch;
    now: () => number;
    backgroundGate: BackgroundGate;
    catalog: PublicSpotCatalog;
    cache: SnapshotCache;
  }) {}

  async generate(input: SnapshotSourceInput): Promise<SnapshotV2> {
    const warnings: SnapshotV2['warnings'] = [];
    if (input.catalog.stale) {
      warnings.push({
        code: 'CATALOG_STALE',
        message: input.catalog.warning ?? 'Se usa un catálogo anterior de Binance Spot.',
      });
    }
    let activePhase: SnapshotPhase = 'clock';
    let lastRetryKey = '';
    const waitForBackground = async (signal?: AbortSignal) => {
      if (!this.options.backgroundGate.allowed()) {
        input.onProgress({
          phase: activePhase === 'done' ? 'assemble' : activePhase,
          reason: 'TRADING_PRIORITY',
          retryAt: Math.max(1, this.options.now() + 1000),
        });
      }
      await this.options.backgroundGate.wait(signal);
      input.onProgress({ phase: activePhase === 'done' ? 'assemble' : activePhase, reason: null, retryAt: null });
    };
    const source = new SnapshotSource({
      request: this.options.request,
      now: this.options.now,
      backgroundGate: this.options.backgroundGate,
      catalog: this.options.catalog,
      cache: this.options.cache,
      waitForBackground,
    });
    input.onProgress({ phase: 'clock', ready: [], pagesRead: 0, pagesPlanned: 0, reason: null, retryAt: null });
    const clock = await source.readClock(input.signal);
    input.signal.throwIfAborted();
    if (clock.warning) warnings.push(clock.warning);
    validateCutoff(input.asOf, clock.asOf);
    const asOf = input.asOf ?? clock.asOf;
    const report = (progress: SnapshotGenerationProgress) => {
      activePhase = progress.phase as SnapshotPhase;
      if (progress.phase !== 'done' && progress.phase !== 'catalog') {
        input.onProgress({
          phase: activePhase,
          ready: progress.ready,
          pagesRead: progress.pagesRead,
          pagesPlanned: progress.pagesPlanned,
        });
      }
      const current = progress.current;
      if (current) {
        const retryKey = `${progress.scale}:${current.cursor ?? ''}:${current.phase}:${current.conflictRetry ? 'c' : ''}:${current.retry ?? ''}`;
        if ((current.phase === 'final-retry' || current.retry === 'final-segment' || current.conflictRetry) && retryKey !== lastRetryKey) {
          lastRetryKey = retryKey;
          input.onRetry?.();
        }
      }
    };
    let result: GenerateFiveSeriesResult;
    let pauses = 0;
    for (;;) {
      try {
        result = await source.generateFiveSeries({
          id: input.id,
          symbol: input.symbol,
          baseAsset: input.item.baseAsset,
          quoteAsset: input.item.quoteAsset,
          catalogAt: input.catalog.at,
          asOf,
          clockSource: clock.clockSource,
          generatedAt: Math.max(Math.floor(this.options.now()), clock.asOf, input.catalog.at),
          warnings,
          signal: input.signal,
          onProgress: report,
        });
        break;
      } catch (error) {
        if (input.signal.aborted || isAbortError(error)) throw abortReason(input.signal);
        if ((error instanceof SnapshotRateLimitError || error instanceof SnapshotBudgetError) && pauses < 3) {
          pauses++;
          input.onRetry?.();
          const waitMs = Math.max(0, error.retryAt - this.options.now());
          input.onProgress({
            phase: (activePhase as SnapshotPhase) === 'done' ? 'assemble' : activePhase,
            reason: 'RATE_LIMIT',
            retryAt: Math.max(1, error.retryAt),
          });
          await delay(waitMs, undefined, { signal: input.signal });
          input.onProgress({ phase: (activePhase as SnapshotPhase) === 'done' ? 'assemble' : activePhase, reason: null, retryAt: null });
          continue;
        }
        throw error;
      }
    }
    input.signal.throwIfAborted();
    const inputs = emptyInputs();
    inputs.extended = !!input.extended;
    await collectReportContext(source, result, inputs, clock.offsetMs, {
      request: this.options.request, now: this.options.now, signal: input.signal,
      waitForBackground,
    }, (phase, pagesRead, pagesPlanned) => {
      activePhase = phase;
      input.onProgress({phase, pagesRead, pagesPlanned});
    }, input.asOf !== undefined);
    input.signal.throwIfAborted();
    const snapshot = result.snapshot;
    snapshot.generatedAt = Math.max(snapshot.generatedAt, Math.floor(this.options.now() + clock.offsetMs),
      inputs.book?.observedAt ?? 0);
    snapshot.insights = buildInsights(snapshot, inputs);
    return snapshot;
  }
}

class SnapshotLibraryAdapter implements SnapshotFileLibrary {
  constructor(private readonly library: SnapshotLibrary) {}

  private translate(error: unknown): never {
    if (error instanceof SnapshotLibraryError) {
      if (error.code === 'CONFLICT') {
        throw new SnapshotJobError(409, 'SNAPSHOT_FILE_CONFLICT', 'Ya existe una captura distinta con ese identificador.');
      }
      if (error.code === 'CORRUPT' || error.code === 'TOO_LARGE') {
        throw new SnapshotJobError(422, 'SNAPSHOT_FILE_CORRUPT', 'No se pudo abrir la captura guardada.');
      }
      if (error.code === 'INVALID_CURSOR') {
        throw new SnapshotJobError(400, 'INVALID_CURSOR', 'Cursor de biblioteca inválido.');
      }
      if (error.code === 'INVALID_ID' || error.code === 'INVALID_QUERY' || error.code === 'INVALID_SNAPSHOT') {
        throw new SnapshotJobError(400, 'VALIDATION_ERROR', error.message);
      }
      throw new SnapshotJobError(503, 'SNAPSHOT_LIBRARY_UNAVAILABLE', 'No se pudo acceder a la biblioteca de capturas.');
    }
    throw error;
  }

  async save(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotSaveReceipt> {
    try {
      await this.library.save(snapshot, signal);
      return { fileName: downloadFileName(snapshot) };
    } catch (error) { this.translate(error); }
  }
  async list(query: SnapshotFilesQuery): Promise<SnapshotFileList> {
    try {
      return await this.library.list(query);
    } catch (error) { this.translate(error); }
  }
  async read(id: string): Promise<SnapshotFile | undefined> {
    try {
      const snapshot = await this.library.read(id);
      if (!snapshot) return undefined;
      return { snapshot, saved: true, fileName: downloadFileName(snapshot) };
    } catch (error) { this.translate(error); }
  }
  async remove(ids: readonly string[]): Promise<SnapshotDeleteResult> {
    try {
      return await this.library.remove(ids);
    } catch (error) { this.translate(error); }
  }
}

export class SnapshotJobs {
  private readonly request: typeof fetch;
  private readonly backgroundGate: BackgroundGate;
  private readonly backtestQueue: BacktestWorkQueue;
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly temporaryTtlMs: number;
  private readonly maxTemporaryResults: number;
  private readonly maxWaiting: number;
  private readonly catalog: SnapshotCatalogPort;
  private readonly source: SnapshotSourcePort;
  private readonly library: SnapshotFileLibrary | null;
  private readonly jobs = new Map<string, JobRecord>();
  private readonly requestIndex = new Map<string, { digest: string; jobId: string }>();
  private readonly terminalOrder: string[] = [];
  private readonly queue: string[] = [];
  private active?: JobRecord;
  private stopped = false;
  private stoppedPromise?: Promise<void>;
  private terminalCounter = 0;

  constructor(options: SnapshotJobsOptions) {
    this.request = options.request;
    this.backgroundGate = options.backgroundGate;
    this.backtestQueue = options.backtestQueue;
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? randomUUID;
    this.temporaryTtlMs = options.temporaryTtlMs ?? SNAPSHOT_TEMPORARY_TTL_MS;
    this.maxTemporaryResults = options.maxTemporaryResults ?? MAX_SNAPSHOT_TEMPORARY_RESULTS;
    this.maxWaiting = options.maxWaiting ?? MAX_SNAPSHOT_JOBS_WAITING;
    const defaultCatalog = new PublicSpotCatalog({
      request: this.request,
      now: this.now,
      waitForBackground: this.backgroundGate.wait,
    });
    const defaultCache = new SnapshotCache();
    this.catalog = options.catalog ?? new PublicSpotCatalogAdapter(defaultCatalog);
    this.source = options.source ?? new SnapshotSourceAdapter({
      request: this.request,
      now: this.now,
      backgroundGate: this.backgroundGate,
      catalog: defaultCatalog,
      cache: defaultCache,
    });
    this.library = options.library === undefined
      ? new SnapshotLibraryAdapter(new SnapshotLibrary(options.reportDirectory))
      : options.library;
  }

  private pruneExpired(): void {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.result && job.expiresAt !== undefined && job.expiresAt <= now) {
        job.result = undefined;
        job.expired = true;
        job.expiresAt = undefined;
        const index = this.terminalOrder.indexOf(job.id);
        if (index >= 0) this.terminalOrder.splice(index, 1);
      }
    }
  }

  private touch(job: JobRecord): void {
    if (!job.result) return;
    const now = this.now();
    if (job.expiresAt !== undefined && job.expiresAt <= now) {
      job.result = undefined;
      job.expired = true;
      job.expiresAt = undefined;
      return;
    }
    job.expiresAt = now + this.temporaryTtlMs;
  }

  private storeTemporary(job: JobRecord, result: SnapshotResult): void {
    this.pruneExpired();
    job.result = result;
    job.expired = false;
    job.expiresAt = this.now() + this.temporaryTtlMs;
    job.terminalOrder = ++this.terminalCounter;
    if (!this.terminalOrder.includes(job.id)) this.terminalOrder.push(job.id);
    while (this.terminalOrder.length > this.maxTemporaryResults) {
      const candidateId = this.terminalOrder.shift()!;
      const candidate = this.jobs.get(candidateId);
      if (!candidate) continue;
      if (candidate.status !== 'completed' && candidate.status !== 'failed' && candidate.status !== 'cancelled') continue;
      if (candidate.result) {
        candidate.result = undefined;
        candidate.expired = true;
        candidate.expiresAt = undefined;
      }
    }
  }

  private terminal(job: JobRecord): void {
    job.finishedAt = this.now();
    job.reason = undefined;
    job.retryAt = undefined;
  }

  progressOf(job: JobRecord): SnapshotProgress {
    return snapshotProgressSchema.parse({
      jobId: job.id,
      symbol: job.symbol,
      status: job.status,
      phase: job.phase,
      ready: job.ready,
      pagesRead: job.pagesRead,
      pagesPlanned: job.pagesPlanned,
      ...(job.reason ? { reason: job.reason } : {}),
      ...(job.retryAt !== undefined ? { retryAt: job.retryAt } : {}),
      ...(job.snapshotId ? { snapshotId: job.snapshotId } : {}),
      ...(job.error ? { error: job.error } : {}),
    });
  }

  async catalogSnapshot(signal?: AbortSignal): Promise<SnapshotCatalogResponse> {
    let catalog: SnapshotCatalogResponse;
    try {
      catalog = await this.catalog.read(signal);
    } catch (error) {
      if (error instanceof SnapshotJobError) throw error;
      if (signal?.aborted || isAbortError(error) && signal?.aborted) throw abortReason(signal!);
      const code = (error as { code?: unknown } | undefined)?.code;
      if (code === 'RATE_LIMIT_429' || code === 'RATE_LIMIT_418' || code === 'EGRESS_BUDGET') {
        throw new SnapshotJobError(429, 'RATE_LIMIT_EXCEEDED', 'Binance limitó las consultas públicas. Espera y vuelve a intentarlo.');
      }
      diagnostics.log('warn', 'SNAPSHOT_CATALOG_READ_FAILED', {
        name: error instanceof Error ? error.name : 'UnknownError',
        code: typeof code === 'string' ? code : undefined,
        message: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      });
      throw new SnapshotJobError(503, 'SNAPSHOT_CATALOG_UNAVAILABLE', 'No se pudo consultar el catálogo público de Binance Spot.');
    }
    const parsed = snapshotCatalogResponseSchema.safeParse(catalog);
    if (!parsed.success) {
      throw new SnapshotJobError(502, 'SNAPSHOT_CATALOG_INVALID', 'El catálogo público no cumple el contrato esperado.');
    }
    return parsed.data;
  }

  private resolveSymbol(input: string, catalog: SnapshotCatalogResponse): SnapshotCatalogItem {
    if (this.catalog.resolve) {
      const item = this.catalog.resolve(input, catalog);
      if (item && item.symbol === `${item.baseAsset}${item.quoteAsset}`) return item;
      throw new SnapshotJobError(404, 'SYMBOL_NOT_FOUND', 'Esa moneda no está disponible en Binance Spot público.');
    }
    return resolveCatalogSymbol(input, catalog);
  }

  create(raw: unknown): SnapshotJobResponse {
    if (this.stopped) throw new SnapshotJobError(503, 'SERVICE_DRAINING', 'El servicio se está cerrando; no se aceptan informes nuevos.');
    const input: SnapshotJobRequest = snapshotJobRequestSchema.parse(raw);
    const digest = JSON.stringify([input.requestId, input.symbol, input.save, !!input.extended, input.asOf]);
    const existing = this.requestIndex.get(input.requestId);
    if (existing) {
      if (existing.digest !== digest) {
        throw new SnapshotJobError(409, 'SNAPSHOT_REQUEST_CONFLICT', 'Ese requestId ya se usó con un contenido distinto.');
      }
      const job = this.jobs.get(existing.jobId);
      if (!job) throw new SnapshotJobError(409, 'SNAPSHOT_REQUEST_CONFLICT', 'El trabajo asociado ya no está disponible.');
      return snapshotJobResponseSchema.parse({ jobId: job.id, status: job.status });
    }
    validateCutoff(input.asOf, this.now());
    const nonTerminal = (this.active ? 1 : 0) + this.queue.filter(id => {
      const job = this.jobs.get(id);
      return job && job.status === 'queued';
    }).length;
    if (nonTerminal >= 1 + this.maxWaiting) {
      throw new SnapshotJobError(429, 'SNAPSHOT_QUEUE_FULL', 'Ya hay un informe generándose y dos en espera en este perfil; espera a que termine alguno o cancela uno.');
    }
    const id = this.createId();
    assertUuid(id);
    const job: JobRecord = {
      id,
      requestId: input.requestId,
      digest,
      symbolInput: input.symbol,
      symbol: input.symbol.replaceAll('/', '').toUpperCase().replaceAll('_', ''),
      saveRequested: input.save,
      extended: !!input.extended,
      asOf: input.asOf,
      status: 'queued',
      phase: 'catalog',
      ready: [],
      pagesRead: 0,
      pagesPlanned: 0,
      reason: 'QUEUE',
      controller: new AbortController(),
      cancelRequested: false,
      published: false,
      expired: false,
      retries: 0,
    };
    this.jobs.set(id, job);
    this.requestIndex.set(input.requestId, { digest, jobId: id });
    this.queue.push(id);
    setImmediate(() => this.pump());
    return snapshotJobResponseSchema.parse({ jobId: id, status: job.status });
  }

  get(jobId: string): SnapshotProgress {
    this.pruneExpired();
    const job = this.jobs.get(assertUuid(jobId));
    if (!job) throw new SnapshotJobError(404, 'SNAPSHOT_NOT_FOUND', 'El trabajo no existe o pertenece a otro perfil.');
    return this.progressOf(job);
  }

  cancel(rawJobId: string): SnapshotProgress {
    this.pruneExpired();
    const job = this.jobs.get(assertUuid(rawJobId));
    if (!job) throw new SnapshotJobError(404, 'SNAPSHOT_NOT_FOUND', 'El trabajo no existe o pertenece a otro perfil.');
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return this.progressOf(job);
    }
    if (job.published) {
      // Un archivo ya publicado no se retira ni se convierte en cancelado.
      return this.progressOf(job);
    }
    job.cancelRequested = true;
    job.reason = undefined;
    job.retryAt = undefined;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      const index = this.queue.indexOf(job.id);
      if (index >= 0) this.queue.splice(index, 1);
      job.controller.abort(new DOMException('Generación cancelada por el usuario.', 'AbortError'));
      this.terminal(job);
      diagnostics.log('info', 'SNAPSHOT_JOB_CANCELLED', {
        jobId: job.id, symbol: job.symbol, status: job.status, phase: job.phase, queue: true,
        durationMs: job.startedAt ? Math.max(0, this.now() - job.startedAt) : 0,
        pagesRead: job.pagesRead, pagesPlanned: job.pagesPlanned, retries: job.retries,
      });
      setImmediate(() => this.pump());
      return this.progressOf(job);
    }
    job.status = 'cancelled';
    const activeReason = new DOMException('Generación cancelada por el usuario.', 'AbortError');
    job.controller.abort(activeReason);
    return this.progressOf(job);
  }

  result(rawJobId: string): SnapshotResult {
    this.pruneExpired();
    const job = this.jobs.get(assertUuid(rawJobId));
    if (!job) throw new SnapshotJobError(404, 'SNAPSHOT_NOT_FOUND', 'El trabajo no existe o pertenece a otro perfil.');
    if (job.status === 'queued' || job.status === 'running' || job.status === 'paused') {
      throw new SnapshotJobError(409, 'RESULT_NOT_READY', 'El informe todavía se está generando.');
    }
    if (job.status !== 'completed') {
      throw new SnapshotJobError(404, 'RESULT_NOT_FOUND', 'El trabajo no produjo un informe descargable.');
    }
    this.touch(job);
    if (!job.result) {
      throw new SnapshotJobError(410, 'RESULT_EXPIRED', 'El resultado temporal expiró; vuelve a generar el informe.');
    }
    const parsed = snapshotResultSchema.safeParse(job.result);
    if (!parsed.success) {
      throw new SnapshotJobError(500, 'RESULT_INVALID', 'El resultado almacenado no cumple el contrato.');
    }
    return parsed.data;
  }

  private async includePreviousQuotes(snapshot: SnapshotV2, signal: AbortSignal) {
    if (!this.library || !snapshot.insights) return;
    try {
      const page = await this.library.list({symbol: snapshot.baseAsset + '/' + snapshot.quoteAsset, limit: 5});
      signal.throwIfAborted();
      const previous = page.items.find(row => row.symbol === snapshot.symbol && row.asOf !== null && row.asOf < snapshot.asOf);
      if (!previous) return;
      const saved = (await this.library.read(previous.id))?.snapshot;
      if (!saved?.insights || saved.symbol !== snapshot.symbol) return;
      const {previousQuotes, book} = saved.insights.inputs;
      const quotes = [...previousQuotes];
      if (book && book.observedAt < snapshot.asOf) quotes.push([book.observedAt, book.bids[0][0], book.asks[0][0]]);
      snapshot.insights = buildInsights(snapshot, {...snapshot.insights.inputs, previousQuotes: quotes.slice(-95)});
    } catch {
      signal.throwIfAborted();
      snapshot.warnings.push({code: 'SPREAD_HISTORY', message: 'No se pudo leer el historial de spread guardado.'});
    }
  }

  private async prunePreviousForSymbol(snapshot: SnapshotV2): Promise<void> {
    if (!this.library) return;
    // Use base/quote notation so canonicalSymbolFilter preserves non-USDT pairs (e.g. ETH/BTC -> ETHBTC).
    const symbolQuery = `${snapshot.baseAsset}/${snapshot.quoteAsset}`;
    const staleIds: string[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    try {
      for (;;) {
        const page = await this.library.list({
          symbol: symbolQuery,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        for (const item of page.items) {
          if (item.quality === 'corrupt' || item.symbol !== snapshot.symbol || item.id === snapshot.id) continue;
          const previous = await this.library.read(item.id);
          if (previous && !previous.snapshot.historical) staleIds.push(item.id);
        }
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) break;
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      if (!staleIds.length) return;
      for (let index = 0; index < staleIds.length; index += MAX_SNAPSHOT_FILE_IDS) {
        await this.library.remove(staleIds.slice(index, index + MAX_SNAPSHOT_FILE_IDS));
      }
      diagnostics.log('info', 'SNAPSHOT_SYMBOL_REPLACED', {
        symbol: snapshot.symbol,
        keptId: snapshot.id,
        removedCount: staleIds.length,
      });
    } catch (error) {
      diagnostics.log('warn', 'SNAPSHOT_PRUNE_SYMBOL_FAILED', {
        symbol: snapshot.symbol,
        keptId: snapshot.id,
        message: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      });
    }
  }

  private async librarySave(snapshot: SnapshotV2, signal?: AbortSignal): Promise<string> {
    if (!this.library) {
      throw new SnapshotJobError(503, 'SNAPSHOT_LIBRARY_UNAVAILABLE', 'La biblioteca de capturas no está disponible en esta instalación. Descarga el informe temporal.');
    }
    const receipt = await this.library.save(snapshot, signal);
    const fileName = snapshotFileNameSchema.safeParse(receipt?.fileName);
    if (!fileName.success) {
      throw new SnapshotJobError(502, 'SNAPSHOT_LIBRARY_INVALID', 'La biblioteca devolvió un nombre de archivo inválido.');
    }
    if (!snapshot.historical) await this.prunePreviousForSymbol(snapshot);
    return fileName.data;
  }

  private async saveAutomatic(job: JobRecord, snapshot: SnapshotV2, signal: AbortSignal): Promise<void> {
    if (job.savedFileName) return;
    try {
      const fileName = await this.librarySave(snapshot, signal);
      job.savedFileName = fileName;
      job.published = true;
      job.saveError = undefined;
    } catch (error) {
      if (signal.aborted || job.cancelRequested || isAbortError(error)) throw abortReason(signal);
      if (error instanceof SnapshotJobError && error.status === 409) {
        job.saveError = 'Ya existe una captura distinta con ese identificador; no se guardó este archivo.';
        return;
      }
      job.saveError = 'No se pudo guardar en la biblioteca local. Descarga el informe temporal antes de salir.';
    }
  }

  save(rawJobId: string): Promise<SnapshotResult> {
    this.pruneExpired();
    const job = this.jobs.get(assertUuid(rawJobId));
    if (!job) return Promise.reject(new SnapshotJobError(404, 'SNAPSHOT_NOT_FOUND', 'El trabajo no existe o pertenece a otro perfil.'));
    if (job.status === 'queued' || job.status === 'running' || job.status === 'paused') {
      return Promise.reject(new SnapshotJobError(409, 'RESULT_NOT_READY', 'El informe todavía se está generando.'));
    }
    if (job.status !== 'completed') {
      return Promise.reject(new SnapshotJobError(404, 'RESULT_NOT_FOUND', 'El trabajo no produjo un informe descargable.'));
    }
    this.touch(job);
    if (!job.result) {
      return Promise.reject(new SnapshotJobError(410, 'RESULT_EXPIRED', 'El resultado temporal expiró; vuelve a generar el informe.'));
    }
    if (job.result.saved && job.result.fileName) return Promise.resolve(job.result);
    if (job.savePromise) return job.savePromise;
    const save = (async (): Promise<SnapshotResult> => {
      const snapshot = job.result!.snapshot;
      try {
        const fileName = await this.librarySave(snapshot);
        job.savedFileName = fileName;
        job.published = true;
        job.saveError = undefined;
        const saved = snapshotResultSchema.parse({ snapshot, saved: true, fileName });
        job.result = saved;
        job.expiresAt = this.now() + this.temporaryTtlMs;
        return saved;
      } catch (error) {
        if (error instanceof SnapshotJobError && error.status === 409) throw error;
        if (error instanceof SnapshotJobError && error.status === 503 && !this.library) {
          const advisory = 'La biblioteca de capturas no está disponible en esta instalación. Descarga el informe temporal.';
          job.saveError = advisory;
          const result = snapshotResultSchema.parse({ snapshot, saved: false, saveError: advisory });
          job.result = result;
          return result;
        }
        job.saveError = 'No se pudo guardar en la biblioteca local. Descarga el informe temporal antes de salir.';
        const result = snapshotResultSchema.parse({ snapshot, saved: false, saveError: job.saveError });
        job.result = result;
        return result;
      }
    })();
    job.savePromise = save.finally(() => { job.savePromise = undefined; });
    return job.savePromise;
  }

  private applyProgress(job: JobRecord, update: SnapshotSourceProgress): void {
    if (job.status === 'cancelled' || job.cancelRequested) return;
    if (update.phase && update.phase !== 'done') job.phase = update.phase;
    if (update.ready) job.ready = [...update.ready];
    else if (update.phase && (SCALE_KEYS as readonly string[]).includes(update.phase) && !job.ready.includes(update.phase as ApiScale)) {
      // La fuente puede no repetir ready; el estado sigue siendo válido y liviano.
    }
    if (update.pagesRead !== undefined) job.pagesRead = Math.max(job.pagesRead, update.pagesRead);
    if (update.pagesPlanned !== undefined) job.pagesPlanned = Math.max(job.pagesPlanned, update.pagesPlanned);
    if (update.reason !== undefined) {
      if (update.reason === null) {
        if (job.status === 'paused') job.status = 'running';
        job.reason = undefined;
        job.retryAt = undefined;
      } else {
        job.status = 'paused';
        job.reason = update.reason;
        if (update.retryAt === null) job.retryAt = undefined;
        else if (typeof update.retryAt === 'number') job.retryAt = Math.max(1, Math.floor(update.retryAt));
      }
    } else if (update.retryAt === null) {
      job.retryAt = undefined;
    } else if (typeof update.retryAt === 'number') {
      job.retryAt = Math.max(1, Math.floor(update.retryAt));
    }
  }

  private async executeJob(job: JobRecord, signal: AbortSignal): Promise<void> {
    job.status = 'running';
    job.phase = 'catalog';
    job.reason = undefined;
    job.retryAt = undefined;
    job.error = undefined;
    job.ready = [];
    job.pagesRead = 0;
    job.pagesPlanned = 0;
    job.startedAt = this.now();
    const started = performance.now();
    let decodedSnapshot: SnapshotV2 | undefined;
    try {
      signal.throwIfAborted();
      const catalog = await this.catalogSnapshot(signal);
      signal.throwIfAborted();
      const item = this.resolveSymbol(job.symbolInput, catalog);
      job.symbol = item.symbol;
      const snapshotId = this.createId();
      assertUuid(snapshotId);
      job.snapshotId = snapshotId;
      signal.throwIfAborted();
      const snapshot = await this.source.generate({
        id: snapshotId,
        extended: job.extended,
        asOf: job.asOf,
        symbol: item.symbol,
        item,
        catalog,
        signal,
        onProgress: update => this.applyProgress(job, update),
        onRetry: () => { job.retries++; },
      });
      signal.throwIfAborted();
      if (job.asOf !== undefined) snapshot.historical = true;
      await this.includePreviousQuotes(snapshot, signal);
      signal.throwIfAborted();
      const decoded = decodeSnapshotV2(snapshot);
      if (!decoded) throw new SnapshotJobError(502, 'SNAPSHOT_INVALID', 'La fuente devolvió una captura que no cumple el contrato v2.');
      decodedSnapshot = decoded;
      if (decoded.symbol !== item.symbol) {
        throw new SnapshotJobError(502, 'SNAPSHOT_INVALID', 'La captura no corresponde al símbolo solicitado.');
      }
      if (job.asOf !== undefined && decoded.asOf !== job.asOf) {
        throw new SnapshotJobError(502, 'SNAPSHOT_INVALID', 'La captura no corresponde a la fecha «Hasta» solicitada.');
      }
      const barCount = SCALE_KEYS.reduce((total, key) => total + decoded.series[key].bars.length, 0);
      if (barCount === 0) {
        throw new SnapshotJobError(422, 'NO_MARKET_DATA', 'No se recibió ninguna vela válida de Binance Spot público; no se publicó un informe.');
      }
      job.snapshotId = decoded.id;
      if (job.saveRequested) {
        job.phase = 'save';
        if (job.cancelRequested && !job.published) throw abortReason(signal);
        await this.saveAutomatic(job, decoded, signal);
      }
      if (signal.aborted && !job.published) throw abortReason(signal);
      const result = snapshotResultSchema.parse({
        snapshot: decoded,
        saved: Boolean(job.savedFileName),
        ...(job.savedFileName ? { fileName: job.savedFileName } : {}),
        ...(job.saveError ? { saveError: job.saveError } : {}),
      });
      job.result = result;
      job.status = 'completed';
      job.phase = 'done';
      job.ready = [...SCALE_KEYS];
      this.terminal(job);
      this.storeTemporary(job, result);
      const gaps = SCALE_KEYS.reduce((total, key) => total + decoded.series[key].gaps.length, 0);
      diagnostics.log('info', 'SNAPSHOT_JOB_COMPLETED', {
        jobId: job.id, symbol: job.symbol, status: job.status, durationMs: Math.round(performance.now() - started),
        pagesRead: job.pagesRead, pagesPlanned: job.pagesPlanned, gaps, retries: job.retries,
        cancelled: false, saved: Boolean(job.savedFileName), saveError: Boolean(job.saveError),
        clockSource: decoded.clockSource,
      });
    } catch (error) {
      if (job.published && job.savedFileName && decodedSnapshot) {
        // Si la publicación ya ocurrió, la cancelación no puede retirar el archivo ni el resultado.
        const result = snapshotResultSchema.parse({ snapshot: decodedSnapshot, saved: true, fileName: job.savedFileName });
        job.result = result;
        job.status = 'completed';
        job.phase = 'done';
        job.ready = [...SCALE_KEYS];
        this.terminal(job);
        this.storeTemporary(job, result);
        return;
      }
      if (signal.aborted || job.cancelRequested || isAbortError(error) || (job.status as string) === 'cancelled') {
        job.status = 'cancelled';
        job.reason = undefined;
        job.retryAt = undefined;
        this.terminal(job);
        diagnostics.log('info', 'SNAPSHOT_JOB_CANCELLED', {
          jobId: job.id, symbol: job.symbol, status: job.status, phase: job.phase,
          durationMs: Math.round(performance.now() - started),
          pagesRead: job.pagesRead, pagesPlanned: job.pagesPlanned, retries: job.retries, queue: false,
        });
        return;
      }
      const code = error instanceof SnapshotJobError ? error.code : 'SNAPSHOT_FAILED';
      const message = error instanceof SnapshotJobError
        ? error.message
        : safeMessage(error, 'No se pudo generar el informe de mercado. Inténtalo de nuevo.');
      job.status = 'failed';
      job.error = { code, message };
      this.terminal(job);
      diagnostics.log('warn', 'SNAPSHOT_JOB_FAILED', {
        jobId: job.id, symbol: job.symbol, status: job.status, phase: job.phase, code,
        durationMs: Math.round(performance.now() - started),
        pagesRead: job.pagesRead, pagesPlanned: job.pagesPlanned, retries: job.retries,
      });
    }
  }

  private pump(): void {
    if (this.stopped || this.active) return;
    while (this.queue.length) {
      const id = this.queue.shift()!;
      const job = this.jobs.get(id);
      if (!job || job.status !== 'queued' || job.cancelRequested) continue;
      this.active = job;
      job.status = 'running';
      job.reason = undefined;
      const running = (async () => {
        try {
          await this.backtestQueue.run(job.controller.signal, signal => this.executeJob(job, signal));
        } catch (error) {
          if (job.published && job.savedFileName && job.result) {
            job.status = 'completed';
            job.phase = 'done';
            this.terminal(job);
            this.storeTemporary(job, job.result);
          } else if (job.controller.signal.aborted || job.cancelRequested || isAbortError(error) || job.status === 'cancelled') {
            job.status = 'cancelled';
            job.reason = undefined;
            job.retryAt = undefined;
            this.terminal(job);
          } else {
            const code = error instanceof SnapshotJobError ? error.code : 'SNAPSHOT_FAILED';
            const message = error instanceof SnapshotJobError
              ? error.message
              : error instanceof Error && /cola|demasiad/i.test(error.message)
                ? 'La cola de trabajo está ocupada; inténtalo de nuevo cuando termine otra tarea.'
                : 'No se pudo iniciar la generación del informe.';
            job.status = 'failed';
            job.error = { code, message };
            this.terminal(job);
          }
        } finally {
          if (this.active === job) this.active = undefined;
          this.pump();
        }
      })();
      job.promise = running;
      return;
    }
  }

  async listFiles(rawQuery: unknown): Promise<SnapshotFileList> {
    const parsedQuery = snapshotFilesQuerySchema.parse(rawQuery ?? {});
    const query: SnapshotFilesQuery = {
      ...parsedQuery,
      ...(parsedQuery.symbol ? { symbol: canonicalSymbolFilter(parsedQuery.symbol) } : {}),
    };
    if (!this.library) return { items: [], total: 0 };
    const result = await this.library.list(query);
    const parsed = snapshotFileListSchema.safeParse(result);
    if (!parsed.success) {
      throw new SnapshotJobError(502, 'SNAPSHOT_LIBRARY_INVALID', 'La biblioteca devolvió una lista que no cumple el contrato.');
    }
    return parsed.data;
  }

  async readCapture(id: string): Promise<SnapshotV2> {
    const validId = assertUuid(id);
    this.pruneExpired();
    for (const job of this.jobs.values()) {
      if (job.status === 'completed' && job.result?.snapshot.id === validId) {
        this.touch(job);
        return job.result.snapshot;
      }
    }
    return (await this.readFile(validId)).snapshot;
  }

  async readFile(id: string): Promise<SnapshotFile> {
    const validId = assertUuid(id);
    if (!this.library) throw new SnapshotJobError(404, 'SNAPSHOT_FILE_NOT_FOUND', 'La captura guardada no existe.');
    const result = await this.library.read(validId);
    if (!result) throw new SnapshotJobError(404, 'SNAPSHOT_FILE_NOT_FOUND', 'La captura guardada no existe o pertenece a otro perfil.');
    const parsed = snapshotFileSchema.safeParse(result);
    if (!parsed.success) {
      throw new SnapshotJobError(422, 'SNAPSHOT_FILE_CORRUPT', 'No se pudo abrir la captura guardada.');
    }
    return parsed.data;
  }

  async deleteFiles(raw: unknown): Promise<SnapshotDeleteResult> {
    const input = snapshotDeleteRequestSchema.parse(raw);
    const valid = [...new Set(input.ids.map(id => assertUuid(id)))].slice(0, MAX_SNAPSHOT_FILE_IDS);
    if (!this.library) return snapshotDeleteResultSchema.parse({ deleted: [], missing: valid, failed: [] });
    const result = await this.library.remove(valid);
    const parsed = snapshotDeleteResultSchema.safeParse(result);
    if (!parsed.success) {
      throw new SnapshotJobError(502, 'SNAPSHOT_LIBRARY_INVALID', 'La biblioteca devolvió un resultado de borrado inválido.');
    }
    return parsed.data;
  }

  async stop(): Promise<void> {
    if (this.stoppedPromise) return this.stoppedPromise;
    this.stopped = true;
    for (const id of this.queue.splice(0)) {
      const job = this.jobs.get(id);
      if (!job || job.status !== 'queued') continue;
      job.cancelRequested = true;
      job.status = 'cancelled';
      this.terminal(job);
      job.controller.abort(new DOMException('El servicio se está cerrando.', 'AbortError'));
    }
    const active = this.active;
    if (active && !active.controller.signal.aborted) {
      active.cancelRequested = true;
      if (active.status !== 'completed' && active.status !== 'failed' && active.status !== 'cancelled') {
        active.status = 'cancelled';
      }
      active.controller.abort(new DOMException('El servicio se está cerrando.', 'AbortError'));
    }
    this.stoppedPromise = (async () => {
      if (active?.promise) await active.promise.catch(() => {});
      this.active = undefined;
      this.queue.length = 0;
      this.jobs.clear();
      this.requestIndex.clear();
      this.terminalOrder.length = 0;
    })();
    return this.stoppedPromise;
  }

  dispose(): void {
    void this.stop();
  }
}
