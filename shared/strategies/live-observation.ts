import type { SignalDecision } from './types';

export type LiveObservation =
  | {status:'warming'|'disconnected'|'stale'|'gap'|'paused';symbol:string;message:string}
  | {status:'ready';symbol:string;asOf:number;tradeAt:number;price:string;decision:SignalDecision};
