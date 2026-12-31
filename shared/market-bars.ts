import Decimal from 'decimal.js';
import {
  SCALE_KEYS,
  SCALE_SPECS,
  GAP_REASONS,
  SERIES_STATUSES,
  MAX_SNAPSHOT_BYTES,
  bounds,
  twoMonthsBeforeUTC,
  isCanonicalDecimal,
  decodeBar,
  decodeGap,
  seriesProblem,
  assertValidSeries,
  decodeSnapshotV2,
  type Scale,
  type SourceInterval,
  type Bar,
  type Gap,
  type GapReason,
  type Series,
  type SeriesStatus,
  type SeriesBounds,
  type SnapshotV2,
  type SnapshotDecodeOptions,
} from './market-snapshot';

export {
  SCALE_KEYS,
  SCALE_SPECS,
  GAP_REASONS,
  SERIES_STATUSES,
  MAX_SNAPSHOT_BYTES,
  bounds,
  twoMonthsBeforeUTC,
  isCanonicalDecimal,
  decodeBar,
  decodeGap,
  seriesProblem,
  assertValidSeries,
  decodeSnapshotV2,
};
export type {
  Scale,
  SourceInterval,
  Bar,
  Gap,
  GapReason,
  Series,
  SeriesStatus,
  SeriesBounds,
  SnapshotV2,
  SnapshotDecodeOptions,
};

const GAP_RANK: Record<GapReason, number> = {
  conflict: 5,
  invalid: 4,
  unavailable: 3,
  beforeListing: 2,
  missing: 1,
};

function strongestReason(reasons: readonly (GapReason | undefined)[]): GapReason | undefined {
  let best: GapReason | undefined;
  let rank = 0;
  for (const reason of reasons) {
    if (!reason) continue;
    const value = GAP_RANK[reason];
    if (value > rank) {
      best = reason;
      rank = value;
    }
  }
  return best;
}

function sameBar(a: Bar, b: Bar): boolean {
  return a.t === b.t &&
    a.o === b.o &&
    a.h === b.h &&
    a.l === b.l &&
    a.c === b.c &&
    a.baseVolume === b.baseVolume &&
    a.quoteVolume === b.quoteVolume &&
    a.trades === b.trades &&
    a.takerBuyBase === b.takerBuyBase &&
    a.takerBuyQuote === b.takerBuyQuote;
}

/**
 * Agrega exactamente 15 velas de 1 s consecutivas en una vela de 15 s.
 * Usa Decimal para sumas y extremos; trades debe quedar como entero seguro.
 */
export function aggregate15s(start: number, rows: readonly Bar[]): Bar | undefined {
  if (!Number.isSafeInteger(start) || start < 0 || start % 15_000 !== 0) return undefined;
  if (!Array.isArray(rows) || rows.length !== 15) return undefined;
  const valid: Bar[] = [];
  for (let i = 0; i < 15; i++) {
    const row = decodeBar(rows[i]);
    if (!row || row.t !== start + i * 1_000) return undefined;
    valid.push(row);
  }
  const sum = (key: 'baseVolume' | 'quoteVolume' | 'takerBuyBase' | 'takerBuyQuote') =>
    valid.reduce((total, row) => total.plus(row[key]), new Decimal(0)).toFixed();
  const trades = valid.reduce((total, row) => total + row.trades, 0);
  if (!Number.isSafeInteger(trades)) return undefined;
  const high = Decimal.max(...valid.map(row => row.h)).toFixed();
  const low = Decimal.min(...valid.map(row => row.l)).toFixed();
  return {
    t: start,
    o: valid[0].o,
    c: valid[14].c,
    h: high,
    l: low,
    baseVolume: sum('baseVolume'),
    quoteVolume: sum('quoteVolume'),
    trades,
    takerBuyBase: sum('takerBuyBase'),
    takerBuyQuote: sum('takerBuyQuote'),
  };
}

/**
 * Construye una serie completa sobre la cuadrícula esperada.
 * - micro recibe filas fuente de 1 s y las agrupa en velas de 15 s.
 * - short/day/week/macro reciben barras nativas de su intervalo fuente.
 * - `problems` declara huecos externos (p. ej. páginas no disponibles).
 * Duplicados idénticos se colapsan; duplicados contradictorios producen
 * conflicto en su celda. Los grupos incompletos omiten solo su vela y su
 * hueco se une con los contiguos de la misma razón.
 */
export function buildSeries(
  key: Scale,
  asOf: number,
  rows: readonly Bar[] = [],
  problems: readonly Gap[] = [],
): Series {
  if (!(SCALE_KEYS as readonly string[]).includes(key)) throw new RangeError('Escala desconocida');
  const { from, toExclusive, expected } = bounds(key, asOf);
  const spec = SCALE_SPECS[key];
  const stepMs = spec.stepMs;
  const sourceStepMs = spec.sourceStepMs;
  const sourceCount = key === 'micro' ? expected * 15 : expected;

  type CellState = 'empty' | 'ok' | 'invalid' | 'conflict';
  interface Cell { state: CellState; bar?: Bar }
  const cells: Cell[] = Array.from({ length: sourceCount }, () => ({ state: 'empty' as CellState }));

  for (const entry of rows) {
    const candidateT = entry && typeof entry === 'object'
      ? (entry as { t?: unknown }).t
      : undefined;
    if (typeof candidateT !== 'number' || !Number.isSafeInteger(candidateT)) continue;
    if (candidateT < from || candidateT >= toExclusive) continue;
    const index = Math.floor((candidateT - from) / sourceStepMs);
    if (index < 0 || index >= sourceCount) continue;
    const decoded = decodeBar(entry);
    if (!decoded) {
      if (cells[index].state !== 'conflict') {
        cells[index].state = 'invalid';
        delete cells[index].bar;
      }
      continue;
    }
    if ((decoded.t - from) % sourceStepMs !== 0) {
      if (cells[index].state !== 'conflict') {
        cells[index].state = 'invalid';
        delete cells[index].bar;
      }
      continue;
    }
    const cell = cells[index];
    if (cell.state === 'empty') {
      cell.state = 'ok';
      cell.bar = decoded;
    } else if (cell.state === 'ok' && cell.bar) {
      if (!sameBar(cell.bar, decoded)) {
        cell.state = 'conflict';
        delete cell.bar;
      }
    } else if (cell.state === 'ok') {
      cell.state = 'invalid';
    } else if (cell.state === 'invalid') {
      cell.state = 'conflict';
      delete cell.bar;
    }
  }

  const external: (GapReason | undefined)[] = new Array(sourceCount);
  for (const problem of problems) {
    const gap = decodeGap(problem);
    if (!gap) throw new Error('Problema de cobertura externo inválido');
    const start = Math.max(gap.from, from);
    const end = Math.min(gap.toExclusive, toExclusive);
    if (start >= end) continue;
    const first = Math.max(0, Math.floor((start - from) / sourceStepMs));
    const lastExclusive = Math.min(sourceCount, Math.ceil((end - from) / sourceStepMs));
    for (let index = first; index < lastExclusive; index++) {
      const current = external[index];
      if (current === undefined || GAP_RANK[gap.reason] > GAP_RANK[current]) {
        external[index] = gap.reason;
      }
    }
  }

  const bars: Bar[] = [];
  const gaps: Gap[] = [];
  const appendGap = (gapFrom: number, gapToExclusive: number, reason: GapReason) => {
    const last = gaps[gaps.length - 1];
    if (last && last.toExclusive === gapFrom && last.reason === reason) {
      last.toExclusive = gapToExclusive;
    } else {
      gaps.push({ from: gapFrom, toExclusive: gapToExclusive, reason });
    }
  };

  if (key === 'micro') {
    for (let group = 0; group < expected; group++) {
      const groupStart = from + group * stepMs;
      const groupRows: Bar[] = [];
      let conflict = false;
      let invalid = false;
      let unavailable = false;
      let beforeListing = false;
      let missing = false;
      for (let second = 0; second < 15; second++) {
        const index = group * 15 + second;
        const cell = cells[index];
        const ext = external[index];
        if (cell.state === 'conflict') conflict = true;
        else if (cell.state === 'invalid') invalid = true;
        else if (cell.state === 'ok' && cell.bar) groupRows.push(cell.bar);
        else missing = true;

        if (ext === 'conflict') conflict = true;
        else if (ext === 'invalid') invalid = true;
        else if (ext === 'unavailable') unavailable = true;
        else if (ext === 'beforeListing') beforeListing = true;
        else if (ext === 'missing') missing = true;
      }
      if (!conflict && !invalid && !missing && groupRows.length === 15) {
        const bar = aggregate15s(groupStart, groupRows);
        if (bar) {
          bars.push(bar);
          continue;
        }
        invalid = true;
      }
      const reason = strongestReason([
        conflict ? 'conflict' : undefined,
        invalid ? 'invalid' : undefined,
        unavailable ? 'unavailable' : undefined,
        beforeListing ? 'beforeListing' : undefined,
        missing ? 'missing' : undefined,
      ]) ?? 'missing';
      appendGap(groupStart, groupStart + stepMs, reason);
    }
  } else {
    for (let index = 0; index < expected; index++) {
      const t = from + index * stepMs;
      const cell = cells[index];
      const ext = external[index];
      if (cell.state === 'ok' && cell.bar && ext !== 'conflict' && ext !== 'invalid') {
        bars.push(cell.bar);
        continue;
      }
      const cellReason: GapReason | undefined = cell.state === 'conflict'
        ? 'conflict'
        : cell.state === 'invalid'
          ? 'invalid'
          : undefined;
      const reason = strongestReason([
        cellReason,
        ext,
        cell.state === 'empty' ? 'missing' : undefined,
      ]) ?? 'missing';
      appendGap(t, t + stepMs, reason);
    }
  }

  const status: SeriesStatus = bars.length === 0
    ? 'unavailable'
    : gaps.length === 0
      ? 'complete'
      : 'partial';
  const series: Series = {
    key,
    stepMs,
    source: spec.source,
    from,
    toExclusive,
    expected,
    status,
    gaps,
    bars,
  };
  assertValidSeries(series);
  return series;
}
