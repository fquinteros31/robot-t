import { useCallback, useEffect, useRef, useState } from 'react';
import type { RobotPresetView } from '../shared/types';
import { api } from './api';
export function usePresetState(){
  const [snapshot,setSnapshot]=useState<RobotPresetView[]>(),[error,setError]=useState('');
  const reading=useRef(false),queued=useRef(false);
  const version=useRef<string|undefined>(undefined);
  const refresh=useCallback(async()=>{
    if(reading.current){queued.current=true;return;}
    reading.current=true;
    try{
      const path=version.current?'/presets/state?since='+version.current:'/presets/state';
      const result=await api<{version?:string;presets?:RobotPresetView[]}>(path);
      if(Array.isArray(result?.presets)){version.current=result.version;setSnapshot(result.presets);}
      else if(!result?.version||result.version!==version.current)throw new Error('Respuesta incompleta');
      setError('');
    }
    catch(e){setError(`No se pudo actualizar la ejecución de los robots: ${(e as Error).message}`);}
    finally{
      reading.current=false;
      if(queued.current){queued.current=false;void refresh();}
    }
  },[]);
  useEffect(()=>{
    const visible=()=>{if(!document.hidden)void refresh();};
    void refresh();
    const timer=setInterval(visible,2000);
    document.addEventListener('visibilitychange',visible);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[refresh]);
  return {snapshot,error,refresh};
}
