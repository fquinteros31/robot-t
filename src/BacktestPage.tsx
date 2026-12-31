import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { BacktestRequest, BacktestResult, BotConfig, RobotPreset, RobotPresetView } from '../shared/types';
import type { StopProtectionProfile } from '../shared/stop-protection';
import { strategyLabel } from '../shared/strategies/config';
import { chileLocal } from '../shared/schedule';
import { estimateBacktestWork } from '../shared/backtest-work';
import { robotConfigIssues } from '../shared/config-limits';
import { canCancelRise, withoutInactiveRise } from '../shared/config-dependencies';
import { api } from './api';
import { environmentName } from './ui-common';
import { CheckboxLabel, NativeCheckboxLabels } from './CheckboxLabel';
import { StopProtectionFields } from './StopProtectionFields';
import { ActivationStrengthFields, ActivationStrengthHelp } from './ActivationStrengthFields';
import { PullbackFields } from './PullbackFields';
import { RepeatSettingsFields } from './RepeatSettingsFields';
import { StartDelayFields } from './StartDelayFields';
import { NumericInput } from './NumericInput';
import { FollowupFields } from './FollowupFields';
import { ErrorBoundary } from './ErrorBoundary';
import { BacktestReport } from './BacktestReport';
import { buildPresetConflict, describePresetDifferences, isPresetConflict, type PresetConflictState } from './preset-conflict';
import { applyCandidate, buildRequest, initialStrategy, initialPeriod, lastAllowedDate, periodProblem,
  previousPeriod, shiftTime, switchRepeat, type Period } from './backtest-draft';
import './backtest.css';

const BacktestOptimizer=lazy(()=>import('./BacktestOptimizer').then(m=>({default:m.BacktestOptimizer})));
type Props={
  preset?:RobotPresetView;
  presets:RobotPresetView[];
  profiles?:StopProtectionProfile[];
  onChoose:(preset?:RobotPresetView)=>void;
  onUpdated:(preset:RobotPresetView)=>void;
};
type Run={request:BacktestRequest;result:BacktestResult;revision?:number};
type Action='simulation'|'saving'|'reloading';
const amount=(n:number)=>n.toLocaleString('es-CL',{maximumFractionDigits:12});
const presetName=(p:RobotPresetView)=>`#${p.sortOrder} · ${p.config.symbol} · ${environmentName[p.environment]} · ${p.config.loop?'Repetición':'Normal'}`;

function PeriodFields({period,today,change}:{period:Period;today:string;change:(patch:Partial<Period>)=>void}){
  const {dateFrom,dateTo,startTime,endTime,includeWeekends}=period;
  function from(value:string){
    const max=lastAllowedDate(value,today);
    change({dateFrom:value,dateTo:!dateTo||dateTo<value?value:dateTo>max?max:dateTo});
  }
  return <>
    <div className="bt-shortcuts" role="group" aria-label="Períodos rápidos hasta ayer">
      {[1,7,30].map(n=><button key={n} type="button" onClick={()=>change(previousPeriod(n,today))}>
        {n===1?'Último día hábil':`Últimos ${n} días`}</button>)}
    </div>
    <div className="backtest-dates">
      <label className="field">Desde<input type="date" required max={today} value={dateFrom} onChange={e=>from(e.target.value)}/></label>
      <label className="field">Hasta<input type="date" required min={dateFrom} max={lastAllowedDate(dateFrom,today)} value={dateTo} onChange={e=>change({dateTo:e.target.value})}/></label>
      <label className="field">Hora inicial · Chile<input type="time" step="1" required value={startTime} onChange={e=>change({startTime:e.target.value})}/></label>
      <label className="field">Hora final · Chile<input type="time" step="1" required value={endTime} onChange={e=>change({endTime:e.target.value})}/></label>
    </div>
    <div className="bt-shortcuts" role="group" aria-label="Duración diaria">
      <span>Duración</span>
      {[10,30,60,180].map(n=><button type="button" key={n} disabled={!shiftTime(startTime,n)} onClick={()=>change({endTime:shiftTime(startTime,n)})}>
        {n>=60?n/60+' h':n+' min'}</button>)}
    </div>
    <CheckboxLabel className="checkbox backtest-weekends"><input type="checkbox" checked={includeWeekends} onChange={e=>change({includeWeekends:e.target.checked})}/>Incluir sábados y domingos</CheckboxLabel>
    <p className="hint">Mismo horario cada día, hasta 12 h. Los atajos de fechas terminan antes de hoy.</p>
  </>;
}

function StrategyFields({config,profiles,locked,patch,changeMode}:{
  config:BotConfig;profiles:StopProtectionProfile[];locked:boolean;
  patch:(patch:Partial<BotConfig>)=>void;changeMode:(loop:boolean)=>void;
}){
  const percent=(field:'entryTrailingPercent'|'exitPercent',label:string)=>
    <label className="field">{label}<span className="input-wrap">
      <NumericInput required min="0.01" max={field==='entryTrailingPercent'?100:99.99} step="0.01" value={config[field]}
        onChange={e=>patch({[field]:e.target.value===''?NaN:Number(e.target.value)})}/><span>%</span>
    </span></label>;
  return <>
    <section className="bt-mode-section"><h2>Modo</h2>
      <CheckboxLabel><input type="checkbox" disabled={locked} checked={!!config.loop}
        onChange={e=>changeMode(e.target.checked)}/>Repetir en loop después de cada venta</CheckboxLabel>
      {locked&&<small className="hint">El par y el modo pertenecen al robot. Elige «Prueba independiente» para cambiarlos.</small>}
      {config.loop&&<p className="hint">La repetición tiene sus propias condiciones de entrada. Los límites por subida y caída desde la apertura se usan en el modo normal.</p>}
      {config.loop&&<RepeatSettingsFields config={config} onChange={patch}/>}
    </section>
    {!config.loop&&<section className="bt-open"><h2>Espera de inicio desde el open</h2>
      <p className="hint">{config.pursuitOnly?'La compra principal está omitida. Desmarca «Omitir compra principal» para configurar estos límites.':'Marca una o ambas cancelaciones y elige cuánto esperar. Con 0 segundos se desactivan las dos.'}</p><StartDelayFields simulation config={config} onChange={patch}/></section>}
    <section className="bt-entry"><h2>Entrada</h2>
      {config.pursuitOnly&&<p className="hint">Compra principal omitida. Se observan los rebotes habilitados.</p>}
      <fieldset className="backtest-primary-entry" disabled={!!config.pursuitOnly}>
        {percent('entryTrailingPercent','Trailing BUY (%)')}
        <ActivationStrengthFields config={config} onChange={patch}/>
      </fieldset>
      <details className="bt-help"><summary>Activación, fuerza y plazos</summary><ActivationStrengthHelp/></details>
      <FollowupFields config={config} kind="pursuit" onChange={patch}/>
    </section>
    <PullbackFields config={config} onChange={patch}/>
    <section className="bt-exit"><h2>{config.pursuitOnly?'Salida de compra principal (omitida)':'Salida'}</h2>
      {config.pursuitOnly&&<p className="hint">Cada rebote usa la salida de su propio bloque.</p>}
      <fieldset className="backtest-primary-entry" disabled={!!config.pursuitOnly}>
        <label className="field">Tipo de venta<select value={config.exitMode} onChange={e=>patch({exitMode:e.target.value as BotConfig['exitMode']})}>
          <option value="trailing">Trailing Stop</option><option value="stop">Stop Loss Market</option>
        </select></label>
        {percent('exitPercent',config.exitMode==='trailing'?'Trailing SELL (%)':'Stop Loss (%)')}
      </fieldset>
    </section>
    <StopProtectionFields config={config} profiles={profiles} onChange={stopProtection=>patch({stopProtection})}/>
    <section><h2>Cancelación general</h2>
      <CheckboxLabel><input type="checkbox" checked={config.cancelAfterMinutes!==undefined} onChange={e=>patch({cancelAfterMinutes:e.target.checked?(config.loop?240:120):undefined})}/>Usar plazo general</CheckboxLabel>
      {config.cancelAfterMinutes!==undefined&&<label className="field">Plazo general (minutos)
        <NumericInput min="1" max="525600" step="1" required value={config.cancelAfterMinutes}
          onChange={e=>patch({cancelAfterMinutes:e.target.value===''?NaN:Number(e.target.value)})}/></label>}
      <p className="hint">No se reinicia con persecución o repetición. Conserva la salida si ya compró.</p>
    </section>
  </>;
}

export function BacktestPage({preset,presets,profiles=[],onChoose,onUpdated}:Props){
  const [config,setConfig]=useState(()=>initialStrategy(profiles,preset?.config));
  const [period,setPeriod]=useState(()=>initialPeriod(config));
  const [run,setRun]=useState<Run>();
  const [action,setAction]=useState<Action>();
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const [conflict,setConflict]=useState<PresetConflictState>();
  const [review,setReview]=useState(false);
  const [search,setSearch]=useState(false),[optimizerBusy,setOptimizerBusy]=useState(false);
  const [openedSearch,setOpenedSearch]=useState(false);
  const [resetKey,setResetKey]=useState(0);
  const [clock,setClock]=useState(Date.now);
  const controller=useRef<AbortController|null>(null);
  const saving=useRef(false);
  const toolbar=useRef<HTMLDivElement>(null);
  const form=useRef<HTMLFormElement>(null);
  const output=useRef<HTMLElement>(null);
  const busy=!!action||optimizerBusy;
  const today=chileLocal(new Date(clock)).slice(0,10);
  const request=useMemo(()=>buildRequest(withoutInactiveRise(config),period),[config,period]);
  const periodError=useMemo(()=>periodProblem(period,clock),[period,clock]);
  const symbolError=/^[A-Z0-9]+USDT$/.test(request.config.symbol)&&request.config.symbol.length<=40?'':'Introduce un par Spot válido, por ejemplo BTCUSDT.';
  const waitError=!config.loop&&!config.pursuitOnly&&!canCancelRise(config)&&
    (config.cancelRisePercent!==undefined||config.cancelOpenDropPercent!==undefined)
    ?'Elige al menos 1 segundo en «Esperar inicio» o desmarca las cancelaciones desde el open.':'';
  const problem=symbolError||periodError||waitError;
  // Only the period and the near-low strategy affect the sample count.
  const {dateFrom,dateTo,startTime,endTime,includeWeekends}=request;
  const estimate=useMemo(()=>problem?undefined:estimateBacktestWork({
    dateFrom,dateTo,startTime,endTime,includeWeekends,config:request.config,
  }),[dateFrom,dateTo,startTime,endTime,includeWeekends,request.config.loop,request.config.nearLow,problem]);
  const overBudget=estimate&&!estimate.withinLimit;
  const ordered=useMemo(()=>[...presets].sort((a,b)=>a.sortOrder-b.sortOrder||a.config.symbol.localeCompare(b.config.symbol)),[presets]);
  const current=presets.find(p=>p.id===preset?.id);
  const stale=!!preset&&(!current||(current.revision??0)>(preset.revision??0));
  const differences=useMemo(()=>run&&preset?describePresetDifferences({...preset,config:run.request.config},preset):[],[run,preset]);
  useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden)setClock(Date.now());},30000);
    const visible=()=>{if(!document.hidden)setClock(Date.now());};
    document.addEventListener('visibilitychange',visible);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);controller.current?.abort();controller.current=null;};
  },[]);
  function focusOutput(){
    requestAnimationFrame(()=>{output.current?.focus({preventScroll:true});output.current?.scrollIntoView({block:'start'});});
  }
  function invalidate(){
    setRun(undefined);setReview(false);setError('');setNotice('');setConflict(undefined);
  }
  function patch(values:Partial<BotConfig>){setConfig(previous=>({...previous,...values}));invalidate();}
  function changePeriod(values:Partial<Period>){setPeriod(previous=>({...previous,...values}));invalidate();}
  function restore(){
    const base=initialStrategy(profiles,preset?.config);
    setConfig(base);setPeriod(initialPeriod(base));invalidate();setResetKey(k=>k+1);
    setNotice('Se restauraron los parámetros iniciales de la prueba.');
  }
  function showMode(optimizer:boolean){
    if(busy)return;
    if(optimizer===search){if(optimizer)focusOutput();return;}
    setSearch(optimizer);setReview(false);setError('');setNotice('');
    if(optimizer){setOpenedSearch(true);focusOutput();}
  }
  function validateBase(){
    if(!form.current?.reportValidity())return false;
    const pullback=config.pullback;
    const invalidPullback=pullback&&(pullback.maxRisePercent<=pullback.minRisePercent||pullback.maxDropPercent<=pullback.minDropPercent);
    const reason=symbolError||waitError||periodProblem(request)||
      (invalidPullback?'Revisa el pullback. La subida máxima y la caída de invalidación deben superar sus mínimos.':'')||
      robotConfigIssues(request.config,{pursuitOnly:config.pursuitOnly})[0]?.message;
    if(reason){setError(reason);focusOutput();return false;}
    return true;
  }
  async function simulate(body:BacktestRequest){
    if(controller.current||saving.current||optimizerBusy)return;
    const ticket=new AbortController();
    controller.current=ticket;
    setAction('simulation');invalidate();focusOutput();
    try{
      const result=await api<BacktestResult>('/backtest',body,'POST',undefined,ticket.signal);
      if(controller.current!==ticket||ticket.signal.aborted)return;
      if(result?.symbol!==body.config.symbol||result.dateFrom!==body.dateFrom||result.dateTo!==body.dateTo||
        !result.summary||!result.days?.length||!Array.isArray(result.points)||!Array.isArray(result.assumptions))throw new Error('El informe recibido está incompleto. Repite la simulación.');
      setRun({result,request:body,revision:preset?.revision??0});
    }catch(reason){
      if(controller.current!==ticket)return;
      if(ticket.signal.aborted)setNotice('Prueba cancelada.');
      else setError((reason as Error).message);
    }finally{
      if(controller.current===ticket){controller.current=null;setAction(undefined);}
    }
  }
  function cancel(){
    controller.current?.abort();
    controller.current=null;setAction(undefined);setNotice('Prueba cancelada.');
  }
  function selectCombination(chosen:BotConfig,source:BacktestRequest){
    if(busy)return;
    try{
      const next=applyCandidate(config,chosen);
      const {dateFrom,dateTo,startTime,endTime,includeWeekends}=source;
      const dates={dateFrom,dateTo,startTime,endTime,includeWeekends};
      const body=buildRequest(withoutInactiveRise(next),dates);
      const issue=periodProblem(body);
      if(issue)throw new Error(issue);
      if(!estimateBacktestWork(body).withinLimit)throw new Error('La combinación excede el límite de la prueba individual. Reduce el período.');
      setConfig(body.config);setPeriod(dates);setSearch(false);
      void simulate(body);
    }catch(reason){setError((reason as Error).message);focusOutput();}
  }
  async function updatePreset(){
    if(!preset||!run||!review||stale||conflict||busy||saving.current||!differences.length)return;
    const tested=run.request.config;
    if(tested.symbol!==preset.config.symbol||!!tested.loop!==!!preset.config.loop||run.revision!==(preset.revision??0)){
      setError('Cambió la configuración original. Recárgala y vuelve a probar.');return;
    }
    saving.current=true;setAction('saving');setError('');setReview(false);
    const draft={...preset,config:tested};
    try{
      const saved=await api<RobotPreset&{validationDeferred?:boolean}>('/presets/'+preset.id,{
        revision:run.revision,environment:preset.environment,sortOrder:preset.sortOrder,config:tested,
      },'PUT');
      if(saved?.id!==preset.id||typeof saved.revision!=='number')throw new Error('No se pudo confirmar la actualización. Recarga la configuración antes de volver a guardar.');
      onUpdated({...preset,...saved});
      setConfig(structuredClone(saved.config));
      setRun({...run,revision:undefined});
      setNotice('Robot actualizado. No se inició una ejecución.'+(saved.validationDeferred?' Validación de mercado aplazada.':''));
    }catch(reason){
      const message=(reason as Error).message;setError(message);
      if(isPresetConflict(reason))setConflict(await buildPresetConflict(preset.id,draft,message));
    }finally{saving.current=false;setAction(undefined);focusOutput();}
  }
  async function reload(){
    if(!preset||busy)return;
    setAction('reloading');setError('');
    try{
      const state=await api<{presets:RobotPresetView[]}>('/presets/state');
      const saved=state.presets.find(item=>item.id===preset.id);
      if(!saved)throw new Error('El robot ya no está disponible. Elige otra configuración.');
      onUpdated(saved);setConfig(initialStrategy(profiles,saved.config));invalidate();setResetKey(k=>k+1);
      setNotice('Se recargó el robot. Repite la prueba antes de actualizarlo.');
    }catch(reason){setError((reason as Error).message);}
    finally{setAction(undefined);}
  }
  const blocked=busy||!!problem||!!overBudget;
  const outputTitle=search?'Búsqueda de combinaciones':run?'Resultados de la simulación':'Simulación histórica';
  const canUpdate=!!run&&run.revision!==undefined&&!stale&&!conflict&&differences.length>0;
  return <NativeCheckboxLabels.Provider value={true}><div className="bt-workspace">
    <header className="page-heading backtest-heading">
      <div><div className="eyebrow">SIMULACIÓN HISTÓRICA SPOT</div>
        <h1>Probar robot</h1><p>Usa precios históricos de Binance. La simulación no envía órdenes ni utiliza saldo.</p>
      </div>
      <label className="field bt-source">Configuración de origen
        <select value={preset?.id??''} disabled={busy} onChange={e=>onChoose(presets.find(p=>p.id===e.target.value))}>
          <option value="">Prueba independiente</option>
          {preset&&!current&&<option value={preset.id}>{presetName(preset)}</option>}
          {ordered.map(p=><option key={p.id} value={p.id}>{p.config.marketStrategy?
            `${p.config.symbol} · ${strategyLabel(p.config.marketStrategy)} · ${environmentName[p.environment]}`:presetName(p)}</option>)}
        </select>
      </label>
    </header>
    <div className="bt-toolbar" ref={toolbar} tabIndex={-1}>
      <div className="segmented backtest-mode" role="group" aria-label="Tipo de prueba">
        <button type="button" className={!search?'selected':''} aria-pressed={!search} disabled={busy} onClick={()=>showMode(false)}>Una configuración</button>
        <button type="button" className={search?'selected':''} aria-pressed={search} disabled={busy} onClick={()=>showMode(true)}>Buscar combinaciones</button>
      </div>
      <div className="bt-tools">
        <button type="button" className="button secondary" disabled={busy} onClick={restore}>Restablecer parámetros</button>
        {(run||search||action==='simulation')&&<button className="button secondary" type="button" onClick={focusOutput}>{search?'Ir al buscador':'Ver simulación'} ↓</button>}
      </div>
    </div>
    <div className="backtest-layout">
      <form className="backtest-config" ref={form} onSubmit={event=>{
        event.preventDefault();
        if(busy)return;
        if(search){if(validateBase())focusOutput();return;}
        if(!blocked&&validateBase())void simulate(structuredClone(request));
      }}>
        <div className="backtest-config-head">
          <h2>Configuración</h2>
          <strong>{request.config.symbol||'Elige una moneda'} · {config.loop?'Repetición':'Normal'}</strong>
        </div>
        {preset&&<p className="bt-origin"><strong>Robot cargado · {presetName(preset)}</strong>
          <span>Capital de referencia · {amount(config.capital)} {config.capitalMode==='amount'?'USDT':'% del saldo Spot'} · Venta del {amount(config.sellPercent)} %</span>
          <span>Se conservan capital, venta y programación. Los horarios de prueba solo se usan en la simulación.</span></p>}
        <fieldset key={resetKey} className="backtest-fields" disabled={busy}>
          <section className="bt-period">
            <h2>Período de prueba</h2>
            <div className="bt-period-grid">
              <label className="field">Moneda USDT<input required disabled={!!preset} maxLength={40}
                placeholder="BTC, BTCUSDT o BTC_USDT" value={config.symbol} autoComplete="off" spellCheck={false}
                onChange={e=>patch({symbol:e.target.value.toUpperCase().replace(/[ /]/g,'')})}
                onBlur={()=>{if(request.config.symbol&&request.config.symbol!==config.symbol)setConfig(c=>({...c,symbol:request.config.symbol}));}}/></label>
              <PeriodFields period={period} today={today} change={changePeriod}/>
            </div>
            {(symbolError||periodError)&&<p role="alert" className="alert">{symbolError||periodError}</p>}
          </section>
          <StrategyFields config={config} profiles={profiles} patch={patch} locked={!!preset}
            changeMode={enabled=>{setConfig(switchRepeat(config,enabled));invalidate();}}/>
        </fieldset>
        {!search&&estimate&&overBudget&&<p className="alert" role="alert">El cálculo supera {amount(estimate.limit)} muestras. Reduce los días, las horas o el período de calentamiento.</p>}
        <div className="bt-execute">
          <div className="backtest-estimate" role="status">
            <strong>{estimate?`${estimate.days} ${estimate.days===1?'día':'días'} · ${amount(estimate.samples)} muestras${estimate.warmupSamples?' + '+amount(estimate.warmupSamples)+' de calentamiento':''}`:waitError?'Falta configurar la espera':'Revisa el período y la moneda'}</strong>
            <span>{problem||'Hora de Chile · Resolución de 1 segundo · El historial descargado se reutiliza.'}</span>
          </div>
          {action==='simulation'?<button type="button" className="button secondary backtest-cancel" onClick={cancel}>Cancelar prueba</button>:
            search?<button type="button" className="button secondary" disabled={busy} onClick={()=>{if(validateBase())focusOutput();}}>Configurar búsqueda ↓</button>:
            <button type="submit" className="button primary backtest-run" disabled={blocked}>Ejecutar prueba histórica</button>}
        </div>
      </form>
      <section className="backtest-results" aria-label={outputTitle} ref={output} tabIndex={-1}>
        {(run||search)&&<div className="bt-tools bt-output-nav">
          {run&&!search&&openedSearch&&<button type="button" className="button secondary" disabled={busy} onClick={()=>showMode(true)}>Volver al buscador</button>}
          <button type="button" className="button secondary" onClick={()=>{
            toolbar.current?.focus({preventScroll:true});
            toolbar.current?.scrollIntoView({block:'start'});
          }}>↑ Volver a la configuración</button>
        </div>}
        {error&&<div className="alert" role="alert">{error}</div>}
        {notice&&<div className="notice" role="status">{notice}</div>}
        {(conflict||stale)&&<section className="preset-conflict" aria-label="Conflicto de configuración">
          <strong>La configuración guardada cambió. Recarga el robot antes de actualizar.</strong>
          {!!conflict?.differences.length&&<ul>{conflict.differences.map(item=><li key={item.field}>{item.label} · probado {item.draft} · guardado {item.saved}</li>)}</ul>}
          <button type="button" className="button secondary" disabled={busy} onClick={()=>void reload()}>{action==='reloading'?'Recargando…':'Recargar configuración guardada'}</button>
        </section>}
        {openedSearch&&<div hidden={!search}><ErrorBoundary><Suspense fallback={<p role="status" className="hint">Cargando buscador de combinaciones…</p>}>
          <BacktestOptimizer key={`${resetKey}:${request.config.symbol}:${!!config.loop}`}
            request={request} presetId={preset?.id} active={search} problem={problem} validateBase={validateBase}
            onBusy={setOptimizerBusy} onSelect={selectCombination}/>
        </Suspense></ErrorBoundary></div>}
        {!search&&(action==='simulation'?<div className="bt-progress" role="status">
          <span className="backtest-loader"/><div><h2>En cola o procesando…</h2>
          <p>Se consultan los precios y se reproduce cada sesión. Puedes cancelar la simulación mientras esperas.</p></div>
          <button type="button" className="button secondary" onClick={cancel}>Cancelar simulación</button>
        </div>:run?<>{preset&&<div className="bt-save">
          <div><strong>{presetName(preset)}</strong><p>{run.revision===undefined?'Actualización confirmada.':differences.length?`${differences.length} campos distintos de la versión guardada.`:'La configuración probada coincide con la guardada.'}</p></div>
          {!review&&canUpdate&&<button type="button" className="button secondary" disabled={busy} onClick={()=>setReview(true)}>Revisar cambios del robot</button>}
          {action==='saving'&&<span role="status">Guardando cambios…</span>}
          {review&&canUpdate&&<div className="bt-review">
            <h3>Revisa antes de actualizar · {environmentName[preset.environment]}</h3>
            <div className="backtest-table-wrap"><table className="backtest-table"><thead><tr><th>Parámetro</th><th>Guardado</th><th>Probado</th></tr></thead>
              <tbody>{differences.map(item=><tr key={item.field}><th scope="row">{item.label}</th><td>{item.saved}</td><td>{item.draft}</td></tr>)}</tbody>
            </table></div>
            <p>Guardar modifica el robot. Algunas condiciones pueden afectar a una ejecución activa. No se iniciará un robot nuevo.</p>
            <div className="bt-tools">
              <button type="button" className="button secondary" onClick={()=>setReview(false)}>Volver al informe</button>
              <button type="button" className="button primary" disabled={busy} onClick={()=>void updatePreset()}>Actualizar robot con esta configuración</button>
            </div>
          </div>}
        </div>}
        <BacktestReport result={run.result}/>
        </>:<div className="bt-idle">
          <h2>Resultado de la prueba</h2>
          <p>Ejecuta la simulación para ver el rendimiento bruto, las operaciones y la cronología. Para un solo día también verás el precio segundo a segundo.</p>
        </div>)}
      </section>
    </div>
  </div></NativeCheckboxLabels.Provider>;
}
