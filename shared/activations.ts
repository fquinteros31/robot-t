import type { Environment, RobotPreset } from './types';
export interface ActivationJob {id:string;presetId:string;symbol:string;environment:Environment;status:'queued'|'running'|'completed'|'failed'|'cancelled'|'expired';createdAt:string;retryAt?:string;retryCount?:number;startDeadlineAt?:string;finishedAt?:string;error?:string;}
export const activationPending=(job:ActivationJob)=>job.status==='queued'||job.status==='running';
export interface ActivationSelection {ids:string[];retryNow?:true;maxStartTime?:string;confirmedReal?:Record<string,string>;}
export interface ActivationReceiptRow {
  presetId:string;
  symbol:string;
  environment:Environment;
  activationId:string;
  state:'checking'|'queued'|'waitingSale'|'existing'|'rejected';
  positionId?:string;
  reasonCode?:'PREPARATION_INTERRUPTED'|'NOT_ACCEPTED';
  reason?:string;
}
export interface ActivationReceipt {
  version:1;
  operationId:string;
  createdAt:string;
  rows:ActivationReceiptRow[];
  jobs:ActivationJob[];
  retired?:true;
}
export interface ActivationProposal {
  id:string;
  account:string|null;
  startDeadlineAt?:string;
  maxStartTime?:string;
  rows:Array<Pick<RobotPreset,'id'|'environment'|'config'|'updatedAt'>&{
    effectiveStart:'now'|'scheduled'|'afterSale';
    linkedSaleAlreadyCompleted?:true;
  }>;
}
