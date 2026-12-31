import { z } from 'zod';
import { SCALE_KEYS } from './market-snapshot';

export const CASE_LABELS = ['rango respetado', 'ruptura', 'ruptura confirmada', 'falsa ruptura', 'caída y rebote', 'siguió cayendo', 'rebote tardío', 'retroceso confirmado', 'soporte recuperado', 'rebote bajo soporte', 'perdió soporte', 'sin oportunidad', 'por revisar'] as const;
export const CASE_FAMILIES = {
  range: 'Rango', 'flash-rebound': 'Caída rápida', 'downtrend-rebound': 'Rebote bajista', 'trend-pullback':'Retroceso alcista', breakout:'Ruptura',
  'support-reclaim':'Recuperación de soporte',other: 'Otro',
} as const;

const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);
const costs = z.number().min(0).max(5);
const scale = z.enum(SCALE_KEYS);
const measurement = z.number().finite().nullable();
export const newMarketCaseSchema = z.object({
  captureId: z.uuid(),
  scale,
  startAt: timestamp,
  decisionAt: timestamp,
  label: z.enum(CASE_LABELS),
  family: z.enum(['range','flash-rebound','downtrend-rebound','trend-pullback','breakout','support-reclaim','other']),
  note: z.string().trim().max(1000),
  hypothesis: z.string().trim().max(1000),
  targetPct: z.number().min(.01).max(100),
  stopPct: z.number().min(.01).max(99.99),
  entryCostPct: costs,
  exitCostPct: costs,
}).strict();

const observedOutcome = z.object({
  minutes: z.number().int(), status: z.literal('observed'), scale, stepMs: z.number().int().positive(),
  bestPct: z.number(), worstPct: z.number(), closePct: z.number(), bestAt: timestamp, worstAt: timestamp,
  bestAfterMs: z.number().int().nonnegative(), worstAfterMs: z.number().int().nonnegative(),
  first: z.enum(['target', 'stop', 'ambiguous', 'neither']), firstAt: timestamp.nullable(), captureIds: z.array(z.uuid()),
});
const features = z.object({
  version: z.literal(1),
  windows: z.array(z.object({
    scale, stepMs: z.number(), from: timestamp, toExclusive: timestamp, expected: z.number(), observed: z.number(),
    status: z.enum(['complete', 'INSUFFICIENT_WARMUP']),
    returnPct: measurement, amplitudePct: measurement, position: measurement, dropPct: measurement, dropBars: z.number().int().positive(),
    bounce: z.object({pct: z.number(), lowAt: timestamp}).nullable(), volumeRatio: measurement,
  })).length(5),
  lowerLows: measurement, higherHighs: measurement,
  costFloorPct: z.number(), entryCostPct: costs, exitCostPct: costs,
});
export const marketCaseSchema = newMarketCaseSchema.extend({
  id: z.uuid(), version: z.literal(1), source: z.literal('binance-spot-public'), symbol: z.string(),
  createdAt: timestamp, decisionPrice: z.string(), captureIds: z.array(z.uuid()).min(1),
  featuresAtDecision: features,
  outcome: z.array(z.union([observedOutcome, z.object({minutes: z.number().int(), status: z.enum(['pending', 'unavailable'])})])).length(5),
}).strict();

export type NewMarketCase = z.infer<typeof newMarketCaseSchema>;
export type MarketCase = z.infer<typeof marketCaseSchema>;
export const marketCaseListSchema = z.array(marketCaseSchema);

export function groupMarketCases(cases: readonly MarketCase[]) {
  const ordered = [...cases].sort((a, b) => a.symbol.localeCompare(b.symbol) || a.family.localeCompare(b.family) ||
    a.version - b.version || a.startAt - b.startAt || a.id.localeCompare(b.id));
  const groups: {id: string; symbol: string; family: MarketCase['family']; version: number; from: number; to: number; cases: MarketCase[]}[] = [];
  for (const item of ordered) {
    const last = groups.at(-1);
    if (last && last.symbol === item.symbol && last.family === item.family && last.version === item.version && item.startAt < last.to) {
      last.to = Math.max(last.to, item.decisionAt);
      last.cases.push(item);
    } else {
      groups.push({id: [item.symbol, item.family, item.version, item.startAt].join(':'), symbol: item.symbol,
        family: item.family, version: item.version, from: item.startAt, to: item.decisionAt, cases: [item]});
    }
  }
  return groups;
}
