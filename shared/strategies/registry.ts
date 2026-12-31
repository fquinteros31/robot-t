import { evaluateDowntrendRebound, downtrendReboundStrategy, downtrendDropState } from './downtrend-rebound';
import type { DropState } from './drop-event';
import { evaluateFlashRebound, flashDropState, flashReboundStrategy } from './flash-rebound';
import { reason } from './guards';
import { strategyRequestSchema } from './parameters';
import { evaluateRange, rangeStrategy } from './range';
import { evaluateTrendPullback, trendPullbackStrategy } from './trend-pullback';
import { evaluateBreakout, breakoutStrategy } from './breakout';
import { evaluateSupportReclaim, supportReclaimStrategy } from './support-reclaim';
import type { DropStrategyId, RangeRule, ReadContext, SignalDecision } from './types';

export const strategyRegistry = {
  range: {1: rangeStrategy},
  'flash-rebound': {1: flashReboundStrategy},
  'downtrend-rebound': {1: downtrendReboundStrategy},
  'trend-pullback': {1: trendPullbackStrategy},
  breakout: {1: breakoutStrategy},
  'support-reclaim':{1:supportReclaimStrategy},
} as const;

export interface EvaluationState {
  drop?: Partial<Record<DropStrategyId, DropState>>;
  frozenRange?: RangeRule;
}

// The plain evaluator can reconstruct a signal from a snapshot. Replays can
// advance these cursors once per closed bar and share them across candidates.
export function advanceStrategyHistory(input: ReadContext, previous?: EvaluationState['drop']) {
  return {
    'flash-rebound': flashDropState(input, Math.floor(input.at / 15_000) * 15_000, previous?.['flash-rebound']),
    'downtrend-rebound': downtrendDropState(input, Math.floor(input.at / 60_000) * 60_000, previous?.['downtrend-rebound']),
  };
}

export function evaluateStrategy(input: ReadContext, request: unknown, state?: EvaluationState): SignalDecision {
  const selection = strategyRequestSchema.parse(request);
  let result: SignalDecision;
  switch (selection.id) {
    case 'range':
      result = evaluateRange(input, selection.params, state?.frozenRange);
      break;
    case 'flash-rebound':
      result = evaluateFlashRebound(input, selection.params, state?.drop?.['flash-rebound']);
      break;
    case 'downtrend-rebound':
      result = evaluateDowntrendRebound(input, selection.params, state?.drop?.['downtrend-rebound'], state?.drop?.['flash-rebound']);
      break;
    case 'trend-pullback':
      result=evaluateTrendPullback(input,selection.params);
      break;
    case 'breakout':
      result=evaluateBreakout(input,selection.params);
      break;
    case 'support-reclaim':
      result=evaluateSupportReclaim(input,selection.params);
      break;
  }
  if (result.signal === 'ready' && input.at >= result.validUntil) {
    return {...result, signal: 'reject', reasons: [...result.reasons, reason('SIGNAL_EXPIRED', 'La propuesta de entrada ya venció.', input.at)]};
  }
  return result;
}
