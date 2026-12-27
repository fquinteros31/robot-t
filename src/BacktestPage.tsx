import { CheckboxLabel } from './CheckboxLabel';
import { StopProtectionFields } from './StopProtectionFields';
import type { StopProtectionProfile } from '../shared/stop-protection';
import { ActivationStrengthFields, ActivationStrengthHelp } from './ActivationStrengthFields';
import { PullbackFields } from './PullbackFields';
import { RepeatSettingsFields } from './RepeatSettingsFields';
import { StartDelayFields } from './StartDelayFields';
import { NumericInput } from './NumericInput';
import { FollowupFields } from './FollowupFields';
import { ActivationPriceFields, CancellationDropField } from './EntryOptionsFields';
import { maxBacktestEnd } from '../shared/backtest-range';
import { estimateBacktestWork } from '../shared/backtest-work';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { BacktestReport } from './BacktestReport';
import { backtestNumber as number } from './backtest-format';
const BacktestOptimizer=lazy(()=>import('./BacktestOptimizer').then(m=>({default:m.BacktestOptimizer})));
import type { BacktestRequest, BacktestResult, BotConfig, RobotPreset, RobotPresetView } from '../shared/types';
import { normalizeSymbol } from '../shared/symbol';
import { api } from './api';
import { buildPresetConflict, isPresetConflict, type PresetConflictState, type PresetDraft } from './preset-conflict';

const testDefault:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,cancelDropPercent:3,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const chileDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
function previousWeekday(day:string){const value=new Date(`${day}T12:00:00Z`);do value.setUTCDate(value.getUTCDate()-1);while(value.getUTCDay()===0||value.getUTCDay()===6);return value.toISOString().slice(0,10);}
function plusMinutes(time:string,minutes:number){const value=new Date(`2000-01-01T${time}Z`);value.setUTCMinutes(value.getUTCMinutes()+minutes);return value.toISOString().slice(0,10)==='2000-01-01'?value.toISOString().slice(11,19):'23:59:59';}

interface Props {preset?:RobotPresetView;profiles?:StopProtectionProfile[];onUpdated:()=>void;}

export function BacktestPage({preset,profiles=[],onUpdated}:Props){
  const presetRef=useRef<RobotPresetView|undefined>(preset);
  const revisionRef=useRef(preset?.revision??0);
  const [conflict,setConflict]=useState<PresetConflictState>();
  const initial=useMemo(()=>structuredClone(preset?.config?.loop?{...preset.config,cancelDropPercent:undefined}:preset?.config??testDefault),[preset]);
  const initialDay=previousWeekday(chileDay());const [config,setConfig]=useState<BotConfig>(()=>({...initial,stopProtection:profiles.find(profile=>profile.id===initial.stopProtection?.id)??initial.stopProtection}));const [dateFrom,setDateFrom]=useState(initialDay);const [dateTo,setDateTo]=useState(initialDay);const [includeWeekends,setIncludeWeekends]=useState(false);
  const initialStart=(preset?.config.scheduledLocal?.split('T').at(-1)??'10:30:00').padEnd(8,':00');
  const [startTime,setStartTime]=useState(initialStart);const [endTime,setEndTime]=useState(plusMinutes(initialStart,10));const [result,setResult]=useState<BacktestResult>();const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [notice,setNotice]=useState('');
  const [searchMode,setSearchMode]=useState(false);
  const controller=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>{const current=controller.current;controller.current=undefined;current?.abort();},[]);
  const estimate=estimateBacktestWork({config,dateFrom,dateTo,startTime,endTime,includeWeekends});
  const invalidate=()=>{setResult(undefined);setNotice('');};
  const set=<K extends keyof BotConfig>(key:K,value:BotConfig[K])=>{setConfig(current=>({...current,[key]:value}));invalidate();};
  const numeric=(key:'entryTrailingPercent'|'activationValue'|'exitPercent',label:string,min=.01)=><label className="field">{label}<span className="input-wrap"><NumericInput required min={min} max="99.99" step="0.01" value={config[key]} onChange={event=>set(key,Number(event.target.value))}/><span>%</span></span></label>;
  async function requestBacktest(body:BacktestRequest){
    const current=new AbortController();controller.current?.abort();controller.current=current;
    setBusy(true);setError('');setNotice('');
    try{
      const next=await api<BacktestResult>('/backtest',body,'POST',undefined,current.signal);
      if(controller.current===current)setResult(next);
    }catch(reason){
      if(controller.current!==current)return;
      if(current.signal.aborted)setNotice('Prueba cancelada.');
      else setError((reason as Error).message);
    }finally{
      if(controller.current===current){controller.current=undefined;setBusy(false);}
    }
  }
  function cancelBacktest(){const current=controller.current;if(!current||current.signal.aborted)return;setNotice('Cancelando prueba…');current.abort();}
  async function run(event:React.FormEvent){event.preventDefault();if(searchMode||busy||!estimate.withinLimit)return;await requestBacktest({config:{...config,symbol:normalizeSymbol(config.symbol)},dateFrom,dateTo,startTime,endTime,includeWeekends});}
  async function selectCombination(chosen:BotConfig,period:BacktestRequest){setConfig(chosen);setDateFrom(period.dateFrom);setDateTo(period.dateTo);setStartTime(period.startTime);setEndTime(period.endTime);setIncludeWeekends(period.includeWeekends);setSearchMode(false);setResult(undefined);await requestBacktest({config:chosen,dateFrom:period.dateFrom,dateTo:period.dateTo,startTime:period.startTime,endTime:period.endTime,includeWeekends:period.includeWeekends});}
  async function updatePreset(){
    const original=presetRef.current;if(!original)return;
    setBusy(true);setError('');setNotice('');setConflict(undefined);
    const draft:PresetDraft={environment:original.environment,sortOrder:original.sortOrder,config:{...config,symbol:original.config.symbol}};
    try{
      const saved=await api<RobotPreset>(`/presets/${original.id}`,{revision:revisionRef.current,sortOrder:original.sortOrder,environment:original.environment,config:draft.config},'PUT');
      presetRef.current={...original,...saved};
      if(typeof saved.revision==='number')revisionRef.current=saved.revision;
      setNotice('Robot actualizado con la configuración probada.');onUpdated();
    }catch(reason){
      const message=(reason as Error).message;setError(message);
      if(isPresetConflict(reason))setConflict(await buildPresetConflict(original.id,draft,message));
    }finally{setBusy(false);}
  }
  async function reloadSavedPreset(){
    const original=presetRef.current;if(!original)return;
    setBusy(true);setError('');
    try{
      const state=await api<{presets?:RobotPresetView[]}>('/presets/state');
      const saved=state?.presets?.find(item=>item.id===original.id);
      if(!saved)throw new Error('La configuración guardada ya no está disponible. Vuelve a abrir el robot desde Robots.');
      presetRef.current=saved;revisionRef.current=saved.revision??0;
      setConfig(structuredClone(saved.config));setConflict(undefined);setNotice('Configuración guardada recargada.');setResult(undefined);
    }catch(error){setError((error as Error).message);}
    finally{setBusy(false);}
  }
  const isRange=dateFrom!==dateTo;const maximumEnd=[chileDay(),maxBacktestEnd(dateFrom||chileDay())].sort()[0];
  return <><div className="page-heading backtest-heading"><div><div className="eyebrow">SIMULACIÓN HISTÓRICA SPOT</div><h1>Probar robot</h1><p>Reproduce la entrada y la salida con precios pasados de Binance, sin enviar órdenes ni usar saldo.</p></div>{preset&&<div className="backtest-origin"><span>Robot cargado</span><strong>{preset.config.symbol}</strong><small>{preset.identity}</small></div>}</div>
    <p className="hint">El historial se guarda localmente y se reutiliza al repetir la misma consulta exacta de moneda, fecha, resolución e intervalo, aunque cambie el horario de la sesión. Cambiar los parámetros del robot no requiere volver a descargar precios.</p>
<div className="segmented backtest-mode"><button type="button" className={!searchMode?'selected':''} disabled={busy} onClick={()=>setSearchMode(false)}>Una configuración</button><button type="button" className={searchMode?'selected':''} disabled={busy} onClick={()=>setSearchMode(true)}>Buscar combinaciones</button></div>
    <div className="backtest-layout"><form className="backtest-config" onSubmit={run}><div className="backtest-config-head"><span>Configuración</span><strong>{normalizeSymbol(config.symbol)||'—'}</strong></div>{error&&<div className="alert" role="alert">{error}</div>}{conflict&&<section className="preset-conflict" role="region" aria-label="Conflicto de configuración"><strong>La configuración guardada cambió. Los resultados de la prueba se conservan.</strong>{conflict.differences.length>0?<><p className="hint">Campos distintos entre la configuración probada y la guardada:</p><ul>{conflict.differences.map(item=><li key={item.field}><span>{item.label}: </span>probado <b>{item.draft}</b> · guardado <b>{item.saved}</b></li>)}</ul></>:<p className="hint">Recarga la versión guardada para revisar los cambios.</p>}<button type="button" className="button secondary" disabled={busy} onClick={()=>void reloadSavedPreset()}>Recargar configuración guardada</button></section>}{notice&&<div className="notice" role="status">{notice.startsWith('Prueba cancelada')||notice==='Cancelando prueba…'?notice:`✓ ${notice}`}</div>}
      <fieldset className="backtest-fields" disabled={busy}><section><h2>Período de prueba</h2><label className="field">Moneda USDT<input value={config.symbol} disabled={!!preset} required pattern="[A-Za-z0-9_]+" onChange={event=>set('symbol',event.target.value.toUpperCase())} onBlur={event=>set('symbol',normalizeSymbol(event.target.value))} placeholder="BTC, BTCUSDT o BTC_USDT"/></label><div className="backtest-dates"><label className="field">Desde<input type="date" required max={chileDay()} value={dateFrom} onChange={event=>{setDateFrom(event.target.value);if(event.target.value>dateTo)setDateTo(event.target.value);else if(event.target.value&&dateTo>maxBacktestEnd(event.target.value))setDateTo(maxBacktestEnd(event.target.value));invalidate();}}/></label><label className="field">Hasta<input type="date" required min={dateFrom} max={maximumEnd} value={dateTo} onChange={event=>{setDateTo(event.target.value);invalidate();}}/></label></div><div className="backtest-dates"><label className="field">Hora inicial · Chile<input type="time" step="1" required value={startTime} onChange={event=>{setStartTime(event.target.value);invalidate();}}/></label><label className="field">Hora final · Chile<input type="time" step="1" required value={endTime} onChange={event=>{setEndTime(event.target.value);invalidate();}}/></label></div><CheckboxLabel className="checkbox backtest-weekends"><input type="checkbox" checked={includeWeekends} onChange={event=>{setIncludeWeekends(event.target.checked);invalidate();}}/>Incluir sábados y domingos</CheckboxLabel><p className="hint">{isRange?'Varias fechas: misma precisión de 1 segundo y resumen diario, sin gráfico. Máximo 95 meses calendario.':'Una fecha: simulación y gráfico de 1 segundo.'} {includeWeekends?'Se probarán todos los días.':'Los fines de semana quedan excluidos.'} El tramo diario puede durar hasta 12 horas. Los rangos largos se procesan por día y pueden tardar; el resultado depende del historial disponible en Binance.</p><p className="hint backtest-estimate" role="status">Tamaño estimado: {estimate.days} día(s) · {estimate.samples.toLocaleString('es-CL')} muestras · {estimate.warmupSamples.toLocaleString('es-CL')} de calentamiento · {estimate.symbols} moneda(s) · {estimate.combinations} combinación(es) · límite {estimate.limit.toLocaleString('es-CL')} muestras.</p>{!estimate.withinLimit&&<p className="alert" role="alert">La prueba supera el presupuesto de trabajo: {estimate.work.toLocaleString('es-CL')} muestras calculadas frente al límite de {estimate.limit.toLocaleString('es-CL')}. Reduce los días, el tramo horario o el calentamiento.</p>}</section>
      <section><h2>Modo</h2><CheckboxLabel><input type="checkbox" disabled={!!preset} checked={!!config.loop} onChange={event=>{setConfig(current=>({...current,loop:event.target.checked,nearLow:event.target.checked?current.nearLow:undefined,loopMaxLossPercent:event.target.checked?current.loopMaxLossPercent:undefined,startDelaySeconds:event.target.checked?undefined:current.startDelaySeconds,cancelRisePercent:event.target.checked?undefined:current.cancelRisePercent,cancelOpenDropPercent:event.target.checked?undefined:current.cancelOpenDropPercent,cancelRiseMode:event.target.checked?undefined:current.cancelRiseMode,cancelOpenDropMode:event.target.checked?undefined:current.cancelOpenDropMode,loopEntryTimeoutSeconds:event.target.checked?(current.loopEntryTimeoutSeconds??120):undefined,loopMaxBuys:event.target.checked?(current.loopMaxBuys??2):undefined,loopBuyWaitMinutes:event.target.checked?(current.loopBuyWaitMinutes??0):undefined,loopActivationDropPercent:event.target.checked?current.loopActivationDropPercent:undefined,loopStopRisePercent:event.target.checked?current.loopStopRisePercent:undefined,loopDropReference:event.target.checked?current.loopDropReference:undefined,loopDropWindowMinutes:event.target.checked?current.loopDropWindowMinutes:undefined,cancelDropPercent:event.target.checked?undefined:3,pursuitOnly:undefined,pursuit:undefined,pullback:undefined,secondOpportunity:undefined}));invalidate();}}/>Repetir en loop después de cada venta</CheckboxLabel>{config.loop&&<RepeatSettingsFields config={config} onChange={patch=>{setConfig(c=>({...c,...patch}));invalidate();}}/>}</section>
      {!config.loop&&<section><h2>Espera de inicio desde el open</h2><StartDelayFields config={config} onChange={patch=>{setConfig(c=>({...c,...patch}));invalidate();}}/></section>}<section><h2>Entrada</h2>{config.pursuitOnly&&<p className="hint">Compra principal omitida. Se observan los rebotes habilitados en sus bloques.</p>}<fieldset className="backtest-primary-entry" disabled={!!config.pursuitOnly}>{numeric('entryTrailingPercent','Trailing BUY (%)')}<ActivationStrengthFields config={config} onChange={patch=>{setConfig(current=>({...current,...patch}));invalidate();}}/></fieldset><ActivationStrengthHelp/>
      <FollowupFields config={config} kind="pursuit" onChange={patch=>{setConfig(current=>({...current,...patch}));invalidate();}}/></section>
      <PullbackFields config={config} onChange={patch=>{setConfig(c=>({...c,...patch}));invalidate();}}/>
      <section><h2>{config.pursuitOnly?'Salida de compra principal (omitida)':'Salida'}</h2>{config.pursuitOnly&&<p className="hint">Cada rebote usa la salida de su propio bloque.</p>}<fieldset className="backtest-primary-entry" disabled={!!config.pursuitOnly}><label className="field">Tipo de venta<select value={config.exitMode} onChange={event=>set('exitMode',event.target.value as BotConfig['exitMode'])}><option value="trailing">Trailing Stop</option><option value="stop">Stop Loss Market</option></select></label>{numeric('exitPercent',config.exitMode==='trailing'?'Trailing SELL (%)':'Stop Loss (%)')}</fieldset></section>
      <StopProtectionFields config={config} profiles={profiles} onChange={profile=>set('stopProtection',profile)}/>
      {preset&&<section><h2>Capital y posición del robot</h2><p className="hint">Referencia: {number(config.capital)} {config.capitalMode==='amount'?'USDT':'% del saldo Spot'} · Parte a vender: {number(config.sellPercent)}%.</p><p className="hint">Estos valores se conservan al actualizar el robot. La prueba muestra el cambio porcentual del precio; no simula saldos disponibles ni la administración de la parte sin vender.</p></section>}
      <section><h2>Cancelación general</h2><CheckboxLabel><input type="checkbox" checked={config.cancelAfterMinutes!==undefined} onChange={event=>set('cancelAfterMinutes',event.target.checked?(config.loop?240:120):undefined)}/>Usar plazo general</CheckboxLabel>{config.cancelAfterMinutes!==undefined&&<label className="field">Plazo general (minutos)<NumericInput min="1" max="525600" step="1" required value={config.cancelAfterMinutes} onChange={event=>set('cancelAfterMinutes',Number(event.target.value))}/></label>}<p className="hint">No se reinicia con persecución o loop. Conserva la salida si ya compró.</p></section>
      {!searchMode&&<button className="button primary backtest-run" disabled={busy||!estimate.withinLimit}>{busy?'En cola o procesando…':'Ejecutar prueba histórica'}</button>}</fieldset>
      {!searchMode&&busy&&<button type="button" className="button secondary backtest-cancel" onClick={cancelBacktest}>Cancelar prueba</button>}
    </form><section className="backtest-results" aria-live="polite">{searchMode?<ErrorBoundary><Suspense fallback={<p role="status" className="hint">Cargando buscador de combinaciones…</p>}><BacktestOptimizer key={`${config.symbol}:${!!config.loop}`} request={{config:{...config,symbol:normalizeSymbol(config.symbol)},dateFrom,dateTo,startTime,endTime,includeWeekends}} onBusy={setBusy} onSelect={(chosen,period)=>void selectCombination(chosen,period)}/></Suspense></ErrorBoundary>:!result&&!busy?<div className="backtest-empty"><div className="backtest-empty-mark">↗</div><h2>Configura y ejecuta una prueba</h2><p>Verás el P/L porcentual, las entradas, las salidas y cada decisión del robot en el período elegido.</p></div>:busy?<div className="backtest-empty"><span className="backtest-loader"/><h2>En cola o procesando…</h2><p>La prueba espera turno si hay otra simulación activa. Descarga el historial público y reproduce la estrategia; puedes cancelarla con Cancelar prueba.</p></div>:result&&<BacktestReport result={result} preset={preset} busy={busy} onUpdate={updatePreset}/>}</section></div>
  </>;
}
