import { z } from 'zod';
import { MAX_OPTIMIZATION_SAMPLES } from '../backtest-work';
import { strategyRegistry } from './registry';
import type { StrategyRequest } from './parameters';
import type { StrategyId } from './types';

export const UTC_DAY = 86_400_000;
export const RESEARCH_UNIT_MS = 3 * 3_600_000;
export const RESEARCH_VERSION = 1;
export const REPLAY_VERSION = 1;
export const EXECUTION_SCENARIOS = ['base', 'cost', 'delay'] as const;
export const STRATEGY_IDS = ['range', 'flash-rebound', 'downtrend-rebound','trend-pullback','breakout','support-reclaim'] as const;
export const strategyIdSchema = z.enum(STRATEGY_IDS);

export const researchInputsSchema = z.object({
  endDate: z.string().date().optional(),
  costPerSidePct: z.number().min(0).max(5).default(0.10),
  capitalUsdt: z.number().min(1).max(1_000_000).default(100),
  delaySeconds: z.number().int().min(0).max(30).default(1),
}).strict();
export type ResearchInputs = z.input<typeof researchInputsSchema>;
export type ResearchBlockId = 'training' | 'selection' | 'verification';
export type ResearchScenario = (typeof EXECUTION_SCENARIOS)[number];

export interface ResearchBlock {id: ResearchBlockId; from: number; end: number; stopEntriesAt: number}

export function researchPlan(input: ResearchInputs, now: number, families: readonly StrategyId[], symbols = 1) {
  const profile = researchInputsSchema.parse(input);
  const latest = Math.floor(now / UTC_DAY) * UTC_DAY;
  const end = profile.endDate ? Date.parse(profile.endDate + 'T00:00:00Z') : latest;
  if (end > latest || end < Date.UTC(2017, 1, 1)) throw new Error('El corte debe ser un día UTC completo y posterior a enero de 2017.');
  const from = end - 28 * UTC_DAY;
  const split = (id: ResearchBlockId, a: number, b: number): ResearchBlock =>
    ({id, from: a, end: b, stopEntriesAt: b - 3_600_000});
  const blocks = [
    split('training', from, from + 14 * UTC_DAY),
    split('selection', from + 14 * UTC_DAY, from + 21 * UTC_DAY),
    split('verification', from + 21 * UTC_DAY, end),
  ];
  const chunks = 28 * UTC_DAY / RESEARCH_UNIT_MS;
  const barsPerUnit = RESEARCH_UNIT_MS / 1000;
  // Two paths per scenario. A range reference trial is tracked separately.
  const candidates = families.reduce((count,id)=>count+strategyCandidates(id).length,0) + (families.includes('range') ? 1 : 0);
  const samplesPerUnit = barsPerUnit * (candidates * EXECUTION_SCENARIOS.length * 2 + 1) + 3_000;
  if (samplesPerUnit > MAX_OPTIMIZATION_SAMPLES) throw new Error('La unidad de reproducción supera el presupuesto de muestras.');
  // Warmup includes 24h of 5m, 12h of 1m and 4h of 15s from second data.
  const pagesPerSymbol = chunks * Math.ceil(barsPerUnit / 1000) + 17 + 1;
  return {version: RESEARCH_VERSION, profile, from, end, blocks, symbols, chunks, barsPerUnit, samplesPerUnit,
    samples: symbols * chunks * samplesPerUnit, pages: symbols * pagesPerSymbol, estimatedBytes: symbols * chunks * barsPerUnit * 140};
}

export function strategyCandidates(id: StrategyId): StrategyRequest[] {
  if (id === 'range') return strategyRegistry.range[1].parameters().map(params => ({id, revision: 1, params}));
  if (id === 'flash-rebound') return strategyRegistry[id][1].parameters().map(params => ({id, revision: 1, params}));
  if (id === 'trend-pullback') return strategyRegistry[id][1].parameters().map(params => ({id, revision: 1, params}));
  if (id === 'breakout') return strategyRegistry[id][1].parameters().map(params => ({id,revision:1,params}));
  if (id === 'support-reclaim') return strategyRegistry[id][1].parameters().map(params => ({id,revision:1,params}));
  return strategyRegistry[id][1].parameters().map(params => ({id, revision: 1, params}));
}

export function candidateId(request: StrategyRequest) {
  const {params} = request;
  const base = request.id + '-v' + request.revision + '-buy' + Math.round(params.entryTrailingPercent * 100) + '-stop' + Math.round(params.exitPercent * 100);
  if (request.id === 'range') return base + '-zone' + Math.round(request.params.zoneFraction * 100);
  if(request.id==='trend-pullback')return base+'-drop'+request.params.minDropPct+'-'+request.params.maxDropPct;
  if(request.id==='breakout')return base+'-volume'+request.params.minVolumeRatio+'-retest'+request.params.retestTolerancePct+'-cap'+request.params.maxExtensionPct;
  if(request.id==='support-reclaim')return base+'-sweep'+request.params.maxSweepPct+'-retest'+request.params.retestTolerancePct;
  const key = base + '-bounce' + Math.round(request.params.minReboundPct * 100);
  return request.id === 'downtrend-rebound' ? key + '-closes' + request.params.requiredCloses : key;
}

export type StrategyResearchPlan = ReturnType<typeof researchPlan>;
