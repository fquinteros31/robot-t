import {useEffect,useState} from 'react';
import {api} from './api';
import { OPERATIONAL_STATUS_DETAILS, STATUS_LABELS, statusLabels } from '../shared/status-summary';
import type {Environment} from '../shared/types';
import './system-status.css';

type EnvironmentHealth={
  environment:Environment;configured:boolean;engineReady:boolean;stream:string;
  streamUpdatedAt?:string;streamAgeMs?:number;lastReconcileAt?:string;lastReconcileOk?:boolean;
  lastReconcileDurationMs?:number;lastReconcileError?:string;lastBalanceAt?:string;lastBalanceError?:string;
  lastBalancePending?:boolean;readsPaused:boolean;pauseReason?:string;pendingJobs:number;unconfirmedSales:number;
};
type Status={
  activationQueueFaulted?:boolean;
  mode:string;uptimeSeconds:number;environment:Environment;stream:string;denied:Environment[];
  priority:{paused:boolean;reason?:string};
  eventLoop:{maxMs:number;p99Ms:number;utilization:number};
  server?:{responding:boolean;time:string};
  environments?:EnvironmentHealth[];
  storage:{
    running:boolean;deferred:boolean;deferredAt?:string;deferredReason?:string;error?:string;count:number;
    databaseBytes:number;walBytes:number;freeBytes:number;
    last?:{time:number;auto:boolean};checkpoint?:{log:number;checkpointed:number};
    verification?:{file:string;at:string;integrityOk:boolean;logicalOk:boolean;problems:Array<{code:string;message:string}>};
    rehearsal?:{at?:string;ok?:boolean;code?:string;keyStatus?:string};
  };
};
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
  useEffect(()=>{
    let active=true,timer:ReturnType<typeof setTimeout>;
    async function poll(){
      let delay=15000;
      try{
        const next=await api<Status>('/system');
        if(!next?.storage||!next.eventLoop)throw new Error('Diagnóstico no disponible');
        if(active){setData(next);setError('');}
        if(next.storage.running)delay=2500;
      }catch{if(active)setError('No se pudo actualizar el diagnóstico. Los datos anteriores pueden estar desactualizados.');}
      if(active)timer=setTimeout(poll,delay);
    }
    void poll();
    return()=>{active=false;clearTimeout(timer);};
  },[refresh]);
  async function create(){
    setSending(true);setRequestError('');
    try{await api('/system/backup',{});}
    catch(e){setRequestError((e as Error).message);}
    finally{setSending(false);setRefresh(id=>id+1);}
  }
  const storage=data?.storage;
  const environmentLabel=envName[data?.environment??'demo'];
  const lastCheck=data?new Date():undefined;
  return <details className="system-status">
    <summary>Estado del sistema y respaldos
      <span>{error?'Sin actualizar':data?.activationQueueFaulted?'Cola de activaciones pausada':storage?.running?'Respaldando…':storage?.error?'Revisar respaldo':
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
      </dl>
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
      {storage.error&&<p role="alert">{storage.error}<small>Entorno: {environmentLabel} · Par: sistema · Última comprobación: {date(Date.now())} (Chile) · Acción válida: revisar el respaldo antes de reintentar.</small></p>}
      {storage.deferred&&<p>Respaldo aplazado{storage.deferredAt?` · ${dateValue(storage.deferredAt)} (Chile)`:''}{storage.deferredReason?` · Causa: ${storage.deferredReason}`:''}. Si era manual, vuelve a solicitarlo.</p>}
      <button type="button" className="button secondary" disabled={!!error||sending||storage.running||data.priority.paused} onClick={create}>{storage.running||sending?'Preparando respaldo…':'Crear respaldo ahora'}</button>
    </>}
    <button type="button" className="button secondary" onClick={()=>setRefresh(id=>id+1)}>Actualizar diagnóstico</button>
  </details>;
}
