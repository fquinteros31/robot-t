import { useEffect, useId, useState } from 'react';
import type { BotConfig, SymbolInfo } from '../shared/types';
import { priceRange, rangeHint } from '../shared/market-limits';
import { NumericInput } from './NumericInput';

type EntryFieldsProps={config:BotConfig;onChange:(patch:Partial<BotConfig>)=>void;info?:SymbolInfo;compact?:boolean;hideHelp?:boolean;fieldPrefix?:string};

export function ActivationPriceFields({config,onChange,info,compact=false,hideHelp=false,fieldPrefix=''}:EntryFieldsProps){
  const inputId=useId();
  const uid=inputId.replace(/[^A-Za-z0-9_-]/g,''),hintId=`${uid}-activation-hint`;
  const [unit,setUnit]=useState<'percent'|'price'>(config.activationMode==='price'?'price':'percent');
  useEffect(()=>{if(config.activationMode!=='none')setUnit(config.activationMode);},[config.activationMode]);
  const activation=config.activationMode==='none'?0:config.activationValue,range=priceRange(info);
  const changeUnit=(value:'percent'|'price')=>{setUnit(value);onChange({activationMode:activation===0?'none':value,activationValue:activation});};
  if(compact)return <div className="field activation-control"><label htmlFor={inputId}>Activation Price</label><div className="activation-input"><NumericInput id={inputId} data-field={`${fieldPrefix}activationValue`} aria-label="Activation Price" aria-describedby={hideHelp?undefined:hintId} required min="0" max={unit==='price'?range?.max:undefined} step="any" value={Number.isFinite(activation)?activation:''} onChange={event=>{const value=event.target.value===''?NaN:Number(event.target.value);onChange({activationValue:value,activationMode:value===0?'none':unit});}}/><select aria-label="Tipo de Activation Price" value={unit} onChange={event=>changeUnit(event.target.value as 'percent'|'price')}><option value="percent">%</option><option value="price">USDT</option></select></div>{!hideHelp&&<small id={hintId} className="hint">0 = sin activación. {unit==='price'?'Precio exacto.':'Desde el precio inicial.'}</small>}</div>;
  return <>
    <div className="segmented" role="group" aria-label="Tipo de Activation Price"><button type="button" className={unit==='percent'?'selected':''} onClick={()=>changeUnit('percent')}>% desde precio inicial</button><button type="button" className={unit==='price'?'selected':''} onClick={()=>changeUnit('price')}>Precio exacto</button></div>
    <label className="field">Activation Price<span className="input-wrap"><NumericInput id={`${uid}-activation-input`} data-field={`${fieldPrefix}activationValue`} aria-label="Activation Price" aria-describedby={hintId} required min="0" max={unit==='price'?range?.max:undefined} step="any" value={Number.isFinite(activation)?activation:''} onChange={event=>{const value=event.target.value===''?NaN:Number(event.target.value);onChange({activationValue:value,activationMode:value===0?'none':unit});}}/><span>{unit==='price'?'USDT':'%'}</span></span><small id={hintId} className="hint">0 = no aplica. {unit==='price'?'Un valor positivo fija el precio exacto en USDT. Debe superar la cotización al ejecutar.':'Un valor positivo activa por encima del precio al iniciar.'}{unit==='price'&&range?` ${rangeHint(range,' USDT')}`:''}</small></label>

  </>;
}

export function CancellationDropField({config,onChange,compact=false,hideHelp=false}:EntryFieldsProps){
  const uid=useId().replace(/[^A-Za-z0-9_-]/g,''),hintId=`${uid}-cancel-drop-hint`;
  return !config.loop&&config.pursuit?<label className="field">{'Caída para iniciar persecución (%)'}<NumericInput data-field="cancelDropPercent" aria-describedby={hideHelp?undefined:hintId} required min={config.pursuitOnly?'0.01':'0'} max="99.99" step="any" value={Number.isFinite(config.cancelDropPercent??0)?config.cancelDropPercent??0:''} onChange={event=>{const value=event.target.value===''?NaN:Number(event.target.value);onChange({cancelDropPercent:value===0?undefined:value,...(value===0&&!config.pursuitOnly?{pursuit:undefined,pursuitOnly:undefined}:{})});}}/>{!hideHelp&&<small id={hintId} className="hint">Caída desde el open que habilita la persecución. Puede activarse antes de terminar la espera principal; no es el límite inferior que cancela la principal.</small>}</label>:null;
}

export function EntryOptionsFields(props:EntryFieldsProps){return <><ActivationPriceFields {...props}/><CancellationDropField {...props}/></>;}
