import { useEffect, useId, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import type { Assessment } from '../shared/opportunities';
import type { EvidenceRecord } from '../shared/strategies/evidence';
import { marketStrategyIssues, marketStrategySchema, strategyDefaults, strategyFromProposal, strategyLabel, strategyLabels, strategyRule, type MarketStrategyConfig } from '../shared/strategies/config';
import type { LiveObservation } from '../shared/strategies/live-observation';
import type { StrategyOrigin, StrategySimulation } from '../shared/strategies/simulation';
import { STRATEGY_DISABLED, type StrategyCapabilities } from '../shared/strategies/transition';
import type { StrategyId } from '../shared/strategies/types';
import { isResearchOnlyStrategy } from '../shared/strategies/types';
import { expandProtectionTiers } from '../shared/stop-protection';
import { chileToUtc } from '../shared/schedule';
import type { BotConfig, Environment, RobotPreset } from '../shared/types';
import { api } from './api';
import { Alert, date, environmentName, fmt, type Settings } from './ui-common';
import { useDialogFocus } from './useDialogFocus';

export interface StrategySelection {
  origin:StrategyOrigin;
  symbol:string;
  assessment:Assessment;
  evidence?:EvidenceRecord;
}

const environments:Environment[]=['demo','testnet','real'];
const families=Object.keys(strategyLabels) as StrategyId[];
const defaultFrom=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'short'})
  .format(Math.floor((Date.now()-6*3_600_000)/300_000)*300_000).replace(' ','T');

export function StrategyReview({settings,preset,copy,selection,initialSimulation,onClose,onSaved,onActivate}:{
  settings:Settings; preset?:RobotPreset; copy?:RobotPreset; selection?:StrategySelection; initialSimulation?:boolean;
  onClose:()=>void; onSaved:(preset:RobotPreset)=>void; onActivate:(preset:RobotPreset,reviewId:string)=>Promise<void>;
}){
  const id=useId();
  const source=preset??copy;
  const assessment=selection?.assessment;
  const [family,setFamily]=useState(()=>source?.config.marketStrategy??(assessment?.configuration?
    strategyFromProposal(assessment.configuration,assessment.decision?.rule):strategyDefaults('range')));
  const [environment,setEnvironment]=useState<Environment|''>(source?.environment??'');
  const [symbol,setSymbol]=useState(source?.config.symbol??selection?.symbol??'');
  const [amount,setAmount]=useState(source?String(source.config.capital):'');
  const [entry,setEntry]=useState(source?.config.entryTrailingPercent??assessment?.configuration?.params.entryTrailingPercent??0.5);
  const [exit,setExit]=useState(source?.config.exitPercent??assessment?.configuration?.params.exitPercent??1);
  const [protection,setProtection]=useState(source?.config.stopProtection?.id??'');
  const [repeat,setRepeat]=useState(!!source?.config.loop);
  const [maxBuys,setMaxBuys]=useState(source?.config.loopMaxBuys??2);
  const [cooldown,setCooldown]=useState(source?.config.loopBuyWaitMinutes??5);
  const [maxLoss,setMaxLoss]=useState(source?.config.loopMaxLossPercent??2);
  const [saved,setSaved]=useState(preset);
  const [screen,setScreen]=useState<'edit'|'simulation'>(initialSimulation?'simulation':'edit');
  const [capability,setCapability]=useState<StrategyCapabilities>();
  const [preview,setPreview]=useState<{quantity:string;price:string;freeUsdt?:string;stopProtection?:string}>();
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [from,setFrom]=useState(defaultFrom);
  const [hours,setHours]=useState(2);
  const [cost,setCost]=useState(selection?.evidence?.profile.costPerSidePct??0.1);
  const [delay,setDelay]=useState(selection?.evidence?.profile.delaySeconds??1);
  const [simulation,setSimulation]=useState<StrategySimulation>();
  const [liveRequest,setLiveRequest]=useState<{symbol:string;marketStrategy:MarketStrategyConfig;
    entryTrailingPercent:number;exitPercent:number;costPerSidePct:number}>();
  const [live,setLive]=useState<LiveObservation>();
  const simulationRequest=useRef<AbortController|null>(null);
  const dialog=useDialogFocus(onClose,busy);
  useEffect(()=>{
    const controller=new AbortController();
    api<StrategyCapabilities>('/market-strategies/capabilities',undefined,'GET',undefined,controller.signal)
      .then(setCapability).catch(()=>{});
    return ()=>{controller.abort();simulationRequest.current?.abort();};
  },[]);
  useEffect(()=>{
    if(!liveRequest)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function refresh(){
      try{
        const result=await api<LiveObservation>('/market-strategies/observe',liveRequest,'POST',undefined,controller.signal);
        if(!controller.signal.aborted)setLive(result);
      }catch(error){
        if(!controller.signal.aborted){
          setLive(undefined);
          setError(error instanceof Error?error.message:'No se pudo consultar el proveedor en vivo.');
          setLiveRequest(undefined);
        }
        return;
      }
      if(!controller.signal.aborted)timer=setTimeout(()=>void refresh(),2500);
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[liveRequest]);
  const profiles=settings.stopProtectionProfiles??[];
  const profile=profiles.find(item=>item.id===protection);
  const parsed=marketStrategySchema.safeParse(family);
  const band=parsed.data?strategyRule(parsed.data):undefined;
  const config:BotConfig={
    symbol,capitalMode:'amount',capital:Number(amount),reservePercent:0,entryTrailingPercent:entry,activationMode:'none',
    activationValue:0,exitMode:'stop',exitPercent:exit,sellPercent:100,partialConfirmed:false,
    marketStrategy:family,stopProtection:profile,
    ...(family.kind==='range'&&repeat?{loop:true,loopMaxBuys:maxBuys,loopBuyWaitMinutes:cooldown,loopMaxLossPercent:maxLoss}:{}),
  };

  function checked(){
    if(!environment)throw new Error('Elige la cuenta de ejecución.');
    if(!/^[A-Z0-9]{1,36}USDT$/.test(symbol))throw new Error('Indica un par Spot cotizado en USDT.');
    if(!(config.capital>0&&Number.isFinite(config.capital)))throw new Error('Indica el monto por compra en USDT.');
    if(!profile)throw new Error('Selecciona un perfil de protección configurado.');
    if(!parsed.success)throw new Error(parsed.error.issues[0].message);
    const issues=marketStrategyIssues(config);
    if(issues.length)throw new Error(issues[0].message);
    if(![entry,exit].every(value=>Number.isFinite(value)&&value>0))throw new Error('Indica un trailing BUY y un stop inicial positivos.');
    return {environment,config};
  }

  async function run(work:()=>Promise<void>){
    setBusy(true);setError('');setNotice('');
    try{await work();}catch(reason){setError(reason instanceof Error?reason.message:'No se pudo completar la operación.');}
    finally{setBusy(false);}
  }

  async function save(){
    const draft=checked();
    const row={...draft,sortOrder:saved?.sortOrder??0};
    const result=saved?await api<RobotPreset>(`/presets/${saved.id}`,{...row,revision:saved.revision??0},'PUT'):
      await api<RobotPreset>('/presets',{id:crypto.randomUUID(),preset:row},'POST');
    setSaved(result);onSaved(result);setNotice('El robot quedó guardado.');
    return result;
  }

  async function activate(){
    const result=await save();
    try{
      const review=await api<{reviewId:string}>('/market-strategies/review',{presetId:result.id,origin:selection!.origin},'POST');
      await onActivate(result,review.reviewId);
    }catch(reason){
      throw new Error('El robot quedó guardado. '+(reason instanceof Error?reason.message:'No se pudo revisar la señal.'));
    }
  }

  async function simulate(mode:'evaluate'|'signal'|'shadow'){
    const draft=checked();
    const signalAt=assessment?.decision?.decidedAt;
    const start=mode==='signal'&&signalAt!==undefined?signalAt:Date.parse(chileToUtc(from));
    if(!(hours>0&&hours<=24))throw new Error('Indica una duración entre 0 y 24 horas.');
    const windowStart=Math.floor(start/300_000)*300_000;
    const end=Math.floor(Math.min(Date.now(),start+hours*3_600_000,windowStart+86_400_000)/1000)*1000;
    const controller=new AbortController();
    simulationRequest.current=controller;
    setSimulation(undefined);
    try{
      const result=await api<StrategySimulation>('/backtest',{...draft,mode,from:start,end,
        origin:mode==='signal'?selection?.origin:undefined,costPerSidePct:cost,delaySeconds:delay},'POST',undefined,controller.signal);
      if(!controller.signal.aborted)setSimulation(result);
    }catch(reason){if(!controller.signal.aborted)throw reason;}
    finally{simulationRequest.current=null;}
  }

  function downloadDecisions(){
    if(simulation?.status!=='shadow')return;
    const file=new Blob([JSON.stringify({version:1,symbol,family:family.kind,config,simulation},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(file);
    const link=document.createElement('a');
    link.href=url;link.download=`decisiones-${symbol}-${family.kind}.json`;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function stopLive(){setLiveRequest(undefined);setLive(undefined);}
  function startLive(){
    if(!parsed.success||!/^[A-Z0-9]{1,36}USDT$/.test(symbol)||
      ![entry,exit].every(value=>Number.isFinite(value)&&value>0&&value<100)||!(cost>=0&&cost<=5)){
      setError('Indica un par Spot USDT, parámetros y costos válidos para observar la señal.');
      return;
    }
    setError('');setLive(undefined);
    setLiveRequest({symbol,marketStrategy:parsed.data,entryTrailingPercent:entry,exitPercent:exit,costPerSidePct:cost});
  }
  function changed(){stopLive();setPreview(undefined);setSimulation(undefined);setNotice('');}
  function number(label:string,value:number,update:(value:number)=>void,step='any'){
    return <label className="field">{label}<input type="number" min="0" step={step} value={Number.isFinite(value)?value:''}
      onChange={event=>{update(event.currentTarget.valueAsNumber);changed();}}/></label>;
  }
  const compatible=capability?.canSimulateStrategy??false;
  const supported=family.version===1&&families.includes(family.kind);
  const canActivate=!isResearchOnlyStrategy(family.kind)&&environment&&capability?.canActivateStrategy[environment].includes(family.kind)&&!!selection;
  const closed=simulation?.status==='simulated'?simulation.sample.scenarios.base.conservative:undefined;
  const fixedSignal=assessment?.decision?.signal==='ready';
  return <div className="modal-backdrop"><section ref={dialog} tabIndex={-1} className="robot-modal strategy-review" role="dialog" aria-modal="true" aria-labelledby={id}>
    <header className="modal-heading"><div>
      <h2 id={id}>{screen==='simulation'?'Probar robot':saved?'Configurar estrategia':'Nuevo robot de estrategia'}</h2>
      <p className="hint">{[symbol,strategyLabel(family),environment&&environmentName[environment]].filter(Boolean).join(' · ')}</p>
    </div><button type="button" className="button secondary" onClick={onClose} disabled={busy}>Cerrar</button></header>
    <div className="modal-body">
      {!supported&&<Alert>Requiere actualización. Esta versión de la familia no puede editarse ni simularse.</Alert>}
      {error&&<Alert onClose={()=>setError('')}>{error}</Alert>}
      {notice&&<p className="notice" role="status">{notice}</p>}
      {supported&&<fieldset disabled={busy} onChange={changed} className="strategy-fields">
        <legend>Configuración</legend>
        {!source&&!selection&&<div className="mr-actions" role="group" aria-label="Familias de estrategia">{families.map(kind=>
          <button key={kind} type="button" aria-pressed={kind===family.kind} className={kind===family.kind?'button primary':'button secondary'}
            onClick={()=>{setFamily(strategyDefaults(kind));setRepeat(false);changed();}}>{strategyLabels[kind]}</button>)}</div>}
        <div className="strategy-grid">
          <label className="field">Par Spot<input value={symbol} onChange={event=>setSymbol(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g,''))}/></label>
          <label className="field">Cuenta de ejecución<select value={environment} onChange={event=>setEnvironment(event.target.value as Environment|'')}>
            <option value="">Elegir entorno y cuenta</option>{environments.map(item=><option key={item} value={item}
              disabled={item!=='demo'&&!settings.availableModes[item]}>{environmentName[item]}{settings.connections?.find(connection=>connection.environment===item)?.accountLabel?
                ' · '+settings.connections.find(connection=>connection.environment===item)!.accountLabel:''}</option>)}
          </select></label>
          <label className="field">Monto por compra (USDT)<input type="number" min="0.01" step="any" value={amount} placeholder="Indica un monto"
            onChange={event=>setAmount(event.target.value)}/></label>
          <label className="field">Perfil de tramos<select value={protection} onChange={event=>setProtection(event.target.value)}>
            <option value="">Seleccionar perfil</option>{profiles.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          {number('Trailing BUY (%)',entry,setEntry)}{number('Stop inicial (%)',exit,setExit)}
          {number('Vigencia de la sesión (min)',family.sessionMinutes,value=>setFamily({...family,sessionMinutes:value}),'1')}
          {number('Tiempo máximo del BUY (s)',family.maxPendingSeconds,value=>setFamily({...family,maxPendingSeconds:value}),'1')}
          {family.kind==='range'?<>
            <label className="field">Piso (USDT)<input inputMode="decimal" value={family.floor} onChange={event=>setFamily({...family,floor:event.target.value.replace(',','.')})}/></label>
            <label className="field">Techo (USDT)<input inputMode="decimal" value={family.ceiling} onChange={event=>setFamily({...family,ceiling:event.target.value.replace(',','.')})}/></label>
            {number('Zona de entrada (% del ancho)',family.zoneFraction*100,value=>setFamily({...family,zoneFraction:value/100}))}
            {number('Margen de ruptura (%)',family.breakBufferPct,value=>setFamily({...family,breakBufferPct:value}))}
            <label className="field">Modo<select value={repeat?'repeat':'single'} onChange={event=>setRepeat(event.target.value==='repeat')}>
              <option value="single">Una compra</option><option value="repeat">Repetición de rango</option></select></label>
            {repeat&&<>{number('Máximo de compras',maxBuys,setMaxBuys,'1')}{number('Pausa entre compras (min)',cooldown,setCooldown)}{number('Pérdida máxima de sesión (%)',maxLoss,setMaxLoss)}</>}
          </>:family.kind==='trend-pullback'?<>
            {number('Corrección mínima desde el máximo (%)',family.minDropPct,value=>setFamily({...family,minDropPct:value}))}
            {number('Corrección máxima desde el máximo (%)',family.maxDropPct,value=>setFamily({...family,maxDropPct:value}))}
          </>:family.kind==='breakout'?<>
            {number('Volumen relativo mínimo (×)',family.minVolumeRatio,value=>setFamily({...family,minVolumeRatio:value}))}
            {number('Tolerancia de comprobación sobre el techo (%)',family.retestTolerancePct,value=>setFamily({...family,retestTolerancePct:value}))}
            {number('Extensión máxima sobre el techo (%)',family.maxExtensionPct,value=>setFamily({...family,maxExtensionPct:value}))}
          </>:family.kind==='support-reclaim'?<>
            {number('Barrido máximo bajo el piso (%)',family.maxSweepPct,value=>setFamily({...family,maxSweepPct:value}))}
            {number('Tolerancia de comprobación sobre el piso (%)',family.retestTolerancePct,value=>setFamily({...family,retestTolerancePct:value}))}
          </>:<>
            {number('Rebote mínimo (%)',family.minReboundPct,value=>setFamily({...family,minReboundPct:value}))}
            {number('Límite de persecución (%)',family.maxChasePct,value=>setFamily({...family,maxChasePct:value}))}
            {family.kind==='downtrend-rebound'&&number('Cierres de estabilización',family.requiredCloses,value=>setFamily({...family,requiredCloses:value}),'1')}
          </>}
        </div>
      </fieldset>}
      {supported&&<div className="strategy-summary">
        <section><h3>Entrada y cancelación</h3>{band?<p>Zona {band.floor} a {band.zoneTop} USDT · Sale al cerrar un minuto fuera de la banda o tocar fuera de {new Decimal(band.floor).mul(1-band.breakBufferPct/100).toFixed()} a {new Decimal(band.ceiling).mul(1+band.breakBufferPct/100).toFixed()} USDT.</p>:
          family.kind==='trend-pullback'?<p>Confirma dos cierres crecientes de 1 min dentro de 15 min. Si pierde el soporte, supera la corrección máxima o desaparece el margen hasta el máximo, invalida la entrada.</p>:
          family.kind==='breakout'?<p>Requiere dos cierres por encima del techo de cuatro horas y una comprobación del soporte dentro de diez minutos. Un cierre que pierde el techo o un precio que supera el límite invalida la entrada.</p>:
          family.kind==='support-reclaim'?<p>Busca un barrido limitado bajo un piso con dos visitas independientes. Exige tres cierres sobre el piso y una comprobación posterior dentro de diez minutos.</p>:
          <p>El rebote requiere confirmación con velas cerradas. Un nuevo mínimo invalida la entrada.</p>}
          <p>Sesión de {family.sessionMinutes} min · BUY máximo {family.maxPendingSeconds} s.</p>
          {assessment?.decision?.rule&&assessment.decision.rule.kind!=='range'&&assessment.decision.rule.kind!=='breakout'&&assessment.decision.rule.kind!=='support-reclaim'&&<p>Señal observada · mínimo {assessment.decision.rule.low} · confirmación {assessment.decision.rule.confirmationPrice}</p>}
          {assessment?.decision?.rule?.kind==='breakout'&&<p>Techo {assessment.decision.rule.reference} USDT · Compra máxima {assessment.decision.rule.maxEntryPrice} USDT</p>}
          {assessment?.decision?.rule?.kind==='support-reclaim'&&<p>Piso {assessment.decision.rule.reference} USDT · Visitas {assessment.decision.rule.visits} · Compra máxima {assessment.decision.rule.maxEntryPrice} USDT</p>}
          {assessment?.decision?.rule?.kind==='trend-pullback'&&<p>Máximo {assessment.decision.rule.reference} USDT · Soporte {assessment.decision.rule.support} USDT</p>}
        </section>
        <section><h3>Protección</h3><p>Stop inicial {exit} % · Venta administrada 100 %</p>
          {profile&&<details><summary>{profile.name}</summary><ol>{expandProtectionTiers(profile.tiers).flatMap((tier,index)=>tier?[<li key={index}>Subida {tier.rise} % · {tier.mode==='stop'?`Stop de ganancia ${tier.gain} %`:`Trailing SELL ${tier.percent} %`}</li>]:[])}</ol></details>}
          {preview&&<p role="status">Cantidad estimada {preview.quantity} · Precio {preview.price} USDT{preview.freeUsdt!==undefined?' · Saldo libre '+preview.freeUsdt+' USDT':''}{preview.stopProtection?' · Perfil efectivo '+preview.stopProtection:''}</p>}
        </section>
      </div>}
      {selection?.evidence?.verification&&<p className="hint">Evidencia original · {selection.evidence.verification.scenarios.base.conservative.independent} casos independientes · {date(new Date(selection.evidence.period.end).toISOString())} · Costo por lado {selection.evidence.profile.costPerSidePct} %</p>}
      {supported&&capability?.canObserveLive&&<section className="strategy-simulation" aria-label="Señal en vivo">
        <h3>Señal en vivo</h3>
        <p className="hint">Mercado público de Binance Spot · Costo por lado {fmt(cost)} %</p>
        <div className="mr-actions">
          {liveRequest?<button type="button" className="button secondary" onClick={stopLive}>Detener observación</button>:
            <button type="button" className="button secondary" disabled={busy} onClick={startLive}>Observar señal en vivo</button>}
        </div>
        {liveRequest&&!live&&<p role="status">Iniciando la observación.</p>}
        {live&&live.status!=='ready'&&<p role="status">{live.message}</p>}
        {live?.status==='ready'&&<>
          <p role="status">{live.decision.signal==='ready'?'Condiciones de señal cumplidas':live.decision.signal==='watch'?
            'Esperando condiciones':live.decision.signal==='reject'?'Señal descartada':'Contexto insuficiente'}</p>
          <p>{live.symbol} · {live.price} USDT · {date(new Date(live.tradeAt).toISOString())}</p>
          <ul>{live.decision.reasons.filter(reason=>!reason.code.startsWith('FIT_')).map(reason=>
            <li key={reason.code+'-'+reason.at+'-'+reason.label}>{reason.label}</li>)}</ul>
        </>}
      </section>}
      {supported&&screen==='simulation'&&<section className="strategy-simulation">
        <h3>Simulación con velas de 1 s</h3>
        <p className="hint">Los escenarios comparan el peor y mejor orden posible del máximo y el mínimo de cada vela. La evaluación histórica recalcula los límites con los datos de cada momento.</p>
        <fieldset disabled={busy} className="strategy-grid" onChange={changed}>
          <legend>Ventana y costos</legend>
          <label className="field">Desde (hora de Chile)<input type="datetime-local" step={300} value={from} onChange={event=>setFrom(event.target.value)}/></label>
          {number('Duración (h)',hours,setHours)}
          {number('Costo por lado (%)',cost,setCost)}
          {number('Demora (s)',delay,setDelay,'1')}
        </fieldset>
        <div className="mr-actions">
          <button type="button" className="button primary" disabled={busy||!compatible} onClick={()=>void run(()=>simulate('evaluate'))}>Evaluar la estrategia</button>
          {fixedSignal&&<button type="button" className="button secondary" disabled={busy||!compatible} onClick={()=>void run(()=>simulate('signal'))}>Reproducir esta señal</button>}
          <button type="button" className="button secondary" disabled={busy||!compatible} onClick={()=>void run(()=>simulate('shadow'))}>Observar decisiones</button>
          {busy&&<button type="button" className="button secondary" onClick={()=>simulationRequest.current?.abort()} disabled={!simulationRequest.current}>Cancelar simulación</button>}
        </div>
        {simulation?.status==='pending'&&<p role="status">Seguimiento pendiente. Todavía faltan datos posteriores a la señal.</p>}
        {simulation?.status==='shadow'&&<details open><summary>{simulation.decisions.length} decisiones observadas</summary>
          <button type="button" className="button secondary" onClick={downloadDecisions}>Descargar decisiones</button>
          <ol>{simulation.decisions.slice(-20).map(row=><li key={row.decidedAt}>{date(new Date(row.decidedAt).toISOString())} · {row.reasons[0]?.label??row.signal}</li>)}</ol>
        </details>}
        {simulation?.status==='simulated'&&closed&&<div role="status">
          <p>{simulation.expectedSeconds.toLocaleString('es-CL')} segundos · {closed.closed} operaciones cerradas · {closed.open} abiertas</p>
          {isResearchOnlyStrategy(family.kind)&&<p>Referencia sin entrada · 0 operaciones y 0 % neto.</p>}
          <p>Media neta {closed.netMean===null?'—':fmt(closed.netMean)+' %'} · Caída máxima {fmt(closed.maxDrawdown)} % · {closed.ambiguous} casos sensibles al orden intravela</p>
          <ul>{Object.entries(simulation.sample.scenarios).map(([key,scenario])=><li key={key}>{key==='base'?'Base':key==='cost'?'Mayor costo':'Mayor demora'} · neto {fmt(scenario.conservative.net)} % a {fmt(scenario.favorable.net)} % · {scenario.filtersRejected} rechazos de filtros</li>)}</ul>
        </div>}
      </section>}
      {!canActivate&&<p className="hint">{isResearchOnlyStrategy(family.kind)?'Familia experimental · guardar y simular':capability?.reason??STRATEGY_DISABLED}</p>}
    </div>
    {supported&&<footer className="modal-footer">
      <button type="button" className="button secondary" disabled={busy} onClick={()=>setScreen(screen==='edit'?'simulation':'edit')}>{screen==='edit'?'Probar robot':'Volver a la configuración'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void run(async()=>setPreview(await api<NonNullable<typeof preview>>('/bots/preview',checked(),'POST')))}>Revisar monto</button>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void run(async()=>{await save();})}>Guardar sin activar</button>
      <button type="button" className="button primary" disabled={busy||!canActivate} onClick={()=>void run(activate)}>Revisar y activar</button>
    </footer>}
  </section></div>;
}
