import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {Dashboard,Environment,RobotPresetView} from '../shared/types';
import {api} from './api';
import {applyVersionedMarket,mergePresetMarket,versionedMarketPath,type HeldMarketVersion,type PresetMarketRow} from './preset-market';
import {currentProfileScope} from './profile-scope';
import type {Settings} from './ui-common';
import {useBotSounds} from './sounds';
import {useProtectionActivity} from './ProtectionActivity';
import {useActivations} from './useActivations';
import {startVisualPolling} from './visual-polling';

export function usePresetState(options?:{marketVisible?:boolean;protectionActive?:boolean}){
  const marketVisible=!!options?.marketVisible;
  const [snapshot,setSnapshot]=useState<RobotPresetView[]>(),[presetError,setPresetError]=useState('');
  const reading=useRef(false),queued=useRef(false);
  const version=useRef<string|undefined>(undefined);
  const refreshPresets=useCallback(async()=>{
    if(reading.current){queued.current=true;return;}
    reading.current=true;
    try{
      const path=version.current?'/presets/state?since='+version.current:'/presets/state';
      const result=await api<{version?:string;presets?:RobotPresetView[]}>(path);
      if(Array.isArray(result?.presets)){version.current=result.version;setSnapshot(result.presets);}
      else if(!result?.version||result.version!==version.current)throw new Error('Respuesta incompleta');
      setPresetError('');
    }
    catch(e){setPresetError(`No se pudo actualizar la ejecución de los robots: ${(e as Error).message}`);}
    finally{
      reading.current=false;
      if(queued.current){queued.current=false;void refreshPresets();}
    }
  },[]);
  useEffect(()=>{
    const visible=()=>{if(!document.hidden)void refreshPresets();};
    void refreshPresets();
    const timer=setInterval(visible,2000);
    document.addEventListener('visibilitychange',visible);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[refreshPresets]);
  const [dashboard,setDashboard]=useState<Dashboard>();
  const [settings,setSettings]=useState<Settings>();
  const [marketPresets,setPresets]=useState<PresetMarketRow[]>([]);
  const heldMarket=useRef<HeldMarketVersion|undefined>(undefined);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [actionError,setActionError]=useState('');
  const [readErrors,setReadErrors]=useState<Record<string,string>>({});
  const refreshing=useRef(new Map<string,{gen:number;controller?:AbortController;inflight?:Promise<void>;rerun:boolean}>());
  const [switchingAccount,setSwitchingAccount]=useState<Environment>();
  const switchingRef=useRef<Environment|undefined>(undefined);
  const confirmedEnvRef=useRef<Environment|undefined>(undefined);
  const pendingPairRef=useRef<{settings?:Settings;dashboard?:Dashboard}>({});
  const dashboardRef=useRef<Dashboard|undefined>(undefined);
  const [updated,setUpdated]=useState('');
  const botsVersion=useRef<string|undefined>(undefined);
  const historyVersion=useRef<string|undefined>(undefined);
  const removedRunIds=useRef(new Set<string>());
  const readError=Object.entries(readErrors)
    .filter(([path,message])=>message&&(marketVisible||path!=='/presets'))
    .map(([,message])=>message).join(' · ');
  const removeTrackedBot=(id:string)=>{removedRunIds.current.add(id);setDashboard(previous=>{const next=previous?{...previous,bots:previous.bots.filter(bot=>bot.id!==id)}:previous;dashboardRef.current=next;return next;});};
  const presets=useMemo(()=>snapshot?mergePresetMarket(snapshot,marketPresets):[],[marketPresets,snapshot]);
  const refresh=useCallback(async(options?:{force?:boolean;dashboardOnly?:boolean})=>{
    function publishPair():boolean{
      const pending=pendingPairRef.current;
      if(!pending.settings||!pending.dashboard)return false;
      if(pending.settings.environment!==pending.dashboard.environment)return false;
      const nextDashboard=pending.dashboard;
      botsVersion.current=nextDashboard.botsVersion;
      historyVersion.current=nextDashboard.historyVersion;
      const published:Dashboard={...nextDashboard,bots:Array.isArray(nextDashboard.bots)?nextDashboard.bots.filter(bot=>!removedRunIds.current.has(bot.id)):nextDashboard.bots??dashboardRef.current?.bots??[]};
      dashboardRef.current=published;
      pendingPairRef.current={};
      setSettings(pending.settings);
      setDashboard(published);
      confirmedEnvRef.current=pending.settings.environment;
      if(switchingRef.current===pending.settings.environment){switchingRef.current=undefined;setSwitchingAccount(undefined);}
      setUpdated(new Date().toLocaleTimeString('es-CL',{timeZone:'America/Santiago'}));
      return true;
    }
    async function read<T>(url:string,label:string,apply:(value:T)=>string|void){
      const path=url.split('?')[0];
      let slot=refreshing.current.get(path);
      if(!slot){slot={gen:0,rerun:false};refreshing.current.set(path,slot);}
      if(slot.inflight&&!options?.force)return slot.inflight;
      if(slot.inflight&&options?.force){slot.gen++;slot.controller?.abort();slot.inflight=undefined;}
      const generation=++slot.gen;
      const controller=new AbortController();slot.controller=controller;
      const run=async()=>{
        try{
          const value=await api<T>(url,undefined,'GET',undefined,controller.signal);
          if(generation!==slot!.gen||controller.signal.aborted)return;
          const message=apply(value);
          if(generation!==slot!.gen)return;
          setReadErrors(previous=>({...previous,[path]:message??''}));
        }catch(error){
          if(generation!==slot!.gen||controller.signal.aborted||(error as Error).name==='AbortError')return;
          setReadErrors(previous=>({...previous,[path]:`${label}: ${(error as Error).message}`}));
        }finally{
          if(slot!.gen===generation){
            slot!.inflight=undefined;
            if(slot!.rerun){slot!.rerun=false;void read(url,label,apply);}
          }
        }
      };
      slot.inflight=run();
      return slot.inflight;
    }
    const dashboardQuery=new URLSearchParams({view:'active'});
    if(botsVersion.current)dashboardQuery.set('since',botsVersion.current);
    if(historyVersion.current)dashboardQuery.set('historySince',historyVersion.current);
    const dashboardRead=read<Dashboard>('/dashboard?'+dashboardQuery,'Saldo y operaciones',value=>{
        if(!value.bots){
          if(confirmedEnvRef.current&&value.environment&&value.environment!==confirmedEnvRef.current){
            botsVersion.current=undefined;historyVersion.current=undefined;
            throw new Error('Respuesta del panel de otra cuenta; se pedirá la lista completa');
          }
          if(!value.botsVersion||value.botsVersion!==botsVersion.current)throw new Error('Respuesta incompleta del panel');
        }
        pendingPairRef.current={...pendingPairRef.current,dashboard:value};
        publishPair();
        return value.error;});
    if(options?.dashboardOnly){await Promise.allSettled([dashboardRead]);return;}
    await Promise.allSettled([
      dashboardRead,
      read<Settings>('/settings','Configuración',value=>{
        pendingPairRef.current={...pendingPairRef.current,settings:value};
        publishPair();}),
      marketVisible&&!document.hidden&&read<unknown>(versionedMarketPath(heldMarket.current,currentProfileScope()),'Datos de mercado',value=>{
        const decision=applyVersionedMarket(heldMarket.current,currentProfileScope(),value);
        if(decision.action==='replace'){heldMarket.current=decision.held;setPresets(decision.rows);}
        else if(decision.action==='reload'){heldMarket.current=undefined;throw new Error('La respuesta de mercado llegó incompleta. Se volverá a consultar la lista completa.');}
        // 'keep': same profile + version without rows; retain current market rows.
      })
    ]);
  },[marketVisible]);
  const sounds=useBotSounds(dashboard?.bots,dashboard?.terminalBots);
  useEffect(()=>{
    return startVisualPolling({
      intervalMs:5000,
      keepWhenHidden:sounds.enabled,
      run:async()=>{
        await refresh(document.hidden?{dashboardOnly:true}:undefined);
        return true;
      },
    });
  },[refresh,sounds.enabled]);
  const clearReadErrors=useCallback(()=>setReadErrors({}),[]);
  async function action(fn:()=>Promise<unknown>,message?:string){setBusy(true);setNotice('');setActionError('');try{const result=await fn();if(typeof result==='string'&&result)setNotice(result);else if(message)setNotice(message);}catch(e){setActionError((e as Error).message);}finally{setBusy(false);void refresh({force:true});void refreshPresets();}}
  async function changeAccount(environment:Environment){
    if(environment===confirmedEnvRef.current||switchingRef.current)return;
    for(const path of ['/dashboard','/settings','/presets']){const slot=refreshing.current.get(path);if(slot){slot.gen++;slot.controller?.abort();slot.inflight=undefined;slot.rerun=false;}}
    pendingPairRef.current={};
    botsVersion.current=undefined;historyVersion.current=undefined;heldMarket.current=undefined;
    switchingRef.current=environment;setSwitchingAccount(environment);setUpdated('');
    setBusy(true);setActionError('');setNotice('');
    try{await api('/environment',{environment});}
    catch(failure){setActionError((failure as Error).message);switchingRef.current=undefined;setSwitchingAccount(undefined);setBusy(false);return;}
    setBusy(false);
    for(let attempt=0;attempt<3;attempt++){
      await refresh({force:true});
      if(confirmedEnvRef.current===environment)return;
      if(attempt<2)await new Promise(resolve=>setTimeout(resolve,attempt===0?250:500));
    }
    switchingRef.current=undefined;setSwitchingAccount(undefined);
    setActionError('Cuenta sin confirmar. Revisa la cuenta mostrada antes de operar; puedes pausar entradas o revisar configuraciones.');
    void refresh({force:true});
  }
  const protectionActivity=useProtectionActivity(!!options?.protectionActive||sounds.enabled,sounds.protectionMovements,sounds.enabled);
  const activations=useActivations(refreshPresets);
  return {snapshot,error:presetError,presetError,refreshPresets,presets,dashboard,settings,refresh,readError,clearReadErrors,updated,switchingAccount,changeAccount,removeTrackedBot,busy,notice,setNotice,actionError,setActionError,action,sounds,protectionActivity,activations};
}
