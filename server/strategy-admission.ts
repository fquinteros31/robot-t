import { randomUUID } from 'node:crypto';
import { STRATEGY_DISABLED, type StrategyAuthorization } from '../shared/strategies/transition';
import { isResearchOnlyStrategy, type SignalDecision } from '../shared/strategies/types';
import type { BotConfig, RobotPreset } from '../shared/types';
import { ExecutionConfirmationError } from './activation-service';
import { researchSignature } from './strategy-evidence';

export interface ReviewBinding {
  preset: RobotPreset;
  effectiveConfig: BotConfig;
  marketDigest: string;
  ledgerScope: string;
  decision: SignalDecision;
  evidenceId: string;
  quantity?:string;
}

export class StrategyAdmission {
  private pending = new Map<string, StrategyAuthorization>();

  constructor(private readonly now = Date.now) {}

  issue(binding: ReviewBinding): StrategyAuthorization {
    const at = this.now();
    for (const [id, review] of this.pending) if (review.expiresAt <= at) this.pending.delete(id);
    const {preset, decision} = binding;
    if(isResearchOnlyStrategy(decision.strategyId))throw new ExecutionConfirmationError(STRATEGY_DISABLED);
    if (this.pending.size >= 50) throw new ExecutionConfirmationError('Hay demasiadas revisiones pendientes.');
    if (decision.signal !== 'ready' || decision.validUntil <= at || decision.decidedAt > at ||
        decision.rule?.kind !== preset.config.marketStrategy?.kind)
      throw new ExecutionConfirmationError('La señal cambió. Actualiza el símbolo y vuelve a revisar.');
    const review: StrategyAuthorization = {
      reviewId: randomUUID(), presetId: preset.id, revision: preset.revision ?? 0, environment: preset.environment,
      ledgerScope: binding.ledgerScope, configDigest: researchSignature(binding.effectiveConfig), marketDigest: binding.marketDigest,
      evidenceId: binding.evidenceId,quantity:binding.quantity,decision,approvedAt:at,expiresAt:decision.validUntil,
    };
    this.pending.set(review.reviewId, review);
    return review;
  }

  read(id: string | undefined, preset: RobotPreset, effectiveConfig: BotConfig, ledgerScope: string | undefined) {
    const review = id ? this.pending.get(id) : undefined;
    assertStrategyAuthorization(review, preset, effectiveConfig, ledgerScope, this.now());
    return review;
  }

  consume(id: string) { this.pending.delete(id); }
}

export function assertStrategyAuthorization(authorization: StrategyAuthorization | undefined, preset: RobotPreset | undefined,
  effectiveConfig: BotConfig, ledgerScope: string | undefined, at: number): asserts authorization is StrategyAuthorization {
  if (!authorization || !preset || !ledgerScope ||
      authorization.presetId !== preset.id || authorization.revision !== (preset.revision ?? 0) ||
      authorization.environment !== preset.environment || authorization.ledgerScope !== ledgerScope ||
      authorization.configDigest !== researchSignature(effectiveConfig) || authorization.expiresAt <= at ||
      authorization.approvedAt > at || authorization.decision.signal !== 'ready' ||
      isResearchOnlyStrategy(authorization.decision.strategyId) ||
      authorization.decision.rule?.kind !== effectiveConfig.marketStrategy?.kind ||
      authorization.decision.validUntil !== authorization.expiresAt)
    throw new ExecutionConfirmationError('La cuenta, el monto, la configuración o la señal cambiaron. Vuelve a revisar.');
}

export function assertStrategyEnabled(enabled: boolean) {
  if (!enabled) throw new ExecutionConfirmationError(STRATEGY_DISABLED);
}
