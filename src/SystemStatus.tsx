import {useEffect,useRef,useState} from 'react';
import {startVisualPolling} from './visual-polling';
import {api} from './api';
import { OPERATIONAL_STATUS_DETAILS, STATUS_LABELS, statusLabels, deriveAttention, buildDiagnosticText } from '../shared/status-summary';
import { decodePublicSystemStatus, type PublicSystemStatus } from '../shared/system-status-contract';
import { publicDiagnosticFromError } from '../shared/public-diagnostic';
import './system-status.css';

// M42: el contrato portable y su adaptador runtime viven en shared/; la
// respuesta se valida campo a campo antes de pintar el diagnóstico.
type Status=PublicSystemStatus;
const envName={real:'Real',testnet:'Testnet',demo:'Prueba local'};
const mib=(n:number)=>(n/1024**2).toLocaleString('es-CL',{maximumFractionDigits:1})+' MiB';
const date=(n:number)=>new Date(n).toLocaleString('es-CL',{timeZone:'America/Santiago'});
const dateValue=(value:string)=>new Date(value).toLocaleString('es-CL',{timeZone:'America/Santiago'});
const elapsedLabel=(ms:number)=>{
  const seconds=Math.max(0,Math.floor(ms/1000));
  if(seconds<60)return `${seconds} s`;
  const mins=Math.floor(seconds/60);
  if(mins<60)return `${mins} min`;
  const hours=Math.floor(mins/60);
  return hours<48?`${hours} h`:`${Math.floor(hours/24)} d`;
};
const ageLabel=(n:number)=>{
  const mins=Math.max(0,Math.floor((Date.now()-n)/60_000));
  if(mins<1)return 'hace menos de 1 min';
  if(mins<60)return `hace ${mins} min`;
  const hours=Math.floor(mins/60);
  return hours<48?`hace ${hours} h`:`hace ${Math.floor(hours/24)} d`;
};

export function SystemStatus(){
  const [data,setData]=useState<Status>();
  const [error,setError]=useState('');
  const [requestError,setRequestError]=useState('');
  const [sending,setSending]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [lastApiError,setLastApiError]=useState<{code?:string;requestId?:string}>({});
  const [diagnosticCopied,setDiagnosticCopied]=useState(false);
  const backupRunningRef=useRef(false);
  useEffect(()=>{
    let active=true;
    const stop=startVisualPolling({
      intervalMs:15000,
      getIntervalMs:()=>backupRunningRef.current?2500:15000,
      run:async()=>{
        try{
          const next=decodePublicSystemStatus(await api<unknown>('/system'));
          if(!next)throw new Error('Diagnóstico no disponible');
          if(active){setData(next);setError('');}
          backupRunningRef.current=!!next.storage.running;
          return true;
        }catch(error){if(active){setError('No se pudo actualizar el diagnóstico. Los datos anteriores pueden estar desactualizados.');setLastApiError(publicDiagnosticFromError(error));}return false;}
      },
    });
    return()=>{active=false;stop();};
  },[refresh]);
  async function create(){
    setSending(true);setRequestError('');
    try{
      const ack=await api<unknown>('/system/backup',{});
      const accepted=ack===undefined||!!ack&&typeof ack==='object'&&!Array.isArray(ack)&&(ack as {accepted?:unknown}).accepted===true;
      if(!accepted)throw new Error('No se pudo confirmar el inicio del respaldo. Revisa el diagnóstico antes de repetirlo.');
    }
    catch(e){setRequestError((e as Error).message);setLastApiError(publicDiagnosticFromError(e));}
    finally{setSending(false);setRefresh(id=>id+1);}
  }
  const storage=data?.storage;
  const environmentLabel=envName[data?.environment??'demo'];
  const lastCheck=data?new Date():undefined;
  const attentionItems=data?deriveAttention({installation:data.installation,backupMarks:storage?.backupMarks,environments:data.environments,denied:data.denied,activationQueueFaulted:data.activationQueueFaulted,priorityPaused:data.priority.paused,storageError:storage?.error,storageRunning:storage?.running,telegram:data.telegram}):[];
  const diagnosticText=buildDiagnosticText({code:lastApiError.code,requestId:lastApiError.requestId,mode:data?.mode,environment:data?.environment,checkedAt:lastCheck??new Date()});
  return <details className="system-status">
    <summary>Estado y copias
      <span>{error?'Sin actualizar':data?.activationQueueFaulted?'Cola de activaciones pausada':storage?.running?'Respaldando…':storage?.error?'Revisar respaldo':storage?.backupMarks?.rehearsalStatus==='pending-or-failed'?'Restauración pendiente o fallida':
        data?.denied.length?'Revisar acceso':storage?.last?'Última copia · '+date(storage.last.time):data?'Sin copias verificadas':'Consultando…'}</span>
    </summary>
    {(error||requestError)&&<p role="alert">{error||requestError}<small>Entorno: {environmentLabel} · Par: sistema · Última comprobación: {lastCheck?date(lastCheck.getTime()):'sin registro'} (Chile) · Acción válida: revisar el diagnóstico o reintentar la actualización.</small></p>}
    {data&&storage&&<>
      <dl>
        <div><dt>Servidor local</dt><dd>{data.mode==='stable'?'Estable':'Desarrollo'} · {Math.floor(data.uptimeSeconds/3600)} h {Math.floor(data.uptimeSeconds/60)%60} min</dd></div>
        <div><dt>Eventos · {envName[data.environment]}</dt><dd>{data.stream}</dd></div>
        <div><dt>Actividad del motor</dt><dd>{data.priority.paused?data.priority.reason:'Sin tareas prioritarias'}</dd></div>
        <div><dt>Demora máxima del servidor · 10 s</dt><dd>{data.eventLoop.maxMs} ms</dd></div>
        <div><dt>Base de datos</dt><dd>{mib(storage.databaseBytes)}</dd></div>
        <div><dt>Registro de cambios de SQLite</dt><dd>{mib(storage.walBytes)}</dd></div>
        <div><dt>Espacio libre</dt><dd>{(storage.freeBytes/1024**3).toLocaleString('es-CL',{maximumFractionDigits:1})} GiB</dd></div>
        <div><dt>Respaldos locales</dt><dd>{storage.count}{storage.last&&(storage.last.auto?' · Último automático':' · Último manual')}</dd></div>
        {data.installation&&<div><dt>Acreditación de instalación</dt><dd>{data.installation.status==='blocked'?'Bloqueada':'Acreditada'}{data.installation.reason?` · ${data.installation.reason}`:''}{data.installation.at?` · ${dateValue(data.installation.at)} (Chile)`:data.installation.checkedAt?` · Comprobada ${dateValue(data.installation.checkedAt)} (Chile)`:''}{data.installation.policyPending?` · Política pendiente${data.installation.policyAt?` · ${dateValue(data.installation.policyAt)} (Chile)`:''}`:''}</dd></div>}
      </dl>
      <section className="system-status-attention" aria-label="Requieren atención"><h3>Requieren atención</h3>
        {attentionItems.length?<ol>{attentionItems.map(item=><li key={item.key}><strong>{item.title}</strong>{item.environment&&<span> · {item.environment}</span>}{item.evidence&&<small> · Última evidencia: {dateValue(item.evidence)}</small>}<span> · {item.impact}</span><small> Acción válida: {item.action}</small></li>)}</ol>:<p>Sin incidencias que requieran atención.</p>}
      </section>
      <section className="system-status-environments" aria-label="Estado del servidor y por entorno">
        <h3>Servidor y motores</h3>
        <p><strong>Servidor local responde:</strong> {data.server?.responding?'Sí':data.server?'No':'Sin dato'}{data.server?.time?` · ${dateValue(data.server.time)} (Chile)`:''}. La respuesta HTTP local no confirma que cada motor esté listo para operar.</p>
        <div className="system-status-environment-grid">
          {(data.environments??[]).map(item=><article key={item.environment} aria-label={`Motor ${envName[item.environment]}`}>
            <h4>{envName[item.environment]} · {item.configured?'Configurado':'Sin configurar'}</h4>
            <dl>
              <div><dt>Motor listo</dt><dd>{item.engineReady?'Sí':'No'}</dd></div>
              <div><dt>Última conciliación correcta</dt><dd>{item.lastReconcileOk&&item.lastReconcileAt?dateValue(item.lastReconcileAt):item.lastReconcileError?`Sin confirmar · ${item.lastReconcileError}`:'Sin registro'}{item.lastReconcileOk&&item.lastReconcileAt&&item.lastReconcileDurationMs!==undefined?` · ${item.lastReconcileDurationMs} ms`:''}</dd></div>
              <div><dt>Stream</dt><dd>{item.stream}{item.streamAgeMs!==undefined?` · hace ${elapsedLabel(item.streamAgeMs)}`:''}</dd></div>
              <div><dt>Último saldo</dt><dd>{item.lastBalanceAt?dateValue(item.lastBalanceAt):item.lastBalancePending?'Lectura pendiente':item.lastBalanceError??'Sin lectura'}</dd></div>
              <div><dt>Lecturas pausadas</dt><dd>{item.readsPaused?`Sí${item.pauseReason?` · ${item.pauseReason}`:''}`:'No'}</dd></div>
              <div><dt>Trabajos pendientes</dt><dd>{item.pendingJobs}</dd></div>
              <div><dt>Ventas sin confirmar</dt><dd>{item.unconfirmedSales}</dd></div>
            </dl>
          </article>)}
        </div>
        {data.environments?.length===0&&<p className="hint">Sin entornos informados por el servicio.</p>}
      </section>
      {data.denied.length>0&&<p role="alert">Consultas privadas rechazadas en {data.denied.map(e=>envName[e]).join(', ')}.<small>Entorno: {environmentLabel} · Par: sistema · Última comprobación: {date(Date.now())} (Chile) · Acción válida: revisar la clave, la IP y los permisos de la cuenta.</small></p>}
      {data.activationQueueFaulted&&<p role="alert">La cola de activaciones está pausada por un error de almacenamiento. Revisa el diagnóstico y el espacio libre antes de reiniciar el servicio.<small>Entorno: {environmentLabel} · Par: sistema · Última comprobación: {date(Date.now())} (Chile) · Acción válida: revisar el diagnóstico y liberar espacio antes de reiniciar.</small></p>}
      <section className="system-status-states" aria-label="Estados operativos"><h3>Estados operativos</h3>
        <dl>{statusLabels().map((label,index)=>{const key=Object.keys(STATUS_LABELS).find(key=>STATUS_LABELS[key as keyof typeof STATUS_LABELS]===label) as keyof typeof STATUS_LABELS;const detail=OPERATIONAL_STATUS_DETAILS[label as keyof typeof OPERATIONAL_STATUS_DETAILS];return <div key={label}><dt>{index+1}. {label}</dt><dd>{detail.meaning} Acción válida: {detail.action}.</dd></div>;})}</dl>
      </section>
      <p>El servidor guarda una copia cada 24 horas en <code>data/backups</code> y conserva las tres últimas. Las copias manuales se conservan por separado. Para recuperar las credenciales necesitas la clave original del equipo.</p>
      {storage.last&&<p>Última copia creada ({storage.last.auto?'automática':'manual'}) · {date(storage.last.time)} (Chile · {ageLabel(storage.last.time)})</p>}
      {storage.verification?<p>Integridad comprobada: {storage.verification.integrityOk?'Sí':'No'} · Relaciones verificadas: {storage.verification.logicalOk?'Sí':'No'} · {dateValue(storage.verification.at)} (Chile){storage.verification.problems.length>0?` · Problemas: ${storage.verification.problems.map(problem=>problem.code).join(', ')}`:''}</p>:<p>Integridad comprobada: sin registro para la última copia</p>}
      {storage.rehearsal?<p>Restauración ensayada: {storage.rehearsal.ok?'correcta':'con observaciones'}{storage.rehearsal.at?` · ${dateValue(storage.rehearsal.at)} (Chile)`:''}{storage.rehearsal.code?` · ${storage.rehearsal.code}`:''}{storage.rehearsal.keyStatus?` · Clave: ${storage.rehearsal.keyStatus}`:''}</p>:<p>Restauración ensayada: sin ensayo registrado</p>}
      {storage.backupMarks&&<section className="system-status-backup-marks" aria-label="Marcas de copia, subida, restauración y avisos"><h3>Copias y recuperación</h3>
        <p>Última copia local verificada: {storage.backupMarks.localVerifiedOk?'Sí':'No'}{storage.backupMarks.localVerifiedAt?` · ${dateValue(storage.backupMarks.localVerifiedAt)} (Chile)`:' · sin registro'}.</p>
        <p>Última subida externa: {storage.backupMarks.externalUploadOk?'Confirmada':'Sin confirmación'}{storage.backupMarks.externalUploadAt?` · ${dateValue(storage.backupMarks.externalUploadAt)} (Chile)`:' · sin registro'}. La subida por sí sola no demuestra que la copia se pueda restaurar.</p>
        <p>{storage.backupMarks.rehearsalLabel}: {storage.backupMarks.rehearsalProven?'Restauración probada vigente':'sin restauración probada vigente'}{storage.backupMarks.rehearsedAt?` · Último ensayo ${dateValue(storage.backupMarks.rehearsedAt)} (Chile)`:' · sin ensayo registrado'}.</p>
        <p>Último aviso entregado: {storage.backupMarks.lastAlertDeliveredAt?`${dateValue(storage.backupMarks.lastAlertDeliveredAt)} (Chile)`:'sin registro'}.</p>
      </section>}
      {storage.error&&<p role="alert">{storage.error}<small>Entorno: {environmentLabel} · Par: sistema · Última comprobación: {date(Date.now())} (Chile) · Acción válida: revisar el respaldo antes de reintentar.</small></p>}
      {storage.deferred&&<p>Respaldo aplazado{storage.deferredAt?` · ${dateValue(storage.deferredAt)} (Chile)`:''}{storage.deferredReason?` · Causa: ${storage.deferredReason}`:''}. Si era manual, vuelve a solicitarlo.</p>}
      <button type="button" className="button secondary" disabled={!!error||sending||storage.running||data.priority.paused} onClick={create}>{storage.running||sending?'Preparando respaldo…':'Crear respaldo ahora'}</button>
    </>}
    <button type="button" className="button secondary" onClick={()=>setRefresh(id=>id+1)}>Actualizar diagnóstico</button>
    <details className="system-diagnostic-copy"><summary>Copiar diagnóstico</summary>
      <pre>{diagnosticText}</pre>
      <button type="button" className="button secondary" onClick={async()=>{try{await navigator.clipboard.writeText(diagnosticText);setDiagnosticCopied(true);}catch{setDiagnosticCopied(false);}}}>{diagnosticCopied?'Copiado':'Copiar diagnóstico'}</button>
    </details>
  </details>;
}
