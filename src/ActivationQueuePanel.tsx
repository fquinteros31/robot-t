import { activationPending, type ActivationJob, type ActivationReceipt } from '../shared/activations';
import { activationStatusSummary, alertContextLine, ENVIRONMENT_LABELS } from '../shared/status-summary';
import type { PendingActivation } from './activation-receipts';
const receiptLabels={checking:'Verificando',queued:'Aceptado en cola',waitingSale:'Esperando venta',existing:'Ya registrado',rejected:'No aceptado'};
const date=(value:string)=>new Date(value).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Santiago'});
export function ActivationQueuePanel({jobs,error,onCancel,receipts,unconfirmed,onResolve}:{
  jobs:ActivationJob[];error:string;onCancel:(job:ActivationJob)=>Promise<void>;
  receipts:ActivationReceipt[];unconfirmed:PendingActivation[];onResolve:(id:string)=>Promise<void>;
}){
  if(!jobs.length&&!error&&!receipts.length&&!unconfirmed.length)return null;
  const pending=jobs.filter(activationPending),recent=jobs.filter(j=>!activationPending(j)).slice(-8).reverse();
  return <section className="activation-queue" aria-label="Cola de activaciones"><h2>Cola de activaciones <small>{pending.length} pendientes</small></h2><p className="hint">Los programados con monto fijo se registran de inmediato y validan Binance a su hora. Las activaciones inmediatas se procesan por orden.</p>
    {error&&<p role="alert" className="negative">{error}</p>}
    {unconfirmed.map(operation=><div key={operation.id} className="queue-unconfirmed">
      <p role="status">Comprobando la solicitud de {operation.rows.map(row=>row.symbol).join(', ')}.</p>
      <small>Entorno: {[...new Set(operation.rows.map(row=>ENVIRONMENT_LABELS[row.environment]))].join(', ')} · Par: {[...new Set(operation.rows.map(row=>row.symbol))].join(', ')} · Última comprobación: {date(operation.createdAt)} Chile · Acción válida: consultar el resultado antes de repetir la activación.</small>
      <button type="button" className="button secondary" aria-describedby={`unconfirmed-${operation.id}`} onClick={()=>void onResolve(operation.id)}>Consultar y cerrar si no llegó</button>
      <span id={`unconfirmed-${operation.id}`} className="sr-only">{operation.rows.map(row=>row.symbol).join(', ')}</span>
    </div>)}
    <ol>{[...pending,...recent].map(job=>{const summary=activationStatusSummary(job);return <li key={job.id} data-status={summary.label}><strong id={`queue-symbol-${job.id}`}>{job.symbol}</strong><span>{summary.environmentLabel}</span><span role="status">{summary.label}</span>{job.error&&<span className="negative">{job.error}</span>}<small className="queue-meta">{alertContextLine(summary,date)} Chile</small>{job.status==='queued'&&!job.id.startsWith('pending-')&&<button type="button" className="button secondary" aria-describedby={`queue-symbol-${job.id}`} onClick={()=>void onCancel(job)}>Cancelar cola</button>}</li>;})}</ol>
    {receipts.length>0&&<details><summary>Resultados de las solicitudes recientes</summary><ul>
      {receipts.map(receipt=><li key={receipt.operationId}>
        <time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString('es-CL',{timeZone:'America/Santiago'})}</time>
        {receipt.rows.length?<ul>{receipt.rows.map(row=><li key={row.presetId}><strong>{row.symbol}</strong> · {receiptLabels[row.state]}{row.reason?' · '+row.reason:''}</li>)}</ul>:<span> · {receipt.retired?'El detalle de la solicitud ya venció':'Solicitud cerrada sin activación'}</span>}
      </li>)}
    </ul></details>}
  </section>;
}
