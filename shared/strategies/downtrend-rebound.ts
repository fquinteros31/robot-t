import { trend24h } from '../market-features';
import { advanceDrop, DOWNTREND_DROP, dropReasons, reboundRoom, scanDrops, type DropState } from './drop-event';
import { flashDropState } from './flash-rebound';
import { changePct, clamp01, closedTail, decision, marketVetoes, priceEpsilon, priceText, reason, requiredContext } from './guards';
import { DOWN_TREND_MAX_CHASE, downtrendParameters, type DowntrendParameters } from './parameters';
import type { EntryRule, ReadContext, Strategy } from './types';

const REQUIRED = {short: 60, day: 288, micro: 20} as const;
const STEP = DOWNTREND_DROP.stepMs;
const bearish = (trend: NonNullable<ReturnType<typeof trend24h>>) => trend.lowerLows >= 4 && trend.returnPct < 0;

export function downtrendDropState(input: ReadContext, at: number, previous?: DropState) {
  if ((previous?.lastBarAt ?? -Infinity) > at) previous = undefined;
  if (previous?.lastBarAt === at - STEP) {
    return advanceDrop(previous, closedTail(input, 'short', at, DOWNTREND_DROP.historyBars), DOWNTREND_DROP);
  }
  return scanDrops(closedTail(input, 'short', at, 720), DOWNTREND_DROP, previous);
}

export function evaluateDowntrendRebound(input: ReadContext, params: DowntrendParameters, prepared?: DropState, flash?: DropState) {
  const at = Math.floor(input.at / STEP) * STEP;
  const {windows, reasons: missing} = requiredContext(input, at, REQUIRED);
  if (missing.length) return decision('downtrend-rebound', at, 'insufficient', missing);

  const trend = trend24h(windows.day!)!;
  const vetoes = marketVetoes(input, params, at);
  if (!bearish(trend)) vetoes.push(reason('NO_BEARISH_TREND', 'El contexto requiere mínimos descendentes y retorno negativo en 24 h.', at, trend.lowerLows, 4, 'bars'));
  if (vetoes.length) return decision('downtrend-rebound', at, 'reject', vetoes);
  const state = prepared?.lastBarAt === at ? prepared : downtrendDropState(input, at, prepared);
  const event = state.event;
  if (!event) return decision('downtrend-rebound', at, 'watch', [reason('WAIT_FOR_DOWNTREND_DROP', 'Espera una caída adicional dentro de la tendencia bajista.', at)]);
  if (event.invalidation) return decision('downtrend-rebound', at, 'reject', [...dropReasons(event, STEP), event.invalidation]);

  const eventContext = requiredContext(input, event.at, {day: 288});
  if (eventContext.reasons.length) return decision('downtrend-rebound', at, 'insufficient', eventContext.reasons);
  if (!bearish(trend24h(eventContext.windows.day!)!)) {
    return decision('downtrend-rebound', at, 'reject', [reason('DROP_OUTSIDE_DOWNTREND', 'La caída empezó antes de que se confirmara la tendencia bajista.', event.at)]);
  }

  const reasons = dropReasons(event, STEP);
  const bounce = changePct(event.close, event.low);
  const room = reboundRoom(event.close, params.entryTrailingPercent, event.resistance);
  const parts = [
    reason('FIT_TREND', 'Encaje por mínimos descendentes', at, trend.lowerLows / 5, 1, 'ratio'),
    reason('FIT_STABILITY', 'Encaje por cierres sin nuevo mínimo', at, clamp01(event.closesWithoutLow / 5), 1, 'ratio'),
    reason('FIT_BOUNCE', 'Encaje por recuperación', at, clamp01(bounce / params.minReboundPct), 1, 'ratio'),
    reason('FIT_ROOM', 'Encaje por recorrido tras costos', at, clamp01((room - input.costFloorPct) / 2), 1, 'ratio'),
  ];
  const rule: EntryRule = {kind: 'downtrend-rebound', eventAt: event.at, low: priceText(event.low),
    reference: priceText(event.match.reference), resistance: priceText(event.resistance), confirmationPrice: priceText(event.close),
    minReboundPct: params.minReboundPct, maxChasePct: params.maxChasePct ?? DOWN_TREND_MAX_CHASE, requiredCloses: params.requiredCloses};
  const minimumRoom = input.costFloorPct + 0.50;
  const narrowestRoom = reboundRoom(event.highestClose, params.entryTrailingPercent, event.resistance);
  if (event.maxBouncePct > rule.maxChasePct + priceEpsilon) {
    vetoes.push(reason('CHASE_LIMIT', 'El rebote ya superó el límite de persecución.', at, event.maxBouncePct, rule.maxChasePct, '%'));
  }
  if (narrowestRoom + priceEpsilon < minimumRoom) {
    vetoes.push(reason('COST_EXCEEDS_ROOM', 'La resistencia previa deja un margen insuficiente después del trailing.', at, narrowestRoom, minimumRoom, '%'));
  }
  if (vetoes.length) return decision('downtrend-rebound', at, 'reject', [...reasons, ...vetoes], parts, rule);

  const validUntil = Math.min(event.expiresAt, at + 30_000);
  const flashAt = Math.floor(input.at / 15_000) * 15_000;
  const flashEvent = (flash?.lastBarAt === flashAt ? flash : flashDropState(input, flashAt, flash)).event;
  if (flashEvent && !flashEvent.invalidation && flashEvent.expiresAt > input.at) {
    return decision('downtrend-rebound', flashAt, 'watch', [...reasons, reason('FLASH_DROP_OVERLAP',
      'Hay una caída rápida activa. Espera que se estabilice antes de considerar el rebote bajista.', flashEvent.at)], parts, rule, validUntil);
  }
  if (event.closesWithoutLow < params.requiredCloses || event.risingCloses < 2 || bounce + priceEpsilon < params.minReboundPct) {
    return decision('downtrend-rebound', at, 'watch', [...reasons,
      reason('STABLE_CLOSES', 'Cierres consecutivos sin nuevo mínimo.', at, event.closesWithoutLow, params.requiredCloses, 'bars'),
      reason('RISING_CLOSES', 'Cierres consecutivos crecientes.', at, event.risingCloses, 2, 'bars'),
      reason('RECOVERY_PCT', 'Recuperación desde el último mínimo.', at, bounce, params.minReboundPct, '%')], parts, rule, validUntil);
  }
  return decision('downtrend-rebound', at, 'ready', [...reasons, reason('DOWNTREND_RECOVERY_CONFIRMED',
    'El precio se estabilizó y recuperó parte de la caída.', at, bounce, params.minReboundPct, '%')], parts, rule, validUntil);
}

export const downtrendReboundStrategy: Strategy<DowntrendParameters> = {
  id: 'downtrend-rebound', revision: 1, requiredBars: REQUIRED, parameters: downtrendParameters, evaluate: evaluateDowntrendRebound,
};
