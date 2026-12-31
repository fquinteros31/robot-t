import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { aggregate15s, assertValidSeries, bounds, SCALE_KEYS } from '../shared/market-bars';
import type { Bar, Gap, Scale, Series, SnapshotV2, SourceInterval } from '../shared/market-snapshot';
import {
  BinanceRateLimitCoordinator,
  defaultEgressBudget,
  defaultRateLimitCoordinator,
  SharedEgressBudget,
} from './binance-rate-limit';
import {
  cancellableSleep,
  PUBLIC_DATA_HOST,
  PublicSpotCatalog,
  requestPublicJson,
  SnapshotBudgetError,
  SnapshotContractError,
  SnapshotHttpError,
  SnapshotNetworkError,
  SnapshotRateLimitError,
  type PublicSleep,
  type PublicSpotCatalogOptions,
  type SymbolResolution,
  type CatalogSnapshot,
} from './public-spot-catalog';
import {
  SNAPSHOT_CACHE_BLOCK_MS,
  SNAPSHOT_CACHE_STEP_MS,
  snapshotCacheKey,
  SnapshotCache,
  type SnapshotCacheInterval,
} from './snapshot-cache';
import type { BackgroundGate } from './trading-priority';

export {
  SnapshotBudgetError,
  SnapshotContractError,
  SnapshotHttpError,
  SnapshotNetworkError,
  SnapshotRateLimitError,
};

/**
 * Public source for v2 market snapshots (B02).
 *
 * Public API intended for B03:
 * - `ExchangeClock.sync/refresh`: one `/api/v3/time` per job with midpoint offset/latency,
 *   60 s renewal and marked local fallback.
 * - `parseKlinesPage`: strict validation of kline indices 0..10.
 * - `downloadKlinePages`: paginated async generator (1000 source candles per page).
 * - `collectSeries`: cache-aware collection/assembly of one scale with progress callbacks.
 * - `generateFiveSeries`: sequential micro -> macro generation with progress callbacks.
 * - `SnapshotSource`: convenience facade joining catalog, clock and series generation.
 */

export const CLOCK_RENEW_MS = 60_000;
export const KLINES_PAGE_LIMIT = 1000;
export const SOURCE_INTERVAL_BY_SCALE: Record<Scale, SourceInterval> = {
  micro: '1s',
  short: '1m',
  day: '5m',
  week: '1h',
  macro: '4h',
};
export const SOURCE_STEP_MS: Record<SourceInterval, number> = {
  '1s': 1_000,
  '1m': 60_000,
  '5m': 300_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
};

export interface SnapshotWarning {
  code: string;
  scale?: Scale;
  message: string;
}

type GapReason = Gap['reason'];

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted', 'AbortError');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseFiniteInteger(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseSafeNonNegativeInteger(value: unknown): number | undefined {
  const parsed = parseFiniteInteger(value);
  return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

function parseDecimalValue(value: unknown, positive: boolean): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    const parsed = new Decimal(value);
    if (!parsed.isFinite() || parsed.isNegative() || (positive ? !parsed.gt(0) : !parsed.gte(0))) return undefined;
    return parsed.toFixed();
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > 80 || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return undefined;
  try {
    const parsed = new Decimal(text);
    if (!parsed.isFinite() || parsed.isNegative() || (positive ? !parsed.gt(0) : !parsed.gte(0))) return undefined;
    return parsed.toFixed();
  } catch {
    return undefined;
  }
}

function sameBar(a: Bar, b: Bar): boolean {
  return a.t === b.t
    && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c
    && a.baseVolume === b.baseVolume && a.quoteVolume === b.quoteVolume
    && a.trades === b.trades && a.takerBuyBase === b.takerBuyBase && a.takerBuyQuote === b.takerBuyQuote;
}

export interface KlineParseContext {
  cursor: number;
  edge: number;
  sourceMs: number;
}

export interface ParsedKlinePage {
  bars: Bar[];
  gaps: Gap[];
  duplicates: number;
  conflicts: number;
  invalid: number;
}

interface RowAttempt {
  bar?: Bar;
  invalid: boolean;
}

function inferCell(row: unknown, context: KlineParseContext): number | undefined {
  if (!Array.isArray(row) || !row.length) return undefined;
  const time = parseFiniteInteger(row[0]);
  if (time === undefined) return undefined;
  const cell = Math.floor(time / context.sourceMs) * context.sourceMs;
  if (cell < context.cursor || cell >= context.edge) return undefined;
  return cell;
}

function validateRow(row: unknown, cell: number, context: KlineParseContext): RowAttempt {
  if (!Array.isArray(row) || (row.length !== 11 && row.length !== 12)) return { invalid: true };
  const time = parseFiniteInteger(row[0]);
  if (time === undefined || time !== cell || time % context.sourceMs !== 0) return { invalid: true };
  const closeTime = parseFiniteInteger(row[6]);
  if (closeTime === undefined || closeTime !== time + context.sourceMs - 1) return { invalid: true };
  if (time < context.cursor || time + context.sourceMs > context.edge) return { invalid: true };

  const open = parseDecimalValue(row[1], true);
  const high = parseDecimalValue(row[2], true);
  const low = parseDecimalValue(row[3], true);
  const close = parseDecimalValue(row[4], true);
  if (!open || !high || !low || !close) return { invalid: true };
  const o = new Decimal(open);
  const h = new Decimal(high);
  const l = new Decimal(low);
  const c = new Decimal(close);
  if (l.gt(Decimal.min(o, c)) || h.lt(Decimal.max(o, c))) return { invalid: true };

  const baseVolume = parseDecimalValue(row[5], false);
  const quoteVolume = parseDecimalValue(row[7], false);
  const trades = parseSafeNonNegativeInteger(row[8]);
  if (!baseVolume || !quoteVolume || trades === undefined) return { invalid: true };
  const takerBuyBase = parseDecimalValue(row[9], false);
  const takerBuyQuote = parseDecimalValue(row[10], false);
  if (!takerBuyBase || !takerBuyQuote) return { invalid: true };
  if (new Decimal(takerBuyBase).gt(new Decimal(baseVolume))
    || new Decimal(takerBuyQuote).gt(new Decimal(quoteVolume))) return { invalid: true };

  return {
    invalid: false,
    bar: {
      t: time,
      o: open,
      h: high,
      l: low,
      c: close,
      baseVolume,
      quoteVolume,
      trades,
      takerBuyBase,
      takerBuyQuote,
    },
  };
}

/**
 * Strict parser for one Binance kline page. Indices 0..10 are validated; index 11 (ignore)
 * is accepted only as an extra field of the official 12-column response.
 *
 * Invalid rows only invalidate their own opening cell. Identical duplicates are discarded;
 * different rows for the same opening become a `conflict` gap and are counted so the caller
 * can perform its bounded retry. Missing valid timestamps are left for series assembly, which
 * fills exact coverage gaps without inventing candles.
 */
export function parseKlinesPage(data: unknown, context: KlineParseContext): ParsedKlinePage {
  if (!Array.isArray(data)) throw new SnapshotContractError('Binance no entregó una página de velas válida.');
  if (!Number.isSafeInteger(context.cursor) || !Number.isSafeInteger(context.edge) || context.edge <= context.cursor
    || !Number.isSafeInteger(context.sourceMs) || context.sourceMs <= 0) {
    throw new Error('Contexto de página de velas inválido');
  }
  const attempts = new Map<number, RowAttempt>();
  const conflictCells = new Set<number>();
  let duplicates = 0;
  for (const row of data) {
    const cell = inferCell(row, context);
    if (cell === undefined) continue;
    const attempt = validateRow(row, cell, context);
    const existing = attempts.get(cell);
    if (!existing) {
      attempts.set(cell, attempt);
      continue;
    }
    if (existing.bar && attempt.bar) {
      if (sameBar(existing.bar, attempt.bar)) {
        duplicates++;
      } else {
        conflictCells.add(cell);
        attempts.delete(cell);
      }
    } else if (existing.bar || attempt.bar) {
      conflictCells.add(cell);
      attempts.delete(cell);
    } else {
      attempts.set(cell, { invalid: true });
    }
  }

  const bars: Bar[] = [];
  const gaps: Gap[] = [];
  let invalid = 0;
  const cells = [...new Set<number>([...attempts.keys(), ...conflictCells])].sort((a, b) => a - b);
  for (const cell of cells) {
    if (conflictCells.has(cell)) {
      gaps.push({ from: cell, toExclusive: cell + context.sourceMs, reason: 'conflict' });
      continue;
    }
    const attempt = attempts.get(cell)!;
    if (attempt.bar) bars.push(attempt.bar);
    else {
      invalid++;
      gaps.push({ from: cell, toExclusive: cell + context.sourceMs, reason: 'invalid' });
    }
  }
  return { bars, gaps, duplicates, conflicts: conflictCells.size, invalid };
}

export interface ClockReading {
  asOf: number;
  clockSource: 'exchange' | 'local-estimate';
  offsetMs: number;
  latencyMs: number;
  warning?: SnapshotWarning;
  renewed?: boolean;
  issue?:{kind:'slow'|'unavailable'|'rate-limit';retryAt?:number;httpStatus?:number};
}

export interface ExchangeClockOptions {
  request: typeof fetch;
  now?: () => number;
  waitForBackground?: (signal?: AbortSignal) => Promise<void>;
  limiter?: BinanceRateLimitCoordinator;
  budget?: SharedEgressBudget;
  egressKey?: string;
  sleep?: PublicSleep;
  random?: () => number;
  timeoutMs?: number;
  retries?: number;
}

interface ClockState {
  lastAttemptAt: number;
  offsetMs: number;
  latencyMs: number;
  asOf: number;
  clockSource: 'exchange' | 'local-estimate';
  warning?: SnapshotWarning;
  issue?: ClockReading['issue'];
}

/**
 * Exchange clock for snapshots. The first `sync()` performs one `/api/v3/time` request and
 * computes the offset from the midpoint between send and response. Later `refresh()` calls
 * renew only after 60 s. A failed clock falls back to local time marked `local-estimate`.
 */
export class ExchangeClock {
  private state?: ClockState;
  private readonly now: () => number;
  private readonly options: ExchangeClockOptions;

  constructor(options: ExchangeClockOptions, private readonly live?:{maxLatencyMs:number;retryMs:number}) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  private reading(renewed: boolean): ClockReading {
    const state = this.state!;
    return {
      asOf: state.asOf,
      clockSource: state.clockSource,
      offsetMs: state.offsetMs,
      latencyMs: state.latencyMs,
      ...(state.warning ? { warning: { ...state.warning } } : {}),
      ...(state.issue ? {issue:{...state.issue}} : {}),
      renewed,
    };
  }

  async sync(signal?: AbortSignal, options: { force?: boolean } = {}): Promise<ClockReading> {
    signal?.throwIfAborted();
    const now = this.now();
    const renewal=this.state?.issue&&this.live?this.live.retryMs:CLOCK_RENEW_MS;
    if (!options.force && this.state && (now - this.state.lastAttemptAt < renewal || now < (this.state.issue?.retryAt??0)))
      return this.reading(false);
    const primary = `${PUBLIC_DATA_HOST}/api/v3/time`;
    const read=(url:string)=>requestPublicJson<{serverTime?:unknown}>(url,{
      ...this.options,signal,now:this.now,sleep:this.options.sleep??cancellableSleep,
      random:this.options.random??Math.random,retries:this.options.retries??2,
    });
    try {
      const alternate='https://api-gcp.binance.com/api/v3/time';
      let usedAlternate=false;
      let response=await read(primary).catch(error=>{
        if(!this.live||signal?.aborted||!(error instanceof SnapshotNetworkError||
          error instanceof SnapshotHttpError&&error.status>=500))throw error;
        usedAlternate=true;
        return read(alternate);
      });
      if(this.live&&!usedAlternate&&response.receivedAt-response.sentAt>this.live.maxLatencyMs){
        const backup=await read(alternate);
        if(backup.receivedAt-backup.sentAt<response.receivedAt-response.sentAt)response=backup;
      }
      signal?.throwIfAborted();
      const serverTime = response.data && typeof response.data.serverTime === 'number'
        ? response.data.serverTime
        : NaN;
      if (!Number.isFinite(serverTime) || serverTime <= 0) throw new SnapshotContractError('Hora de Binance inválida.');
      const latencyMs = Math.max(0, response.receivedAt - response.sentAt);
      const midpoint = (response.sentAt + response.receivedAt) / 2;
      const offsetMs = Math.round(serverTime - midpoint);
      const asOf = Math.max(0, Math.round(response.receivedAt + offsetMs));
      this.state = {
        lastAttemptAt: this.now(),
        offsetMs,
        latencyMs,
        asOf,
        clockSource: 'exchange',
        ...(this.live&&latencyMs>this.live.maxLatencyMs?{issue:{kind:'slow' as const}}:{}),
      };
      return this.reading(true);
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal);
      const localNow = this.now();
      this.state = {
        lastAttemptAt: localNow,
        offsetMs: 0,
        latencyMs: 0,
        asOf: localNow,
        clockSource: 'local-estimate',
        ...(this.live?{issue:error instanceof SnapshotRateLimitError?{kind:'rate-limit' as const,retryAt:error.retryAt}:
          {kind:'unavailable' as const,httpStatus:error instanceof SnapshotHttpError?error.status:undefined}}:{}),
        warning: {
          code: 'CLOCK_LOCAL_ESTIMATE',
          message: `No se pudo consultar la hora de Binance (${messageOf(error)}). Se usa la hora local con aviso, solo para lectura.`,
        },
      };
      return this.reading(true);
    }
  }

  /** Renews the clock when 60 s have elapsed since the last attempt. */
  async refresh(signal?: AbortSignal): Promise<ClockReading> {
    return this.sync(signal);
  }

  currentAsOf(): number {
    if (!this.state) return this.now();
    if (this.state.clockSource === 'local-estimate') return this.now();
    return Math.round(this.now() + this.state.offsetMs);
  }

  snapshot(): ClockReading | undefined {
    return this.state ? this.reading(false) : undefined;
  }
}

export async function readExchangeClock(options: ExchangeClockOptions, signal?: AbortSignal): Promise<ClockReading> {
  return new ExchangeClock(options).sync(signal, { force: true });
}

export interface DownloadKlinesOptions extends Omit<ExchangeClockOptions, 'signal'> {
  symbol: string;
  interval: SourceInterval;
  from: number;
  toExclusive: number;
  signal: AbortSignal;
}

export interface KlinePage {
  symbol: string;
  interval: SourceInterval;
  from: number;
  toExclusive: number;
  cursor: number;
  edge: number;
  pageIndex: number;
  pagesRead: number;
  plannedPages: number;
  bars: Bar[];
  gaps: Gap[];
  duplicates: number;
  conflicts: number;
  invalid: number;
  failed: boolean;
  conflictRetry: boolean;
  source: 'network';
}

interface SegmentResult {
  bars: Bar[];
  gaps: Gap[];
  duplicates: number;
  conflicts: number;
  invalid: number;
  failed: boolean;
  conflictRetry: boolean;
  attempts: number;
}

function failedSegment(cursor: number, edge: number): SegmentResult {
  return {
    bars: [],
    gaps: [{ from: cursor, toExclusive: edge, reason: 'unavailable' }],
    duplicates: 0,
    conflicts: 0,
    invalid: 0,
    failed: true,
    conflictRetry: false,
    attempts: 0,
  };
}

interface SegmentFetchOptions extends DownloadKlinesOptions {
  cursor: number;
  edge: number;
  sourceMs: number;
}

async function fetchKlineSegment(options: SegmentFetchOptions): Promise<SegmentResult> {
  const { symbol, interval, cursor, edge, sourceMs, request, now = Date.now, signal } = options;
  const query = new URLSearchParams({
    symbol,
    interval,
    startTime: String(cursor),
    endTime: String(edge - 1),
    limit: String(KLINES_PAGE_LIMIT),
  });
  const url = `${PUBLIC_DATA_HOST}/api/v3/klines?${query}`;
  const callOnce = async (): Promise<{ data: unknown; attempts: number }> => {
    const response = await requestPublicJson<unknown>(url, {
      request,
      now,
      signal,
      waitForBackground: options.waitForBackground,
      limiter: options.limiter,
      budget: options.budget,
      egressKey: options.egressKey,
      sleep: options.sleep,
      random: options.random,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
    });
    return { data: response.data, attempts: response.attempts };
  };

  let attemptsTotal = 0;
  let data: unknown;
  try {
    const first = await callOnce();
    data = first.data;
    attemptsTotal = first.attempts;
  } catch (error) {
    if (error instanceof SnapshotRateLimitError || error instanceof SnapshotBudgetError) throw error;
    if (error instanceof SnapshotHttpError && error.status < 500) throw error;
    if (signal.aborted) throw abortReason(signal);
    // Transport/5xx exhaustion or malformed JSON: preserve the failed segment as an unavailable gap.
    return failedSegment(cursor, edge);
  }

  let parsed: ParsedKlinePage;
  try {
    parsed = parseKlinesPage(data, { cursor, edge, sourceMs });
  } catch (error) {
    if (error instanceof SnapshotContractError) return failedSegment(cursor, edge);
    throw error;
  }

  let conflictRetry = false;
  if (parsed.conflicts > 0) {
    conflictRetry = true;
    try {
      const second = await callOnce();
      attemptsTotal += second.attempts;
      const retried = parseKlinesPage(second.data, { cursor, edge, sourceMs });
      parsed = retried;
    } catch (error) {
      if (error instanceof SnapshotRateLimitError || error instanceof SnapshotBudgetError) throw error;
      if (error instanceof SnapshotHttpError && error.status < 500 && error.status !== 408) throw error;
      if (signal.aborted) throw abortReason(signal);
      // The first page keeps its valid rows and conflict gaps; no extra retry.
    }
  }

  return {
    bars: parsed.bars,
    gaps: parsed.gaps,
    duplicates: parsed.duplicates,
    conflicts: parsed.conflicts,
    invalid: parsed.invalid,
    failed: false,
    conflictRetry,
    attempts: attemptsTotal,
  };
}

/**
 * Async generator over requested page windows. The cursor always advances by requested
 * segment even when a page is empty, so empty initial pages for a new listing never discard
 * later pages. A transport failure yields one final page carrying an `unavailable` gap for
 * that segment and stops; already yielded pages remain available to the caller/cache.
 */
export async function* downloadKlinePages(options: DownloadKlinesOptions): AsyncGenerator<KlinePage> {
  const { symbol, interval, from, toExclusive, signal } = options;
  const sourceMs = SOURCE_STEP_MS[interval];
  if (!symbol || typeof symbol !== 'string') throw new Error('Símbolo inválido');
  if (!sourceMs) throw new Error('Intervalo de fuente inválido');
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(toExclusive) || toExclusive <= from) {
    throw new Error('Rango de descarga inválido');
  }
  const span = KLINES_PAGE_LIMIT * sourceMs;
  const plannedPages = Math.ceil((toExclusive - from) / span);
  let cursor = from;
  let pageIndex = 0;
  const waitForBackground = options.waitForBackground ?? (async () => {});
  while (cursor < toExclusive) {
    signal.throwIfAborted();
    await waitForBackground(signal);
    signal.throwIfAborted();
    const edge = Math.min(toExclusive, cursor + span);
    const result = await fetchKlineSegment({ ...options, sourceMs, cursor, edge });
    yield {
      symbol,
      interval,
      from,
      toExclusive,
      cursor,
      edge,
      pageIndex,
      pagesRead: pageIndex + 1,
      plannedPages,
      bars: result.bars,
      gaps: result.gaps,
      duplicates: result.duplicates,
      conflicts: result.conflicts,
      invalid: result.invalid,
      failed: result.failed,
      conflictRetry: result.conflictRetry,
      source: 'network',
    };
    if (result.failed) return;
    cursor = edge;
    pageIndex++;
  }
}

const GAP_PRIORITY: Record<GapReason, number> = {
  missing: 0,
  beforeListing: 1,
  unavailable: 2,
  invalid: 3,
  conflict: 4,
};

function recordGap(
  gapsByCell: Map<number, GapReason>,
  validBars: Map<number, Bar>,
  gap: Gap,
  sourceMs: number,
): void {
  if (gap.toExclusive <= gap.from || gap.from % sourceMs !== 0 || gap.toExclusive % sourceMs !== 0) return;
  for (let cell = gap.from; cell < gap.toExclusive; cell += sourceMs) {
    const current = gapsByCell.get(cell) ?? 'missing';
    if (GAP_PRIORITY[gap.reason] >= GAP_PRIORITY[current]) gapsByCell.set(cell, gap.reason);
    validBars.delete(cell);
  }
}

function mergeGaps(gaps: Gap[]): Gap[] {
  const merged: Gap[] = [];
  for (const gap of gaps) {
    const last = merged[merged.length - 1];
    if (last && last.reason === gap.reason && last.toExclusive === gap.from) {
      last.toExclusive = gap.toExclusive;
    } else {
      merged.push({ ...gap });
    }
  }
  return merged;
}

export interface SeriesProgress {
  scale: Scale;
  symbol: string;
  interval: SourceInterval;
  from: number;
  toExclusive: number;
  phase: 'download' | 'final-retry' | 'assemble';
  cursor?: number;
  edge?: number;
  pageIndex?: number;
  pagesRead: number;
  pagesPlanned: number;
  bars: number;
  gaps: number;
  failed?: boolean;
  conflictRetry?: boolean;
  retry?: 'final-segment';
  cacheBlocks: number;
}

export interface SeriesCollectionOptions extends Omit<ExchangeClockOptions, 'signal'> {
  symbol: string;
  scale: Scale;
  asOf: number;
  signal: AbortSignal;
  waitForBackground?: (signal?: AbortSignal) => Promise<void>;
  backgroundGate?: BackgroundGate;
  cache?: SnapshotCache;
  onProgress?: (progress: SeriesProgress) => void;
}

export interface SeriesCollectionResult {
  series: Series;
  pagesRead: number;
  pagesPlanned: number;
  finalRetryUsed: boolean;
  cacheBlocksStored: number;
  cacheBlocksRead: number;
}

interface MissingRange {
  start: number;
  end: number;
}

function mergeMissingRanges(ranges: MissingRange[]): MissingRange[] {
  ranges.sort((a, b) => a.start - b.start);
  const merged: MissingRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * Collects one scale into a B01 `Series`, using the v2 in-memory block cache for already
 * finished portions and downloading only missing extremes/ranges. Progress is reported via
 * `onProgress` and completed blocks are committed after every page (finished work survives
 * later failures, cancellation or rate-limit pauses).
 */
export async function collectSeries(options: SeriesCollectionOptions): Promise<SeriesCollectionResult> {
  const {
    symbol,
    scale,
    asOf,
    signal,
    request,
    now = Date.now,
    cache,
    onProgress,
  } = options;
  signal.throwIfAborted();
  if (!symbol || typeof symbol !== 'string') throw new Error('Símbolo inválido');
  if (!Number.isFinite(asOf) || asOf <= 0) throw new Error('Corte asOf inválido');
  const interval = SOURCE_INTERVAL_BY_SCALE[scale];
  if (!interval) throw new Error('Escala inválida');
  const sourceMs = SOURCE_STEP_MS[interval];
  const range = bounds(scale, asOf);
  const { from, toExclusive, expected, stepMs } = range;
  if (!Number.isFinite(from) || !Number.isFinite(toExclusive) || toExclusive <= from || expected <= 0) {
    throw new Error('Rango de serie inválido');
  }
  const waitForBackground = options.waitForBackground ?? options.backgroundGate?.wait ?? (async () => {});
  const cacheInterval: SnapshotCacheInterval = scale === 'micro' ? '15s' : interval;
  const cacheBlockMs = SNAPSHOT_CACHE_BLOCK_MS[cacheInterval];
  const cacheBlockStep = SNAPSHOT_CACHE_STEP_MS[cacheInterval];

  const cachedGroupBars = new Map<number, Bar>();
  const cachedNativeBars = new Map<number, Bar>();
  const missing: MissingRange[] = [];
  let cacheBlocksRead = 0;
  for (let blockStart = Math.floor(from / cacheBlockMs) * cacheBlockMs; blockStart < toExclusive; blockStart += cacheBlockMs) {
    const blockEnd = blockStart + cacheBlockMs;
    const interStart = Math.max(from, blockStart);
    const interEnd = Math.min(toExclusive, blockEnd);
    if (interStart >= interEnd) continue;
    let cached: readonly Bar[] | undefined;
    if (cache) {
      const key = { symbol, interval: cacheInterval, start: blockStart, end: blockEnd };
      const got = cache.get(key);
      const expectedBlockBars = (blockEnd - blockStart) / cacheBlockStep;
      if (got && got.length === expectedBlockBars) cached = got;
    }
    if (cached) {
      cacheBlocksRead++;
      for (const bar of cached) {
        if (bar.t < interStart || bar.t >= interEnd) continue;
        if (scale === 'micro') cachedGroupBars.set(bar.t, bar);
        else cachedNativeBars.set(bar.t, bar);
      }
    } else {
      missing.push({ start: interStart, end: interEnd });
    }
  }
  const missingRanges = mergeMissingRanges(missing);
  const pageSpan = KLINES_PAGE_LIMIT * sourceMs;
  const pagesPlanned = missingRanges.reduce((sum, item) => sum + Math.ceil((item.end - item.start) / pageSpan), 0);
  let pagesRead = 0;

  const validBars = new Map<number, Bar>();
  const gapsByCell = new Map<number, GapReason>();
  const storedBlockKeys = new Set<string>();
  let cacheBlocksStored = 0;
  let finalRetryUsed = false;
  let failedPage = false;

  const emit = (progress: Omit<SeriesProgress, 'scale' | 'symbol' | 'interval' | 'from' | 'toExclusive' | 'pagesPlanned' | 'pagesRead' | 'bars' | 'gaps' | 'cacheBlocks'>) => {
    onProgress?.({
      scale,
      symbol,
      interval,
      from,
      toExclusive,
      pagesRead,
      pagesPlanned,
      bars: validBars.size + cachedNativeBars.size,
      gaps: gapsByCell.size,
      cacheBlocks: cacheBlocksStored,
      ...progress,
    });
  };

  const commitCompleteBlocks = () => {
    if (!cache) return;
    for (let blockStart = Math.ceil(from / cacheBlockMs) * cacheBlockMs; blockStart + cacheBlockMs <= toExclusive; blockStart += cacheBlockMs) {
      const blockEnd = blockStart + cacheBlockMs;
      const key = { symbol, interval: cacheInterval, start: blockStart, end: blockEnd };
      const keyString = snapshotCacheKey(key);
      if (storedBlockKeys.has(keyString) || cache.has(key)) continue;
      if (cacheInterval === '15s') {
        const bars: Bar[] = [];
        let complete = true;
        for (let groupStart = blockStart; groupStart < blockEnd; groupStart += 15_000) {
          const cachedGroup = cachedGroupBars.get(groupStart);
          if (cachedGroup) {
            bars.push(cachedGroup);
            continue;
          }
          const rows: Bar[] = [];
          for (let index = 0; index < 15; index++) {
            const t = groupStart + index * 1_000;
            const bar = validBars.get(t);
            if (!bar || gapsByCell.has(t)) {
              complete = false;
              break;
            }
            rows.push(bar);
          }
          if (!complete) break;
          const aggregated = aggregate15s(groupStart, rows);
          if (!aggregated) {
            complete = false;
            break;
          }
          bars.push(aggregated);
        }
        if (complete && cache.set(key, bars)) {
          storedBlockKeys.add(keyString);
          cacheBlocksStored++;
        }
      } else {
        const bars: Bar[] = [];
        let complete = true;
        for (let t = blockStart; t < blockEnd; t += sourceMs) {
          const bar = validBars.get(t);
          if (!bar || gapsByCell.has(t)) {
            complete = false;
            break;
          }
          bars.push(bar);
        }
        if (complete && cache.set(key, bars)) {
          storedBlockKeys.add(keyString);
          cacheBlocksStored++;
        }
      }
    }
  };

  const mergeResult = (result: SegmentResult) => {
    for (const bar of result.bars) {
      const existing = validBars.get(bar.t);
      if (existing && !sameBar(existing, bar)) {
        validBars.delete(bar.t);
        gapsByCell.set(bar.t, 'conflict');
        continue;
      }
      validBars.set(bar.t, bar);
      gapsByCell.delete(bar.t);
    }
    for (const gap of result.gaps) recordGap(gapsByCell, validBars, gap, sourceMs);
  };

  emit({ phase: 'download' });

  for (const rangeItem of missingRanges) {
    if (failedPage) break;
    for await (const page of downloadKlinePages({
      symbol,
      interval,
      from: rangeItem.start,
      toExclusive: rangeItem.end,
      request,
      now,
      signal,
      waitForBackground,
      limiter: options.limiter,
      budget: options.budget,
      egressKey: options.egressKey,
      sleep: options.sleep,
      random: options.random,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
    })) {
      pagesRead++;
      mergeResult({
        bars: page.bars,
        gaps: page.gaps,
        duplicates: page.duplicates,
        conflicts: page.conflicts,
        invalid: page.invalid,
        failed: page.failed,
        conflictRetry: page.conflictRetry,
        attempts: 1,
      });
      commitCompleteBlocks();
      emit({
        phase: 'download',
        cursor: page.cursor,
        edge: page.edge,
        pageIndex: page.pageIndex,
        failed: page.failed,
        conflictRetry: page.conflictRetry,
      });
      if (page.failed) {
        failedPage = true;
        break;
      }
    }
  }

  const lastUnitState = (): 'complete' | 'missing' | 'other' => {
    if (scale === 'micro') {
      const groupStart = toExclusive - 15_000;
      if (cachedGroupBars.has(groupStart)) return 'complete';
      const rows: Bar[] = [];
      for (let index = 0; index < 15; index++) {
        const t = groupStart + index * 1_000;
        if (gapsByCell.has(t)) return 'other';
        const bar = validBars.get(t);
        if (!bar) return 'missing';
        rows.push(bar);
      }
      return aggregate15s(groupStart, rows) ? 'complete' : 'other';
    }
    const lastTime = toExclusive - stepMs;
    if (cachedNativeBars.has(lastTime)) return 'complete';
    if (validBars.has(lastTime) && !gapsByCell.has(lastTime)) return 'complete';
    if (gapsByCell.has(lastTime)) return 'other';
    return 'missing';
  };

  if (!failedPage && lastUnitState() === 'missing') {
    // One bounded retry of the final requested page segment, without moving asOf.
    signal.throwIfAborted();
    await waitForBackground(signal);
    signal.throwIfAborted();
    const segmentCount = Math.ceil((toExclusive - from) / pageSpan);
    const lastStart = from + (segmentCount - 1) * pageSpan;
    const result = await fetchKlineSegment({
      symbol,
      interval,
      from,
      toExclusive,
      request,
      now,
      signal,
      sourceMs,
      cursor: lastStart,
      edge: toExclusive,
      waitForBackground,
      limiter: options.limiter,
      budget: options.budget,
      egressKey: options.egressKey,
      sleep: options.sleep,
      random: options.random,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
    });
    finalRetryUsed = true;
    pagesRead++;
    mergeResult(result);
    commitCompleteBlocks();
    emit({
      phase: 'final-retry',
      cursor: lastStart,
      edge: toExclusive,
      failed: result.failed,
      conflictRetry: result.conflictRetry,
      retry: 'final-segment',
    });
  }

  emit({ phase: 'assemble' });
  const bars: Bar[] = [];
  const gaps: Gap[] = [];
  const pushGap = (fromTime: number, toExclusiveTime: number, reason: GapReason) => {
    const last = gaps[gaps.length - 1];
    if (last && last.reason === reason && last.toExclusive === fromTime) last.toExclusive = toExclusiveTime;
    else gaps.push({ from: fromTime, toExclusive: toExclusiveTime, reason });
  };

  if (scale === 'micro') {
    for (let groupStart = from; groupStart < toExclusive; groupStart += stepMs) {
      const cachedGroup = cachedGroupBars.get(groupStart);
      if (cachedGroup) {
        bars.push(cachedGroup);
        continue;
      }
      const rows: Bar[] = [];
      let reason: GapReason | undefined;
      for (let index = 0; index < 15; index++) {
        const t = groupStart + index * 1_000;
        const cellReason = gapsByCell.get(t);
        if (cellReason && GAP_PRIORITY[cellReason] > GAP_PRIORITY[reason ?? 'missing']) reason = cellReason;
        const bar = validBars.get(t);
        if (!bar) {
          reason ??= 'missing';
          continue;
        }
        rows.push(bar);
      }
      let aggregated: Bar | undefined;
      if (!reason && rows.length === 15) aggregated = aggregate15s(groupStart, rows);
      if (aggregated) {
        bars.push(aggregated);
      } else {
        pushGap(groupStart, groupStart + stepMs, reason ?? 'invalid');
      }
    }
  } else {
    for (let t = from; t < toExclusive; t += stepMs) {
      const bar = validBars.get(t) ?? cachedNativeBars.get(t);
      if (bar && !gapsByCell.has(t)) {
        bars.push(bar);
      } else {
        pushGap(t, t + stepMs, gapsByCell.get(t) ?? 'missing');
      }
    }
  }

  const normalizedGaps = mergeGaps(gaps);
  const covered = bars.length + normalizedGaps.reduce((sum, gap) => sum + (gap.toExclusive - gap.from) / stepMs, 0);
  if (covered !== expected) {
    throw new Error(`Invariante de cobertura incumplida en ${scale}: ${covered} != ${expected}`);
  }
  const status: Series['status'] = normalizedGaps.length === 0 ? 'complete' : bars.length === 0 ? 'unavailable' : 'partial';
  const series: Series = {
    key: scale,
    stepMs,
    source: interval,
    from,
    toExclusive,
    expected,
    status,
    gaps: normalizedGaps,
    bars,
  };
  assertValidSeries(series);
  return { series, pagesRead, pagesPlanned, finalRetryUsed, cacheBlocksStored, cacheBlocksRead };
}

export interface SnapshotGenerationProgress {
  scale?: Scale;
  phase: 'catalog' | 'clock' | Scale | 'assemble' | 'done';
  ready: Scale[];
  pagesRead: number;
  pagesPlanned: number;
  current?: SeriesProgress;
}

export interface GenerateFiveSeriesOptions extends Omit<ExchangeClockOptions, 'signal'> {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  catalogAt: number;
  asOf: number;
  clockSource: 'exchange' | 'local-estimate';
  generatedAt?: number;
  id?: string;
  warnings?: SnapshotWarning[];
  signal: AbortSignal;
  waitForBackground?: (signal?: AbortSignal) => Promise<void>;
  backgroundGate?: BackgroundGate;
  cache?: SnapshotCache;
  onProgress?: (progress: SnapshotGenerationProgress) => void;
}

export interface GenerateFiveSeriesResult {
  snapshot: SnapshotV2;
  series: Record<Scale, Series>;
  pagesRead: number;
  pagesPlanned: number;
}

/**
 * Generates all five series in order micro -> short -> day -> week -> macro with one frozen
 * asOf. The callback reports cumulative pages and ready scales for B03 job progress.
 */
export async function generateFiveSeries(options: GenerateFiveSeriesOptions): Promise<GenerateFiveSeriesResult> {
  const {
    symbol,
    baseAsset,
    quoteAsset,
    catalogAt,
    asOf,
    clockSource,
    signal,
    onProgress,
    cache,
  } = options;
  const result: Partial<Record<Scale, Series>> = {};
  const ready: Scale[] = [];
  let pagesRead = 0;
  let pagesPlanned = 0;
  onProgress?.({ phase: 'catalog', ready: [...ready], pagesRead, pagesPlanned });
  onProgress?.({ phase: 'clock', ready: [...ready], pagesRead, pagesPlanned });

  for (const scale of SCALE_KEYS) {
    signal.throwIfAborted();
    const collection = await collectSeries({
      symbol,
      scale,
      asOf,
      request: options.request,
      now: options.now,
      signal,
      waitForBackground: options.waitForBackground,
      backgroundGate: options.backgroundGate,
      limiter: options.limiter,
      budget: options.budget,
      egressKey: options.egressKey,
      cache,
      sleep: options.sleep,
      random: options.random,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
      onProgress: progress => {
        onProgress?.({
          scale,
          phase: scale,
          ready: [...ready],
          pagesRead: pagesRead + progress.pagesRead,
          pagesPlanned: pagesPlanned + progress.pagesPlanned,
          current: progress,
        });
      },
    });
    pagesRead += collection.pagesRead;
    pagesPlanned += collection.pagesPlanned;
    result[scale] = collection.series;
    ready.push(scale);
  }

  onProgress?.({ phase: 'assemble', ready: [...ready], pagesRead, pagesPlanned });
  const series = result as Record<Scale, Series>;
  const snapshot: SnapshotV2 = {
    version: 2,
    id: options.id ?? randomUUID(),
    source: 'binance-spot-public',
    symbol,
    baseAsset,
    quoteAsset,
    asOf,
    generatedAt: options.generatedAt ?? (options.now ?? Date.now)(),
    clockSource,
    catalogAt,
    series,
    warnings: options.warnings ? options.warnings.map(warning => ({ ...warning })) : [],
  };
  onProgress?.({ phase: 'done', ready: [...ready], pagesRead, pagesPlanned });
  return { snapshot, series, pagesRead, pagesPlanned };
}

export interface SnapshotSourceOptions {
  request: typeof fetch;
  now?: () => number;
  waitForBackground?: (signal?: AbortSignal) => Promise<void>;
  backgroundGate?: BackgroundGate;
  limiter?: BinanceRateLimitCoordinator;
  budget?: SharedEgressBudget;
  egressKey?: string;
  cache?: SnapshotCache;
  sleep?: PublicSleep;
  random?: () => number;
  timeoutMs?: number;
  retries?: number;
  catalog?: PublicSpotCatalog;
  catalogOptions?: Partial<Omit<PublicSpotCatalogOptions, 'request'>>;
}

/**
 * B03-facing facade: catalog/resolution, clock, per-scale collection and five-series
 * generation all share the same public request controls and v2 cache.
 */
export class SnapshotSource {
  readonly cache: SnapshotCache;
  readonly catalog: PublicSpotCatalog;
  readonly clock: ExchangeClock;
  private readonly options: SnapshotSourceOptions;

  constructor(options: SnapshotSourceOptions) {
    this.options = options;
    const now = options.now ?? Date.now;
    const requestOptions: ExchangeClockOptions = {
      request: options.request,
      now,
      waitForBackground: options.waitForBackground ?? options.backgroundGate?.wait,
      limiter: options.limiter ?? defaultRateLimitCoordinator,
      budget: options.budget ?? defaultEgressBudget,
      egressKey: options.egressKey,
      sleep: options.sleep,
      random: options.random,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
    };
    this.cache = options.cache ?? new SnapshotCache();
    this.catalog = options.catalog ?? new PublicSpotCatalog({
      ...requestOptions,
      ...(options.catalogOptions ?? {}),
    });
    this.clock = new ExchangeClock(requestOptions);
  }

  async readCatalog(signal?: AbortSignal): Promise<CatalogSnapshot> {
    return this.catalog.read(signal);
  }

  async resolveSymbol(input: string, signal?: AbortSignal): Promise<{ catalog: CatalogSnapshot; resolution: SymbolResolution }> {
    return this.catalog.resolve(input, signal);
  }

  async readClock(signal?: AbortSignal): Promise<ClockReading> {
    return this.clock.sync(signal, { force: true });
  }

  async collectScale(
    scale: Scale,
    symbol: string,
    asOf: number,
    signal: AbortSignal,
    onProgress?: (progress: SeriesProgress) => void,
  ): Promise<SeriesCollectionResult> {
    return collectSeries({
      symbol,
      scale,
      asOf,
      request: this.options.request,
      now: this.options.now,
      signal,
      waitForBackground: this.options.waitForBackground,
      backgroundGate: this.options.backgroundGate,
      limiter: this.options.limiter,
      budget: this.options.budget,
      egressKey: this.options.egressKey,
      cache: this.cache,
      sleep: this.options.sleep,
      random: this.options.random,
      timeoutMs: this.options.timeoutMs,
      retries: this.options.retries,
      onProgress,
    });
  }

  async generateFiveSeries(
    input: Omit<GenerateFiveSeriesOptions, keyof ExchangeClockOptions | 'signal' | 'cache'> & { signal: AbortSignal },
  ): Promise<GenerateFiveSeriesResult> {
    return generateFiveSeries({
      ...input,
      request: this.options.request,
      now: this.options.now,
      waitForBackground: this.options.waitForBackground,
      backgroundGate: this.options.backgroundGate,
      limiter: this.options.limiter,
      budget: this.options.budget,
      egressKey: this.options.egressKey,
      cache: this.cache,
      sleep: this.options.sleep,
      random: this.options.random,
      timeoutMs: this.options.timeoutMs,
      retries: this.options.retries,
    });
  }
}
