import {useEffect,useState} from 'react';
import {api} from './api';
import type {Environment} from '../shared/types';
import './system-status.css';

type Status={
  activationQueueFaulted?:boolean;
  mode:string;uptimeSeconds:number;environment:Environment;stream:string;denied:Environment[];
  priority:{paused:boolean;reason?:string};
  eventLoop:{maxMs:number;p99Ms:number;utilization:number};
  storage:{
    running:boolean;deferred:boolean;error?:string;count:number;
    databaseBytes:number;walBytes:number;freeBytes:number;
    last?:{time:number;auto:boolean};checkpoint?:{log:number;checkpointed:number};
  };
};
const envName={real:'Real',testnet:'Testnet',demo:'Prueba local'};
const mib=(n:number)=>(n/1024**2).toLocaleString('es-CL',{maximumFractionDigits:1})+' MiB';
const date=(n:number)=>new Date(n).toLocaleString('es-CL',{timeZone:'America/Santiago'});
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
  return <details className="system-status">
    <summary>Estado del sistema y respaldos
      <span>{error?'Sin actualizar':data?.activationQueueFaulted?'Cola de activaciones pausada':storage?.running?'Respaldando…':storage?.error?'Revisar respaldo':
        data?.denied.length?'Revisar acceso':storage?.last?'Última copia · '+date(storage.last.time):data?'Sin copias verificadas':'Consultando…'}</span>
    </summary>
    {(error||requestError)&&<p role="alert">{error||requestError}</p>}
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
      {data.denied.length>0&&<p role="alert">Consultas privadas rechazadas en {data.denied.map(e=>envName[e]).join(', ')}.</p>}
      {data.activationQueueFaulted&&<p role="alert">La cola de activaciones está pausada por un error de almacenamiento. Revisa el diagnóstico y el espacio libre antes de reiniciar el servicio.</p>}
      <p>El servidor guarda una copia cada 24 horas en <code>data/backups</code> y conserva las tres últimas. Las copias manuales se conservan por separado. Para recuperar las credenciales necesitas la clave original del equipo.</p>
      {storage.last&&<p>Última copia verificada ({storage.last.auto?'automática':'manual'}) · {date(storage.last.time)} (Chile · {ageLabel(storage.last.time)})</p>}
      {storage.error&&<p role="alert">{storage.error}</p>}
      {storage.deferred&&<p>Respaldo aplazado por actividad prioritaria. Si era manual, vuelve a solicitarlo.</p>}
      <button type="button" className="button secondary" disabled={!!error||sending||storage.running||data.priority.paused} onClick={create}>{storage.running||sending?'Preparando respaldo…':'Crear respaldo ahora'}</button>
    </>}
    <button type="button" className="button secondary" onClick={()=>setRefresh(id=>id+1)}>Actualizar diagnóstico</button>
  </details>;
}
