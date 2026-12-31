import Decimal from 'decimal.js';
import { decodeInsights, type SnapshotInsights } from './snapshot-insights';

/**
 * Contrato público v2 de una captura de mercado (Binance Spot público).
 * Los importes viajan como cadenas decimales canónicas y los tiempos en
 * milisegundos Unix UTC. Los límites derecho de cada serie son exclusivos.
 */
export const SCALE_KEYS = ['micro', 'short', 'day', 'week', 'macro'] as const;
export type Scale = (typeof SCALE_KEYS)[number];
export type SourceInterval = '1s' | '1m' | '5m' | '1h' | '4h';
export type GapReason = 'missing' | 'invalid' | 'conflict' | 'unavailable' | 'beforeListing';
export type SeriesStatus = 'complete' | 'partial' | 'unavailable';

export type Bar = {
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  baseVolume: string;
  quoteVolume: string;
  trades: number;
  takerBuyBase: string;
  takerBuyQuote: string;
};

export type Gap = {
  from: number;
  toExclusive: number;
  reason: GapReason;
};

export interface Series {
  key: Scale;
  stepMs: number;
  source: SourceInterval;
  from: number;
  toExclusive: number;
  expected: number;
  status: SeriesStatus;
  gaps: Gap[];
  bars: Bar[];
}

export interface SnapshotV2 {
  version: 2;
  id: string;
  source: 'binance-spot-public';
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  asOf: number;
  historical?: true;
  generatedAt: number;
  clockSource: 'exchange' | 'local-estimate';
  catalogAt: number;
  series: Record<Scale, Series>;
  insights?: SnapshotInsights;
  warnings: { code: string; scale?: Scale; message: string }[];
}

export interface SeriesBounds {
  from: number;
  toExclusive: number;
  stepMs: number;
  expected: number;
}

export const SCALE_SPECS: Record<Scale, { stepMs: number; source: SourceInterval; sourceStepMs: number }> = {
  micro: { stepMs: 15_000, source: '1s', sourceStepMs: 1_000 },
  short: { stepMs: 60_000, source: '1m', sourceStepMs: 60_000 },
  day: { stepMs: 300_000, source: '5m', sourceStepMs: 300_000 },
  week: { stepMs: 3_600_000, source: '1h', sourceStepMs: 3_600_000 },
  macro: { stepMs: 14_400_000, source: '4h', sourceStepMs: 14_400_000 },
};

export const GAP_REASONS: readonly GapReason[] = [
  'missing', 'invalid', 'conflict', 'unavailable', 'beforeListing',
];
export const SERIES_STATUSES: readonly SeriesStatus[] = ['complete', 'partial', 'unavailable'];

/** Límite de lectura propuesto para un informe v2 serializado. */
export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

const H = 3_600_000;
const MAX_DATE_MS = 8_640_000_000_000_000;
const MAX_DECIMAL_LENGTH = 100;
const MAX_WARNINGS = 200;
const MAX_WARNING_CODE = 100;
const MAX_WARNING_MESSAGE = 2_000;

const floorTo = (t: number, step: number) => Math.floor(t / step) * step;

/** Retroceso de dos meses calendario en UTC con ajuste al último día válido. */
export function twoMonthsBeforeUTC(end: number): number {
  const d = new Date(end);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 2);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.getTime();
}

function isScale(value: unknown): value is Scale {
  return typeof value === 'string' && (SCALE_KEYS as readonly string[]).includes(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): value is number {
  return isNonNegativeSafeInt(value) && value > 0 && value <= MAX_DATE_MS;
}

/** Bordes exactos UTC de cada escala para un único reloj de referencia. */
export function bounds(key: Scale, asOf: number): SeriesBounds {
  if (!isScale(key)) throw new RangeError('Escala desconocida');
  if (!Number.isSafeInteger(asOf) || asOf < 0 || asOf > MAX_DATE_MS) {
    throw new RangeError('asOf inválido');
  }
  const stepMs = SCALE_SPECS[key].stepMs;
  const toExclusive = floorTo(asOf, stepMs);
  const from = key === 'macro'
    ? twoMonthsBeforeUTC(toExclusive)
    : toExclusive - { micro: 4, short: 12, day: 24, week: 168 }[key] * H;
  if (!Number.isSafeInteger(from) || from < 0 || toExclusive <= from) {
    throw new RangeError('Ventana fuera de rango');
  }
  const expected = (toExclusive - from) / stepMs;
  if (!Number.isSafeInteger(expected) || expected <= 0) {
    throw new RangeError('Ventana desalineada');
  }
  return { from, toExclusive, stepMs, expected };
}

// ---------------------------------------------------------------------------
// Validación de valores del contrato (runtime, sin casts de confianza)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record);
  if (actual.length !== keys.length) return false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return false;
  }
  return true;
}

const BAR_KEYS = [
  't', 'o', 'h', 'l', 'c', 'baseVolume', 'quoteVolume', 'trades', 'takerBuyBase', 'takerBuyQuote',
] as const;
const GAP_KEYS = ['from', 'toExclusive', 'reason'] as const;
const SERIES_KEYS = [
  'key', 'stepMs', 'source', 'from', 'toExclusive', 'expected', 'status', 'gaps', 'bars',
] as const;
const SNAPSHOT_KEYS = [
  'version', 'id', 'source', 'symbol', 'baseAsset', 'quoteAsset', 'asOf', 'generatedAt',
  'clockSource', 'catalogAt', 'series', 'warnings',
] as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function canonicalDecimal(value: unknown, allowZero: boolean): { text: string; number: Decimal } | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DECIMAL_LENGTH) return null;
  if (!/^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(value)) return null;
  let number: Decimal;
  try {
    number = new Decimal(value);
  } catch {
    return null;
  }
  if (!number.isFinite()) return null;
  if (allowZero ? number.isNegative() : !number.greaterThan(0)) return null;
  if (number.toFixed() !== value) return null;
  return { text: value, number };
}

/** Precio positivo o volumen no negativo en cadena decimal canónica. */
export function isCanonicalDecimal(value: unknown, options: { allowZero?: boolean } = {}): value is string {
  return canonicalDecimal(value, options.allowZero === true) !== null;
}

/** Decodifica y valida una vela con llaves exactas, OHLC, volúmenes y trades. */
export function decodeBar(value: unknown): Bar | null {
  if (!isRecord(value) || !hasExactKeys(value, BAR_KEYS)) return null;
  const t = value.t;
  if (!isNonNegativeSafeInt(t)) return null;
  const o = canonicalDecimal(value.o, false);
  const h = canonicalDecimal(value.h, false);
  const l = canonicalDecimal(value.l, false);
  const c = canonicalDecimal(value.c, false);
  const baseVolume = canonicalDecimal(value.baseVolume, true);
  const quoteVolume = canonicalDecimal(value.quoteVolume, true);
  const trades = value.trades;
  const takerBuyBase = canonicalDecimal(value.takerBuyBase, true);
  const takerBuyQuote = canonicalDecimal(value.takerBuyQuote, true);
  if (!o || !h || !l || !c || !baseVolume || !quoteVolume || !takerBuyBase || !takerBuyQuote) return null;
  if (!isNonNegativeSafeInt(trades)) return null;
  // l <= min(o, c) <= max(o, c) <= h
  if (l.number.gt(o.number) || l.number.gt(c.number)) return null;
  if (h.number.lt(o.number) || h.number.lt(c.number)) return null;
  if (takerBuyBase.number.gt(baseVolume.number)) return null;
  if (takerBuyQuote.number.gt(quoteVolume.number)) return null;
  return {
    t,
    o: o.text,
    h: h.text,
    l: l.text,
    c: c.text,
    baseVolume: baseVolume.text,
    quoteVolume: quoteVolume.text,
    trades,
    takerBuyBase: takerBuyBase.text,
    takerBuyQuote: takerBuyQuote.text,
  };
}

export function decodeGap(value: unknown): Gap | null {
  if (!isRecord(value) || !hasExactKeys(value, GAP_KEYS)) return null;
  const from = value.from;
  const toExclusive = value.toExclusive;
  const reason = value.reason;
  if (!isNonNegativeSafeInt(from) || !isNonNegativeSafeInt(toExclusive) || from >= toExclusive) return null;
  if (typeof reason !== 'string' || !(GAP_REASONS as readonly string[]).includes(reason)) return null;
  return { from, toExclusive, reason: reason as GapReason };
}

/** Devuelve el motivo del primer incumplimiento de una serie, o null si es válida. */
export function seriesProblem(value: unknown): string | null {
  if (!isRecord(value) || !hasExactKeys(value, SERIES_KEYS)) return 'llaves de serie inválidas';
  const keyValue = value.key;
  if (!isScale(keyValue)) return 'escala desconocida';
  const key = keyValue;
  const spec = SCALE_SPECS[key];
  if (value.stepMs !== spec.stepMs) return 'stepMs no corresponde a la escala';
  if (value.source !== spec.source) return 'fuente no corresponde a la escala';

  const from = value.from;
  const toExclusive = value.toExclusive;
  const expected = value.expected;
  if (!isNonNegativeSafeInt(from) || !isNonNegativeSafeInt(toExclusive) || !isNonNegativeSafeInt(expected)) {
    return 'bordes inválidos';
  }
  if (expected <= 0) return 'cantidad esperada inválida';

  let windowBounds: SeriesBounds;
  try {
    windowBounds = bounds(key, toExclusive);
  } catch {
    return 'ventana fuera de rango';
  }
  if (
    windowBounds.from !== from ||
    windowBounds.toExclusive !== toExclusive ||
    windowBounds.stepMs !== spec.stepMs ||
    windowBounds.expected !== expected
  ) return 'la ventana no coincide con los bordes de la escala';

  const status = value.status;
  if (status !== 'complete' && status !== 'partial' && status !== 'unavailable') return 'estado inválido';

  const barsRaw = value.bars;
  const gapsRaw = value.gaps;
  if (!Array.isArray(barsRaw) || !Array.isArray(gapsRaw)) return 'barras o huecos inválidos';
  if (barsRaw.length > expected) return 'demasiadas barras para la ventana';
  if (gapsRaw.length > expected) return 'demasiados huecos para la ventana';

  const bars: Bar[] = [];
  let previousT: number | undefined;
  for (let index = 0; index < barsRaw.length; index++) {
    const bar = decodeBar(barsRaw[index]);
    if (!bar) return `barra inválida en posición ${index}`;
    if (bar.t < from || bar.t >= toExclusive) return `barra fuera de ventana en posición ${index}`;
    if ((bar.t - from) % spec.stepMs !== 0) return `barra desalineada en posición ${index}`;
    if (previousT !== undefined && bar.t <= previousT) return 'barras desordenadas o solapadas';
    previousT = bar.t;
    bars.push(bar);
  }

  const gaps: Gap[] = [];
  let previousGap: Gap | undefined;
  let gapCells = 0;
  for (let index = 0; index < gapsRaw.length; index++) {
    const gap = decodeGap(gapsRaw[index]);
    if (!gap) return `hueco inválido en posición ${index}`;
    if (gap.from < from || gap.toExclusive > toExclusive) return `hueco fuera de ventana en posición ${index}`;
    if ((gap.from - from) % spec.stepMs !== 0 || (gap.toExclusive - from) % spec.stepMs !== 0) {
      return `hueco desalineado en posición ${index}`;
    }
    if (previousGap) {
      if (gap.from < previousGap.toExclusive) return 'huecos desordenados o solapados';
      if (gap.from === previousGap.toExclusive && gap.reason === previousGap.reason) {
        return 'huecos contiguos con la misma razón sin unir';
      }
    }
    const cells = (gap.toExclusive - gap.from) / spec.stepMs;
    if (!Number.isSafeInteger(cells) || cells <= 0) return 'tamaño de hueco inválido';
    gapCells += cells;
    if (!Number.isSafeInteger(gapCells)) return 'cobertura inválida';
    previousGap = gap;
    gaps.push(gap);
  }

  const events: { start: number; end: number }[] = [];
  for (const bar of bars) events.push({ start: bar.t, end: bar.t + spec.stepMs });
  for (const gap of gaps) events.push({ start: gap.from, end: gap.toExclusive });
  events.sort((a, b) => a.start - b.start);
  let cursor = from;
  for (const event of events) {
    if (event.start < cursor) return 'barras y huecos se solapan';
    if (event.start > cursor) return 'cobertura incompleta';
    if (event.end > toExclusive) return 'evento fuera de ventana';
    cursor = event.end;
  }
  if (cursor !== toExclusive) return 'cobertura incompleta';
  if (bars.length + gapCells !== expected) return 'barras y huecos no suman lo esperado';

  const derivedStatus: SeriesStatus = bars.length === 0
    ? 'unavailable'
    : gaps.length === 0
      ? 'complete'
      : 'partial';
  if (status !== derivedStatus) return 'estado incoherente con la cobertura';
  return null;
}

/** Lanza Error si la serie no cumple orden, solapamientos, estado o cobertura. */
export function assertValidSeries(series: Series): void {
  const problem = seriesProblem(series);
  if (problem) throw new Error(`Serie inválida: ${problem}`);
}

// ---------------------------------------------------------------------------
// Decodificador robusto de SnapshotV2
// ---------------------------------------------------------------------------

export interface SnapshotDecodeOptions {
  /** Límite de bytes serializados; por omisión MAX_SNAPSHOT_BYTES. */
  maxBytes?: number;
}

const textEncoder = new TextEncoder();

function byteLength(text: string): number {
  return textEncoder.encode(text).length;
}

function assetCode(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLength &&
    /^[A-Z0-9]+$/.test(value);
}

function decodeSeries(value: unknown, key: Scale, asOf: number): Series | null {
  if (!isRecord(value) || !hasExactKeys(value, SERIES_KEYS)) return null;
  if (value.key !== key) return null;
  const spec = SCALE_SPECS[key];
  if (value.stepMs !== spec.stepMs || value.source !== spec.source) return null;

  const from = value.from;
  const toExclusive = value.toExclusive;
  const expected = value.expected;
  if (!isNonNegativeSafeInt(from) || !isNonNegativeSafeInt(toExclusive) || !isNonNegativeSafeInt(expected)) {
    return null;
  }
  let windowBounds: SeriesBounds;
  try {
    windowBounds = bounds(key, asOf);
  } catch {
    return null;
  }
  if (
    windowBounds.from !== from ||
    windowBounds.toExclusive !== toExclusive ||
    windowBounds.expected !== expected ||
    windowBounds.stepMs !== spec.stepMs
  ) return null;

  const status = value.status;
  if (status !== 'complete' && status !== 'partial' && status !== 'unavailable') return null;

  const gapsRaw = value.gaps;
  const barsRaw = value.bars;
  if (!Array.isArray(gapsRaw) || !Array.isArray(barsRaw)) return null;
  if (gapsRaw.length > expected || barsRaw.length > expected) return null;

  const gaps: Gap[] = [];
  for (const entry of gapsRaw) {
    const gap = decodeGap(entry);
    if (!gap) return null;
    gaps.push(gap);
  }
  const bars: Bar[] = [];
  for (const entry of barsRaw) {
    const bar = decodeBar(entry);
    if (!bar) return null;
    bars.push(bar);
  }

  const series: Series = {
    key,
    stepMs: spec.stepMs,
    source: spec.source,
    from,
    toExclusive,
    expected,
    status,
    gaps,
    bars,
  };
  return seriesProblem(series) === null ? series : null;
}

function decodeWarnings(value: unknown): SnapshotV2['warnings'] | null {
  if (!Array.isArray(value) || value.length > MAX_WARNINGS) return null;
  const warnings: SnapshotV2['warnings'] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    for (const key of Object.keys(entry)) {
      if (key !== 'code' && key !== 'scale' && key !== 'message') return null;
    }
    if (
      !Object.prototype.hasOwnProperty.call(entry, 'code') ||
      !Object.prototype.hasOwnProperty.call(entry, 'message')
    ) return null;
    const code = entry.code;
    const message = entry.message;
    if (typeof code !== 'string' || !code.trim() || code.length > MAX_WARNING_CODE) return null;
    if (typeof message !== 'string' || !message.trim() || message.length > MAX_WARNING_MESSAGE) return null;
    let scale: Scale | undefined;
    if (Object.prototype.hasOwnProperty.call(entry, 'scale')) {
      if (!isScale(entry.scale)) return null;
      scale = entry.scale;
    }
    warnings.push({ code, ...(scale ? { scale } : {}), message });
  }
  return warnings;
}

/**
 * Decodifica un SnapshotV2 desde un objeto ya parseado o desde texto JSON.
 * Valida tamaño, versión, llaves exactas, UUID, símbolos, tiempos, series
 * completas (bordes, orden, solapamiento y cobertura), decimales canónicos,
 * trades y avisos. Devuelve null ante cualquier contrato inválido o dañado.
 */
export function decodeSnapshotV2(value: unknown, options: SnapshotDecodeOptions = {}): SnapshotV2 | null {
  const maxBytes = options?.maxBytes ?? MAX_SNAPSHOT_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return null;

  let parsed: unknown;
  if (typeof value === 'string') {
    if (byteLength(value) > maxBytes) return null;
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  } else {
    parsed = value;
    if (!isRecord(parsed)) return null;
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(parsed);
    } catch {
      return null;
    }
    if (serialized === undefined || byteLength(serialized) > maxBytes) return null;
  }
  if (!isRecord(parsed)) return null;
  const optionalKeys = ['insights', 'historical'].filter(key => Object.hasOwn(parsed, key));
  if (!hasExactKeys(parsed, [...SNAPSHOT_KEYS, ...optionalKeys])) return null;

  if (parsed.version !== 2) return null;
  const id = parsed.id;
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null;
  if (parsed.source !== 'binance-spot-public') return null;

  const symbol = parsed.symbol;
  const baseAsset = parsed.baseAsset;
  const quoteAsset = parsed.quoteAsset;
  if (!assetCode(symbol, 40) || !assetCode(baseAsset, 30) || !assetCode(quoteAsset, 20)) return null;
  if (`${baseAsset}${quoteAsset}` !== symbol) return null;

  const asOf = parsed.asOf;
  if (Object.hasOwn(parsed, 'historical') && parsed.historical !== true) return null;
  const generatedAt = parsed.generatedAt;
  const catalogAt = parsed.catalogAt;
  if (!isTimestamp(asOf) || !isTimestamp(generatedAt) || !isTimestamp(catalogAt)) return null;
  if (generatedAt < asOf || catalogAt > generatedAt) return null;

  const clockSource = parsed.clockSource;
  if (clockSource !== 'exchange' && clockSource !== 'local-estimate') return null;

  const seriesRaw = parsed.series;
  if (!isRecord(seriesRaw) || !hasExactKeys(seriesRaw, SCALE_KEYS)) return null;
  const series = {} as Record<Scale, Series>;
  for (const key of SCALE_KEYS) {
    const decoded = decodeSeries(seriesRaw[key], key, asOf);
    if (!decoded) return null;
    series[key] = decoded;
  }

  const warnings = decodeWarnings(parsed.warnings);
  if (!warnings) return null;

  const snapshot: SnapshotV2 = {
    version: 2,
    id,
    source: 'binance-spot-public',
    symbol,
    baseAsset,
    quoteAsset,
    asOf,
    ...(parsed.historical === true ? {historical: true as const} : {}),
    generatedAt,
    clockSource,
    catalogAt,
    series,
    warnings,
  };
  if (Object.hasOwn(parsed, 'insights')) {
    const insights = decodeInsights(parsed.insights, snapshot, decodeBar);
    if (!insights) return null;
    snapshot.insights = insights;
  }
  return snapshot;
}
