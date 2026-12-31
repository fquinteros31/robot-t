import Decimal from 'decimal.js';
import { SCALE_SPECS, type Bar, type Scale } from '../market-snapshot';
import { contiguous } from '../market-features';
import { protectionMarketErrors, trailingRange } from '../market-limits';
import { experimentExit } from './parameters';
import type { ReadContext, Reason, SignalDecision, StrategyId } from './types';

export const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
export const changePct = (price: number, reference: number) => (price / reference - 1) * 100;
export const priceText = (price: number) => new Decimal(price).toFixed();
export const priceEpsilon = 1e-9;

export function reason(code: string, label: string, at: number, observed?: number, threshold?: number, unit?: Reason['unit']): Reason {
  return {code, label, at, observed, threshold, unit};
}

export function scoreParts(parts: Reason[]) {
  return parts.reduce((sum, part) => sum + (part.observed ?? 0), 0) / parts.length;
}

export function decision(
  strategyId: StrategyId, at: number, signal: SignalDecision['signal'], reasons: Reason[],
  parts: Reason[] = [], rule?: SignalDecision['rule'], validUntil = at,
): SignalDecision {
  return {strategyId, revision: 1, signal, reasons: [...reasons, ...parts], setupFit: parts.length ? scoreParts(parts) : 0,
    rule, decidedAt: at, validUntil: Math.max(at, validUntil)};
}

export function marketVetoes(input: ReadContext, params: {entryTrailingPercent: number; exitPercent: number}, at: number): Reason[] {
  const info = input.marketInfo;
  if (!info) return [];
  if (info.symbol !== input.symbol || info.quoteAsset !== 'USDT' || info.status !== 'TRADING' ||
      !info.isSpotTradingAllowed || !info.orderTypes.includes('STOP_LOSS')) {
    return [reason('MARKET_INCOMPATIBLE', 'El par no admite el stop de la configuración experimental.', at)];
  }
  const buyRange = trailingRange(info, 'BUY');
  const trailingPct = params.entryTrailingPercent;
  const buyValid = buyRange && trailingPct >= buyRange.min && trailingPct <= buyRange.max;
  return [
    ...(!buyValid ? [reason('BUY_TRAILING_FILTER', 'El trailing de compra queda fuera de los filtros del par.', at, trailingPct, undefined, '%')] : []),
    ...protectionMarketErrors(experimentExit(params).stopProtection, info).map(label => reason('PROTECTION_FILTER', label, at)),
  ];
}

// Read only bars closed by the evaluation time, even if the caller supplies later data.
function closedEnd(bars: readonly Bar[], edge: number, stepMs: number) {
  let low = 0, high = bars.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (bars[mid].t + stepMs <= edge) low = mid + 1;
    else high = mid;
  }
  return low;
}
export function closedTail(input: ReadContext, scale: Scale, at: number, limit: number) {
  const rows = input.closed[scale];
  const step = SCALE_SPECS[scale].stepMs;
  const end = closedEnd(rows, at, step);
  return rows.slice(Math.max(0, end - limit), end);
}

export function requiredContext(input: ReadContext, at: number, required: Partial<Record<Scale, number>>) {
  const windows: Partial<Record<Scale, readonly Bar[]>> = {};
  const reasons: Reason[] = [];
  if (!Number.isFinite(input.costFloorPct) || input.costFloorPct < 0) {
    reasons.push(reason('COST_UNAVAILABLE', 'Falta un costo de equilibrio válido.', at));
  }
  for (const [scale, count] of Object.entries(required) as [Scale, number][]) {
    const step = SCALE_SPECS[scale].stepMs;
    const bars = closedTail(input, scale, at, count);
    const expectedEnd = Math.floor(at / step) * step;
    let available = 0;
    while (available < bars.length && bars[bars.length - 1 - available].t === expectedEnd - step * (available + 1)) available++;
    if (available === count && contiguous(bars, step)) windows[scale] = bars;
    else reasons.push(reason('INSUFFICIENT_WARMUP', 'Faltan velas cerradas consecutivas de ' + step / 1000 + ' s.', at, available, count, 'bars'));
  }
  return {windows, reasons};
}

