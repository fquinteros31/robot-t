import { contiguous, dropMeasurement, volumeRatio } from '../market-features';
import type { Bar } from '../market-snapshot';
import { changePct, priceEpsilon, reason } from './guards';
import type { Reason } from './types';

const HALF_HOUR = 30 * 60_000;
const MAX_ADDITIONAL_DROP = 1.5;

export const FLASH_DROP = {
  stepMs: 15_000, ttlMs: 180_000, historyBars: 21,
  rules: [{bars: 4, threshold: 2}, {bars: 12, threshold: 3}], minVolumeRatio: 1.5,
} satisfies DropPolicy;
export const DOWNTREND_DROP = {
  stepMs: 60_000, ttlMs: 15 * 60_000, historyBars: 16,
  rules: [{bars: 15, threshold: 3}],
} satisfies DropPolicy;

export interface DropPolicy {
  stepMs: number;
  ttlMs: number;
  historyBars: number;
  rules: readonly {bars: number; threshold: number}[];
  minVolumeRatio?: number;
}
interface DropMatch {
  threshold: number;
  dropPct: number;
  bars: number;
  reference: number;
}
export interface DropEvent {
  at: number;
  expiresAt: number;
  initialLow: number;
  low: number;
  lowAt: number;
  close: number;
  highestClose: number;
  maxBouncePct: number;
  closesWithoutLow: number;
  risingCloses: number;
  match: DropMatch;
  matches: DropMatch[];
  resistance: number;
  volumeRatio: number | null;
  invalidation?: Reason;
}
export interface DropState {
  armed: boolean;
  lastBarAt?: number;
  event?: DropEvent;
  blocked?: {signal: 'watch' | 'insufficient'; reason: Reason};
}

function matchingDrops(bars: readonly Bar[], policy: DropPolicy): DropMatch[] {
  return policy.rules.flatMap(rule => {
    const observed = dropMeasurement(bars, rule.bars, policy.stepMs);
    return observed && observed.dropPct + priceEpsilon >= rule.threshold ? [{...rule, ...observed}] : [];
  }).sort((a, b) => b.dropPct / b.threshold - a.dropPct / a.threshold || a.bars - b.bars);
}

function observe(event: DropEvent, bar: Bar, at: number): DropEvent {
  if (event.invalidation) return event;
  if (at >= event.expiresAt) return {...event, invalidation: reason('DROP_EXPIRED', 'Venció la espera del rebote.', event.expiresAt)};

  const low = Number(bar.l), close = Number(bar.c);
  const additionalDrop = -changePct(low, event.initialLow);
  if (additionalDrop + priceEpsilon >= MAX_ADDITIONAL_DROP) {
    return {...event, low, lowAt: at, close, closesWithoutLow: 0, risingCloses: 0,
      invalidation: reason('DROP_CONTINUES', 'El mínimo cayó más allá del margen permitido desde el desplome.', at, additionalDrop, MAX_ADDITIONAL_DROP, '%')};
  }
  const highestClose = Math.max(event.highestClose, close);
  const maxBouncePct = Math.max(event.maxBouncePct, changePct(close, Math.min(event.low, low)));
  if (low < event.low) return {...event, low, lowAt: at, close, highestClose, maxBouncePct, closesWithoutLow: 0, risingCloses: 0};
  return {...event, close, highestClose, maxBouncePct, closesWithoutLow: event.closesWithoutLow + 1,
    risingCloses: close > event.close ? event.risingCloses + 1 : 0};
}

// Advance exactly one closed bar. Keep the returned cursor for replay or monitoring.
export function advanceDrop(previous: DropState, bars: readonly Bar[], policy: DropPolicy): DropState {
  const window = bars.slice(-policy.historyBars);
  const bar = window.at(-1);
  if (!bar) return previous;
  const at = bar.t + policy.stepMs;
  if (previous.lastBarAt !== undefined && at <= previous.lastBarAt) return previous;

  let event = previous.event;
  let armed = previous.armed;
  const gap = previous.lastBarAt !== undefined && at !== previous.lastBarAt + policy.stepMs;
  if (event && !event.invalidation && gap) {
    event = {...event, invalidation: reason('DROP_DATA_GAP', 'Hay un hueco desde que empezó la caída.', at)};
    armed = false;
  } else if (event) {
    event = observe(event, bar, at);
  }
  if (window.length !== policy.historyBars || !contiguous(window, policy.stepMs)) {
    return {event, armed, lastBarAt: at, blocked: {
      signal: 'insufficient', reason: reason('DROP_WARMUP', 'Faltan velas consecutivas para detectar otra caída.', at),
    }};
  }

  const matches = matchingDrops(window, policy);
  if (!matches.length) return {event, armed: true, lastBarAt: at};
  if (!armed || event && at - event.at < HALF_HOUR) return {event, armed: false, lastBarAt: at};

  const volume = policy.minVolumeRatio === undefined ? null : volumeRatio(window, policy.stepMs);
  if (policy.minVolumeRatio !== undefined && (volume === null || volume < policy.minVolumeRatio)) {
    return {event, armed, lastBarAt: at, blocked: {
      signal: volume === null ? 'insufficient' : 'watch',
      reason: reason('DROP_VOLUME', volume === null ? 'Falta una referencia de volumen para la caída.' : 'La caída aún no tiene el volumen relativo exigido.',
        at, volume ?? undefined, policy.minVolumeRatio, 'ratio'),
    }};
  }

  const low = Number(bar.l);
  return {armed: false, lastBarAt: at, event: {
    at, expiresAt: at + policy.ttlMs, initialLow: low, low, lowAt: at, close: Number(bar.c),
    highestClose: Number(bar.c), maxBouncePct: changePct(Number(bar.c), low),
    closesWithoutLow: 0, risingCloses: 0, match: matches[0], matches, volumeRatio: volume,
    resistance: Math.max(...window.slice(0, -1).map(row => Number(row.h))),
  }};
}

// Bootstrap from a bounded capture and resume a retained cursor without replaying old episodes.
export function scanDrops(bars: readonly Bar[], policy: DropPolicy, previous: DropState = {armed: true}): DropState {
  let low = 0, high = bars.length;
  if (previous.lastBarAt !== undefined) {
    const lastBarAt = previous.lastBarAt;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (bars[mid].t + policy.stepMs <= lastBarAt) low = mid + 1;
      else high = mid;
    }
  }
  let state = previous;
  for (let i = low; i < bars.length; i++) {
    state = advanceDrop(state, bars.slice(Math.max(0, i + 1 - policy.historyBars), i + 1), policy);
  }
  return state;
}

export function dropReasons(event: DropEvent, stepMs: number) {
  return event.matches.map(row => reason('DROP_DETECTED', 'Caída observada en ' + row.bars * stepMs / 1000 + ' s.',
    event.at, row.dropPct, row.threshold, '%'));
}

export function reboundRoom(close: number, trailingPct: number, reference: number) {
  return changePct(reference, close * (1 + trailingPct / 100));
}
