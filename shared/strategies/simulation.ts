import type { CandidateReplay } from './evidence';
import type { SignalDecision, StrategyId } from './types';

export interface StrategyOrigin {jobId:string; resultId:string; family:StrategyId}

export type StrategySimulation =
  | {status:'pending'; signalAt:number}
  | {status:'simulated'; from:number; end:number; expectedSeconds:number; sample:CandidateReplay}
  | {status:'shadow'; from:number; end:number; expectedSeconds:number; decisions:SignalDecision[]};
