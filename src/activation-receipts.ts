import { decodeActivationReceipt, type ActivationReceipt, type ActivationSelection } from '../shared/activations';
import type { RobotPreset } from '../shared/types';
import { api } from './api';
import { currentProfileScope, scopedPrefixFor } from './profile-scope';

type Selected=Pick<RobotPreset,'id'|'environment'|'config'>;
export interface PendingActivation {
  id:string;
  createdAt:string;
  rows:Array<{presetId:string;symbol:string;environment:RobotPreset['environment']}>;
}
export interface PendingActivationsRead {
  operations:PendingActivation[];
  incomplete:boolean;
  memoryOnly:boolean;
}
const basePrefix='spot.activation.';
const pending=new Map<string,PendingActivation>();
const inMemory=new Set<string>();
const environments=new Set<string>(['demo','testnet','real']);
function pendingKey(id:string,scope:string){return `${scope}:${id}`;}

function isRecord(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}

/** Valida un recibo guardado contra el sufijo de su clave; devuelve una copia normalizada. */
export function validPendingActivation(value:unknown,suffixId:string):PendingActivation|undefined{
  if(!isRecord(value))return undefined;
  if(value.id!==suffixId||typeof value.id!=='string'||!value.id)return undefined;
  if(typeof value.createdAt!=='string'||!Number.isFinite(Date.parse(value.createdAt)))return undefined;
  if(!Array.isArray(value.rows)||!value.rows.length)return undefined;
  const rows:PendingActivation['rows']=[];
  for(const row of value.rows){
    if(!isRecord(row))return undefined;
    if(typeof row.presetId!=='string'||!row.presetId.trim())return undefined;
    if(typeof row.symbol!=='string'||!row.symbol.trim())return undefined;
    if(typeof row.environment!=='string'||!environments.has(row.environment))return undefined;
    rows.push({presetId:row.presetId,symbol:row.symbol,environment:row.environment as RobotPreset['environment']});
  }
  return {id:value.id,createdAt:value.createdAt,rows};
}

export function pendingActivationsDetailed(scope=currentProfileScope()):PendingActivationsRead{
  const profilePrefix=scopedPrefixFor(scope,basePrefix);
  let enumerationFailed=false;
  const validIds=new Set<string>();
  const failedIds=new Set<string>();
  try{
    const keys:string[]=[];
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);
      if(key?.startsWith(profilePrefix))keys.push(key);
    }
    for(const key of keys){
      const suffix=key.slice(profilePrefix.length);
      try{
        const parsed:unknown=JSON.parse(localStorage.getItem(key)??'null');
        const valid=validPendingActivation(parsed,suffix);
        if(valid){validIds.add(valid.id);pending.set(pendingKey(valid.id,scope),valid);}
        else failedIds.add(suffix);
      }catch{failedIds.add(suffix);}
    }
  }catch{enumerationFailed=true;}
  if(!enumerationFailed){
    for(const key of [...pending.keys()]){
      if(!key.startsWith(`${scope}:`))continue;
      const id=key.slice(scope.length+1);
      if(!validIds.has(id)&&!failedIds.has(id)&&!inMemory.has(key))pending.delete(key);
    }
  }
  const operations=[...pending.entries()]
    .filter(([key])=>key.startsWith(`${scope}:`))
    .map(([,value])=>value);
  return {
    operations,
    incomplete:enumerationFailed||failedIds.size>0,
    memoryOnly:operations.some(operation=>inMemory.has(pendingKey(operation.id,scope))),
  };
}

export function pendingActivations(scope?:string):PendingActivation[]{
  return pendingActivationsDetailed(scope).operations;
}

export function remember(operation:PendingActivation,scope=currentProfileScope()){
  const key=pendingKey(operation.id,scope);
  pending.set(key,operation);
  try{
    localStorage.setItem(scopedPrefixFor(scope,basePrefix)+operation.id,JSON.stringify(operation));
    inMemory.delete(key);
  }catch{inMemory.add(key);}
}

export function forgetActivation(id:string,scope=currentProfileScope()){
  const key=pendingKey(id,scope);
  pending.delete(key);
  inMemory.delete(key);
  try{localStorage.removeItem(scopedPrefixFor(scope,basePrefix)+id);}catch{/* The current tab has already cleared it. */}
}

export async function readActivation(id:string,closeMissing=false):Promise<ActivationReceipt>{
  const path='/activation-operations/'+encodeURIComponent(id);
  const raw=closeMissing?await api<unknown>(path+'/close-missing',{}):await api<unknown>(path);
  const receipt=decodeActivationReceipt(raw,id);
  if(!receipt)throw new Error('La respuesta no permite confirmar la activación. Consulta su resultado antes de repetirla.');
  return receipt;
}
export class ActivationReceiptPending extends Error {
  constructor(){super('Comprobando el resultado de la activación. Revisa la cola antes de volver a intentarlo.');}
}

export async function submitActivation(selection:ActivationSelection,rows:Selected[],proposalId?:string){
  const scope=currentProfileScope();
  const ids=new Set(selection.ids);
  if(pendingActivations(scope).some(operation=>operation.rows.some(row=>ids.has(row.presetId))))throw new ActivationReceiptPending();
  const id=crypto.randomUUID();
  const operation={id,createdAt:new Date().toISOString(),rows:rows.map(row=>({
    presetId:row.id,symbol:row.config.symbol,environment:row.environment,
  }))};
  remember(operation,scope);
  try{
    const raw=await api<unknown>('/activations',{...selection,proposalId,operationId:id});
    const receipt=decodeActivationReceipt(raw,id);
    if(receipt&&!receipt.rows.some(row=>row.state==='checking')){
      forgetActivation(id,scope);
      return receipt;
    }
  }catch{
    try{
      const receipt=await readActivation(id);
      if(receipt.operationId===id&&!receipt.rows.some(row=>row.state==='checking')){
        forgetActivation(id,scope);
        return receipt;
      }
    }catch{/* A missing receipt can be checked again safely from the queue. */}
  }
  throw new ActivationReceiptPending();
}
