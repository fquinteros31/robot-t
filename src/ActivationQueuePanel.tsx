import { activationPending, type ActivationJob, type ActivationReceipt } from '../shared/activations';
import type { PendingActivation } from './activation-receipts';
const labels={queued:'En cola',running:'Activando…',completed:'Activación procesada',failed:'No se pudo activar',cancelled:'Retirado de la cola',expired:'Cancelado por hora máxima'};
const receiptLabels={checking:'Verificando',queued:'Aceptado en cola',waitingSale:'Esperando venta',existing:'Ya registrado',rejected:'No aceptado'};
export function ActivationQueuePanel({jobs,error,onCancel,receipts,unconfirmed,onResolve}:{
  jobs:ActivationJob[];error:string;onCancel:(job:ActivationJob)=>Promise<void>;
  receipts:ActivationReceipt[];unconfirmed:PendingActivation[];onResolve:(id:string)=>Promise<void>;
}){
  if(!jobs.length&&!error&&!receipts.length&&!unconfirmed.length)return null;
  const pending=jobs.filter(activationPending),recent=jobs.filter(j=>!activationPending(j)).slice(-8).reverse();
  return <section className="activation-queue" aria-label="Cola de activaciones"><h2>Cola de activaciones <small>{pending.length} pendientes</small></h2><p className="hint">Los programados con monto fijo se registran de inmediato y validan Binance a su hora. Las activaciones inmediatas se procesan por orden.</p>
    {error&&<p role="alert" className="negative">{error}</p>}
    {unconfirmed.map(operation=><div key={operation.id}>
      <p role="status">Comprobando la solicitud de {operation.rows.map(row=>row.symbol).join(', ')}.</p>
      <button type="button" className="button secondary" onClick={()=>void onResolve(operation.id)}>Consultar y cerrar si no llegó</button>
    </div>)}
    <ol>{[...pending,...recent].map(job=><li key={job.id}><strong>{job.symbol}</strong><span>{job.environment==='real'?'Binance Real':job.environment==='testnet'?'Binance Testnet':'Prueba local'}</span><span role="status">{labels[job.status]}</span>{job.error&&<span className="negative">{job.error}</span>}{job.status==='queued'&&!job.id.startsWith('pending-')&&<button type="button" className="button secondary" onClick={()=>void onCancel(job)}>Cancelar cola</button>}</li>)}</ol>
    {receipts.length>0&&<details><summary>Resultados de las solicitudes recientes</summary><ul>
      {receipts.map(receipt=><li key={receipt.operationId}>
        <time dateTime={receipt.createdAt}>{new Date(receipt.createdAt).toLocaleString('es-CL',{timeZone:'America/Santiago'})}</time>
        {receipt.rows.length?<ul>{receipt.rows.map(row=><li key={row.presetId}><strong>{row.symbol}</strong> · {receiptLabels[row.state]}{row.reason?' · '+row.reason:''}</li>)}</ul>:<span> · {receipt.retired?'El detalle de la solicitud ya venció':'Solicitud cerrada sin activación'}</span>}
      </li>)}
    </ul></details>}
  </section>;
}
