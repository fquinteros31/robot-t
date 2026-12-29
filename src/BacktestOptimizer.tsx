import { CheckboxLabel } from './CheckboxLabel';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BacktestRequest, BotConfig } from '../shared/types';
import { MAX_OPTIMIZATION_COMBINATIONS, MAX_OPTIMIZATION_SAMPLES, MAX_OPTIMIZATION_SYMBOLS, parseOptimizationSymbols, defaultOptimizationValues, DEFAULT_ACTIVATION_PERCENTAGE_TEXT, availableOptimizationFields, decodeOptimizationJobId, optimizationCombinationCount, optimizationFields, parseOptimizationValues, optimizationFieldValue, optimizationJobProgress, type OptimizationCandidate, type OptimizationCriterion, type OptimizationField, type OptimizationJob, type OptimizationRequest } from '../shared/backtest-optimization';
import { classifyApiError } from '../shared/request-errors';
import { apiErrorPresentation } from './ui-common';
import { estimateOptimizationWork } from '../shared/backtest-work';
import { api } from './api';
import { NumericInput } from './NumericInput';
import { OptimizationResults } from './OptimizationResults';
import { OptimizationHistoryNotice } from './OptimizationHistoryNotice';
import { optimizationMarkdown, optimizationExportBasename, type OptimizationExportView } from '../shared/optimization-export';

import { startVisualPolling } from './visual-polling';
import { withoutInactiveRise } from '../shared/config-dependencies';
import { scopedKey } from './profile-scope';
function savedJob(key:string){try{return sessionStorage.getItem(scopedKey(key))??undefined;}catch{return undefined;}}
function saveJob(key:string,id?:string){try{if(id)sessionStorage.setItem(scopedKey(key),id);else sessionStorage.removeItem(scopedKey(key));}catch{/* Storage may be disabled. */}}
const valueFor=(config:BotConfig,field:OptimizationField)=>optimizationFieldValue(config,field)??0;
const fieldName=(field:OptimizationField,config:BotConfig)=>field==='activationValue'?config.activationMode==='price'?'Activation Price (USDT)':'Activation Price (%)':field==='pursuitActivationValue'?config.pursuit?.activationMode==='price'?'Activation Price de persecución (USDT)':'Activation Price de persecución (%)':field==='cancelDropPercent'&&config.pursuitOnly?'Caídas para iniciar persecución (%)':field==='pursuitExitPercent'&&config.pursuit?.exitMode==='trailing'?'Trailing SELL de persecución (%)':optimizationFields[field].label;

function suggestedValues(config:BotConfig){
  const values=defaultOptimizationValues(config);
  if(config.pursuitOnly&&!config.pursuit&&config.pullback){
    values.pullbackEntryTrailingPercent='0.3; 0.5; 0.7';
    values.pullbackExitPercent='0.5; 1';
  }
  return values;
}

interface Props {request:BacktestRequest;presetId?:string;active:boolean;problem:string;validateBase:()=>boolean;onBusy:(busy:boolean)=>void;onSelect:(config:BotConfig,period:BacktestRequest)=>void;}
export function BacktestOptimizer({request,presetId,active,problem,validateBase,onBusy,onSelect}:Props){
  const scope=presetId?':preset:'+presetId:'';
  const jobKey=`spot-backtest-optimization:${request.config.symbol}:${!!request.config.loop}${scope}`;
  const batchKey=`spot-backtest-optimization:batch:${!!request.config.loop}${scope}`;
  const [activationMode,setActivationMode]=useState<BotConfig['activationMode']>(()=>request.config.loop?request.config.activationMode:'percent');
  const effectiveActivationMode=activationMode;
  const [exitMode,setExitMode]=useState<BotConfig['exitMode']>(request.config.exitMode);
  const [pursuitEnabled,setPursuitEnabled]=useState(!!request.config.pursuit),[pursuitOnly,setPursuitOnly]=useState(!!request.config.pursuitOnly);
  const [pursuitExitMode,setPursuitExitMode]=useState<BotConfig['exitMode']>(request.config.pursuit?.exitMode??request.config.exitMode);
  useEffect(()=>setPursuitOnly(!!request.config.pursuitOnly),[request.config.pursuitOnly]);
  useEffect(()=>setPursuitEnabled(!!request.config.pursuit),[!!request.config.pursuit]);
  const [pursuitActivationMode,setPursuitActivationMode]=useState<BotConfig['activationMode']>(request.config.pursuit?.activationMode??'none');
  const pursuit=!request.config.loop&&pursuitEnabled?{activationTimeoutSeconds:request.config.pursuit?.activationTimeoutSeconds,weaknessPercent:request.config.pursuit?.weaknessPercent,entryTrailingPercent:request.config.pursuit?.entryTrailingPercent??1,exitPercent:request.config.pursuit?.exitPercent??request.config.exitPercent,exitMode:pursuitExitMode,activationMode:pursuitActivationMode,activationValue:pursuitActivationMode==='none'?0:pursuitActivationMode===request.config.pursuit?.activationMode?request.config.pursuit.activationValue??0:pursuitActivationMode==='percent'?.1:1}:undefined;
  const searchConfig:BotConfig=withoutInactiveRise({...request.config,exitMode,activationMode:effectiveActivationMode,activationValue:effectiveActivationMode===request.config.activationMode?request.config.activationValue:effectiveActivationMode==='percent'?.1:effectiveActivationMode==='price'?1:0,pursuit,pursuitOnly:!!(pursuit||request.config.pullback)&&pursuitOnly||undefined,cancelDropPercent:pursuit?request.config.cancelDropPercent??3:request.config.cancelDropPercent,secondOpportunity:pursuit&&pursuitOnly?undefined:request.config.secondOpportunity});
  const [values,setValues]=useState<Partial<Record<OptimizationField,string>>>(()=>suggestedValues(searchConfig));
  const [cost,setCost]=useState(.1),[validation,setValidation]=useState(30),[criterion,setCriterion]=useState<OptimizationCriterion>('profit');
  const [jobId,setJobId]=useState<string|undefined>(()=>savedJob(batchKey)??savedJob(jobKey)),[job,setJob]=useState<OptimizationJob>(),[submitting,setSubmitting]=useState(false),[error,setError]=useState('');
  const [restored,setRestored]=useState(()=>!!(savedJob(batchKey)??savedJob(jobKey)));
  const [exportOnly,setExportOnly]=useState(false);
  const [positiveOnly,setPositiveOnly]=useState(false);
  const [symbolsText,setSymbolsText]=useState('');
  const [cancelBusy,setCancelBusy]=useState(false);
  const feedback=useRef<HTMLDivElement>(null);
  const [listNotice,setListNotice]=useState('');
  function showProgress(){
    requestAnimationFrame(()=>{
      feedback.current?.focus({preventScroll:true});
      feedback.current?.scrollIntoView({block:'start'});
    });
  }
  const [refresh,setRefresh]=useState(0);
  const alive=useRef(true),posting=useRef(false),generation=useRef(0);
  const polling=!!jobId&&(!job||job.status==='queued'||job.status==='running');
  const running=submitting||polling||cancelBusy;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;};},[]);
  useEffect(()=>{onBusy(active&&running);return()=>onBusy(false);},[running,onBusy,active]);
  useEffect(()=>{
    if(!active||!jobId||!polling||submitting||cancelBusy)return;
    const version=++generation.current;
    const controller=new AbortController();
    const stop=startVisualPolling({intervalMs:1000,run:async()=>{
      try{
        const current=await api<OptimizationJob>('/backtest/optimizations/'+jobId,undefined,'GET',undefined,controller.signal);
        if(generation.current!==version)return true;
        if(decodeOptimizationJobId(current)!==jobId)throw new Error('La respuesta no corresponde a esta búsqueda.');
        setJob(current);setError('');
        return true;
      }catch(reason){
        if(generation.current!==version||controller.signal.aborted)return true;
        // M42: el trabajo perdido se reconoce por el código estable
        // (OPTIMIZATION_NOT_FOUND), nunca comparando el texto traducido.
        const decision=classifyApiError(reason,{method:'GET',path:'/backtest/optimizations/'+jobId,operationId:jobId});
        if(decision.action==='discard-saved-id'){
          setJob(undefined);setRestored(false);setJobId(undefined);
          if(savedJob(jobKey)===jobId)saveJob(jobKey);
          if(savedJob(batchKey)===jobId)saveJob(batchKey);
          setError(apiErrorPresentation(reason));
          return true;
        }
        setError(apiErrorPresentation(reason)+' Se volverá a consultar el estado sin iniciar otra búsqueda.');
        return false;
      }
    }});
    return ()=>{generation.current++;controller.abort();stop();};
  },[active,jobId,polling,jobKey,batchKey,submitting,cancelBusy,refresh]);
  const {fields,parseError,variations,symbols,exitModes,combinations,estimate}=useMemo(()=>{
  const fields=availableOptimizationFields(searchConfig);
  let variations:OptimizationRequest['variations']={},parseError=problem;
  try{for(const field of fields)if(values[field]?.trim())variations[field]=parseOptimizationValues(values[field]!,field);}catch(reason){parseError=(reason as Error).message;}
  if(variations.startDelaySeconds?.some(seconds=>seconds<=0)){
    if(searchConfig.cancelRisePercent!==undefined)
      parseError='Con Cancelar por subida fuerte activado, todos los valores de Esperar inicio deben ser mayores que 0. Desactiva los límites del open para incluir 0.';
    else if(searchConfig.cancelOpenDropPercent!==undefined)
      parseError='Con Cancelar principal por caída desde open activado, todos los valores de Esperar inicio deben ser mayores que 0.';
  }
  let symbols:string[]=[];
  try{if(exportOnly)symbols=parseOptimizationSymbols(symbolsText);}catch(reason){parseError||=(reason as Error).message;}
  const exitModes:BotConfig['exitMode'][]=[searchConfig.pursuitOnly?(pursuit?pursuitExitMode:searchConfig.pullback!.exitMode):exitMode];
  const combinations=optimizationCombinationCount(variations,exitModes);
  const estimate=estimateOptimizationWork({config:searchConfig,dateFrom:problem?'':request.dateFrom,dateTo:problem?'':request.dateTo,startTime:request.startTime,endTime:request.endTime,includeWeekends:request.includeWeekends,variations,exitModes,symbols,exportOnly});
  return {fields,parseError,variations,symbols,exitModes,combinations,estimate};
  },[request,problem,exitMode,activationMode,pursuitEnabled,pursuitOnly,pursuitActivationMode,pursuitExitMode,values,symbolsText,exportOnly]);
  const exceeds=combinations>MAX_OPTIMIZATION_COMBINATIONS;
  const overBudget=!estimate.withinLimit;
  async function start(event:React.FormEvent){
    event.preventDefault();
    if(posting.current||running||parseError||exceeds||overBudget||combinations<2||!validateBase())return;
    posting.current=true;
    setSubmitting(true);setError('');showProgress();
    try{
      const accepted=await api<OptimizationJob>('/backtest/optimizations',{
        ...request,config:searchConfig,variations,exitModes,costPerSidePercent:cost,
        validationPercent:validation,minCompletedTrades:0,criterion,exportOnly,positiveOnly,
        ...(symbols.length?{symbols}:{}),
      });
      if(!decodeOptimizationJobId(accepted))throw new Error('No llegó el identificador de la búsqueda.');
      if(alive.current){
        setRestored(false);setJob(accepted);setJobId(accepted.id);
        saveJob(jobKey,accepted.id);
        saveJob(batchKey,accepted.coins?accepted.id:undefined);
      }
    }catch(reason){
      if(alive.current)setError((reason as Error).message);
    }finally{
      posting.current=false;
      if(alive.current)setSubmitting(false);
    }
  }

  async function cancel(){
    if(!jobId||cancelBusy||posting.current)return;
    generation.current++;
    posting.current=true;setCancelBusy(true);
    try{
      const cancelled=await api<OptimizationJob>(`/backtest/optimizations/${jobId}/cancel`,{});
      if(decodeOptimizationJobId(cancelled)!==jobId)throw new Error('No se pudo confirmar la cancelación de esta búsqueda.');
      if(alive.current){setJob(cancelled);setError('');}
    }catch(reason){
      if(alive.current)setError((reason as Error).message);
    }finally{
      posting.current=false;
      if(alive.current)setCancelBusy(false);
    }
  }
  function automatic(){
    setValues(suggestedValues(searchConfig));
    setListNotice('Se generaron las listas para la estrategia elegida.');
    setError('');
  }
  function quickSearch(){
    const only=searchConfig.pursuitOnly;
    const buy=only?(pursuit?'pursuitEntryTrailingPercent':'pullbackEntryTrailingPercent'):'entryTrailingPercent';
    const sale=only?(pursuit?'pursuitExitPercent':'pullbackExitPercent'):'exitPercent';
    setValues({[buy]:'0.3; 0.5; 0.7',[sale]:'0.5; 1'});setError('');
    setListNotice('Listas preparadas con tres valores de compra y dos de salida.');
  }
  function changePursuit(enabled:boolean,only:boolean){
    setPursuitEnabled(enabled);setPursuitOnly(only);
    const next={...searchConfig,pursuit:enabled?pursuit??{entryTrailingPercent:1,exitMode:pursuitExitMode,exitPercent:request.config.exitPercent,activationMode:pursuitActivationMode,activationValue:pursuitActivationMode==='none'?0:.1}:undefined,pursuitOnly:(enabled||!!request.config.pullback)&&only||undefined};
    setValues(previous=>({...previous,...suggestedValues(next)}));setError('');
  }
  function download(content:string,suffix:string,type:string){
    if(!job?.result)return;
    const url=URL.createObjectURL(new Blob([content],{type}));const link=document.createElement('a');link.href=url;link.download=`${optimizationExportBasename(job.result)}${suffix}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function exportReport(candidates:OptimizationCandidate[],view:OptimizationExportView){if(job?.result)download(optimizationMarkdown(job.result,candidates,view,job),'.md','text/markdown;charset=utf-8;');}
  function clearResult(){if(submitting||cancelBusy)return;generation.current++;setJob(undefined);setJobId(undefined);setRestored(false);setError('');if(savedJob(jobKey)===jobId)saveJob(jobKey);if(savedJob(batchKey)===jobId)saveJob(batchKey);}
  const result=job?.result;
  const progress=job?optimizationJobProgress(job):undefined;
  const percentage=progress?.percent??0;
  return <div className="optimizer"><form onSubmit={start} className="backtest-card optimizer-form"><h2>Buscar combinaciones</h2><p className="hint">Usa el período y la estrategia configurados arriba. Los parámetros vacíos conservan su valor actual. Se prueban todas las combinaciones de los valores seleccionados.</p>
    {(running||job)&&<button type="button" className="button secondary bt-jump" onClick={showProgress}>
      {running?'Ver progreso y cancelación ↓':'Ver último resultado ↓'}
    </button>}
    <fieldset disabled={running} onChange={()=>setListNotice('')}><label className="field">Destino del reporte<select value={exportOnly?'files':'table'} onChange={event=>setExportOnly(event.target.value==='files')}><option value="table">Mostrar tabla y descargar informe .md</option><option value="files">Solo informe .md (períodos largos)</option></select><small>Solo archivos procesa el rango de a poco sin enviar las combinaciones a la pantalla. El resultado final acumula todo el período.</small></label>{exportOnly&&<label className="field">Monedas para el informe .md<input value={symbolsText} onChange={event=>setSymbolsText(event.target.value)} placeholder="BTC; ETH; SOL; BNB; XRP" spellCheck={false}/><small>Hasta {MAX_OPTIMIZATION_SYMBOLS} monedas, separadas por punto y coma, coma o espacios. Puedes escribir BTC o BTCUSDT. Vacío usa la moneda del formulario. Se procesan una por una con las mismas fechas, horario y parámetros.</small></label>}<CheckboxLabel><input type="checkbox" checked={positiveOnly} onChange={event=>setPositiveOnly(event.target.checked)}/>Solo combinaciones con resultado total del período positivo</CheckboxLabel><p className="hint">Con esta opción se incluyen solo totales mayores que 0%, después de costos: selección + comprobación, incluidas las compras abiertas valoradas al precio final. Se aplica a la tabla y al informe; las demás combinaciones se calculan y se descartan al terminar.</p><div className="bt-tools"><button type="button" className="button secondary" onClick={automatic}>Generar valores automáticamente</button>
      <button type="button" className="button secondary" onClick={quickSearch}>Búsqueda breve · 6 combinaciones</button>
      <button type="button" className="button secondary" onClick={()=>{setValues({});setListNotice('Listas vacías. Añade dos o más valores a un parámetro.');}}>Vaciar listas</button></div>
      {listNotice&&<span role="status" className="notice">{listNotice}</span>}<p className="hint">Lista inicial para explorar. Puedes cambiarla antes de buscar. Separa valores con punto y coma; los decimales admiten coma o punto.</p>
      {!searchConfig.pursuitOnly&&<label className="field">Activation Price de la búsqueda<select value={activationMode} onChange={event=>{const mode=event.target.value as BotConfig['activationMode'];setActivationMode(mode);setValues(previous=>({...previous,activationValue:mode==='percent'?DEFAULT_ACTIVATION_PERCENTAGE_TEXT:mode==='price'?String(request.config.activationMode==='price'?request.config.activationValue:1):undefined}));}}><option value="percent">Porcentaje desde el precio inicial</option><option value="none">Sin Activation Price</option><option value="price">Precio exacto USDT</option></select><small>Se aplica a esta búsqueda; las combinaciones conservan su modo al abrir la prueba individual.</small></label>}
      {!request.config.loop&&<section className="optimizer-pursuit-options" aria-label="Persecución de la búsqueda"><h3>Persecución por caída</h3>
        <CheckboxLabel><input type="checkbox" checked={pursuitEnabled} onChange={event=>changePursuit(event.target.checked,event.target.checked&&pursuitOnly)}/>Incluir persecución por caída en la búsqueda</CheckboxLabel>
        <CheckboxLabel><input type="checkbox" checked={pursuitOnly} onChange={event=>changePursuit(pursuitEnabled||event.target.checked&&!request.config.pullback,event.target.checked)}/>Omitir compra principal (solo rebotes)</CheckboxLabel>
        {pursuitEnabled&&<><p className="hint">{pursuitOnly?'Se omite la compra principal. Cada combinación espera su caída desde el precio inicial y después aplica el BUY, Activation Price y salida de persecución.':'La principal conserva sus parámetros. Si cancela por caída sin comprar, usa los parámetros independientes de persecución.'} Escribe listas separadas por punto y coma; se cruzan todas las caídas con todos los BUY y salidas. Los campos vacíos conservan su valor fijo.</p>
          <label className="field">Activation Price de persecución<select aria-label="Activation Price de persecución" value={pursuitActivationMode} onChange={event=>{const mode=event.target.value as BotConfig['activationMode'];setPursuitActivationMode(mode);setValues(previous=>({...previous,pursuitActivationValue:mode==='percent'?DEFAULT_ACTIVATION_PERCENTAGE_TEXT:mode==='price'?String(request.config.pursuit?.activationMode==='price'?request.config.pursuit.activationValue:1):undefined}));}}><option value="none">Sin Activation Price</option><option value="percent">Porcentaje desde el inicio de persecución</option><option value="price">Precio exacto USDT</option></select><small>0 en la lista compara sin activación adicional. La activación principal no se usa en Solo persecución.</small></label>
          <label className="field">Tipo de salida de persecución a probar<select value={pursuitExitMode} onChange={event=>setPursuitExitMode(event.target.value as BotConfig['exitMode'])}><option value="trailing">Trailing SELL</option><option value="stop">Stop Loss Market</option></select></label>
        </>}
      </section>}
      <div className="optimizer-fields">{fields.map(field=><label key={field} className="field">{fieldName(field,searchConfig)}<input value={values[field]??''} onChange={event=>{const value=event.target.value;setValues(current=>({...current,[field]:value}));}} placeholder={`Fijo: ${valueFor(searchConfig,field)}`} spellCheck={false}/></label>)}</div>
      {!searchConfig.pursuitOnly&&activationMode!=='none'&&<p className="hint">En Activation Price, 0 significa sin activación adicional. Por ejemplo, 0; 0.1; 0.2 compara la entrada sin activación con ambos valores, manteniendo todas las combinaciones de BUY y salida.</p>}
      {!searchConfig.pursuitOnly&&<label className="field">Tipo de salida a probar<select value={exitMode} onChange={event=>setExitMode(event.target.value as BotConfig['exitMode'])}><option value="trailing">Trailing SELL</option><option value="stop">Stop Loss Market</option></select><small>La búsqueda combinará los valores de salida únicamente con el tipo que elijas.</small></label>}
      <div className="optimizer-fields"><label className="field">Costos estimados por lado (%)<NumericInput value={cost} min="0" max="5" required step="any" onChange={event=>setCost(Number(event.target.value))}/><small>Comisión + spread/deslizamiento estimados por compra y venta. Es un supuesto editable.</small></label>
      <label className="field">Últimos días para comprobación (%)<NumericInput value={validation} min="0" max="50" step="1" required onChange={event=>setValidation(Number(event.target.value))}/><small>Reserva los últimos días para comprobar las opciones. Los primeros días se usan para elegirlas y ordenarlas.</small></label>
      <label className="field">Ordenar las mejores por<select value={criterion} onChange={event=>setCriterion(event.target.value as OptimizationCriterion)}><option value="profit">Mayor resultado diario después de costos</option><option value="drawdown">Menor retroceso por operación</option><option value="win-rate">Mayor tasa de acierto neta</option></select></label></div>
      <p className="optimizer-count" role="status">{combinations} combinaciones por moneda{symbols.length?` · ${symbols.length} monedas en secuencia`: ''} · {estimate.days} días · {estimate.samples.toLocaleString('es-CL')} muestras por combinación · calentamiento {estimate.warmupSamples.toLocaleString('es-CL')} · {estimate.symbols} moneda(s) · {estimate.work.toLocaleString('es-CL')} muestras de trabajo · límite {estimate.exportOnly?'no aplica en Solo informe .md':`${MAX_OPTIMIZATION_SAMPLES.toLocaleString('es-CL')} segundos × combinaciones`}.</p>
      <p className="hint">Máximo {MAX_OPTIMIZATION_COMBINATIONS} combinaciones. {exportOnly?'Solo archivos permite hasta 95 meses, con tramos diarios de hasta 12 horas; procesa un día a la vez y muestra el avance por bloques de hasta 10 días. El tiempo de procesamiento aumenta con el rango y las combinaciones.':`La tabla admite ${MAX_OPTIMIZATION_SAMPLES.toLocaleString('es-CL')} segundos × combinaciones. Para rangos mayores, elige Solo informe .md.`} Hasta 3 búsquedas pendientes; puedes cancelar la tuya.</p>
      {(parseError||exceeds||overBudget||combinations<2)&&<p className="alert" role="alert">{parseError|| (overBudget?`La búsqueda supera el presupuesto de trabajo: ${estimate.work.toLocaleString('es-CL')} muestras calculadas frente al límite de ${estimate.limit.toLocaleString('es-CL')}. Elige «Solo informe .md» o reduce fechas, horario o combinaciones.`:exceeds?'Reduce los valores: hay demasiadas combinaciones.':'Selecciona al menos dos combinaciones diferentes.')}</p>}
      <button className="button primary" disabled={running||!!parseError||exceeds||overBudget||combinations<2}>{exportOnly?'Generar informe .md en segundo plano':'Buscar mejores combinaciones'}</button>
    </fieldset></form>
    <div className="bt-search-feedback" ref={feedback} tabIndex={-1}>
    {error&&<div className="alert" role="alert">{error}
      {polling&&!cancelBusy&&<div className="bt-tools">
        <button type="button" className="button secondary" onClick={()=>setRefresh(n=>n+1)}>Consultar ahora</button>
        <button type="button" className="button secondary" onClick={clearResult}>Dejar de consultar sin cancelar</button>
      </div>}
    </div>}
    {!running&&job&&!job.result&&!job.coins&&!job.exportSummary&&<button type="button" className="button secondary" onClick={clearResult}>Limpiar resultado</button>}
    {running&&<section className="backtest-card optimizer-progress" aria-live="polite"><h3>{submitting?'Enviando búsqueda…':job?.status==='queued'?'Búsqueda en cola':progress?.preparing?'Preparando informe .md…':'Probando combinaciones…'}</h3><p>{job?.currentSymbol&&`Moneda actual: ${job.currentSymbol}${job.coins?` (${job.coins.findIndex(coin=>coin.symbol===job.currentSymbol)+1} de ${job.coins.length})`: ''}`}</p><progress value={progress?.value??0} max={progress?.max??1}/><p>{percentage}% · {progress?.value??0} de {progress?.max??'—'} pasos procesados (incluye fechas omitidas){job?.currentDay?` · ${job.currentDay}`:''}</p><p className="hint">{job?.exportOnly?`Bloque ${job.currentBlock??0} de ${job.totalBlocks??'—'} (hasta ${job.blockDays??10} días por bloque). El servicio sigue trabajando aunque cierres esta ventana; mantenlo encendido. Los archivos de cada moneda se habilitan al terminar su rango, aunque continúen las siguientes.`:''}</p><button type="button" className="button secondary" disabled={!jobId||submitting||cancelBusy} onClick={()=>void cancel()}>{cancelBusy?'Cancelando…':'Cancelar búsqueda'}</button></section>}
    {job?.status==='failed'&&<div className="alert" role="alert">{job.error}</div>}{job?.status==='cancelled'&&<p className="notice" role="status">Búsqueda cancelada. Puedes cambiar los valores y comenzar otra.</p>}
    {job?.coins&&<section className="backtest-card optimizer-report"><div className="section-heading"><h2>Reportes por moneda</h2><button type="button" className="button secondary" disabled={running} onClick={clearResult}>Limpiar resultado</button></div>
      <p className="hint">{restored?'Lista recuperada. ':''}{job.coins.filter(coin=>coin.status==='completed').length} de {job.coins.length} monedas terminadas. Se procesan en orden; puedes descargar los archivos listos mientras sigue la lista. Cancelar conserva esos archivos. Mantén el servicio encendido y descarga antes de reiniciarlo.</p>
      {job.coins.map(coin=><section key={coin.symbol} className="optimizer-metrics-help" aria-label={`Reporte ${coin.symbol}`}><h3>{coin.symbol}</h3><p>{({queued:'Pendiente',running:'Procesando',completed:'Archivos disponibles',failed:'No se pudo generar',cancelled:'Cancelada'})[coin.status]}{coin.currentDay?` · ${coin.currentDay}`:''}</p>
        {coin.error&&<p className="alert">{coin.error}</p>}{coin.exportSummary&&<p className="hint">{coin.exportSummary.dateFrom} → {coin.exportSummary.dateTo} · {coin.exportSummary.startTime}–{coin.exportSummary.endTime} Chile · {coin.exportSummary.exportedCombinations} de {coin.exportSummary.combinations} combinaciones exportadas{coin.exportSummary.positiveOnly?' (solo totales positivos)':''}.</p>}
        {coin.exportSummary?.exportedCombinations===0&&<p className="notice">Ninguna combinación terminó en positivo; el informe conserva la guía y el mercado, con la tabla de resultados vacía.</p>}
        {coin.exportSummary&&<OptimizationHistoryNotice from={coin.exportSummary.dateFrom} to={coin.exportSummary.dateTo} missingDates={coin.exportSummary.missingDates}/>}
        <div className="optimizer-results-controls">{coin.exportFiles?.filter(file=>file.kind==='guide').map(file=><a key={file.kind} className="button secondary" href={`/api/backtest/optimizations/${job.id}/coins/${coin.symbol}/files/${file.kind}`} download={file.filename}>{'Descargar informe completo (.md)'} ({Math.max(1,Math.ceil(file.bytes/1024))} KB)</a>)}</div>
      </section>)}
    </section>}
    {job?.exportSummary&&job.exportFiles&&<section className="backtest-card optimizer-report"><div className="section-heading"><h2>Archivos del período completo</h2><button type="button" className="button secondary" disabled={running} onClick={clearResult}>Limpiar resultado</button></div>
      <p>{restored?'Último reporte recuperado. ':''}{job.exportSummary.symbol} · {job.exportSummary.dateFrom} → {job.exportSummary.dateTo} · {job.exportSummary.startTime}–{job.exportSummary.endTime} Chile.</p>
      <p className="hint">{job.exportSummary.days} días · {job.exportSummary.combinations} combinaciones calculadas · {job.exportSummary.exportedCombinations??job.exportSummary.combinations} exportadas{job.exportSummary.positiveOnly?' (solo totales positivos)':''}. Un acumulado único para todo el rango; no se carga una tabla. El archivo .md reúne todos los resultados, la guía y los datos diarios del mercado.</p>
      <OptimizationHistoryNotice from={job.exportSummary.dateFrom} to={job.exportSummary.dateTo} missingDates={job.exportSummary.missingDates}/>
      <div className="optimizer-results-controls">{job.exportFiles.filter(file=>file.kind==='guide').map(file=><a key={file.kind} className="button secondary" href={`/api/backtest/optimizations/${job.id}/files/${file.kind}`} download={file.filename}>{'Descargar informe completo (.md)'} ({Math.max(1,Math.ceil(file.bytes/1024))} KB)</a>)}</div>
      <p className="hint">Las descargas están disponibles mientras el servicio conserve este reporte. Descárgalas antes de reiniciarlo. Una búsqueda cancelada no entrega archivos de una moneda sin terminar. Los días sin historial completo se omiten y se detallan en el reporte. Si el servicio se reinicia, la caché local de velas puede conservarse, pero los cálculos no se reanudan automáticamente.</p>
    </section>}
    {job?.exportSummary?.exportedCombinations===0&&<p className="notice">Ninguna combinación terminó el período en positivo. El informe .md conserva la guía y el mercado, con la tabla de resultados vacía.</p>}
    {job&&result&&<section className="backtest-card optimizer-report"><div className="section-heading"><h2>Mejores combinaciones</h2><button type="button" className="button secondary" disabled={running} onClick={clearResult}>Limpiar resultado</button></div>
      <p className="notice">{restored?'Último resultado recuperado. ':'Resultado de esta búsqueda. '}Se conserva por origen, moneda y tipo de robot en esta pestaña, mientras el servicio mantenga la búsqueda. Los datos pueden desaparecer si reinicias el servicio o al retirar búsquedas antiguas. Limpiar el resultado no borra el historial de precios guardado.</p>
      <p className="hint">{result.request.config.symbol} · {result.effectiveDateFrom??result.request.dateFrom} → {result.effectiveDateTo??result.request.dateTo} · {result.request.startTime}–{result.request.endTime} Chile · Costo estimado por lado: {result.costPerSidePercent}%.</p>
      {result.request.config.loop&&result.request.config.loopActivationDropPercent!==undefined&&<p className="hint">Referencia de caída de este reporte: {result.request.config.loopDropReference==='rolling-high'?`máximo de una ventana móvil (período base ${result.request.config.loopDropWindowMinutes??5} min; las variaciones de cada fila se muestran junto al BUY)`:'precio al comenzar cada intento'}.</p>}
      {job.finishedAt&&<p className="hint">Terminada: {new Date(job.finishedAt).toLocaleString('es-CL',{timeZone:'America/Santiago'})} Chile.</p>}
      {result.analysisVersion!==2&&<p className="notice">Este resultado es anterior a las nuevas estadísticas. Ejecuta otra búsqueda para incluir las mayores subidas y los datos diarios del mercado en el informe.</p>}
      {result.historySource&&<p className="hint">{result.historySource}</p>}
      <OptimizationHistoryNotice from={result.effectiveDateFrom??result.request.dateFrom} to={result.effectiveDateTo??result.request.dateTo} missingDates={result.missingDates}/>
      {result.request.positiveOnly&&!result.candidates.length&&<p className="notice">Ninguna combinación terminó el período en positivo. Desmarca el filtro previo o cambia el período para generar otro reporte.</p>}
      <p className="hint">Orden de esta búsqueda: {result.criterion==='profit'?'mayor resultado diario después de costos':result.criterion==='drawdown'?'menor retroceso por operación':'mayor tasa de acierto neta'}. Los cambios de arriba se aplicarán a la siguiente búsqueda.</p>
      <p className="hint">{result.combinations} combinaciones calculadas · {result.candidates.length} en el reporte{result.request.positiveOnly?' (solo totales positivos)':''}. No se exige un mínimo de operaciones cerradas; puedes filtrarlas en la tabla. Días de selección: {result.trainingDates[0]} → {result.trainingDates.at(-1)} ({result.trainingDates.length} días). {result.validationDates.length?`Días de comprobación: ${result.validationDates[0]} → ${result.validationDates.at(-1)} (${result.validationDates.length} días).`:'Sin días de comprobación separados; amplía las fechas o reserva un porcentaje para comprobar otros días.'}</p>
      <details className="optimizer-metrics-help"><summary>Cómo leer los resultados</summary><p><strong>Resultado total del período:</strong> suma los resultados de todos los días de selección y comprobación, después de costos estimados. Es el acumulado del rango completo, no el promedio diario. Si quedan posiciones abiertas, incluye su valor al último precio.</p><p><strong>Resultado diario:</strong> ganancia o pérdida promedio por día después de descontar los costos estimados. Incluye los días sin operaciones.</p><p><strong>Días de selección:</strong> primera parte del período, usada para elegir y ordenar las combinaciones. Antes se llamaba «entrenamiento».</p><p><strong>Días de comprobación:</strong> últimos días reservados para probar esas mismas opciones en otras fechas. No se usan para ordenar el ranking. Antes se llamaba «validación».</p><p>Ejemplo: con 10 días y 30% para comprobación, se usan 7 días para elegir y 3 para comprobar. Un resultado diario de +0,50% significa un promedio de +0,50% por día en ese grupo.</p></details>
      <p className="hint">Selecciona «Probar esta combinación» para ver la simulación individual. El informe incluye todas las filas filtradas.</p>
      <OptimizationResults key={job.id} result={result} running={running} currentConfig={request.config} onExport={exportReport} onSelect={candidate=>onSelect(candidate.config,result.request)}/>
      <p className="hint">Los resultados suman retornos porcentuales por operación con una referencia constante; no son una simulación de capital compuesto. Las posiciones abiertas se valoran al último precio e incluyen un costo hipotético de salida. El retroceso es el peor observado desde la entrada de una operación, antes de costos.</p>
      <p className="hint">El mejor resultado del pasado puede depender del período elegido. «Probar esta combinación» carga sus parámetros y muestra la prueba individual; no guarda ni activa el robot.</p>
    </section>}
    </div>
  </div>;
}
