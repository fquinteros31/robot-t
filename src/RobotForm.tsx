import { FormNavigation, RobotSummary } from './RobotSummary';
import { confirmExecution, prepareAndConfirmActivation } from './confirmExecution';
import { RepeatSaleSourceFields } from './RepeatSaleSourceFields';
import { CheckboxLabel } from './CheckboxLabel';
import { CoinLink } from './CoinLink';
import { useDialogFocus } from './useDialogFocus';
import { FollowupFields } from './FollowupFields';
import { ActivationReceiptPending, pendingActivations, submitActivation } from './activation-receipts';
import { ActivationStrengthFields, ActivationStrengthHelp } from './ActivationStrengthFields';
import { PullbackFields } from './PullbackFields';
import { RepeatSettingsFields } from './RepeatSettingsFields';
import { StartDelayFields } from './StartDelayFields';
import { NumericInput } from './NumericInput';
import { useEffect, useRef, useState } from 'react';
import type { BotConfig, Dashboard, Environment, RobotPreset, RobotPresetView, SymbolInfo, ExternalSaleSource } from '../shared/types';
import { DEFAULT_CAPITAL_FALLBACK_PERCENT, entryBudget, hasCapitalFallback } from '../shared/entry-capital';
import { api } from './api';
import { presetIdentity, type RobotKind } from '../shared/robot-kind';
import { DEFAULT_CHILE_START_TIME, isValidChileTime } from '../shared/schedule';
import { normalizeSymbol } from '../shared/symbol';
import { ROBOT_CONFIG_LIMITS, robotConfigIssues } from '../shared/config-limits';
import { configMarketErrors, rangeHint, trailingRange } from '../shared/market-limits';
import type { PurchaseRepeatEditor } from './StopProtection';
import { StopProtectionFields } from './StopProtectionFields';
import { fmt, money, Icon, Alert, environmentName, type Settings, defaultConfig, repeatDefaultConfig, configuredStart } from './ui-common';
import { buildPresetConflict, isPresetConflict, type PresetConflictState, type PresetDraft } from './preset-conflict';

export function RobotForm({kind,settings,preset,template,executionActive,purchaseRepeat,onClose,onSaved}:{executionActive?:boolean;kind:RobotKind;settings?:Settings;preset?:RobotPresetView;template?:RobotPresetView;purchaseRepeat?:PurchaseRepeatEditor;onClose:()=>void;onSaved?:(executed:boolean,deferred?:boolean,waitingSale?:boolean)=>void}){
  const waitingRepeat=purchaseRepeat?.preset?.afterSale;
  // Product decision pending: keep the current selection rule and make the
  // resulting account/environment explicit before saving.
  const [environment,setEnvironment]=useState<Environment>(()=>purchaseRepeat?.environment??preset?.environment??template?.environment??(settings?.availableModes.real?'real':'demo'));
  const currentAccount=settings?.environment??'demo';
  const [account,setAccount]=useState<Dashboard>();const [accountError,setAccountError]=useState('');const [marketReadError,setMarketReadError]=useState('');const [priceReadError,setPriceReadError]=useState('');
  const [fieldErrors,setFieldErrors]=useState<Record<string,string>>({});
  const formRef=useRef<HTMLFormElement>(null);
  const available=account?.available;const balance=account?.usdtTotal;
  const [config,setConfig]=useState<BotConfig>(()=>{const value=preset?structuredClone(waitingRepeat?{...waitingRepeat.config,scheduledLocal:preset.config.scheduledLocal}:preset.config):template?structuredClone(template.config):structuredClone(kind==='repeat'?repeatDefaultConfig:defaultConfig);if(purchaseRepeat)value.symbol=purchaseRepeat.symbol;if(value.scheduledLocal)value.scheduledLocal=configuredStart(value.scheduledLocal);if(value.loop)value.cancelDropPercent=undefined;value.reservePercent=0;if(value.activationMode==='none')value.activationValue=0;return value;});const [sortOrder,setSortOrder]=useState(preset?.sortOrder??template?.sortOrder??1);const [symbols,setSymbols]=useState<SymbolInfo[]>([]);const [current,setCurrent]=useState<string>();const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [requestId]=useState(()=>preset?.id??crypto.randomUUID());const [persisted,setPersisted]=useState(!!preset);const [revision,setRevision]=useState<number>(()=>preset?.revision??0);const [confirmedVersion,setConfirmedVersion]=useState<string|undefined>(()=>preset?.updatedAt);const [conflict,setConflict]=useState<PresetConflictState>();const [generalMinutes,setGeneralMinutes]=useState(preset?.config.cancelAfterMinutes??template?.config.cancelAfterMinutes??((preset?.config.loop??template?.config.loop??(kind==='repeat'))?240:120));
  const [afterSaleMode,setAfterSaleMode]=useState(!!(preset?.afterSalePositionId||preset?.afterSaleExternal)),[afterSalePositionId,setAfterSalePositionId]=useState(preset?.afterSalePositionId??'');
  const [externalAfterSale,setExternalAfterSale]=useState<ExternalSaleSource|null>(preset?.afterSaleExternal??null);
  const change=<K extends keyof BotConfig>(key:K,value:BotConfig[K])=>{setConfig(c=>({...c,[key]:value}));setError('');setFieldErrors(previous=>{if(!(key in previous))return previous;const next={...previous};delete next[key];return next;});};
  useEffect(()=>{setFieldErrors({});},[config]);
  useEffect(()=>{
    let alive=true,reading=false,readingSymbols=false,symbolsLoaded=false;setAccount(undefined);setAccountError('');setSymbols([]);setError('');setMarketReadError('');
    const loadSymbols=async()=>{if(readingSymbols||symbolsLoaded)return;readingSymbols=true;try{let warning:string|undefined;const result=await api<SymbolInfo[]>(`/symbols?environment=${environment}`,undefined,'GET',value=>{warning=value;});if(alive){setSymbols(result);symbolsLoaded=!warning;setMarketReadError(warning??'');}}catch(error){if(alive)setMarketReadError((error as Error).message);}finally{readingSymbols=false;}};
    void loadSymbols();const symbolsTimer=setInterval(()=>void loadSymbols(),10_000);
    const loadAccount=async()=>{if(reading)return;reading=true;try{const dashboard=await api<Dashboard>(`/dashboard?environment=${environment}&summary=1`);if(alive){setAccount(dashboard);setAccountError('');}}catch(error){if(alive)setAccountError((error as Error).message);}finally{reading=false;}};
    void loadAccount();const timer=setInterval(()=>void loadAccount(),5000);
    return()=>{alive=false;clearInterval(timer);clearInterval(symbolsTimer);};
  },[environment]);
  useEffect(()=>{let alive=true,reading=false;setCurrent(undefined);setPriceReadError('');const symbol=normalizeSymbol(config.symbol);if(!symbols.some(info=>info.symbol===symbol))return;
    const read=async()=>{if(reading)return;reading=true;try{const result=await api<{price:string}>(`/price/${symbol}?environment=${environment}`);if(alive){setCurrent(result.price);setPriceReadError('');}}catch(error){if(alive)setPriceReadError((error as Error).message);}finally{reading=false;}};
    const delay=setTimeout(()=>void read(),500),timer=setInterval(()=>void read(),10_000);return()=>{alive=false;clearTimeout(delay);clearInterval(timer);};},[config.symbol,environment,symbols]);
  const dialogRef=useDialogFocus(onClose,busy);
  const fallback=hasCapitalFallback(config);
  const target=config.capitalMode==='amount'?config.capital:balance!==undefined?Number(balance)*config.capital/100:undefined;
  const projected=fallback&&balance!==undefined&&available!==undefined&&Number.isFinite(config.capital)&&Number.isFinite(config.capitalFallbackPercent)
    ?entryBudget(config,available,balance).toNumber():undefined;
  const info=symbols.find(s=>s.symbol===normalizeSymbol(config.symbol));
  const buyRange=trailingRange(info,'BUY'),sellRange=trailingRange(info,'SELL');
  const marketErrors=info?configMarketErrors(config,info):[];
  const invalidMarket=!/^[A-Z0-9]+USDT$/.test(normalizeSymbol(config.symbol))||symbols.length>0&&!info||marketErrors.length>0;
  const fieldError=(key:string)=>fieldErrors[key]?<small id={`error-${key}`} className="field-error negative" role="alert">{fieldErrors[key]}</small>:null;
  function focusField(field:string){
    requestAnimationFrame(()=>{
      const form=formRef.current;if(!form)return;
      const target=form.querySelector<HTMLElement>(`[data-field="${field}"]`);
      target?.focus({preventScroll:true});target?.scrollIntoView({block:'center',inline:'nearest'});
    });
  }
  function validateFields(){
    const issues:Array<{field:string;message:string}>=[]=[];
    const add=(field:string,message:string)=>{if(!issues.some(issue=>issue.field===field))issues.push({field,message});};
    if(invalidMarket||!/^[A-Za-z0-9_]+$/.test(config.symbol.trim()))add('symbol',marketErrors.join('; ')||'Selecciona una moneda válida de Binance Spot USDT');
    if(environment==='real'&&!settings?.availableModes.real)add('environment','La cuenta Real no está disponible');
    for(const issue of robotConfigIssues(config,{pursuitOnly:config.pursuitOnly,fallback:config.capitalMode==='amount'&&fallback}))add(issue.field,issue.message);
    if(!Number.isFinite(sortOrder)||!Number.isInteger(sortOrder)||sortOrder<ROBOT_CONFIG_LIMITS.sortOrder.min||sortOrder>ROBOT_CONFIG_LIMITS.sortOrder.max)add('sortOrder','El número para ordenar debe ser un entero válido');
    if(config.scheduledLocal!==undefined&&!isValidChileTime(configuredStart(config.scheduledLocal)??''))add('scheduledLocal','Indica una hora de Chile válida');
    if(config.sellPercent<100&&!config.partialConfirmed)add('partialConfirmed','Confirma la venta parcial para continuar');
    if(!purchaseRepeat&&config.loop&&afterSaleMode&&!afterSalePositionId&&(!externalAfterSale?.buyOrderId||!externalAfterSale.exitOrderId))add('afterSale','Selecciona la compra manual que debe venderse antes de iniciar');
    return issues;
  }
  const numeric=(key:'capital'|'entryTrailingPercent'|'activationValue'|'exitPercent'|'sellPercent',label:string,suffix:string,min=0,max?:number,step:number|'any'='any',hint?:string)=><label className="field">{label}<span className="input-wrap"><NumericInput id={`robot-${key}`} data-field={key} aria-invalid={!!fieldErrors[key]} aria-describedby={[hint?`range-${key}`:undefined,fieldErrors[key]?`error-${key}`:undefined].filter(Boolean).join(' ')||undefined} required value={Number.isFinite(config[key])?config[key]:''} min={min} max={max} step={step} onChange={e=>change(key,e.target.value===''?NaN:Number(e.target.value))}/><span>{suffix}</span></span>{hint&&<small id={`range-${key}`} className="hint">{hint}</small>}{fieldError(key)}</label>;
  async function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();const execute=!purchaseRepeat&&(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='execute';
    if(execute&&pendingActivations().some(operation=>operation.rows.some(row=>row.presetId===requestId))){
      setError(new ActivationReceiptPending().message);return;
    }
    const issues=validateFields();
    if(issues.length){
      const first=issues[0];setFieldErrors(Object.fromEntries(issues.map(issue=>[issue.field,issue.message])));setError(first.message);focusField(first.field);return;
    }
    setFieldErrors({});
    const form=formRef.current;
    if(form&&!form.checkValidity()){
      const first=form.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input:invalid, select:invalid, textarea:invalid');
      const field=first?.getAttribute('data-field')??first?.id;
      const message=first?.validationMessage||'Revisa los campos marcados.';
      if(field)setFieldErrors({[field]:message});setError(message);
      requestAnimationFrame(()=>{first?.focus({preventScroll:true});first?.scrollIntoView({block:'center'});first?.reportValidity();});return;
    }
    if(waitingRepeat&&!confirmExecution([{config,environment}],false,true))return;
    setBusy(true);setError('');setConflict(undefined);let saved=false,draft:PresetDraft|undefined;
    try{
      const source:Pick<PresetDraft,'afterSalePositionId'|'afterSaleExternal'>=purchaseRepeat?{}:{
        afterSalePositionId:config.loop&&afterSaleMode&&afterSalePositionId?afterSalePositionId:null,
        ...(config.loop&&afterSaleMode&&!afterSalePositionId&&externalAfterSale?{afterSaleExternal:externalAfterSale}:preset?.afterSaleExternal?{afterSaleExternal:null}:{}),
      };
      const requestPayload={sortOrder,environment,...source,config:{...config,...(!purchaseRepeat&&config.loop&&afterSaleMode?{scheduledLocal:undefined}:{}),reservePercent:0,symbol:normalizeSymbol(config.symbol)}};
      const payload=persisted?{revision,...requestPayload}:requestPayload;
      draft={environment,sortOrder,config:requestPayload.config,afterSalePositionId:requestPayload.afterSalePositionId??undefined,afterSaleExternal:requestPayload.afterSaleExternal??undefined};
      const path=persisted?`/presets/${requestId}`:'/presets';
      const query=new URLSearchParams();
      if(purchaseRepeat)query.set('manualSaleDraft','true');
      if(waitingRepeat){
        query.set('waitingActivationId',waitingRepeat.activationId);
        const version=confirmedVersion??preset?.updatedAt;
        if(environment==='real'&&version){
          query.set('confirmedVersion',version);
          const proposal=await api<{id:string}>('/after-sale/prepare',{kind:'updateWaiting',presetId:requestId,waitingActivationId:waitingRepeat.activationId,config:requestPayload.config,confirmedVersion:version});
          query.set('proposalId',proposal.id);
        }
      }
      const queryString=query.toString();
      const result=await api<RobotPreset&{validationDeferred?:boolean}>(path+(queryString?'?'+queryString:''),persisted?payload:{id:requestId,preset:payload},persisted?'PUT':'POST');
      saved=true;setPersisted(true);
      if(typeof result.revision==='number')setRevision(result.revision);
      setConfirmedVersion(result.updatedAt);
      if(purchaseRepeat){purchaseRepeat.onSaved({...result,changes:{}});return;}
      const selection={ids:[requestId],...(environment==='real'?{confirmedReal:{[requestId]:result.updatedAt}}:{})};
      const proposalId=execute?await prepareAndConfirmActivation(selection):undefined;
      if(proposalId===null){onSaved?.(false,result.validationDeferred);return;}
      const receipt=execute?await submitActivation(selection,[{id:requestId,environment,config}],proposalId):undefined;
      const row=receipt?.rows.find(item=>item.presetId===requestId);
      if(receipt&&(!row||row.state==='rejected')){
        setError('La configuración quedó guardada. '+(row?.reason??'La solicitud se cerró sin activar el robot.'));
        return;
      }
      onSaved?.(execute,result?.validationDeferred,row?.state==='waitingSale');
    }catch(error){
      const message=(error as Error).message;
      const code=(error as {code?:unknown}).code;
      const staleWaitingReal=!saved&&!!waitingRepeat&&environment==='real'&&code==='REAL_CONFIRMATION_REQUIRED';
      if((isPresetConflict(error)||staleWaitingReal)&&draft){
        const next=await buildPresetConflict(requestId,draft,message);
        if(!staleWaitingReal||(next.saved&&next.saved.updatedAt!==confirmedVersion)){
          setError(message);setConflict(next);return;
        }
      }
      setError(`${saved?'La configuración quedó guardada. ':''}${message}`);
    }finally{setBusy(false);}
  }
  function applySavedPreset(saved:RobotPresetView){
    const next=structuredClone(saved.config);
    if(next.scheduledLocal)next.scheduledLocal=configuredStart(next.scheduledLocal);
    if(next.loop)next.cancelDropPercent=undefined;
    next.reservePercent=0;
    if(next.activationMode==='none')next.activationValue=0;
    if(purchaseRepeat)next.symbol=purchaseRepeat.symbol;
    setConfig(next);
    setSortOrder(saved.sortOrder);
    setEnvironment(saved.environment);
    setAfterSaleMode(!!(saved.afterSalePositionId||saved.afterSaleExternal));
    setAfterSalePositionId(saved.afterSalePositionId??'');
    setExternalAfterSale(saved.afterSaleExternal??null);
    setGeneralMinutes(saved.config.cancelAfterMinutes??generalMinutes);
    setRevision(saved.revision??0);
    setConfirmedVersion(saved.updatedAt);
    setPersisted(true);
    setConflict(undefined);
    setError('');
    setFieldErrors({});
  }
  async function reloadSavedConfiguration(){
    setBusy(true);setError('');
    try{
      const state=await api<{presets?:RobotPresetView[]}>('/presets/state');
      const saved=state?.presets?.find(item=>item.id===requestId);
      if(!saved)throw new Error('La configuración guardada ya no está disponible. Cierra y vuelve a abrir el editor.');
      applySavedPreset(saved);
    }catch(error){setError((error as Error).message);}
    finally{setBusy(false);}
  }
  return <div className="modal-backdrop"><section ref={dialogRef} tabIndex={-1} className="robot-modal compact-robot-modal" role="dialog" aria-modal="true" aria-labelledby="robot-title"><div className="modal-heading"><div><div className="eyebrow">CONFIGURACIÓN REUTILIZABLE</div><h2 id="robot-title">{preset?(config.loop?'Configurar robot de repetición':'Configurar robot normal'):(template?.id?(config.loop?'Replicar robot de repetición':'Replicar robot normal'):(config.loop?'Nuevo robot de repetición':'Nuevo robot normal'))}</h2></div><button className="icon-button" type="button" aria-label="Cerrar" disabled={busy} onClick={onClose}><Icon name="close"/></button></div><form ref={formRef} onSubmit={submit} noValidate><FormNavigation loop={!!config.loop} real={environment==='real'}/><fieldset className="modal-body" disabled={busy}><div className="environment-context" role="status" aria-label="Cuenta mostrada y entorno del robot"><strong>Cuenta mostrada: {environmentName[currentAccount]}</strong><strong>Entorno del robot: {environmentName[environment]}</strong><p>{preset?'Se actualizará únicamente este robot guardado en '+environmentName[environment]+'.':template?.id?'Se creará una copia nueva en '+environmentName[environment]+'.':'Se creará un robot nuevo en '+environmentName[environment]+'.'} {environment!==currentAccount?`La cuenta mostrada (${environmentName[currentAccount]}) no cambiará; este robot conservará ${environmentName[environment]}.`:'La cuenta mostrada no cambiará al guardar.'} No se modifica ningún otro robot.</p></div>{error&&<Alert>{error}</Alert>}{conflict&&<section className="preset-conflict" role="region" aria-label="Conflicto de configuración"><strong>La configuración guardada cambió. Tu borrador se conserva sin cambios.</strong>{conflict.differences.length>0?<><p className="hint">Campos distintos entre tu borrador y la versión guardada:</p><ul>{conflict.differences.map(item=><li key={item.field}><span>{item.label}: </span>borrador <b>{item.draft}</b> · guardado <b>{item.saved}</b></li>)}</ul></>:<p className="hint">Recarga la versión guardada para revisar los cambios antes de volver a guardar.</p>}<button type="button" className="button secondary" disabled={busy} onClick={()=>void reloadSavedConfiguration()}>Recargar configuración guardada</button></section>}{marketReadError&&<p className="hint" role="status">No se pudieron consultar los pares y límites de Binance: {marketReadError}. Se reintentará automáticamente. Puedes guardar; los límites se comprobarán antes de ejecutar una compra.</p>}{priceReadError&&<p className="hint" role="status">No se pudo actualizar el precio: {priceReadError}. Se reintentará automáticamente.</p>}{accountError&&<p className="hint" role="status">No se pudo actualizar el saldo: {accountError}. Se reintentará automáticamente. Puedes guardar la configuración; el saldo se comprobará al ejecutar.</p>}
  <section className="form-section compact-basics"><h3>Robot y capital</h3>{template?.id&&<p className="hint">Copia de <strong>{template.config.symbol}</strong>. Elige otra moneda para crear un nuevo robot.</p>}<div className="compact-fields">
<label className="field">Par Spot USDT<input id="robot-symbol" data-field="symbol" aria-invalid={!!fieldErrors.symbol} aria-describedby={fieldErrors.symbol?'error-symbol':undefined} list="spot-symbols" value={config.symbol} pattern="[A-Za-z0-9_]+" disabled={!!preset||!!purchaseRepeat} onChange={e=>change('symbol',e.target.value.toUpperCase())} onBlur={e=>change('symbol',normalizeSymbol(e.target.value))} required placeholder="BTC, BTCUSDT o BTC_USDT"/><datalist id="spot-symbols">{symbols.map(s=><option key={s.symbol} value={s.symbol}/>)}</datalist>{fieldError('symbol')}</label><label className="field">Prueba o compra real<select data-field="environment" aria-invalid={!!fieldErrors.environment} aria-describedby={fieldErrors.environment?'error-environment':undefined} disabled={!!purchaseRepeat} value={environment} onChange={e=>{setEnvironment(e.target.value as Environment);}}><option value="demo">Prueba local · sin órdenes a Binance</option><option value="testnet" disabled={!settings?.availableModes.testnet}>Prueba Binance Testnet · fondos ficticios</option><option value="real" disabled={!settings?.availableModes.real}>Compra real · Binance Real</option></select>{fieldError('environment')}</label><div className="field capital-control"><label htmlFor="robot-capital">{config.capitalMode==='amount'?'Monto de referencia':'Porcentaje del saldo Spot'}</label><div className="capital-input"><NumericInput id="robot-capital" data-field="capital" aria-invalid={!!fieldErrors.capital} aria-describedby={fieldErrors.capital?'error-capital':undefined} required min="0.01" max={config.capitalMode==='percent'?100:undefined} step="any" value={Number.isFinite(config.capital)?config.capital:''} onChange={e=>change('capital',e.target.value===''?NaN:Number(e.target.value))}/><select aria-label="Unidad del capital" value={config.capitalMode} onChange={e=>{const mode=e.target.value as BotConfig['capitalMode'];setConfig(previous=>({...previous,capitalMode:mode,capitalFallbackPercent:mode==='amount'?previous.capitalFallbackPercent:undefined}));setError('');}}><option value="amount">USDT</option><option value="percent">%</option></select></div>{fieldError('capital')}</div><label className="field">Número para ordenar<NumericInput data-field="sortOrder" aria-invalid={!!fieldErrors.sortOrder} aria-describedby={fieldErrors.sortOrder?'error-sortOrder':undefined} required step="1" value={sortOrder} onChange={e=>setSortOrder(Number(e.target.value))}/>{fieldError('sortOrder')}</label></div><div className="compact-account-summary"><span>ID: <strong>{presetIdentity(config)}</strong></span><span>Precio actual <strong>{money(current)}</strong></span><span>Disponible <strong>{money(available)}</strong></span><span>Capital solicitado <strong>{money(target)}</strong></span>{projected!==undefined&&projected!==target&&<span>Capital estimado con respaldo <strong>{money(projected)}</strong></span>}<CoinLink stats={false} symbol={normalizeSymbol(config.symbol)}/></div>{config.capitalMode==='amount'&&<div className="capital-fallback"><CheckboxLabel><input type="checkbox" checked={fallback} onChange={e=>change('capitalFallbackPercent',e.target.checked?DEFAULT_CAPITAL_FALLBACK_PERCENT:undefined)}/>Usar porcentaje si falta saldo</CheckboxLabel>{fallback&&<><label className="field">Porcentaje de respaldo (%)<NumericInput data-field="capitalFallbackPercent" aria-invalid={!!fieldErrors.capitalFallbackPercent} aria-describedby={fieldErrors.capitalFallbackPercent?'error-capitalFallbackPercent':undefined} required min="0.01" max="100" step="any" value={Number.isFinite(config.capitalFallbackPercent)?config.capitalFallbackPercent:''} onChange={e=>change('capitalFallbackPercent',e.target.value===''?NaN:Number(e.target.value))}/>{fieldError('capitalFallbackPercent')}</label><p className="hint">Si el monto fijo supera el saldo libre al enviar la compra, se usa este porcentaje del saldo Spot total en USDT, hasta el límite del saldo libre.</p></>}</div>}</section>
  <section className="form-section compact-execution"><h3>Inicio y límites</h3><div className="compact-fields execution-fields">{purchaseRepeat?<p className="hint">{waitingRepeat?'Los cambios se aplicarán cuando se confirme la venta completa.':'Esta repetición esperará la venta completa cuando confirmes la protección de la compra manual.'}</p>:<><div className="field schedule-control"><span>Cuándo iniciar</span><div className="segmented schedule-mode"><button type="button" className={!afterSaleMode&&!config.scheduledLocal?'selected':''} onClick={()=>{setAfterSaleMode(false);change('scheduledLocal',undefined);}}>Ahora</button><button type="button" className={!afterSaleMode&&config.scheduledLocal?'selected':''} onClick={()=>{setAfterSaleMode(false);change('scheduledLocal',DEFAULT_CHILE_START_TIME);}}>Programar inicio</button>{config.loop&&<button type="button" disabled={executionActive} className={afterSaleMode?'selected':''} onClick={()=>{setAfterSaleMode(true);change('scheduledLocal',undefined);}}>Al vender compra manual</button>}</div></div><label className="field">Hora de Chile<input data-field="scheduledLocal" aria-invalid={!!fieldErrors.scheduledLocal} aria-describedby={fieldErrors.scheduledLocal?'error-scheduledLocal':undefined} type="time" required={!!config.scheduledLocal} disabled={!config.scheduledLocal} step="1" value={configuredStart(config.scheduledLocal)??DEFAULT_CHILE_START_TIME} onChange={e=>change('scheduledLocal',e.target.value)}/>{fieldError('scheduledLocal')}</label></>}<div className="field deadline-control"><div className="deadline-label"><input type="checkbox" aria-label="Usar plazo general" checked={config.cancelAfterMinutes!==undefined} onChange={e=>change('cancelAfterMinutes',e.target.checked?generalMinutes:undefined)}/><label htmlFor="robot-general-minutes">Plazo general (minutos)</label></div><NumericInput id="robot-general-minutes" data-field="cancelAfterMinutes" aria-invalid={!!fieldErrors.cancelAfterMinutes} aria-describedby={fieldErrors.cancelAfterMinutes?'error-cancelAfterMinutes':undefined} disabled={config.cancelAfterMinutes===undefined} required={config.cancelAfterMinutes!==undefined} min="1" max="525600" step="1" value={Number.isFinite(generalMinutes)?generalMinutes:''} onChange={e=>{const minutes=e.target.value===''?NaN:Number(e.target.value);setGeneralMinutes(minutes);change('cancelAfterMinutes',minutes);}}/>{fieldError('cancelAfterMinutes')}</div>{numeric('sellPercent','Posición a vender','%',0.01,100)}</div><p className="hint execution-explanation">El plazo cuenta desde el inicio real y no se reinicia. Si vence después de comprar, conserva la salida en Binance.</p>{config.sellPercent<100&&<div className="partial-warning"><strong>Una parte quedará sin administrar</strong><p>La salida venderá el {fmt(config.sellPercent,0)}%. El {fmt(100-config.sellPercent,0)}% restante permanecerá en tu cuenta y este robot no lo administrará.</p><CheckboxLabel><input type="checkbox" data-field="partialConfirmed" aria-invalid={!!fieldErrors.partialConfirmed} aria-describedby={fieldErrors.partialConfirmed?'error-partialConfirmed':undefined} required checked={config.partialConfirmed} onChange={e=>change('partialConfirmed',e.target.checked)}/>Confirmo esta venta parcial</CheckboxLabel>{fieldError('partialConfirmed')}</div>}</section>
  {!purchaseRepeat&&config.loop&&afterSaleMode&&<section className="form-section" data-field="afterSale" tabIndex={-1} aria-invalid={!!fieldErrors.afterSale}><h3>Iniciar repetición después de la venta</h3><RepeatSaleSourceFields symbol={config.symbol} environment={environment} positionId={afterSalePositionId} external={externalAfterSale} onExternalChange={setExternalAfterSale} disabled={executionActive} onChange={setAfterSalePositionId}/>{fieldError('afterSale')}</section>}
  <section className="form-section compact-strategy" aria-labelledby="robot-conditions-heading"><h3 id="robot-conditions-heading">Condiciones de entrada</h3><div className={`compact-fields strategy-fields ${config.loop?'repeat-strategy':''}`}>
    <fieldset className="primary-entry-fields" disabled={!!config.pursuitOnly}>{numeric('entryTrailingPercent','Trailing BUY nativo','%',buyRange?.min,buyRange?.max,0.01,buyRange?rangeHint(buyRange):undefined)}
    <ActivationStrengthFields config={config} info={info} onChange={patch=>{setConfig(current=>({...current,...patch}));setError('');}}/>
    </fieldset>
  </div><ActivationStrengthHelp/>{marketErrors.length>0&&<p className="hint negative" role="status">{marketErrors.join(' · ')}</p>}</section>
  {!config.loop&&<section className="form-section"><h3>Espera de inicio desde el open</h3><StartDelayFields config={config} onChange={patch=>{setConfig(c=>({...c,...patch}));setError('');}}/></section>}
  {config.loop&&<section className="form-section compact-repeat"><h3>Repetición y límites</h3><RepeatSettingsFields config={config} environment={environment} onChange={patch=>{setConfig(c=>({...c,...patch}));setError('');}}/></section>}
  <div className="followup-options"><FollowupFields config={config} kind="pursuit" info={info} onChange={patch=>{setConfig(current=>({...current,...patch}));setError('');}}/></div>
  <PullbackFields config={config} info={info} onChange={patch=>{setConfig(c=>({...c,...patch}));setError('');}}/>
  <section className="form-section compact-exit" aria-labelledby="robot-exit-heading"><h3 id="robot-exit-heading">Salida y protección</h3><div className="compact-fields exit-fields"><div className="field exit-control"><label htmlFor="robot-exit-percent">{config.exitMode==='stop'?'Stop Loss (%)':'Trailing SELL (%)'}</label><div className="exit-input"><NumericInput id="robot-exit-percent" data-field="exitPercent" aria-invalid={!!fieldErrors.exitPercent} aria-describedby={fieldErrors.exitPercent?'error-exitPercent':undefined} required min={config.exitMode==='trailing'?sellRange?.min:0.01} max={config.exitMode==='trailing'?sellRange?.max:99.99} step={config.exitMode==='trailing'?0.01:'any'} value={Number.isFinite(config.exitPercent)?config.exitPercent:''} onChange={e=>change('exitPercent',e.target.value===''?NaN:Number(e.target.value))}/><select aria-label="Tipo de salida" value={config.exitMode} onChange={e=>change('exitMode',e.target.value as 'stop'|'trailing')}><option value="trailing">Trailing SELL</option><option value="stop">Stop Loss</option></select></div>{config.exitMode==='trailing'&&sellRange&&<small className="hint">{rangeHint(sellRange)}</small>}{fieldError('exitPercent')}</div></div><StopProtectionFields config={config} profiles={settings?.stopProtectionProfiles??[]} onChange={profile=>change('stopProtection',profile)}/></section>
  <RobotSummary config={config} environment={environment} afterSale={!!purchaseRepeat||!!config.loop&&afterSaleMode}/>
  <details className="form-help"><summary>Ayuda sobre la entrada, los plazos y el capital</summary><div className="form-help-grid"><p>Activation Price: 0 = sin activación. En porcentaje, activa por encima del precio al iniciar cada intento; en USDT, debe superar el precio al enviar la entrada.</p><p>La cancelación por caída se mide desde el precio inicial y solo se aplica si el robot normal aún no compró. Con 100 USDT y 3%, cancela al observar 97 USDT o menos.</p><p>La hora de Chile se reutiliza diariamente; Play programa para hoy. Mantén el equipo y el servicio encendidos. Si la hora ya pasó, debes elegir una futura.</p><p>El monto es una referencia: Binance compra a mercado y puede gastar más. El saldo, el precio y los límites se comprueban antes de comprar. Guardar permite activar después con Play.</p><p>El plazo general incluye la persecución, los intentos y la espera entre compras. Al vencer, detiene nuevas compras y conserva una salida ya alojada en Binance.</p>{config.loop&&<p>Después de vender, repite con los mismos parámetros. El plazo por intento solo limita la espera previa de caída. Enviar la BUY desactiva ese plazo: Activation Price, compra y venta pueden ocurrir después. Un reinicio sin enviar compra no consume cupo.</p>}</div></details>
  </fieldset><div className="modal-footer">{executionActive&&<p className="hint">Este robot ya está en ejecución. Puedes guardar cambios; detén su ejecución antes de otro Play.</p>}<button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancelar</button><button className="button primary" disabled={busy}>{busy?'Guardando…':waitingRepeat?'Guardar cambios':purchaseRepeat?'Guardar y seleccionar':'Guardar configuración'}<Icon name="arrow" size={17}/></button>{!purchaseRepeat&&<button type="submit" value="execute" className={environment==='real'?'button execute-real':'button secondary'} disabled={busy||executionActive||!!preset?.activeRun||!!preset?.loopEnabled}>{environment==='real'?'Guardar y ejecutar en REAL':'Guardar y ejecutar'}<Icon name="arrow" size={17}/></button>}</div></form></section></div>;
}
