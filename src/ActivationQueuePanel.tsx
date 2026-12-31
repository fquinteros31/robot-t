import { useState } from 'react';
import { activationPending, type ActivationJob, type ActivationReceipt } from '../shared/activations';
import { strategyLabels } from '../shared/strategies/config';
import { correlateReceipts } from '../shared/robot-issues';
import { activationStatusSummary, alertContextLine, ENVIRONMENT_LABELS } from '../shared/status-summary';
import type { PendingActivation } from './activation-receipts';
const receiptLabels={checking:'Verificando',queued:'Aceptado en cola',waitingSale:'Esperando venta',existing:'Ya registrado',rejected:'No aceptado'};
const date=(value:string)=>new Date(value).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Santiago'});
export function ActivationQueuePanel({jobs,error,onCancel,receipts,unconfirmed,onResolve,onCheck,onViewSale,presetsById,storageWarning=false}:{
  jobs:ActivationJob[];error:string;onCancel:(job:ActivationJob)=>Promise<void>;
  receipts:ActivationReceipt[];unconfirmed:PendingActivation[];onResolve:(id:string)=>Promise<void>;
  onCheck?:(id:string)=>Promise<void>;onViewSale?:()=>void;presetsById?:ReadonlyMap<string,{sortOrder:number}>;storageWarning?:boolean;
}){
  const [confirmCloseId,setConfirmCloseId]=useState<string>();
  if(!jobs.length&&!error&&!receipts.length&&!unconfirmed.length&&!storageWarning)return null;
  const pending=jobs.filter(activationPending);
  const {recent,unmatchedReceipts}=correlateReceipts(jobs,receipts);
  const pendingCount=pending.length+unconfirmed.length;
  const rowLabel=(presetId:string,symbol:string,environment:PendingActivation['rows'][number]['environment'])=>{
    const order=presetsById?.get(presetId)?.sortOrder;
    return `${order!==undefined?`#${order} `:''}${symbol} · ${ENVIRONMENT_LABELS[environment]}`;
  };
  return <section className="activation-queue" id="activation-queue" tabIndex={-1} aria-label="Cola de activaciones"><h2>Cola de activaciones <small>{pendingCount} pendientes</small></h2><p className="hint">Los programados con monto fijo se registran de inmediato y validan Binance a su hora. Las activaciones inmediatas se procesan por orden.</p>
    {error&&<p role="alert" className="negative">{error}</p>}
    {storageWarning&&<p role="alert" className="negative">Algunos recibos no se pudieron leer o solo se guardan en esta pestaña. Las operaciones inciertas siguen bloqueadas: consulta su resultado antes de repetir la activación.</p>}
    <h3>Pendientes</h3>
    {unconfirmed.flatMap(operation=>operation.rows.map(row=><div key={`${operation.id}:${row.presetId}`} className="queue-unconfirmed">
      <p role="status">Comprobando la solicitud de {rowLabel(row.presetId,row.symbol,row.environment)}.</p>
      <small>Última comprobación: {date(operation.createdAt)} Chile · Acción válida: consultar el resultado antes de repetir la activación.</small>
      <span id={`unconfirmed-${operation.id}-${row.presetId}`} className="sr-only">{row.symbol}</span>
      {confirmCloseId===operation.id?<>
        <p className="hint">Cerrar si no llegó: se consulta el resultado en el servidor y, solo si la solicitud no existe, se cierra la operación incierta. No reenvía la activación.</p>
        <button type="button" className="button danger" aria-describedby={`unconfirmed-${operation.id}-${row.presetId}`} onClick={()=>{setConfirmCloseId(undefined);void onResolve(operation.id);}}>Confirmar cierre si no llegó</button>
        <button type="button" className="button secondary" onClick={()=>setConfirmCloseId(undefined)}>Volver</button>
      </>:<>
        {onCheck&&<button type="button" className="button primary" aria-describedby={`unconfirmed-${operation.id}-${row.presetId}`} onClick={()=>void onCheck(operation.id)}>Consultar estado</button>}
        <button type="button" className="button secondary" aria-describedby={`unconfirmed-${operation.id}-${row.presetId}`} onClick={()=>setConfirmCloseId(operation.id)}>Cerrar si no llegó</button>
      </>}
    </div>))}
    <ol>{pending.map(job=>{const summary=activationStatusSummary(job);return <li key={job.id} data-status={summary.label}><strong id={`queue-symbol-${job.id}`}>{presetsById?.get(job.presetId)?.sortOrder!==undefined?`#${presetsById.get(job.presetId)!.sortOrder} `:''}{job.symbol}</strong><span>{summary.environmentLabel}</span><span role="status">{summary.label}</span>{job.error&&<span className="negative">{job.error}</span>}<small className="queue-meta">{alertContextLine(summary,date)} Chile</small>{job.status==='queued'&&!job.id.startsWith('pending-')&&<button type="button" className="button secondary" aria-describedby={`queue-symbol-${job.id}`} onClick={()=>void onCancel(job)}>Retirar de la cola</button>}</li>;})}</ol>
    {recent.length>0&&<><h3>Resultados recientes</h3><ol>{recent.map(({job,receipt})=>{
      const summary=activationStatusSummary(job);
      const receiptRow=receipt?.rows.find(row=>row.activationId===job.id);
      return <li key={job.id} data-status={summary.label}><strong id={`queue-symbol-${job.id}`}>{presetsById?.get(job.presetId)?.sortOrder!==undefined?`#${presetsById.get(job.presetId)!.sortOrder} `:''}{job.symbol}</strong><span>{summary.environmentLabel}</span><span role="status">{summary.label}</span>{job.error&&<span className="negative">{job.error}</span>}{receiptRow&&<span> · {receiptLabels[receiptRow.state]}{receiptRow.reason?` · ${receiptRow.reason}`:''}</span>}<small className="queue-meta">{alertContextLine(summary,date)} Chile</small>
        {receiptRow?.state==='waitingSale'&&onViewSale&&<button type="button" className="button secondary" aria-describedby={`queue-symbol-${job.id}`} onClick={onViewSale}>Ver venta vinculada</button>}
        {receiptRow?.state==='rejected'&&receiptRow.reason&&<details><summary>Ver motivo</summary><p className="negative">{receiptRow.reason}</p></details>}
      </li>;
    })}</ol></>}
    {unmatchedReceipts.length>0&&<details><summary>Resultados de solicitudes sin trabajo visible</summary><ul>
      {unmatchedReceipts.map(receipt=><li key={receipt.operationId}>
        <time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString('es-CL',{timeZone:'America/Santiago'})}</time>
        {receipt.rows.length?<ul>{receipt.rows.map(row=><li key={row.presetId}>{rowLabel(row.presetId,row.symbol,row.environment)} · {receiptLabels[row.state]}{row.strategy&&` · ${strategyLabels[row.strategy.family]} · ${row.strategy.capital} USDT`}{row.reason?' · '+row.reason:''}</li>)}</ul>:<span> · {receipt.retired?'El detalle de la solicitud ya venció':'Solicitud cerrada sin activación'}</span>}
      </li>)}
    </ul></details>}
  </section>;
}
