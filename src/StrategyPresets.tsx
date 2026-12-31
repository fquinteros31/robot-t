import { useState } from 'react';
import { activationPending, type ActivationJob } from '../shared/activations';
import { strategyLabel } from '../shared/strategies/config';
import { strategyExecutionLabel, strategyReasonLabel } from '../shared/strategies/transition';
import type { RobotPresetView } from '../shared/types';
import { date, environmentName } from './ui-common';
import './strategy-review.css';

export function StrategyPresets({presets,jobs,busy,onEdit,onCopy,onTest,onStop,onCancel,onDelete}:{
  presets:RobotPresetView[];jobs:ActivationJob[];busy:boolean;onEdit:(preset:RobotPresetView)=>void;
  onCopy:(preset:RobotPresetView)=>void;onTest:(preset:RobotPresetView)=>void;onStop:(id:string)=>void;
  onCancel:(job:ActivationJob)=>Promise<void>;onDelete:(preset:RobotPresetView)=>void;
}){
  const [removing,setRemoving]=useState<string>();
  const strategies=presets.filter(preset=>preset.config.marketStrategy);
  if(!strategies.length)return null;
  return <section className="presets-panel strategy-presets" aria-labelledby="strategy-presets-title">
    <h2 id="strategy-presets-title">Robots de estrategia</h2>
    <div className="strategy-grid">{strategies.map(preset=>{
      const job=jobs.find(item=>item.presetId===preset.id&&activationPending(item));
      const run=preset.activeRun??preset.lastRun;
      const state=run?.marketStrategyState;
      const label=strategyLabel(preset.config.marketStrategy);
      const status=job?job.status==='queued'?'En cola':'Preparando vigilancia':state?
        state.watch.phase==='holding'?run?.exitOrder?'Protegido':'Compra confirmada · protección en revisión':
        state.watch.phase==='watching'&&!preset.loopEnabled?'Finalizado':strategyExecutionLabel(state):'Guardado';
      const running=!!(preset.activeRun||preset.loopEnabled);
      return <article className="strategy-card" key={preset.id}>
        <h3>{preset.config.symbol} · {label}</h3>
        <p>{environmentName[preset.environment]} · {preset.config.capital} USDT · {preset.config.loop?'Repetición':'Una compra'}</p>
        <p role="status">{status}{state?.lastReason&&' · '+strategyReasonLabel(state.lastReason)}
          {state&&' · '+date(new Date(state.watch.lastAt).toISOString())}</p>
        <div className="mr-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={()=>onTest(preset)}>Probar robot</button>
          <button type="button" className="button secondary" disabled={busy||!!job} onClick={()=>onEdit(preset)}>Configurar</button>
          <button type="button" className="button secondary" disabled={busy} onClick={()=>onCopy(preset)}>Replicar</button>
          {job?.status==='queued'&&<button type="button" className="button secondary" disabled={busy||job.id.startsWith('pending-')} onClick={()=>void onCancel(job)}>Cancelar cola</button>}
          {running&&<button type="button" className="button danger" disabled={busy} onClick={()=>onStop(preset.id)}>Detener</button>}
          {!running&&!job&&(removing===preset.id?<><button type="button" className="button danger" disabled={busy}
            onClick={()=>{setRemoving(undefined);onDelete(preset);}}>Confirmar eliminación</button>
            <button type="button" className="button secondary" onClick={()=>setRemoving(undefined)}>Volver</button></>:
            <button type="button" className="button secondary" disabled={busy} onClick={()=>setRemoving(preset.id)}>Eliminar</button>)}
        </div>
      </article>;
    })}</div>
  </section>;
}
