import { z } from 'zod';
import { expandProtectionTiers, type StopProtectionProfile } from '../stop-protection';

const percent = z.number().finite().gt(0).lt(100);
const rangeSchema = z.object({
  zoneFraction: z.number().gt(0).lt(0.5),
  entryTrailingPercent: percent,
  exitPercent: percent,
  breakBufferPct: percent,
}).strict();
const flashSchema = z.object({
  minReboundPct: percent,
  entryTrailingPercent: percent,
  exitPercent: percent,
  maxChasePct: percent,
}).strict();
const downtrendSchema = z.object({
  requiredCloses: z.number().int().min(2).max(30),
  minReboundPct: percent,
  entryTrailingPercent: percent,
  exitPercent: percent,
  maxChasePct: percent.optional(),
}).strict();

export type RangeParameters = z.infer<typeof rangeSchema>;
export type FlashParameters = z.infer<typeof flashSchema>;
export type DowntrendParameters = z.infer<typeof downtrendSchema>;
export const trendPullbackBounds={minDropPct:z.number().min(1).lt(3),maxDropPct:z.number().gt(1).max(3)};
export const validPullbackBounds=(bounds:{minDropPct:number;maxDropPct:number})=>bounds.minDropPct<bounds.maxDropPct;
const trendPullbackSchema=z.object({...trendPullbackBounds,entryTrailingPercent:percent,exitPercent:percent}).strict();
export type TrendPullbackParameters=z.infer<typeof trendPullbackSchema>;
export const breakoutBounds={minVolumeRatio:z.number().min(1.5).max(10),retestTolerancePct:z.number().gt(0).max(.5),
  maxExtensionPct:z.number().min(1).max(5)};
export const breakoutDefaults={minVolumeRatio:1.5,retestTolerancePct:.2,maxExtensionPct:2};
const breakoutSchema=z.object({...breakoutBounds,entryTrailingPercent:percent,exitPercent:percent}).strict();
export type BreakoutParameters=z.infer<typeof breakoutSchema>;
export const supportReclaimBounds={maxSweepPct:z.number().gt(0).max(1),retestTolerancePct:z.number().gt(0).max(.5)};
export const supportReclaimDefaults={maxSweepPct:1,retestTolerancePct:.2};
const supportReclaimSchema=z.object({...supportReclaimBounds,entryTrailingPercent:percent,exitPercent:percent}).strict();
export type SupportReclaimParameters=z.infer<typeof supportReclaimSchema>;

export const strategyRequestSchema = z.discriminatedUnion('id', [
  z.object({id: z.literal('range'), revision: z.literal(1), params: rangeSchema}).strict(),
  z.object({id: z.literal('flash-rebound'), revision: z.literal(1), params: flashSchema}).strict(),
  z.object({id: z.literal('downtrend-rebound'), revision: z.literal(1), params: downtrendSchema}).strict(),
  z.object({id:z.literal('trend-pullback'),revision:z.literal(1),params:trendPullbackSchema}).strict(),
  z.object({id:z.literal('breakout'),revision:z.literal(1),params:breakoutSchema}).strict(),
  z.object({id:z.literal('support-reclaim'),revision:z.literal(1),params:supportReclaimSchema}).strict(),
]).refine(value=>value.id!=='trend-pullback'||validPullbackBounds(value.params),{
  path:['params','maxDropPct'],message:'La corrección máxima debe superar a la mínima.',
});
export type StrategyRequest = z.infer<typeof strategyRequestSchema>;

export const rangeParameters = (): RangeParameters[] => ([0.15, 0.20] as const).flatMap(zoneFraction =>
  ([0.3, 0.5] as const).flatMap(entryTrailingPercent => ([0.8, 1.2] as const).map(exitPercent =>
    ({zoneFraction, entryTrailingPercent, exitPercent, breakBufferPct: 0.2}))));
export const flashParameters = (): FlashParameters[] => ([0.4, 0.7] as const).flatMap(minReboundPct =>
  ([0.2, 0.4] as const).flatMap(entryTrailingPercent => ([0.8, 1.2] as const).map(exitPercent =>
    ({minReboundPct, entryTrailingPercent, exitPercent, maxChasePct: 1.5}))));
export const downtrendParameters = (): DowntrendParameters[] => ([3, 5] as const).flatMap(requiredCloses =>
  ([0.8, 1.2] as const).flatMap(minReboundPct => ([0.3, 0.5] as const).map(entryTrailingPercent =>
    ({requiredCloses, minReboundPct, entryTrailingPercent, exitPercent: 1.3}))));

export const DOWN_TREND_MAX_CHASE = 2;

function experimentProtection(): StopProtectionProfile {
  return {
    id: 'ce773740-f1d6-4d8c-982e-e19c398ec2e6',
    name: 'Tramos de investigación v1',
    tiers: expandProtectionTiers([
      {rise: 1, mode: 'stop', gain: 0.25},
      {rise: 1.8, mode: 'trailing', percent: 0.6},
    ]),
  };
}

export function experimentExit(params: {exitPercent: number}) {
  return {exitMode: 'stop' as const, exitPercent: params.exitPercent, stopProtection: experimentProtection()};
}
