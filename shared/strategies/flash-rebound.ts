import { advanceDrop, dropReasons, FLASH_DROP, reboundRoom, scanDrops, type DropState } from './drop-event';
import { changePct, clamp01, closedTail, decision, marketVetoes, priceEpsilon, priceText, reason, requiredContext } from './guards';
import { flashParameters, type FlashParameters } from './parameters';
import type { EntryRule, ReadContext, Strategy } from './types';

const REQUIRED = {micro: 21, day: 48} as const;
const STEP = FLASH_DROP.stepMs;

export function flashDropState(input: ReadContext, at: number, previous?: DropState) {
  if ((previous?.lastBarAt ?? -Infinity) > at) previous = undefined;
  if (previous?.lastBarAt === at - STEP) {
    return advanceDrop(previous, closedTail(input, 'micro', at, FLASH_DROP.historyBars), FLASH_DROP);
  }
  return scanDrops(closedTail(input, 'micro', at, 960), FLASH_DROP, previous);
}

export function evaluateFlashRebound(input: ReadContext, params: FlashParameters, prepared?: DropState) {
  const at = Math.floor(input.at / STEP) * STEP;
  const {reasons: missing} = requiredContext(input, at, REQUIRED);
  if (missing.length) return decision('flash-rebound', at, 'insufficient', missing);
  const state = prepared?.lastBarAt === at ? prepared : flashDropState(input, at, prepared);
  const event = state.event;
  const vetoes = marketVetoes(input, params, at);
  if (!event || event.invalidation && state.blocked) {
    if (vetoes.length) return decision('flash-rebound', at, 'reject', vetoes);
    return decision('flash-rebound', at, state.blocked?.signal ?? 'watch', [state.blocked?.reason ??
      reason('NO_FLASH_DROP', 'Aún no hay una caída rápida con volumen suficiente.', at)]);
  }

  const reasons = dropReasons(event, STEP);
  const bounce = changePct(event.close, event.low);
  const room = reboundRoom(event.close, params.entryTrailingPercent, event.match.reference);
  const parts = [
    reason('FIT_DROP', 'Encaje por intensidad de la caída', at, clamp01(event.match.dropPct / event.match.threshold / 2), 1, 'ratio'),
    reason('FIT_VOLUME', 'Encaje por volumen relativo', at, clamp01((event.volumeRatio ?? 0) / 3), 1, 'ratio'),
    reason('FIT_BOUNCE', 'Encaje por recuperación', at, clamp01(bounce / params.minReboundPct), 1, 'ratio'),
    reason('FIT_ROOM', 'Encaje por recorrido tras costos', at, clamp01((room - input.costFloorPct) / 2), 1, 'ratio'),
  ];
  const rule: EntryRule = {kind: 'flash-rebound', eventAt: event.at, low: priceText(event.low),
    reference: priceText(event.match.reference), confirmationPrice: priceText(event.close),
    minReboundPct: params.minReboundPct, maxChasePct: params.maxChasePct};
  if (event.invalidation) vetoes.push(event.invalidation);
  if (event.maxBouncePct > params.maxChasePct + priceEpsilon) {
    vetoes.push(reason('CHASE_LIMIT', 'El rebote ya superó el límite de persecución.', at, event.maxBouncePct, params.maxChasePct, '%'));
  }
  const minimumRoom = input.costFloorPct + 0.30;
  const narrowestRoom = reboundRoom(event.highestClose, params.entryTrailingPercent, event.match.reference);
  if (narrowestRoom <= minimumRoom + priceEpsilon) {
    vetoes.push(reason('COST_EXCEEDS_ROOM', 'El margen hasta la referencia se agotó al considerar el trailing y los costos.', at, narrowestRoom, minimumRoom, '%'));
  }
  if (vetoes.length) return decision('flash-rebound', at, 'reject', [...reasons, ...vetoes], parts, rule);
  const validUntil = Math.min(event.expiresAt, at + STEP);
  if (event.closesWithoutLow < 1 || event.risingCloses < 1 || bounce + priceEpsilon < params.minReboundPct) {
    return decision('flash-rebound', at, 'watch', [...reasons, reason('FLASH_RECOVERY_WAIT',
      'Espera un cierre posterior creciente, sin un nuevo mínimo y con recuperación suficiente.', at, bounce, params.minReboundPct, '%')], parts, rule, validUntil);
  }
  return decision('flash-rebound', at, 'ready', [...reasons, reason('FLASH_RECOVERY_CONFIRMED',
    'La caída rápida tiene un cierre de recuperación confirmado.', at, bounce, params.minReboundPct, '%')], parts, rule, validUntil);
}

export const flashReboundStrategy: Strategy<FlashParameters> = {
  id: 'flash-rebound', revision: 1, requiredBars: REQUIRED, parameters: flashParameters, evaluate: evaluateFlashRebound,
};
