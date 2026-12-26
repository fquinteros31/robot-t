import { CheckboxLabel } from './CheckboxLabel';
import { useEffect, useState } from 'react';
import type { Bot, RobotPresetView } from '../shared/types';
import type { ActivationJob } from '../shared/activations';
import { robotIssues } from '../shared/robot-issues';
import { dismissedIssuesStorage, readDismissedIssues, readRetryLimit, retryLimitStorage, saveIssuePreference } from './robot-issue-preferences';

const date=(value:string)=>new Date(value).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Santiago'});
export function RobotIssuesPanel({presets,jobs,error,busy,onRetry,onEdit,onCancel,onClearError,onProtect}:{presets:RobotPresetView[];jobs:ActivationJob[];error:string;busy:boolean;onRetry:(preset:RobotPresetView,maxStartTime?:string)=>Promise<void>;onEdit:(preset:RobotPresetView)=>void;onCancel:(job:ActivationJob)=>Promise<void>;onClearError:()=>void;onProtect?:(bot:Bot)=>void}){
  const [expanded,setExpanded]=useState(false),[dismissed,setDismissed]=useState(readDismissedIssues),[limit,setLimit]=useState(readRetryLimit);
  useEffect(()=>saveIssuePreference(dismissedIssuesStorage,dismissed),[dismissed]);
  useEffect(()=>saveIssuePreference(retryLimitStorage,limit),[limit]);
  const issues=robotIssues(presets,jobs).filter(issue=>issue.unprotected||!dismissed.includes(issue.key));
  const dismissible=issues.filter(issue=>!issue.unprotected);
  const dismiss=(keys:string[])=>setDismissed(previous=>[...new Set([...previous,...keys])]);
  if(!issues.length&&!error)return null;
  return <section className="robot-issues" aria-label="Robots con incidencias">
    <div className="robot-issues-heading"><h2>Robots con incidencias <span>{issues.length}</span></h2><button type="button" className="button secondary" disabled={!dismissible.length&&!error} onClick={()=>{dismiss(dismissible.map(issue=>issue.key));onClearError();}}>Limpiar todos</button></div>
    <p className="hint">Solo errores, como inicio omitido o fallo de conexión. Quitar una alerta no modifica órdenes ni historial; los errores de nuevas ejecuciones vuelven a aparecer.</p>
    <div className="robot-retry-limit">
      <CheckboxLabel><input type="checkbox" checked={limit.enabled} onChange={event=>setLimit(previous=>({...previous,enabled:event.target.checked}))}/>Usar hora máxima para reintentar</CheckboxLabel>
      {limit.enabled&&<label className="field">Hora máxima de hoy (Chile)<input type="time" step="1" value={limit.time} required onChange={event=>setLimit(previous=>({...previous,time:event.target.value}))}/></label>}
      <p className="hint">{limit.enabled?'Se cancelará si no inicia antes de esa hora, incluso si está en cola o validando Binance.':'Sin hora máxima: puede iniciar más tarde si Binance demora.'} Se aplica al pulsar Reintentar ahora. Una ejecución ya iniciada conserva su operación.</p>
    </div>
    {error&&<p className="alert" role="alert">{error}<button type="button" className="button secondary" onClick={onClearError}>Quitar error</button></p>}
    <ul>{(expanded?issues:issues.slice(0,6)).map(issue=><li key={issue.key}>
      <div className="robot-issue-summary"><strong>{issue.preset.config.symbol}</strong><span>{issue.label}</span><small>{issue.preset.environment==='real'?'Binance Real':issue.preset.environment==='testnet'?'Binance Testnet':'Prueba local'} · {date(issue.at)} Chile</small></div>
      <p>{issue.reason}</p>
      {issue.retryAt&&<p role="status">Próximo reintento automático: {date(issue.retryAt)} Chile.</p>}
      {issue.pending&&<p className="hint">{issue.pending.startDeadlineAt?`Hora máxima de este reintento: ${date(issue.pending.startDeadlineAt)} Chile.`:'Este reintento no tiene hora máxima adicional.'}</p>}
      <div className="robot-issue-actions">
        {issue.position&&onProtect&&<button type="button" className="button primary" disabled={busy} onClick={()=>onProtect(issue.position!)}>Revisar y volver a proteger</button>}
        {issue.canRetry?<button type="button" className="button primary" disabled={busy||limit.enabled&&!limit.time} onClick={()=>void onRetry(issue.preset,limit.enabled?limit.time:undefined)}>Reintentar ahora</button>:<span className="hint">{issue.pending?'Activación pendiente; espera o cancela la cola.':issue.retryAt?'Hay un reintento automático pendiente.':issue.label==='Reintentando lectura'?'Se mantiene el seguimiento de la misma ejecución.':'Hay una ejecución o una orden por revisar; no se habilita otra compra.'}</span>}
        {issue.pending?.status==='queued'&&!issue.pending.id.startsWith('pending-')&&<button type="button" className="button secondary" disabled={busy} onClick={()=>void onCancel(issue.pending!)}>Cancelar reintento</button>}
        <button type="button" className="button secondary" disabled={busy||!!issue.pending} onClick={()=>onEdit(issue.preset)}>Configurar</button>
        {!issue.unprotected&&<button type="button" className="button secondary" onClick={()=>dismiss([issue.key])}>Quitar</button>}
      </div>
    </li>)}</ul>
    {issues.length>6&&<button type="button" className="button secondary" onClick={()=>setExpanded(value=>!value)}>{expanded?'Ver menos':`Ver los ${issues.length} robots`}</button>}
  </section>;
}
