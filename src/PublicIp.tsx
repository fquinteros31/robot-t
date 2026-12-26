import {useEffect,useRef,useState} from 'react';
import {api} from './api';

export function PublicIp(){
  const [value,setValue]=useState<{ip:string;checkedAt:number}>();
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const reading=useRef(false);
  const read=async()=>{
    if(reading.current)return;
    reading.current=true;setBusy(true);setNotice('');
    try{
      const result=await api<{ip:string;checkedAt:number}>('/public-ip');
      if(!result?.ip)throw new Error();
      setValue(result);
    }catch{setValue(undefined);}
    finally{reading.current=false;setBusy(false);}
  };
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden)void read();};
    refresh();
    const timer=setInterval(refresh,300000);
    window.addEventListener('online',refresh);
    document.addEventListener('visibilitychange',refresh);
    return()=>{clearInterval(timer);window.removeEventListener('online',refresh);document.removeEventListener('visibilitychange',refresh);};
  },[]);
  useEffect(()=>{
    if(!notice)return;
    const t=setTimeout(()=>setNotice(''),3000);
    return()=>clearTimeout(t);
  },[notice]);
  const copy=async()=>{
    if(!value)return;
    try{await navigator.clipboard.writeText(value.ip);setNotice('Copiada');}
    catch{setNotice('Copia manual');}
  };
  return <div className="public-ip" title={value?'IPv4 pública del servidor · '+new Date(value.checkedAt).toLocaleTimeString('es-CL'):'Consulta la IP de salida del robot'}>
    <span>IP pública</span>
    <strong>{value?.ip??(busy?'Consultando…':'No disponible')}</strong>
    {value&&<button type="button" disabled={busy} onClick={copy} aria-live="polite">{notice||'Copiar IP'}</button>}
  </div>;
}
