import { useCallback, useEffect, useRef, useState } from 'react';
import { activationPending, type ActivationJob, type ActivationReceipt, type ActivationSelection } from '../shared/activations';
import type { RobotPresetView } from '../shared/types';
import { prepareAndConfirmActivation } from './confirmExecution';
import { api } from './api';
import { ActivationReceiptPending, forgetActivation, pendingActivations, readActivation, submitActivation, type PendingActivation } from './activation-receipts';

export function useActivations(refresh:()=>Promise<void>){
  const [jobs,setJobs]=useState<ActivationJob[]>([]),[error,setError]=useState('');
  const [receipts,setReceipts]=useState<ActivationReceipt[]>([]),[unconfirmed,setUnconfirmed]=useState<PendingActivation[]>(pendingActivations);
  const record=useCallback((receipt:ActivationReceipt)=>{
    if(receipt.rows.some(row=>row.state==='checking'))return;
    setReceipts(previous=>[receipt,...previous.filter(item=>item.operationId!==receipt.operationId)].slice(0,8));
    const rejected=receipt.rows.filter(row=>row.state==='rejected');
    if(rejected.length){
      const messages=rejected.slice(0,3).map(row=>row.symbol+' · '+(row.reason??'No se aceptó la activación.'));
      if(rejected.length>3)messages.push('Consulta los demás resultados en la cola de activaciones.');
      setError(messages.join(' '));
    }
    forgetActivation(receipt.operationId);
  },[]);
  const resolveReceipt=async(id:string)=>{
    try{
      const receipt=await readActivation(id,true);
      if(receipt.operationId===id)record(receipt);
      void refresh();
    }catch(error){setError((error as Error).message);}
    setUnconfirmed(pendingActivations());
  };
  const reserved=useRef(new Set<string>()),submitting=useRef(new Set<string>()),loading=useRef(false);
  const load=useCallback(async()=>{
    if(loading.current)return;loading.current=true;
    try{
      setUnconfirmed(pendingActivations());
      const result=await api<ActivationJob[]>('/activations');
      reserved.current=new Set([...result.filter(activationPending).map(j=>j.presetId),...submitting.current]);
      setJobs(previous=>[...result,...previous.filter(j=>j.id.startsWith('pending-')&&submitting.current.has(j.presetId)&&!result.some(r=>r.presetId===j.presetId&&activationPending(r)))]);
      setError(previous=>previous==='No se pudo actualizar la cola de activaciones. Se muestran los últimos datos.'?'':previous);
    }catch{
      setError(previous=>previous||'No se pudo actualizar la cola de activaciones. Se muestran los últimos datos.');
    }finally{loading.current=false;}
  },[]);
  const pollingReceipts=useRef(false);
  const readReceipts=useCallback(async()=>{
    if(pollingReceipts.current)return;
    pollingReceipts.current=true;
    const operations=pendingActivations();
    setUnconfirmed(operations);
    try{
      await Promise.allSettled(operations.map(async operation=>{
        const receipt=await readActivation(operation.id);
        if(receipt.operationId===operation.id)record(receipt);
      }));
    }finally{
      pollingReceipts.current=false;
      const remaining=pendingActivations();
      setUnconfirmed(remaining);
      if(!remaining.length)setError(previous=>previous.includes(new ActivationReceiptPending().message)?'':previous);
    }
  },[record]);
  useEffect(()=>{
    let active=true;
    void api<ActivationReceipt[]>('/activation-operations').then(recent=>{
      if(active&&Array.isArray(recent))setReceipts(previous=>
        [...previous,...recent.filter(item=>item?.version===1&&!previous.some(entry=>entry.operationId===item.operationId))].slice(0,8));
    }).catch(()=>{});
    const tick=()=>{void load();void readReceipts();};
    tick();
    const timer=setInterval(tick,2000);
    return()=>{active=false;clearInterval(timer);};
  },[load,readReceipts]);
  const enqueue=async(presets:RobotPresetView[],retryNow=false,maxStartTime?:string)=>{
    const unresolved=new Set(pendingActivations().flatMap(operation=>operation.rows.map(row=>row.presetId)));
    const selected=presets.filter(p=>!reserved.current.has(p.id)&&!unresolved.has(p.id));if(!selected.length)return;
    const real=selected.filter(p=>p.environment==='real');
    setError('');for(const p of selected){reserved.current.add(p.id);submitting.current.add(p.id);}
    const optimistic:ActivationJob[]=selected.map(p=>({id:`pending-${p.id}`,presetId:p.id,symbol:p.config.symbol,environment:p.environment,status:'queued',createdAt:new Date().toISOString()}));
    try{
      const selection:ActivationSelection={ids:selected.map(p=>p.id),...(real.length?{confirmedReal:Object.fromEntries(real.map(p=>[p.id,p.updatedAt]))}:{}),...(retryNow?{retryNow:true,...(maxStartTime?{maxStartTime}:{})}:{})};
      const proposalId=await prepareAndConfirmActivation(selection);
      if(proposalId===null){for(const p of selected)reserved.current.delete(p.id);return;}
      setJobs(previous=>[...previous,...optimistic]);
      const receipt=await submitActivation(selection,selected,proposalId);
      record(receipt);
      const accepted=receipt.jobs;
      setJobs(previous=>[...previous.filter(j=>!optimistic.some(o=>o.id===j.id)&&!accepted.some(a=>a.id===j.id)),...accepted]);
    }catch(e){setError(`${selected.map(p=>p.config.symbol).join(', ')}: ${(e as Error).message}`);setJobs(previous=>previous.filter(j=>!optimistic.some(o=>o.id===j.id)));for(const p of selected)reserved.current.delete(p.id);}
    finally{for(const p of selected)submitting.current.delete(p.id);void load();void readReceipts();void refresh();}
  };
  const cancel=async(job:ActivationJob)=>{
    setError('');try{const result=await api<ActivationJob>(`/activations/${job.id}/cancel`,{});setJobs(previous=>previous.map(j=>j.id===result.id?result:j));reserved.current.delete(job.presetId);}
    catch(e){setError((e as Error).message);}finally{void load();void refresh();}
  };
  const retryNow=(preset:RobotPresetView,maxStartTime?:string)=>enqueue([preset],true,maxStartTime);
  const represented=new Set(jobs.filter(activationPending).map(job=>job.presetId));
  const pendingJobs:ActivationJob[]=unconfirmed.flatMap(operation=>operation.rows.filter(row=>!represented.has(row.presetId)).map(row=>({
    id:'pending-'+operation.id+'-'+row.presetId,...row,createdAt:operation.createdAt,status:'running' as const,
  })));
  return {jobs:[...jobs,...pendingJobs],receipts,unconfirmed,resolveReceipt,error,enqueue,retryNow,cancel,clearError:()=>setError('')};
}
