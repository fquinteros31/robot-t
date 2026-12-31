import type { Environment, RobotPreset } from './types';
import type { StrategyId, EntryRule } from './strategies/types';
import { z } from 'zod';
export interface ActivationJob {id:string;presetId:string;symbol:string;environment:Environment;status:'queued'|'running'|'completed'|'failed'|'cancelled'|'expired';createdAt:string;retryAt?:string;retryCount?:number;startDeadlineAt?:string;finishedAt?:string;error?:string;}
export const activationPending=(job:ActivationJob)=>job.status==='queued'||job.status==='running';
export interface ActivationSelection {ids:string[];retryNow?:true;maxStartTime?:string;confirmedReal?:Record<string,string>;strategyReviewId?:string;}
export interface ActivationStrategyDetails {family:StrategyId;revision:number;expiresAt:number;capital:number;rule:EntryRule;evidenceId:string;quantity?:string}
export interface ActivationReceiptRow {
  presetId:string;
  symbol:string;
  environment:Environment;
  activationId:string;
  state:'checking'|'queued'|'waitingSale'|'existing'|'rejected';
  positionId?:string;
  reasonCode?:'PREPARATION_INTERRUPTED'|'NOT_ACCEPTED';
  reason?:string;
  strategy?:ActivationStrategyDetails;
}
export interface ActivationReceipt {
  version:1;
  operationId:string;
  createdAt:string;
  rows:ActivationReceiptRow[];
  jobs:ActivationJob[];
  retired?:true;
}
const ACTIVATION_ENVIRONMENTS:ReadonlySet<string>=new Set(['demo','testnet','real']);
const ACTIVATION_JOB_STATUSES:ReadonlySet<string>=new Set(['queued','running','completed','failed','cancelled','expired']);
const ACTIVATION_RECEIPT_STATES:ReadonlySet<string>=new Set(['checking','queued','waitingSale','existing','rejected']);
const ACTIVATION_REASON_CODES:ReadonlySet<string>=new Set(['PREPARATION_INTERRUPTED','NOT_ACCEPTED']);

function isRecord(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function nonEmptyText(value:unknown):string|undefined{
  return typeof value==='string'&&value.trim()?value:undefined;
}
function optionalText(value:unknown):string|undefined{
  return typeof value==='string'&&value?value:undefined;
}

const strategyPrice=z.string().max(80).regex(/^\d+(?:\.\d+)?(?:e-?\d+)?$/i)
  .refine(value=>Number.isFinite(Number(value))&&Number(value)>0);
const reboundRule={eventAt:z.number().finite(),low:strategyPrice,reference:strategyPrice,confirmationPrice:strategyPrice,
  minReboundPct:z.number().positive(),maxChasePct:z.number().positive()};
const activationStrategySchema=z.object({
  family:z.enum(['range','flash-rebound','downtrend-rebound']),revision:z.number().int().nonnegative(),
  expiresAt:z.number().int().positive(),capital:z.number().positive(),evidenceId:z.uuid(),quantity:strategyPrice.optional(),
  rule:z.discriminatedUnion('kind',[
    z.object({kind:z.literal('range'),floor:strategyPrice,ceiling:strategyPrice,zoneTop:strategyPrice,rearmAt:strategyPrice,breakBufferPct:z.number().positive()}),
    z.object({kind:z.literal('flash-rebound'),...reboundRule}),
    z.object({kind:z.literal('downtrend-rebound'),...reboundRule,requiredCloses:z.number().int(),resistance:strategyPrice}),
  ]),
}).refine(value=>value.family===value.rule.kind);

/** M42: adaptador runtime de un trabajo de la cola; null si falta un campo crítico. */
export function decodeActivationJob(value:unknown):ActivationJob|null{
  if(!isRecord(value))return null;
  const id=nonEmptyText(value.id),presetId=nonEmptyText(value.presetId),symbol=nonEmptyText(value.symbol);
  if(!id||!presetId||!symbol)return null;
  if(typeof value.environment!=='string'||!ACTIVATION_ENVIRONMENTS.has(value.environment))return null;
  if(typeof value.status!=='string'||!ACTIVATION_JOB_STATUSES.has(value.status))return null;
  const createdAt=optionalText(value.createdAt);
  if(!createdAt||!Number.isFinite(Date.parse(createdAt)))return null;
  const finishedAt=optionalText(value.finishedAt);
  const retryAt=optionalText(value.retryAt);
  const startDeadlineAt=optionalText(value.startDeadlineAt);
  const error=optionalText(value.error);
  const retryCount=typeof value.retryCount==='number'&&Number.isInteger(value.retryCount)&&value.retryCount>=0?value.retryCount:undefined;
  return {
    id,presetId,symbol,
    environment:value.environment as Environment,
    status:value.status as ActivationJob['status'],
    createdAt,
    ...(retryAt?{retryAt}:{}),
    ...(retryCount!==undefined?{retryCount}:{}),
    ...(startDeadlineAt?{startDeadlineAt}:{}),
    ...(finishedAt?{finishedAt}:{}),
    ...(error?{error}:{}),
  };
}

/** Lista de la cola: un cuerpo que no es lista válida no se interpreta como cola vacía. */
export function decodeActivationJobs(value:unknown):ActivationJob[]|null{
  if(!Array.isArray(value))return null;
  const jobs:ActivationJob[]=[];
  for(const entry of value){
    const job=decodeActivationJob(entry);
    if(!job)return null;
    jobs.push(job);
  }
  return jobs;
}

function decodeActivationReceiptRow(value:unknown):ActivationReceiptRow|null{
  if(!isRecord(value))return null;
  const presetId=nonEmptyText(value.presetId),symbol=nonEmptyText(value.symbol),activationId=nonEmptyText(value.activationId);
  if(!presetId||!symbol||!activationId)return null;
  if(typeof value.environment!=='string'||!ACTIVATION_ENVIRONMENTS.has(value.environment))return null;
  if(typeof value.state!=='string'||!ACTIVATION_RECEIPT_STATES.has(value.state))return null;
  const positionId=optionalText(value.positionId);
  const reason=optionalText(value.reason);
  const strategy=activationStrategySchema.safeParse(value.strategy);
  return {
    presetId,symbol,activationId,
    environment:value.environment as Environment,
    state:value.state as ActivationReceiptRow['state'],
    ...(positionId?{positionId}:{}),
    ...(typeof value.reasonCode==='string'&&ACTIVATION_REASON_CODES.has(value.reasonCode)
      ?{reasonCode:value.reasonCode as ActivationReceiptRow['reasonCode']}:{}),
    ...(reason?{reason}:{}),
    ...(strategy.success?{strategy:strategy.data}:{}),
  };
}

/**
 * M42: adaptador runtime del recibo de activación. Exige versión, el
 * identificador esperado cuando se pasa, fechas legibles y filas/trabajos
 * bien formados; devuelve solo los campos públicos conocidos.
 */
export function decodeActivationReceipt(value:unknown,expectedOperationId?:string):ActivationReceipt|null{
  if(!isRecord(value)||value.version!==1)return null;
  const operationId=nonEmptyText(value.operationId);
  if(!operationId||(expectedOperationId&&operationId!==expectedOperationId))return null;
  const createdAt=optionalText(value.createdAt);
  if(!createdAt||!Number.isFinite(Date.parse(createdAt)))return null;
  if(!Array.isArray(value.rows)||!Array.isArray(value.jobs))return null;
  const rows:ActivationReceiptRow[]=[];
  for(const entry of value.rows){
    const row=decodeActivationReceiptRow(entry);
    if(!row)return null;
    rows.push(row);
  }
  const jobs=decodeActivationJobs(value.jobs);
  if(!jobs)return null;
  return {
    version:1,operationId,createdAt,rows,jobs,
    ...(value.retired===true?{retired:true as const}:{}),
  };
}

export function decodeActivationReceiptList(value:unknown):ActivationReceipt[]|null{
  if(!Array.isArray(value))return null;
  const receipts:ActivationReceipt[]=[];
  for(const entry of value){
    const receipt=decodeActivationReceipt(entry);
    if(!receipt)return null;
    receipts.push(receipt);
  }
  return receipts;
}

export interface ActivationProposal {
  id:string;
  account:string|null;
  startDeadlineAt?:string;
  maxStartTime?:string;
  rows:Array<Pick<RobotPreset,'id'|'environment'|'config'|'updatedAt'>&{
    effectiveStart:'now'|'scheduled'|'afterSale';
    linkedSaleAlreadyCompleted?:true;
    strategy?:ActivationStrategyDetails;
  }>;
}
