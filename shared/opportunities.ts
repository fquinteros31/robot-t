import { z } from 'zod';
import { OPPORTUNITY_MAX_SYMBOLS } from './opportunity-list';
import { researchInputsSchema, STRATEGY_IDS, strategyIdSchema, type StrategyResearchPlan } from './strategies/research-plan';
import { isResearchOnlyStrategy, type SignalDecision, type StrategyId } from './strategies/types';
import type { StrategyRequest } from './strategies/parameters';
import type { ReplayMetrics } from './strategies/metrics';
import type { scoreV1 } from './strategies/score';

export const opportunitySymbol = z.string().regex(/^[A-Z0-9]{1,36}USDT$/);
const symbols = z.array(opportunitySymbol).min(1).max(OPPORTUNITY_MAX_SYMBOLS).transform(values => [...new Set(values)]);
const strategies = {strategyIds: z.array(strategyIdSchema).min(1).max(STRATEGY_IDS.length).transform(values => [...new Set(values)])};
export const opportunityRequestSchema = z.discriminatedUnion('mode', [
  z.object({mode: z.literal('snapshot'), snapshotId: z.uuid(), ...strategies}).strict(),
  z.object({mode: z.literal('list'), symbols, ...strategies}).strict(),
  z.object({mode: z.literal('all'), ...strategies}).strict(),
  z.object({mode: z.literal('research'), symbols, researchProfileId: z.literal('spot-v1'),
    research: researchInputsSchema.default({costPerSidePct: 0.10, capitalUsdt: 100, delaySeconds: 1}), ...strategies}).strict(),
]);
export type OpportunityRequest = z.output<typeof opportunityRequestSchema>;

export const opportunityStatusSchema = z.enum(['candidate', 'watch', 'reject', 'insufficient', 'error']);
export type OpportunityStatus = z.infer<typeof opportunityStatusSchema>;

export interface Assessment {
  strategyId: StrategyId;
  fit: number | null;
  score: ReturnType<typeof scoreV1>;
  status: Exclude<OpportunityStatus, 'error'>;
  reasons: string[];
  decision?: SignalDecision;
  configuration?: StrategyRequest;
  evidenceId?: string;
  metrics?: ReplayMetrics;
  stressMean?: number | null;
  evidenceEnd?: number;
}

export interface OpportunityResult {
  id: string;
  symbol: string;
  asOf: number;
  status: OpportunityStatus;
  assessments: Assessment[];
  detailed: boolean;
  note?: string;
  coverage?: {micro: number; short: number; day: number};
}

export interface RankedOpportunity {
  resultId: string;
  symbol: string;
  strategyId: StrategyId;
  score: number;
  maxDrawdown: number;
  independent: number;
  asOf: number;
  validUntil: number;
}

export interface OpportunityEstimate {
  id: string;
  mode: OpportunityRequest['mode'];
  symbols: number;
  pages: number;
  scanPageBudget: number;
  estimatedBytes: number;
  samples: number;
  expiresAt: number;
  research?: StrategyResearchPlan;
}

export type OpportunityJobState = 'queued' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export interface OpportunityProgress {
  id: string; mode: OpportunityRequest['mode']; state: OpportunityJobState;
  total: number; processed: number; detailed: number; rejected: number; insufficient: number; errors: number;
  partial: boolean; createdAt: number; expiresAt: number;
  pagesRead: number; pagesEstimated: number;
  symbol?: string; reason?: string; retryAt?: number;
  research?: {block: string; seconds: number; pages: number};
  current: RankedOpportunity[];
  observed: RankedOpportunity[];
}

export function resultStatus(result: OpportunityResult, now: number): OpportunityStatus {
  if (result.status !== 'candidate') return result.status;
  return result.assessments.some(row => row.status === 'candidate' && (row.decision?.validUntil ?? 0) > now) ? 'candidate' : 'watch';
}

export function rankOpportunities(rows: readonly OpportunityResult[], now?: number): RankedOpportunity[] {
  const ranked = rows.flatMap(row => row.assessments.flatMap(assessment => {
    const {score, metrics, decision} = assessment;
    if (assessment.status !== 'candidate' || isResearchOnlyStrategy(assessment.strategyId) || !score || !metrics || !decision ||
      now !== undefined && decision.validUntil <= now) return [];
    return [{resultId: row.id, symbol: row.symbol, strategyId: assessment.strategyId, score: score.score,
      asOf: row.asOf, validUntil: decision.validUntil, maxDrawdown: metrics.maxDrawdown, independent: metrics.independent}];
  })).sort((a, b) => b.score - a.score || a.maxDrawdown - b.maxDrawdown || b.independent - a.independent ||
    a.symbol.localeCompare(b.symbol) || a.strategyId.localeCompare(b.strategyId) || a.resultId.localeCompare(b.resultId));
  const seen = new Set<string>();
  return ranked.filter(row => {
    if (seen.has(row.symbol)) return false;
    seen.add(row.symbol);
    return true;
  }).slice(0, 10);
}

export function groupOpportunityStatus(assessments: readonly Assessment[]): OpportunityStatus {
  for (const status of ['candidate', 'watch', 'insufficient', 'reject'] as const) {
    if (assessments.some(item => item.status === status)) return status;
  }
  return 'insufficient';
}
