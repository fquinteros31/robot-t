import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_PROTECTION_ALERT_PERCENT, MIN_PROTECTION_ALERT_PERCENT, PROTECTION_ACTIVITY_LIMIT, type ProtectionActivityEntry, type ProtectionActivitySnapshot } from '../shared/protection-activity';
import { api } from './api';
import { CoinLink } from './CoinLink';
import { displayNumber } from './format-number';
import { NumericInput } from './NumericInput';
import { startVisualPolling } from './visual-polling';

const path='/stop-protection/activity';
const accountNames={demo:'Prueba local',testnet:'Binance Testnet',real:'Binance Real'};
const timeFormat=new Intl.DateTimeFormat('es-CL',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Santiago'});
const priceFormat=new Intl.NumberFormat('es-CL',{maximumFractionDigits:12});
const signed=(value:string,digits=0)=>(Number(value)>0?'+':'')+displayNumber(value,digits);

export function useProtectionActivity(active:boolean,onMovements:(entries:ProtectionActivityEntry[])=>void,keepWhenHidden=false){
  const [snapshot,setSnapshot]=useState<ProtectionActivitySnapshot>();
  const [error,setError]=useState('');
  const cursor=useRef<number|undefined>(undefined);
  const settingsRevision=useRef(0);
  const receive=useCallback((next:ProtectionActivitySnapshot)=>{
    const last=cursor.current;
    cursor.current=Math.max(last??0,next.entries[0]?.id??0);
    if(last!==undefined)onMovements(next.entries.filter(entry=>entry.id>last).reverse());
    setSnapshot(previous=>previous&&(previous.entries[0]?.id??0)>(next.entries[0]?.id??0)?{...next,entries:previous.entries}:next);
    setError('');
  },[onMovements]);
  useEffect(()=>{
    if(!active){cursor.current=undefined;return;}
    let alive=true,reading=false;
    const stopPolling=startVisualPolling({intervalMs:2000,keepWhenHidden,run:async()=>{
      if(reading)return true;
      reading=true;
      const revision=settingsRevision.current;
      try{
        const next=await api<ProtectionActivitySnapshot>(path);
        if(alive&&revision===settingsRevision.current)receive(next);
        return true;
      }catch(error){if(alive)setError((error as Error).message);return false;}
      finally{reading=false;}
    }});
    return()=>{alive=false;stopPolling();};
  },[active,receive,keepWhenHidden]);
  async function save(stepPercent:number){
    const next=await api<ProtectionActivitySnapshot>(path,{stepPercent},'PUT');
    settingsRevision.current++;
    receive(next);
  }
  return {snapshot,error,save};
}

export function activityLabel(entry:ProtectionActivityEntry){
  if(entry.kind==='tier')return `Tramo ${entry.tier} confirmado${entry.fallback?' · Resguardo':''}`;
  if(entry.kind==='price')return `${entry.direction==='up'?'Subida':'Bajada'} a ${signed(entry.level)}%`;
  return entry.market?'Venta de resguardo ejecutada':entry.trailing?'Trailing stop ejecutado':'Stop loss ejecutado';
}

export function activityPrice(entry:ProtectionActivityEntry){
  if(entry.kind==='tier'&&entry.trailingDelta)return `Trailing ${displayNumber(entry.trailingDelta/100)}%`;
  const price=entry.kind==='tier'?entry.stopPrice:entry.price;
  return price?`${priceFormat.format(Number(price))} USDT`:'—';
}

export function ProtectionActivityPanel({activity,soundEnabled,toggleSound}:{activity:ReturnType<typeof useProtectionActivity>;soundEnabled:boolean;toggleSound:()=>Promise<void>}){
  const {snapshot,error}=activity;
  const [draft,setDraft]=useState<number>();
  const [saving,setSaving]=useState(false);
  const [saveError,setSaveError]=useState('');
  const entries=[...(snapshot?.entries??[])].sort((a,b)=>b.at-a.at||b.id-a.id);
  async function save(event:FormEvent){
    event.preventDefault();
    if(draft===undefined)return;
    setSaving(true);setSaveError('');
    try{await activity.save(draft);setDraft(undefined);}
    catch(reason){setSaveError((reason as Error).message);}
    finally{setSaving(false);}
  }
  return <section className="settings-card protection-activity" aria-labelledby="protection-activity-heading">
    <h2 id="protection-activity-heading">Alertas e historial de tramos</h2>
    <form className="protection-activity-settings" onSubmit={save}>
      <label className="field">Avisar cada (%)<NumericInput value={draft??snapshot?.stepPercent??''} min={MIN_PROTECTION_ALERT_PERCENT} max={MAX_PROTECTION_ALERT_PERCENT} step="any" disabled={!snapshot||saving} required onChange={event=>setDraft(event.target.value===''?NaN:Number(event.target.value))}/></label>
      <button className="button secondary" disabled={!snapshot||saving||draft===undefined||draft===snapshot.stepPercent} type="submit">Guardar porcentaje</button>
      <button className="button secondary" type="button" aria-pressed={soundEnabled} onClick={()=>void toggleSound()}>{soundEnabled?'Silenciar alertas':'Activar sonido de alertas'}</button>
    </form>
    <p className="hint">Los niveles de subida y bajada se miden desde el precio de compra. Para oír las alertas, mantén abierta la aplicación con el sonido activado.</p>
    {(error||saveError)&&<p className="alert" role="alert">{saveError||error}</p>}
    <h3>Últimos {PROTECTION_ACTIVITY_LIMIT} movimientos</h3>
    {entries.length?<div className="presets-scroll" role="region" aria-label="Historial de alertas de tramos">
      <table className="stop-table">
        <thead><tr><th scope="col">Hora (Chile)</th><th scope="col">Posición</th><th scope="col">Movimiento</th><th scope="col">Precio o protección</th><th scope="col">Orden</th><th scope="col">P/L realizado</th></tr></thead>
        <tbody>{entries.map(entry=><tr key={entry.id}>
          <td><time dateTime={new Date(entry.at).toISOString()}>{timeFormat.format(entry.at)}</time></td>
          <td><CoinLink environment={entry.environment} symbol={entry.symbol}/><small>{accountNames[entry.environment]}</small></td>
          <td>{activityLabel(entry)}</td><td>{activityPrice(entry)}</td><td>{entry.kind==='price'?'—':`#${entry.orderId}`}</td>
          <td>{entry.kind==='sale'&&entry.pnl!==undefined?<><strong className={Number(entry.pnl)<0?'negative':'positive'}>{signed(entry.pnl,2)} USDT</strong>
            {entry.percent!==undefined&&<small>{signed(entry.percent,2)}%</small>}{entry.feesComplete===false&&<small>Comisiones incompletas</small>}</>:'—'}</td>
        </tr>)}</tbody>
      </table>
    </div>:<p className="hint">{snapshot?'Aún no hay movimientos registrados.':'Cargando historial…'}</p>}
  </section>;
}
