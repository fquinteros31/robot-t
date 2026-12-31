import { useCallback, useEffect, useRef, useState } from 'react';
import { activationPending, decodeActivationJob, decodeActivationJobs, decodeActivationReceiptList, type ActivationJob, type ActivationReceipt, type ActivationSelection } from '../shared/activations';
import { classifyApiError } from '../shared/request-errors';
import { apiErrorPresentation } from './ui-common';
import type { RobotPresetView } from '../shared/types';
import { prepareAndConfirmActivation } from './confirmExecution';
import { api } from './api';
import { ActivationReceiptPending, forgetActivation, pendingActivations, pendingActivationsDetailed, readActivation, submitActivation, type PendingActivation } from './activation-receipts';
import { currentProfileScope } from './profile-scope';
import { startVisualPolling } from './visual-polling';

export function useActivations(refresh:()=>Promise<void>){
  const [jobs,setJobs]=useState<ActivationJob[]>([]),[error,setError]=useState('');
  const [receipts,setReceipts]=useState<ActivationReceipt[]>([]),[unconfirmed,setUnconfirmed]=useState<PendingActivation[]>(pendingActivations);
  const [storageWarning,setStorageWarning]=useState(false);
  const syncPending=useCallback((scope?:string)=>{
    const read=pendingActivationsDetailed(scope);
    setUnconfirmed(read.operations);
    setStorageWarning(read.incomplete||read.memoryOnly);
    return read.operations;
  },[]);
  const record=useCallback((receipt:ActivationReceipt,scope?:string)=>{
    if(receipt.rows.some(row=>row.state==='checking'))return;
    setReceipts(previous=>[receipt,...previous.filter(item=>item.operationId!==receipt.operationId)].slice(0,8));
    const rejected=receipt.rows.filter(row=>row.state==='rejected');
    if(rejected.length){
      const messages=rejected.slice(0,3).map(row=>row.symbol+' · '+(row.reason??'No se aceptó la activación.'));
      if(rejected.length>3)messages.push('Consulta los demás resultados en la cola de activaciones.');
      setError(messages.join(' '));
    }
    forgetActivation(receipt.operationId,scope);
  },[]);
  const checkReceipt=async(id:string,closeMissing=false)=>{
    const scope=currentProfileScope();
    try{
      const receipt=await readActivation(id,closeMissing);
      if(receipt.operationId===id)record(receipt,scope);
      void refresh();
    }catch(error){
      // M42: como OPTIMIZATION_NOT_FOUND en el optimizador, la decisión nace
      // del código estable, no del texto. ACTIVATION_OPERATION_NOT_FOUND al
      // consultar conserva la operación pendiente y se vuelve a consultar
      // por este identificador; la activación nunca se reenvía.
      const decision=classifyApiError(error,{method:'GET',path:'/activation-operations/'+id,operationId:id});
      setError(decision.action==='consult-by-id'&&!closeMissing
        ?`${apiErrorPresentation(error)} Se seguirá consultando por su identificador; no se repite la activación.`
        :apiErrorPresentation(error));
    }
    syncPending();
  };
  const resolveReceipt=(id:string)=>checkReceipt(id,true);
  const reserved=useRef(new Set<string>()),submitting=useRef(new Set<string>()),loading=useRef(false);
  const loadJobs=useCallback(async()=>{
    if(loading.current)return;loading.current=true;
    try{
      const result=decodeActivationJobs(await api<unknown>('/activations'));
      if(!result)throw new Error('La cola de activaciones devolvió una respuesta inválida.');
      reserved.current=new Set([...result.filter(activationPending).map(j=>j.presetId),...submitting.current]);
      setJobs(previous=>[...result,...previous.filter(j=>j.id.startsWith('pending-')&&submitting.current.has(j.presetId)&&!result.some(r=>r.presetId===j.presetId&&activationPending(r)))]);
      setError(previous=>previous==='No se pudo actualizar la cola de activaciones. Se muestran los últimos datos.'?'':previous);
    }catch{
      setError(previous=>previous||'No se pudo actualizar la cola de activaciones. Se muestran los últimos datos.');
    }finally{loading.current=false;}
  },[]);
  const load=useCallback(async()=>{
    syncPending();
    await loadJobs();
  },[loadJobs,syncPending]);
  const pollingReceipts=useRef(false);
  const readReceipts=useCallback(async()=>{
    if(pollingReceipts.current)return;
    pollingReceipts.current=true;
    const scope=currentProfileScope();
    const operations=syncPending(scope);
    try{
      for(let index=0;index<operations.length;index+=3){
        await Promise.allSettled(operations.slice(index,index+3).map(async operation=>{
          const receipt=await readActivation(operation.id);
          if(receipt.operationId===operation.id)record(receipt,scope);
        }));
      }
    }finally{
      pollingReceipts.current=false;
      const remaining=syncPending();
      if(!remaining.length)setError(previous=>previous.includes(new ActivationReceiptPending().message)?'':previous);
    }
  },[record,syncPending]);
  useEffect(()=>{
    let active=true;
    const scope=currentProfileScope();
    void api<unknown>('/activation-operations').then(raw=>{
      const recent=decodeActivationReceiptList(raw);
      if(!active||!recent)return;
      const pendingIds=new Set(pendingActivations(scope).map(operation=>operation.id));
      for(const item of recent){
        if(item?.version===1&&pendingIds.has(item.operationId))record(item,scope);
      }
      setReceipts(previous=>
        [...previous,...recent.filter(item=>item?.version===1&&!previous.some(entry=>entry.operationId===item.operationId))].slice(0,8));
      syncPending();
    }).catch(()=>{});
    void load();
    return()=>{active=false;};
  },[load,readReceipts,syncPending]);
  const hasPendingJobs=jobs.some(activationPending);
  useEffect(()=>{
    if(!hasPendingJobs)return;
    return startVisualPolling({intervalMs:2000,run:async()=>{await loadJobs();return true;}});
  },[hasPendingJobs,loadJobs]);
  const hasUnconfirmed=unconfirmed.length>0;
  useEffect(()=>{
    if(!hasUnconfirmed)return;
    return startVisualPolling({intervalMs:2000,keepWhenHidden:true,run:async()=>{await readReceipts();return true;}});
  },[hasUnconfirmed,readReceipts]);
  const enqueue=async(presets:RobotPresetView[],retryNow=false,maxStartTime?:string,strategyReviewId?:string)=>{
    const scope=currentProfileScope();
    const unresolved=new Set(pendingActivations().flatMap(operation=>operation.rows.map(row=>row.presetId)));
    const selected=presets.filter(p=>!reserved.current.has(p.id)&&!unresolved.has(p.id));if(!selected.length)return;
    const real=selected.filter(p=>p.environment==='real');
    setError('');for(const p of selected){reserved.current.add(p.id);submitting.current.add(p.id);}
    const optimistic:ActivationJob[]=selected.map(p=>({id:`pending-${p.id}`,presetId:p.id,symbol:p.config.symbol,environment:p.environment,status:'queued',createdAt:new Date().toISOString()}));
    try{
      const selection:ActivationSelection={ids:selected.map(p=>p.id),...(real.length?{confirmedReal:Object.fromEntries(real.map(p=>[p.id,p.updatedAt]))}:{}),...(retryNow?{retryNow:true,...(maxStartTime?{maxStartTime}:{})}:{}),...(strategyReviewId?{strategyReviewId}:{})};
      const proposalId=await prepareAndConfirmActivation(selection);
      if(proposalId===null){for(const p of selected)reserved.current.delete(p.id);return;}
      setJobs(previous=>[...previous,...optimistic]);
      const receipt=await submitActivation(selection,selected,proposalId);
      record(receipt,scope);
      const accepted=receipt.jobs;
      setJobs(previous=>[...previous.filter(j=>!optimistic.some(o=>o.id===j.id)&&!accepted.some(a=>a.id===j.id)),...accepted]);
    }catch(e){setError(`${selected.map(p=>p.config.symbol).join(', ')}: ${(e as Error).message}`);setJobs(previous=>previous.filter(j=>!optimistic.some(o=>o.id===j.id)));for(const p of selected)reserved.current.delete(p.id);}
    finally{for(const p of selected)submitting.current.delete(p.id);void load();void readReceipts();void refresh();}
  };
  const cancel=async(job:ActivationJob)=>{
    setError('');try{const result=decodeActivationJob(await api<unknown>(`/activations/${job.id}/cancel`,{}));if(!result||result.id!==job.id)throw new Error('No se pudo confirmar la retirada de la cola. Se consultará el estado de la cola.');setJobs(previous=>previous.map(j=>j.id===result.id?result:j));reserved.current.delete(job.presetId);}
    catch(e){setError((e as Error).message);}finally{void load();void refresh();}
  };
  const retryNow=(preset:RobotPresetView,maxStartTime?:string)=>enqueue([preset],true,maxStartTime);
  const represented=new Set(jobs.filter(activationPending).map(job=>job.presetId));
  const pendingJobs:ActivationJob[]=unconfirmed.flatMap(operation=>operation.rows.filter(row=>!represented.has(row.presetId)).map(row=>({
    id:'pending-'+operation.id+'-'+row.presetId,...row,createdAt:operation.createdAt,status:'running' as const,
  })));
  return {jobs:[...jobs,...pendingJobs],receipts,unconfirmed,storageWarning,resolveReceipt,checkReceipt,error,enqueue,retryNow,cancel,clearError:()=>setError('')};
}
