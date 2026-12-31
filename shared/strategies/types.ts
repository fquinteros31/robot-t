import type { Bar, Scale } from '../market-snapshot';
import type { SymbolInfo } from '../types';

export type DropStrategyId = 'flash-rebound' | 'downtrend-rebound';
export type StrategyId = 'range' | DropStrategyId | 'trend-pullback' | 'breakout' | 'support-reclaim';
export const isResearchOnlyStrategy = (id:StrategyId) => id==='trend-pullback'||id==='breakout'||id==='support-reclaim';
export type Signal = 'ready' | 'watch' | 'reject' | 'insufficient';

export interface Reason {
  code: string;
  label: string;
  observed?: number;
  threshold?: number;
  unit?: '%' | 's' | 'bars' | 'ratio' | 'price';
  at?: number;
}

export interface RangeRule {
  kind: 'range';
  floor: string;
  ceiling: string;
  zoneTop: string;
  breakBufferPct: number;
  rearmAt: string;
}
interface ReboundRule {
  eventAt: number;
  low: string;
  reference: string;
  confirmationPrice: string;
  minReboundPct: number;
  maxChasePct: number;
}
export type EntryRule =
  | RangeRule
  | (ReboundRule & {kind: 'flash-rebound'})
  | (ReboundRule & {kind: 'downtrend-rebound'; requiredCloses: number; resistance: string})
  | TrendPullbackRule
  | BreakoutRule
  | SupportReclaimRule;
export interface SupportReclaimRule {
  kind:'support-reclaim';
  eventAt:number;
  low:string;
  reference:string;
  ceiling:string;
  maxEntryPrice:string;
  confirmationPrice:string;
  retestAt:number;
  confirmBy:number;
  visits:number;
}
export interface BreakoutRule {
  kind:'breakout';
  eventAt:number;
  low:string;
  reference:string;
  confirmationPrice:string;
  maxEntryPrice:string;
  retestAt:number;
  confirmBy:number;
  volumeRatio:number;
}
export interface TrendPullbackRule {
  kind:'trend-pullback';
  eventAt:number;
  low:string;
  reference:string;
  support:string;
  confirmationPrice:string;
  minDropPct:number;
  maxDropPct:number;
  recoverBy:number;
}

export interface SignalDecision {
  strategyId: StrategyId;
  revision: 1;
  signal: Signal;
  setupFit: number;
  reasons: Reason[];
  rule?: EntryRule;
  decidedAt: number;
  validUntil: number;
  clockOffsetMs?: number;
}

export interface ReadContext {
  symbol: string;
  at: number;
  closed: Record<Scale, readonly Bar[]>;
  costFloorPct: number;
  marketInfo?: SymbolInfo;
}

export interface Strategy<P> {
  id: StrategyId;
  revision: 1;
  requiredBars: Readonly<Partial<Record<Scale, number>>>;
  parameters(): readonly P[];
  evaluate(input: ReadContext, params: P): SignalDecision;
}
