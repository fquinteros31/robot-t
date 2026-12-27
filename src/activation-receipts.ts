import type { ActivationReceipt, ActivationSelection } from '../shared/activations';
import type { RobotPreset } from '../shared/types';
import { api } from './api';
import { currentProfileScope, scopedPrefix } from './profile-scope';

type Selected=Pick<RobotPreset,'id'|'environment'|'config'>;
export interface PendingActivation {
  id:string;
  createdAt:string;
  rows:Array<{presetId:string;symbol:string;environment:RobotPreset['environment']}>;
}
const basePrefix='spot.activation.';
const pending=new Map<string,PendingActivation>();
const inMemory=new Set<string>();
function prefix(){return scopedPrefix(basePrefix);}
function pendingKey(id:string){return `${currentProfileScope()}:${id}`;}

export function pendingActivations(){
  const profilePrefix=prefix();
  const scope=currentProfileScope();
  try{
    const keys=new Set<string>();
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);
      if(!key?.startsWith(profilePrefix))continue;
      const value=JSON.parse(localStorage.getItem(key)??'null') as PendingActivation|null;
      if(value?.id&&Array.isArray(value.rows)){keys.add(value.id);pending.set(pendingKey(value.id),value);}
    }
    for(const key of [...pending.keys()])if(key.startsWith(`${scope}:`)&&!keys.has(key.slice(scope.length+1))&&!inMemory.has(key))pending.delete(key);
  }catch{/* Keep the in-memory record when browser storage is unavailable. */}
  return [...pending.entries()].filter(([key])=>key.startsWith(`${scope}:`)).map(([,value])=>value);
}
function remember(operation:PendingActivation){
  const key=pendingKey(operation.id);
  pending.set(key,operation);
  try{localStorage.setItem(prefix()+operation.id,JSON.stringify(operation));}
  catch{inMemory.add(key);}
}
export function forgetActivation(id:string){
  const key=pendingKey(id);
  pending.delete(key);
  inMemory.delete(key);
  try{localStorage.removeItem(prefix()+id);}catch{/* The current tab has already cleared it. */}
}
export function readActivation(id:string,closeMissing=false){
  const path='/activation-operations/'+encodeURIComponent(id);
  return closeMissing?api<ActivationReceipt>(path+'/close-missing',{}):api<ActivationReceipt>(path);
}
export class ActivationReceiptPending extends Error {
  constructor(){super('Comprobando el resultado de la activación. Revisa la cola antes de volver a intentarlo.');}
}

export async function submitActivation(selection:ActivationSelection,rows:Selected[],proposalId?:string){
  const ids=new Set(selection.ids);
  if(pendingActivations().some(operation=>operation.rows.some(row=>ids.has(row.presetId))))throw new ActivationReceiptPending();
  const id=crypto.randomUUID();
  const operation={id,createdAt:new Date().toISOString(),rows:rows.map(row=>({
    presetId:row.id,symbol:row.config.symbol,environment:row.environment,
  }))};
  remember(operation);
  try{
    const receipt=await api<ActivationReceipt>('/activations',{...selection,proposalId,operationId:id});
    if(receipt?.operationId===id&&receipt.version===1&&!receipt.rows.some(row=>row.state==='checking'))return receipt;
  }catch{
    try{
      const receipt=await readActivation(id);
      if(receipt.operationId===id&&!receipt.rows.some(row=>row.state==='checking'))return receipt;
    }catch{/* A missing receipt can be checked again safely from the queue. */}
  }
  throw new ActivationReceiptPending();
}
