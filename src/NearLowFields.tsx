import { CheckboxLabel } from './CheckboxLabel';
import { useEffect, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import type { BotConfig, Environment, NearLowConfig } from '../shared/types';
import { chileLocal } from '../shared/schedule';
import { MAX_NEAR_LOW_HISTORY_DAYS } from '../shared/near-low';
import { normalizeSymbol } from '../shared/symbol';
import { NumericInput } from './NumericInput';
import { api } from './api';

function InitialMinimumFields({symbol,environment,price,onPrice}:{symbol:string;environment?:Environment;price?:string;onPrice:(price:string)=>void}){
 const [days,setDays]=useState('7');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [calculation,setCalculation]=useState(0);
 const latest=useRef(onPrice);
 const pending=useRef<symbol|undefined>(undefined);
 useEffect(()=>{latest.current=onPrice;},[onPrice]);
 useEffect(()=>()=>{pending.current=undefined;},[]);
 const count=Number(days);
 const canCalculate=!!environment&&/^[A-Z0-9]+USDT$/.test(symbol)&&Number.isInteger(count)&&count>=1&&count<=MAX_NEAR_LOW_HISTORY_DAYS;
 async function calculate(){
  if(!canCalculate||pending.current)return;
  const request=Symbol();
  pending.current=request;
  setBusy(true);setError('');
  try{
   const result=await api<{price:string}>(`/market-minimum/${symbol}?environment=${environment}&days=${count}`);
   if(pending.current===request){
    const rounded=new Decimal(result.price).toFixed(5);
    latest.current(Number(rounded)===0?result.price:rounded);
    setCalculation(previous=>previous+1);
   }
  }catch(reason){if(pending.current===request)setError((reason as Error).message);}
  finally{if(pending.current===request){pending.current=undefined;setBusy(false);}}
 }
 return <div className="near-low-initial">
  <label className="field">Mínimo inicial (USDT)<NumericInput key={calculation} required pattern="(?:[0-9]*[1-9][0-9]*(?:[.,][0-9]*)?|[0-9]*[.,][0-9]*[1-9][0-9]*)" min="0" step="any" value={price??''} onChange={event=>{
   pending.current=undefined;setBusy(false);setError('');onPrice(event.target.value);
  }}/></label>
  {environment&&<div className="near-low-calculator">
   <label className="field">Días hacia atrás<input type="text" inputMode="numeric" disabled={busy} value={days} onChange={event=>setDays(event.target.value)}/></label>
   <button type="button" className="button secondary" disabled={busy||!canCalculate} onClick={()=>void calculate()}>{busy?'Calculando…':'Calcular mínimo'}</button>
  </div>}
  {error&&<p className="hint negative" role="alert">{error}</p>}
 </div>;
}

export function NearLowFields({config,environment,onChange}:{config:BotConfig;environment?:Environment;onChange:(patch:Partial<BotConfig>)=>void}){
 if(!config.loop)return null;const value=config.nearLow;
 const change=(patch:Partial<NearLowConfig>)=>onChange({nearLow:{...value!,...patch}});
 const symbol=normalizeSymbol(config.symbol);
 return <section className="near-low-section" role="group" aria-label="Cercanía al mínimo"><h3>Cercanía al mínimo</h3><CheckboxLabel><input type="checkbox" checked={!!value} onChange={event=>onChange({nearLow:event.target.checked?{lookbackMinutes:60,distancePercent:2,mode:'rolling'}:undefined,...(event.target.checked?{loopEntryTimeoutSeconds:undefined}:{})})}/>Exigir cercanía al mínimo antes de cada compra</CheckboxLabel>{value&&<><div className="near-low-fields">
 <label className="field">Rango para buscar el mínimo<select aria-label="Rango para buscar el mínimo" value={value.mode??'rolling'} onChange={event=>{
  const mode=event.target.value as NearLowConfig['mode'];
  change({mode,initialPrice:mode==='manual'?value.initialPrice:undefined,
   lookbackMinutes:mode!=='rolling'&&!(value.lookbackMinutes>=1&&value.lookbackMinutes<=1440)?60:value.lookbackMinutes,
   ...(mode==='since'?{sinceLocal:value.sinceLocal??chileLocal(new Date(Date.now()-3600000),true)}:{})});
 }}><option value="rolling">Últimas horas (ventana móvil)</option><option value="since">Desde fecha y hora de Chile</option><option value="manual">Monto específico (USDT)</option></select></label>
 {value.mode==='manual'?<InitialMinimumFields key={`${symbol}|${environment}`} symbol={symbol} environment={environment} price={value.initialPrice} onPrice={initialPrice=>change({initialPrice})}/>:value.mode==='since'?<label className="field">Buscar mínimo desde (Chile)<input type="datetime-local" step="1" required value={value.sinceLocal??''} onChange={event=>change({sinceLocal:event.target.value})}/></label>:<label className="field">Mirar mínimo de las últimas (horas)<NumericInput required min="0.016666666666666666" max="24" step="any" value={Number.isFinite(value.lookbackMinutes)?value.lookbackMinutes/60:''} onChange={event=>change({lookbackMinutes:event.target.value===''?NaN:Math.round(Number(event.target.value)*60)})}/></label>}
 <label className="field">Cercanía máxima al mínimo (%)<NumericInput required min="0" max="100" step="any" value={Number.isFinite(value.distancePercent)?value.distancePercent:''} onChange={event=>change({distancePercent:event.target.value===''?NaN:Number(event.target.value)})}/></label>
 <div><CheckboxLabel><input type="checkbox" checked={value.waitSeconds!==undefined} onChange={event=>change({waitSeconds:event.target.checked?300:undefined})}/>Limitar espera de cercanía</CheckboxLabel><label className="field">Espera máxima de cercanía (segundos)<NumericInput disabled={value.waitSeconds===undefined} required={value.waitSeconds!==undefined} min="0" max="86400" step="1" value={Number.isFinite(value.waitSeconds??300)?value.waitSeconds??300:''} onChange={event=>change({waitSeconds:event.target.value===''?NaN:Number(event.target.value)})}/></label></div></div>
 <div className="strategy-help"><p className="hint">Sin marcar Limitar espera, sigue observando sin límite de tiempo hasta cumplir la cercanía o hasta Detener. El plazo general y las demás protecciones siguen vigentes si se habilitan. Al marcar el límite, es el tiempo máximo para cumplir la condición. Con 300 segundos (5 minutos), si cumple al minuto 2 envía el trailing BUY en ese momento. Si ya cumple, puede enviarlo de inmediato. Con 0 evalúa una vez; si no cumple, detiene la repetición sin comprar.</p><p className="hint">{value.mode==='manual'?'El robot empieza con el mínimo guardado en USDT y adopta los precios más bajos que aparezcan desde su inicio.':'En Últimas horas, el rango avanza con el tiempo. En Desde fecha y hora, conserva ese inicio y busca el mínimo desde allí hasta el precio actual, incluyendo nuevos mínimos. La fecha usa la hora de Chile.'} Con mínimo 100 y cercanía 2%, permite enviar hasta 102 inclusive.</p><p className="hint">Se comprueba de nuevo antes de cada compra de repetición. Si también activas la caída, ambas condiciones deben cumplirse. La espera de cercanía sustituye el reinicio por tiempo de espera de caída. Al enviarse la BUY, esta espera termina: Activation Price y Trailing BUY determinan cuándo compra; después conserva su venta.</p></div></>}</section>;
}
