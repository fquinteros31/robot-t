import type { ReplayMetrics } from './metrics';
import type { StrategyRequest } from './parameters';
import type { ResearchBlock, ResearchInputs, ResearchScenario } from './research-plan';
import type { StrategyId } from './types';
import type { StopProtectionProfile } from '../stop-protection';

export interface ReplayCandidate {id: string; request: StrategyRequest; repeat?: boolean}
export type ReplayPathOrder = 'low-first' | 'high-first';
export interface ScenarioReplay {
  conservative: ReplayMetrics;
  favorable: ReplayMetrics;
  paths: Record<ReplayPathOrder, ReplayMetrics>;
  filtersRejected: number;
}
export interface CandidateReplay {
  candidate: ReplayCandidate;
  scenarios: Record<ResearchScenario, ScenarioReplay>;
}

export interface EvidenceRecord {
  id: string;
  signature: string;
  symbol: string;
  family: StrategyId;
  createdAt: number;
  period: {from: number; end: number; blocks: ResearchBlock[]};
  profile: Required<Omit<ResearchInputs, 'endDate'>>;
  parameterVersion: 1;
  simulatorVersion: 1;
  filterSignature: string;
  protection: StopProtectionProfile;
  candidate: StrategyRequest | null;
  candidateId: string | null;
  configurationSignature: string | null;
  coverage: {expectedSeconds: number; observedSeconds: number; dataHash: string; source: 'binance-spot-public'};
  training: CandidateReplay | null;
  selection: CandidateReplay | null;
  verification: CandidateReplay | null;
  reference: CandidateReplay[];
  compared: {from: number; end: number; id: string; overlaps: boolean}[];
  notes: string[];
}
