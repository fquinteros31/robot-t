import { CheckboxLabel } from './CheckboxLabel';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { canSetManualStop, expandProtectionTiers, lockedProtectionTier, manualStopChangeSchema, nextProtectionTier, stopProtectionProfileSchema, trailingFloor, type ManualStopChange, type PositionProfileSelection, type StopProtectionProfile, type UnprotectedHolding } from '../shared/stop-protection';
import { ProtectionTierTable } from './ProtectionTierTable';
import type { Bot, BotConfig, Environment, Order, RobotPresetView, ManualProtectionResult } from '../shared/types';
import { RepeatAfterSale } from './RepeatAfterSale';
import { confirmExecution } from './confirmExecution';
import { openPositionValuation } from '../shared/open-pnl';
import { canRemovePositionTracking } from '../shared/execution-state';
import { normalizeSymbol } from '../shared/symbol';
import { api } from './api';
import { NumericInput } from './NumericInput';
import { CoinLink } from './CoinLink';
import { displayExactPrice, displayPercent, displayPrice, displayQuantity, displayUsdt } from './format-number';
import { startVisualPolling } from './visual-polling';
import { useDialogFocus } from './useDialogFocus';
import { UnprotectedSpotHoldings } from './UnprotectedSpotHoldings';
import { ProtectionActivityPanel, type useProtectionActivity } from './ProtectionActivity';
import Decimal from 'decimal.js';
import { purchasePnlPercent, purchaseStopPrice, remainingOrderQty, validateInitialStop } from '../shared/manual-stop';
import { StatusMessage } from './ui-common';
import { currentProfileScope } from './profile-scope';

export interface HeldPositionsVersion { profile: string; version: string }
export type VersionedPositionsDecision =
  | { action: 'keep'; held: HeldPositionsVersion }
  | { action: 'replace'; held: HeldPositionsVersion | undefined; positions: Bot[] }
  | { action: 'reload'; held: undefined };

export function versionedPositionsPath(held: HeldPositionsVersion | undefined, profile: string): string {
  const base = '/stop-protection/positions?view=versioned';
  return held && held.profile === profile ? `${base}&since=${encodeURIComponent(held.version)}` : base;
}

/**
 * Decisión ante una respuesta versionada de posiciones. Sin filas solo se
 * conserva lo retenido con la misma versión y el mismo perfil (sin tocar el
 * estado: la antigüedad del precio sigue su curso). Una lista presente,
 * aunque esté vacía, reemplaza las filas. La API anterior envía una lista
 * directa sin versión. Sin filas con versión desconocida o de otro perfil,
 * se solicita la lista completa.
 */
export function applyVersionedPositions(
  held: HeldPositionsVersion | undefined,
  profile: string,
  result: unknown,
): VersionedPositionsDecision {
  if (Array.isArray(result)) {
    if (!result.every(row => typeof row?.id === 'string' && typeof row.environment === 'string' &&
      Object.hasOwn(envNames, row.environment) && typeof row.status === 'string' && typeof row.config?.symbol === 'string')) {
      return { action: 'reload', held: undefined };
    }
    return { action: 'replace', held: undefined, positions: result };
  }
  if (!result || typeof result !== 'object') return { action: 'reload', held: undefined };
  const version = (result as { version?: unknown }).version;
  if (typeof version !== 'string' || version.length < 1 || version.length > 256) return { action: 'reload', held: undefined };
  const positions = (result as { positions?: unknown }).positions;
  if (positions !== undefined) {
    if (!Array.isArray(positions)) return { action: 'reload', held: undefined };
    return { action: 'replace', held: { profile, version }, positions: positions as Bot[] };
  }
  if (held && held.profile === profile && held.version === version) return { action: 'keep', held };
  return { action: 'reload', held: undefined };
}

const envNames:Record<Environment,string>={demo:'Prueba local',testnet:'Binance Testnet',real:'Binance Real'};
const working=(order?:Order)=>!!order&&['NEW','PARTIALLY_FILLED'].includes(order.status);
interface Choices {buys:{orderId:number;time:number;quantity:string;netQuantity?:string;cost:string;tracking?:'active'|'finished'|'archived';archivedExitId?:number;archivedQuantityUpperBound?:string;archivedGrossQuantityUpperBound?:string;archivedSellPercent?:number}[];exits:Order[];coinProfile?:StopProtectionProfile;quantityStep?:string;}
const replaceableExit=(order:Order)=>order.status==='NEW'&&Number(order.executedQty)===0;
const availableBuy=(buy:Choices['buys'][number])=>buy.tracking!=='active'&&buy.tracking!=='finished';
const buyTrackingLabel={active:'En seguimiento',finished:'Ejecución finalizada',archived:'Seguimiento archivado'};
const readableTime=(at:number)=>new Date(at).toLocaleString('es-CL',{timeZone:'America/Santiago'});
const value=(raw:string|number,digits=2)=>displayPercent(raw,digits);
const trailingDistance=(bot:Bot)=>Number(bot.exitOrder?.trailingDelta??bot.exitParams?.trailingDelta??0)/100;

function positionStop(bot:Bot){
  const order=bot.exitOrder;
  if(!order||!working(order)||!bot.averageBuyPrice)return;
  const trailing=trailingDistance(bot);
  const peak=bot.stopProtection?.trailingPeak;
  try{
    const level=trailing>0
      ? peak&&peak.orderId===order.orderId&&peak.startedAt===order.trailingTime&&
        (bot.environment==='demo'||peak.historyThrough!==undefined)?trailingFloor(peak.high,trailing).toFixed():undefined
      : order.stopPrice;
    if(level)return {level,percent:Number(purchasePnlPercent(bot.averageBuyPrice,level)),estimated:trailing>0};
  }catch{/* An unavailable stop level stays blank. */}
}
type PositionRow={bot:Bot;valuation:ReturnType<typeof openPositionValuation>;stop:ReturnType<typeof positionStop>;status:string;currentTier:number};
const positionColumns:{key:string;label:string;get:(row:PositionRow)=>string|number|undefined}[]=[
  {key:'symbol',label:'Posición',get:({bot})=>bot.config.symbol},
  {key:'percent',label:'P/L (%)',get:({valuation})=>valuation?.market&&Number(valuation.market.percent)},
  {key:'usdt',label:'P/L (USDT)',get:({valuation})=>valuation?.market&&Number(valuation.market.pnl)},
  {key:'stopPercent',label:'Stop desde compra (%)',get:({stop})=>stop?.percent},
  {key:'marketValue',label:'Valor de la posición (USDT)',get:({valuation})=>valuation?.market&&Number(valuation.market.value)},
  {key:'tier',label:'Máximo observado',get:({currentTier})=>currentTier},
  {key:'nextTier',label:'Próximo tramo',get:({bot})=>nextProtectionTier(bot)?.tier.rise},
  {key:'protection',label:'Protección confirmada',get:({bot})=>working(bot.exitOrder)?(bot.stopProtection?.applied??-1):undefined},
  {key:'loopPercent',label:'Repetición (%)',get:({bot})=>bot.config.loop?Number(bot.loopCumulativePnlPercent??0):undefined},
  {key:'loopUsdt',label:'Repetición (USDT)',get:({bot})=>bot.config.loop?Number(bot.loopCumulativePnlUsdt??0):undefined},
  {key:'loopLimits',label:'Límites',get:({bot})=>bot.config.loop?(bot.config.loopMaxBuys??Number.MAX_SAFE_INTEGER):undefined},
  {key:'status',label:'Estado',get:({status})=>status},
];
const bySymbol=(a:PositionRow,b:PositionRow)=>a.bot.config.symbol.localeCompare(b.bot.config.symbol)||
  a.bot.environment.localeCompare(b.bot.environment)||a.bot.id.localeCompare(b.bot.id);
const pausedPosition=(bot:Bot)=>bot.stopProtection?.paused||
  (bot.userStopRequested&&!bot.stopProtection?.resumedAfterStop?'Seguimiento detenido':undefined);
function positionRow(bot:Bot):PositionRow{
  const state=bot.stopProtection,stopped=pausedPosition(bot);
  const status=state?.pending||state?.recovering?'Protección pendiente':
    stopped?(bot.userStopRequested&&!state?.resumedAfterStop?'Detención solicitada':'Solo observación'):
    working(bot.exitOrder)?bot.manualSaleWatch?'Solo observación':'En seguimiento':'Salida por revisar';
  return {bot,valuation:openPositionValuation(bot),stop:positionStop(bot),status,currentTier:(state?.reached??-1)+1};
}

type SaveStop=(id:string,change:ManualStopChange)=>Promise<void>;
function ManualStopDialog({bot,stop,orderId,busy,onClose,onSave}:{bot:Bot;stop:PositionRow['stop'];orderId:number;busy:boolean;onClose:()=>void;onSave:SaveStop}){
  const trailing=trailingDistance(bot);
  const [mode,setMode]=useState<'stop'|'trailing'>(trailing>0?'trailing':'stop');
  const [fixed,setFixed]=useState(()=>stop?String(Number(stop.percent.toFixed(4))):'');
  const [delta,setDelta]=useState(()=>trailing>0?String(trailing):'');
  const [error,setError]=useState('');
  const dialogRef=useDialogFocus(onClose,busy);
  const changed=orderId!==bot.exitOrder?.orderId||!canSetManualStop(bot);
  const amount=mode==='stop'?fixed:delta;
  const parsed=manualStopChangeSchema.safeParse(mode==='stop'?{exitOrderId:orderId,mode,stopPercent:Number(amount)}:{exitOrderId:orderId,mode,trailingPercent:Number(amount)});
  const ready=amount.trim()!==''&&parsed.success;
  const level=ready&&mode==='stop'&&bot.averageBuyPrice?purchaseStopPrice(bot.averageBuyPrice,Number(amount)):undefined;
  async function submit(event:FormEvent){
    event.preventDefault();
    if(!ready||changed||busy)return;
    setError('');
    try{await onSave(bot.id,parsed.data);onClose();}
    catch(reason){setError((reason as Error).message);}
  }
  return createPortal(<div className="modal-backdrop manual-stop-backdrop">
    <section ref={dialogRef} tabIndex={-1} className="robot-modal manual-stop-dialog" role="dialog" aria-modal="true" aria-labelledby="manual-stop-title">
      <div className="modal-heading"><h2 id="manual-stop-title">Editar protección · {bot.config.symbol} ({envNames[bot.environment]})</h2><button type="button" className="icon-button" aria-label="Cerrar" disabled={busy} onClick={onClose}>×</button></div>
      <form onSubmit={submit}>
        <fieldset className="modal-body" disabled={busy}>
          <label className="field">Tipo de protección<select value={mode} onChange={e=>{setMode(e.target.value==='trailing'?'trailing':'stop');setError('');}}><option value="stop">Stop Loss</option><option value="trailing">Trailing Stop</option></select></label>
          <label className="field">{mode==='stop'?'Stop desde compra (%)':'Caída desde el máximo (%)'}<NumericInput value={amount} required min={mode==='stop'?'-99.9999':'0.01'} max={mode==='stop'?'10000':'99.99'} step={mode==='stop'?'any':'0.01'} onChange={e=>{(mode==='stop'?setFixed:setDelta)(e.target.value);setError('');}}/></label>
          {level&&<p className="hint">Stop solicitado a {displayExactPrice(level)} USDT. Binance ajustará el nivel al paso de precio del par.</p>}
          {mode==='trailing'&&<p className="hint">El nuevo trailing sigue su propio máximo desde que empieza a operar. Introduce un porcentaje positivo en pasos de 0,01 %.</p>}
          <p className="hint">El cambio reemplaza la venta activa por la misma cantidad. Los tramos siguientes solo lo reemplazarán si ofrecen un nivel de protección más alto.</p>
          {changed&&<p className="alert" role="status">La protección cambió. Vuelve a abrir el editor para ver el nivel vigente.</p>}
          {error&&<p className="alert" role="alert">{error}</p>}
        </fieldset>
        <div className="modal-footer"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancelar</button><button type="submit" className="button primary" disabled={busy||changed||!ready}>{busy?'Confirmando…':'Confirmar cambio'}</button></div>
      </form>
    </section>
  </div>,document.body);
}

function PositionStopCell({bot,stop,busy,onSave,confirming=false,editorOpen,onOpenEditor,onCloseEditor}:{bot:Bot;stop:PositionRow['stop'];busy:boolean;onSave:SaveStop;confirming?:boolean;editorOpen:boolean;onOpenEditor:()=>void;onCloseEditor:()=>void}){
  const price=Number(bot.price),fresh=price>0&&Date.now()-Date.parse(bot.priceUpdatedAt??'')<8000;
  const margin=stop&&fresh?(1-Number(stop.level)/price)*100:undefined;
  const state=bot.stopProtection;
  const tier=bot.config.stopProtection?.tiers[state?.applied??-1];
  const trailing=working(bot.exitOrder)?trailingDistance(bot):0;
  const fixedTarget=stop&&!stop.estimated&&tier?.mode==='stop'&&!bot.externalExit&&
    !state?.fallback&&state?.manualStopTier===undefined&&value(stop.percent)!==value(tier.gain)?tier.gain:undefined;
  return <td className="position-stop-level">
    <div className="position-stop-summary">
      {stop?<strong className={stop.percent<0?'negative':stop.percent>0?'positive':''}>{stop.percent>0?'+':''}{value(stop.percent)}%</strong>:'—'}
      {canSetManualStop(bot)&&<button type="button" className="icon-button" aria-label={`Editar stop de ${bot.config.symbol}`} title="Editar stop" disabled={busy} onClick={()=>onOpenEditor()}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m4 16 12-12 4 4L8 20H4zM14 6l4 4"/></svg>
      </button>}
    </div>
    {trailing>0&&<small title="El trailing sigue el máximo observado desde que se activó esta orden de venta.">Trailing SELL {displayPercent(trailing,0)}%{stop?.estimated?' · nivel estimado':
      (bot.exitOrder?.trailingTime??-1)>0?' · esperando historial del máximo':' · inicio del seguimiento sin confirmar'}</small>}
    {fixedTarget!==undefined&&<small title="El precio de la orden se ajusta al paso de precio del par">Objetivo del tramo {fixedTarget>0?'+':''}{displayPercent(fixedTarget,0)}%</small>}
    {margin!==undefined&&<small title="Caída desde el precio actual hasta el stop">{margin>0?`Margen ${value(margin)}%`:'Nivel del stop alcanzado'}</small>}
    {bot.stopProtection?.pending?.manualStopTier!==undefined&&<small>Confirmando ajuste…</small>}
    {confirming&&<small>Confirmando…</small>}
    {editorOpen&&bot.exitOrder&&<ManualStopDialog bot={bot} stop={stop} orderId={bot.exitOrder.orderId} busy={busy} onClose={onCloseEditor} onSave={onSave}/>}
  </td>;
}
function compareValues(a:string|number|undefined,b:string|number|undefined,direction:number){
  if(a===undefined)return b===undefined?0:1;
  if(b===undefined)return -1;
  return direction*(typeof a==='number'&&typeof b==='number'?a-b:String(a).localeCompare(String(b),'es'));
}

type PositionProfileChange=StopProtectionProfile|PositionProfileSelection;

function PositionProfileDialog({initial,position,profiles,busy,onClose,onSave}:{initial:Bot;position?:Bot;profiles:StopProtectionProfile[];busy:boolean;onClose:()=>void;onSave:(change:PositionProfileChange)=>Promise<void>}){
  const [draft,setDraft]=useState(()=>({...initial.config.stopProtection!,tiers:expandProtectionTiers(initial.config.stopProtection!.tiers)}));
  const [profileId,setProfileId]=useState('');
  const [error,setError]=useState('');
  const dialogRef=useDialogFocus(onClose,busy);
  const changed=position?.config.stopProtection?.id!==draft.id;
  const pending=!!(position?.stopProtection?.pending||position?.stopProtection?.recovering);
  const selected=profiles.find(profile=>profile.id===profileId);
  const canSelect=position?.status==='MONITORING_ONLY'&&working(position.exitOrder)&&!position.manualSaleWatch;
  const canSave=!busy&&!changed&&!pending&&(!profileId||!!selected&&canSelect);
  async function save(event:FormEvent){
    event.preventDefault();
    if(!canSave)return;
    const validated=profileId?undefined:stopProtectionProfileSchema.safeParse(draft);
    if(validated&&!validated.success){setError(validated.error.issues[0]?.message??'Revisa los tramos.');return;}
    try{await onSave(validated?.data??{profileId,expectedProfileId:draft.id});onClose();}
    catch(reason){setError((reason as Error).message);}
  }
  return createPortal(<div className="modal-backdrop"><section ref={dialogRef} tabIndex={-1} className="robot-modal position-profile-dialog" role="dialog" aria-modal="true" aria-labelledby="position-profile-title">
    <div className="modal-heading"><h2 id="position-profile-title">Tramos de {initial.config.symbol}</h2><button type="button" className="icon-button" aria-label="Cerrar" disabled={busy} onClick={onClose}>×</button></div>
    <form onSubmit={save}>
      <fieldset className="modal-body" disabled={busy||changed||pending}>
        {(profiles.length>0||profileId!=='')&&<label className="field">Perfil de tramos
          <select value={profileId} onChange={event=>{setProfileId(event.target.value);setError('');}}>
            <option value="">Editar perfil actual · {draft.name}</option>
            {profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.name}</option>)}
            {profileId&&!selected&&<option value={profileId} disabled>Perfil ya no disponible</option>}
          </select>
        </label>}
        {profileId?<p className="hint">Se aplicará a esta posición en {envNames[initial.environment]}. El máximo observado determina el tramo de referencia. La venta vigente se conserva hasta que corresponda aplicar un tramo superior.</p>:
          <p className="hint">{draft.name} · {envNames[initial.environment]}. Los tramos alcanzados se conservan. Al guardar, este perfil también se usará en futuras posiciones con protección de esta moneda y cuenta.</p>}
        {profileId&&!canSelect&&<p role="status" className="alert">Para aplicar otro perfil, la posición debe tener una venta activa.</p>}
        {selected?<ProtectionTierTable tiers={expandProtectionTiers(selected.tiers)} readOnly/>:
          !profileId&&<ProtectionTierTable tiers={draft.tiers} locked={lockedProtectionTier(position??initial)} update={(index,tier)=>{setError('');setDraft(current=>({...current,tiers:current.tiers.map((row,i)=>i===index?tier:row)}));}}/>}
        {changed&&<p role="status" className="alert">La posición o sus tramos cambiaron. Vuelve a abrir el editor.</p>}
        {pending&&<p role="status" className="alert">Espera a que se confirme la protección antes de actualizar los tramos.</p>}
        {error&&<p role="alert" className="alert">{error}</p>}
      </fieldset>
      <div className="modal-footer"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cerrar</button><button type="submit" className="button primary" disabled={!canSave}>{profileId?'Aplicar perfil':'Guardar tramos'}</button></div>
    </form>
  </section></div>,document.body);
}

export interface PurchaseRepeatEditor {
  symbol:string;
  environment:Environment;
  preset?:RobotPresetView;
  onSaved:(preset:RobotPresetView)=>void;
}

function PositionForm({resume,initialSymbol='',initialExitId,environment,profiles,presets,onConfigureRepeat,onSaved,onClose,onInvalidatePositions}:{resume?:Bot;initialSymbol?:string;initialExitId?:number;environment:Environment;profiles:StopProtectionProfile[];presets:RobotPresetView[];onConfigureRepeat:(editor:PurchaseRepeatEditor)=>void;onSaved:(notice?:string)=>void;onClose:()=>void;onInvalidatePositions?:()=>void}){
  const [symbol,setSymbol]=useState(resume?.config.symbol??initialSymbol);
  const [env,setEnv]=useState(resume?.environment??environment);
  const [profileId,setProfileId]=useState(resume?.config.stopProtection?.id??profiles[0]?.id??'');
  const [choices,setChoices]=useState<Choices>();
  const [buy,setBuy]=useState('');
  const [exit,setExit]=useState('');
  const [acceptExistingQuantity,setAcceptExistingQuantity]=useState(false);
  const [stop,setStop]=useState(resume?.exitOrder?.stopPrice&&Number(resume.exitOrder.stopPrice)>0?resume.exitOrder.stopPrice:'');
  const [stopMode,setStopMode]=useState<'price'|'percent'>('price');
  const [stopPercent,setStopPercent]=useState<number>(resume?-3:-1);
  const [quote,setQuote]=useState<{price:string;at:number}>();
  const [quoteError,setQuoteError]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const formRef=useRef<HTMLFormElement>(null);
  const [afterSaleChoice,setAfterSaleChoice]=useState(''),[repeatId,setRepeatId]=useState(''),[savedPositionId,setSavedPositionId]=useState('');
  const [savedRepeat,setSavedRepeat]=useState<RobotPresetView>();
  const pair=normalizeSymbol(symbol);
  const repeatPresets=savedRepeat&&!presets.some(p=>p.id===savedRepeat.id&&p.updatedAt>=savedRepeat.updatedAt)
    ?[...presets.filter(p=>p.id!==savedRepeat.id),savedRepeat]:presets;
  const repeatChoices=repeatPresets.filter(p=>p.config.loop&&p.environment===env&&p.config.symbol===pair&&!p.afterSale&&!p.loopEnabled&&!p.activeRun&&!p.activationPending);
  const selectedRepeat=repeatId?repeatChoices.find(p=>p.id===repeatId):repeatChoices[0];
  const targetRepeat=selectedRepeat?.id;
  const hasImmediateRepeat=repeatPresets.some(p=>p.config.loop&&p.config.symbol===pair&&!p.config.scheduledLocal);
  function configureRepeat(preset?:RobotPresetView){
    onConfigureRepeat({symbol:pair,environment:env,preset,onSaved:saved=>{
      setSavedRepeat(saved);setRepeatId(saved.id);setError('');
    }});
  }
  useEffect(()=>{
    let alive=true,reading=false;setQuote(undefined);setQuoteError('');
    if(!choices)return;
    const stopPolling=startVisualPolling({intervalMs:5000,run:async()=>{
      if(reading)return true;reading=true;
      try{const result=await api<{price:string}>('/price/'+encodeURIComponent(normalizeSymbol(symbol))+'?environment='+env);if(!(Number(result.price)>0))throw new Error('Precio actual no disponible');if(alive){setQuote({price:result.price,at:Date.now()});setQuoteError('');}return true;}
      catch(error){if(alive)setQuoteError((error as Error).message);return false;}finally{reading=false;}
    }});
    return()=>{alive=false;stopPolling();};
  },[choices,env,symbol]);
  const selectedBuy=choices?.buys.find(item=>String(item.orderId)===buy);
  const replaceExit=exit.startsWith('replace:');
  const exitId=replaceExit?exit.slice('replace:'.length):exit;
  const selectedExit=choices?.exits.find(item=>String(item.orderId)===exitId);
  const wantsFixedStop=!exit||replaceExit;
  const netQuantity=resume?.sellableQty??selectedBuy?.netQuantity;
  const quantityForProtection=selectedBuy?.archivedQuantityUpperBound??netQuantity;
  const extraQuantity=selectedExit&&quantityForProtection?Decimal.max(0,new Decimal(selectedExit.origQty).sub(quantityForProtection)).toFixed():undefined;
  const step=choices?.quantityStep?new Decimal(choices.quantityStep):undefined;
  const compatibleQty=quantityForProtection&&step?.gt(0)?new Decimal(quantityForProtection).div(step).floor().mul(step).toFixed():undefined;
  const grossQuantity=selectedBuy?.archivedGrossQuantityUpperBound??selectedBuy?.quantity;
  const incompatibleExtra=!replaceExit&&!resume&&selectedExit&&new Decimal(extraQuantity??0).gt(0)
    &&(!replaceableExit(selectedExit)||Boolean(grossQuantity&&new Decimal(selectedExit.origQty).gt(grossQuantity))||(selectedBuy?.archivedSellPercent??100)!==100);
  const replacementChoices=choices?.exits.filter(order=>replaceableExit(order)&&(!selectedBuy||new Decimal(order.origQty).lte(selectedBuy.quantity)))??[];
  function chooseReplacement(order:Order){
    setExit('replace:'+order.orderId);
    setAcceptExistingQuantity(false);
    setStopMode('price');
    setStop(!order.trailingDelta&&order.stopPrice&&Number(order.stopPrice)>0?order.stopPrice:'');
    setError('');
  }
  const average=resume?.averageBuyPrice??(selectedBuy&&Number(selectedBuy.quantity)>0?new Decimal(selectedBuy.cost).div(selectedBuy.quantity).toFixed():undefined);
  const freshQuote=quote&&Date.now()-quote.at<15000?quote:undefined;
  let pnlPercent:string|undefined,stopPreview:string|undefined,stopError='';
  if(average&&freshQuote){try{pnlPercent=purchasePnlPercent(average,freshQuote.price);}catch{/* Invalid readings cannot enable a new stop. */}}
  if(wantsFixedStop&&choices){
    try{
      if(stopMode==='percent'){
        if(!average)throw new Error('Selecciona una compra ejecutada');
        stopPreview=purchaseStopPrice(average,stopPercent);
      }else if(stop.trim())stopPreview=stop;
      if(stopPreview&&freshQuote)validateInitialStop(stopPreview,freshQuote.price);
    }catch(reason){stopError=(reason as Error).message;}
  }
  async function find(){
    const pair=normalizeSymbol(symbol);setSymbol(pair);setChoices(undefined);setError('');setBuy('');setExit('');setAcceptExistingQuantity(false);setBusy(true);
    try{
      const found=await api<Choices>('/stop-protection/choices?environment='+env+'&symbol='+encodeURIComponent(pair));
      found.buys.sort((a,b)=>b.time-a.time||b.orderId-a.orderId);
      const latest=found.buys[0];
      setChoices(found);setBuy(latest&&availableBuy(latest)?String(latest.orderId):'');
      const preferred=resume?.exitOrder?.orderId??(pair===initialSymbol&&env===environment?initialExitId:undefined)??
        latest?.archivedExitId;
      if(preferred!==undefined&&found.exits.some(order=>order.orderId===preferred))setExit(String(preferred));
    }catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  }
  useEffect(()=>{
    formRef.current?.scrollIntoView({block:'start'});
    if(initialSymbol||resume?.manualSaleWatch)void find();
  },[resume?.id,initialSymbol]);
  async function submit(e:FormEvent){
    e.preventDefault();setError('');
    if(savedPositionId){setError('La compra ya está protegida. Usa Reintentar solo la espera para programar el robot.');return;}
    if(!resume&&(!afterSaleChoice||afterSaleChoice==='repeat'&&!targetRepeat)){setError('Selecciona qué debe pasar después de la venta y el robot de repetición, si corresponde.');return;}
    if(incompatibleExtra){setError('El saldo adicional de este stop queda fuera del margen permitido para la compra.');return;}
    if(wantsFixedStop){
      if(!freshQuote){setError('Espera un precio actual antes de crear el stop');return;}
      if(stopError){setError(stopError);return;}
      if(!stopPreview){setError('Indica el precio o porcentaje del stop inicial');return;}
      try{validateInitialStop(stopPreview,freshQuote.price);}catch(reason){setError((reason as Error).message);return;}
    }
    const repeat=!resume&&afterSaleChoice==='repeat'?selectedRepeat:undefined;
    setBusy(true);
    if(repeat&&!(await confirmExecution([repeat],false,true))){setBusy(false);return;}
    const fixed=stopMode==='percent'?{initialStopPercent:stopPercent}:{initialStop:stop};
    const exits=replaceExit?{...fixed,existingExitId:Number(exitId),replaceExistingExit:true}:
      exit?{existingExitId:Number(exitId),acceptExistingQuantity}:fixed;
    try{
      onInvalidatePositions?.();
      if(resume){
        const result=await api<Bot>('/stop-protection/positions/'+resume.id+'/resume',{...exits,...(resume.config.stopProtection?{}:{profileId})});
        onSaved(result.stopProtection?.pending?'Binance aún está confirmando el nuevo stop.':
          result.error??(resume.manualSaleWatch?'Tramos activados sobre la misma compra. Se conserva la espera de repetición.':'Seguimiento de la protección confirmado.'));
      }
      else{
        const confirmedRepeatVersion=repeat?.environment==='real'?repeat.updatedAt:undefined;
        const proposal=repeat?.environment==='real'?await api<{id:string}>('/after-sale/prepare',{kind:'protectAndArm',presetId:repeat.id,environment:env,symbol,buyOrderId:Number(buy),profileId,confirmedVersion:confirmedRepeatVersion}):undefined;
        const result=await api<ManualProtectionResult>('/stop-protection/positions',{
          ...exits,environment:env,symbol,buyOrderId:Number(buy),profileId,
          ...(repeat?{repeatPresetId:repeat.id,confirmedRepeatVersion,...(proposal?{proposalId:proposal.id}:{})}:{}),
        });
        if(replaceExit&&!result.stopProtection?.pending&&result.error){
          onSaved(result.error);return;
        }
        if(afterSaleChoice==='repeat'){
          if(!result.repeatAfterSaleStart){setSavedPositionId(result.id);setError(result.stopProtection?.pending?
            'Binance aún está confirmando el stop. Cuando figure confirmado, puedes reintentar solo la espera.':
            `La compra quedó protegida, pero NO quedó ningún robot esperando. ${result.repeatAfterSaleError??'No se recibió confirmación de la espera.'}`);return;}
          onSaved(`Confirmado: robot de repetición #${result.repeatAfterSaleStart.sortOrder} de ${symbol} ACTIVO EN ESPERA de la venta completa. No se envió una nueva compra.`);
        }else onSaved(result.stopProtection?.pending?'Binance aún está confirmando el nuevo stop.':
          `Protección de ${symbol} guardada. Solo protección: NO se programó ninguna compra ni repetición después de la venta.`);
      }
    }catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  }
  async function retryWait(){
    const repeat=selectedRepeat;
    if(!savedPositionId||!repeat)return;
    setBusy(true);
    if(!(await confirmExecution([repeat],false,true))){setBusy(false);return;}
    try{
      onInvalidatePositions?.();
      const confirmedVersion=repeat.environment==='real'?repeat.updatedAt:undefined;
      const proposal=repeat.environment==='real'?await api<{id:string}>('/after-sale/prepare',{kind:'afterSale',presetId:repeat.id,positionId:savedPositionId,confirmedVersion}):undefined;
      await api(`/presets/${repeat.id}/after-sale`,{positionId:savedPositionId,confirmedVersion,...(proposal?{proposalId:proposal.id}:{})});
      onSaved('Confirmado: la repetición quedó ACTIVA EN ESPERA de la venta completa.');
    }catch(error){setError('La compra ya está protegida, pero la espera no pudo programarse: '+(error as Error).message);}
    finally{setBusy(false);}
  }
  return <form ref={formRef} className="settings-card protection-position-form" onSubmit={submit}>
    <h2>{resume?'Revisar y proteger '+resume.config.symbol:'Agregar compra manual'}</h2>
    <fieldset disabled={busy} className="plain-fields">
      <div className="stop-position-fields">
        <label className="field">Cuenta<select value={env} disabled={!!resume} onChange={e=>{setEnv(e.target.value as Environment);setChoices(undefined);}}>{Object.entries(envNames).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
        <label className="field">Moneda Spot USDT<input value={symbol} disabled={!!resume} onChange={e=>{setSymbol(e.target.value.toUpperCase());setChoices(undefined);}} placeholder="BTCUSDT" required/></label>
        <button className="button secondary" type="button" disabled={!normalizeSymbol(symbol)} onClick={()=>void find()}>{busy?'Verificando…':'Consultar esta moneda'}</button>
      </div>
      {choices&&<div className="stop-position-fields">
        {!resume&&<label className="field">Compra ejecutada<select value={buy} required onChange={e=>{
          const orderId=e.target.value;
          setBuy(orderId);setAcceptExistingQuantity(false);setError('');
          const archivedExitId=choices.buys.find(item=>String(item.orderId)===orderId)?.archivedExitId;
          if(archivedExitId!==undefined)setExit(String(archivedExitId));
          else if(replaceExit||selectedBuy?.archivedExitId!==undefined&&exit===String(selectedBuy.archivedExitId))setExit('');
        }}><option value="">Seleccionar compra</option>{choices.buys.map(item=><option key={item.orderId} value={item.orderId} disabled={!availableBuy(item)}>{readableTime(item.time)} · {displayQuantity(item.quantity)} · {displayUsdt(item.cost)} USDT · #{item.orderId}{item.tracking?' · '+buyTrackingLabel[item.tracking]:''}</option>)}</select></label>}
        <label className="field">Perfil de tramos<select required disabled={!!resume?.config.stopProtection||!!choices.coinProfile} value={profileId} onChange={e=>setProfileId(e.target.value)}>{resume?.config.stopProtection||choices.coinProfile?<option value={profileId}>{(resume?.config.stopProtection??choices.coinProfile)?.name}</option>:profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>
        <label className="field">Protección inicial<select value={exit} onChange={e=>{setExit(e.target.value);setAcceptExistingQuantity(false);setError('');}}><option value="">Crear stop fijo</option>{choices.exits.map(order=><option key={order.orderId} value={order.orderId}>Ya tengo stop: usar #{order.orderId} · {displayQuantity(order.origQty)} · {order.trailingDelta?'Trailing '+displayPercent(order.trailingDelta/100,0)+'%':'Stop '+displayPrice(order.stopPrice)}</option>)}
          {replacementChoices.map(order=><option key={'replace:'+order.orderId} value={'replace:'+order.orderId}>Reemplazar stop #{order.orderId} por stop fijo</option>)}
        </select></label>
        {wantsFixedStop&&<><label className="field">Definir stop fijo por<select value={stopMode} onChange={e=>{setStopMode(e.target.value as 'price'|'percent');setError('');}}><option value="price">Precio USDT</option><option value="percent">Porcentaje desde la compra</option></select></label>
          {stopMode==='price'?<label className="field">Precio del stop inicial (USDT)<input inputMode="decimal" value={stop} onChange={e=>{setStop(e.target.value.replace(',','.'));setError('');}} required/></label>:<label className="field">Stop desde la compra (%)<NumericInput value={stopPercent} min="-99.999999" max="10000" step="any" required onChange={e=>{setStopPercent(e.target.value===''?NaN:Number(e.target.value));setError('');}}/></label>}
        </>}
      </div>}
      {choices&&<div className="manual-purchase-preview" aria-live="polite">
        {selectedBuy?.tracking==='archived'&&<p>Al confirmar, se retomará esta compra si Binance permite verificar la cantidad pendiente y su protección.</p>}
        <p>Precio promedio de compra: <strong>{average?displayPrice(average)+' USDT':'—'}</strong> · Precio actual: <strong>{freshQuote?displayPrice(freshQuote.price)+' USDT':'Consultando…'}</strong></p>
        <p>P/L desde la compra (sin comisiones): <strong className={pnlPercent===undefined?'neutral':Number(pnlPercent)<0?'negative':'positive'}>{pnlPercent===undefined?'—':`${Number(pnlPercent)>0?'+':''}${value(pnlPercent)}%`}</strong></p>
        {netQuantity&&<p>Cantidad neta de la compra: <strong>{displayQuantity(netQuantity)}</strong>{selectedExit&&<> · Cantidad del stop existente: <strong>{displayQuantity(selectedExit.origQty)}</strong></>}</p>}
        {selectedExit&&replaceExit&&<p>Se solicitará reemplazar el stop #{selectedExit.orderId} por el stop fijo ingresado, limitado a la cantidad compatible de la compra{compatibleQty&&!resume?` (aprox. ${displayQuantity(compatibleQty)})`:''}.{Number(extraQuantity)>0?' El saldo adicional que cubría el stop anterior quedará libre.':''}</p>}
        {!exit&&choices.exits.length>0&&<p>Para cambiar el precio de una venta existente, elige «Reemplazar stop» y selecciona su número.</p>}
        {selectedExit&&!replaceExit&&<>
          {!incompatibleExtra&&<p>Se conservará el stop #{selectedExit.orderId} al iniciar el seguimiento. El perfil podrá ajustarlo cuando corresponda aplicar un tramo.</p>}
          {incompatibleExtra?<><p role="alert" className="negative">El stop cubre {displayQuantity(extraQuantity)} unidades adicionales. Para conservarlo con ese saldo, debe estar sin ejecuciones, cubrir la posición completa y quedar dentro de la cantidad bruta pendiente.</p>
            {replacementChoices.includes(selectedExit)&&<button type="button" className="button secondary" onClick={()=>chooseReplacement(selectedExit)}>Usar stop fijo con la cantidad compatible</button>}</>:extraQuantity&&Number(extraQuantity)>0&&<>
            <CheckboxLabel><input type="checkbox" checked={acceptExistingQuantity} onChange={e=>{setAcceptExistingQuantity(e.target.checked);setError('');}}/>Aceptar la cantidad del stop existente</CheckboxLabel>
            <p className="hint">El stop incluye {displayQuantity(extraQuantity)} unidades de tu saldo adicional. Al aceptar, se conserva la cantidad de la orden y el saldo adicional se contabiliza al precio promedio de la compra para estimar el P/L.</p>
          </>}
        </>}
        {wantsFixedStop&&stopPreview&&!stopError&&<p>Precio del stop: <strong>{displayExactPrice(stopPreview)} USDT</strong> · Se ajustará al paso de precio de Binance.</p>}
        {wantsFixedStop&&<p className="hint">El porcentaje se mide desde el precio promedio de compra. El stop debe quedar por debajo del precio actual y se verifica antes de enviar la orden.</p>}
        {quoteError&&<p className="hint">No se pudo actualizar el precio: {quoteError}</p>}
        {wantsFixedStop&&stopError&&<p className="negative" role="alert">{stopError}</p>}
      </div>}
      {!resume&&choices&&<section className="manual-repeat-choice">
        <h3>Qué hacer después de esta venta</h3>
        <label className="field">Acción después de vender<select required value={afterSaleChoice} onChange={e=>{setAfterSaleChoice(e.target.value);setError('');}}><option value="">Selecciona una opción</option><option value="protect">Solo proteger; no iniciar otra compra</option><option value="repeat">Iniciar robot de repetición al vender</option></select></label>
        {afterSaleChoice==='repeat'&&<>
          <label className="field">Robot de repetición que quedará esperando<select required value={targetRepeat??''} onChange={e=>setRepeatId(e.target.value)}><option value="">Selecciona un robot</option>{repeatChoices.map(p=><option key={p.id} value={p.id}>#{p.sortOrder} · {p.config.symbol} · {p.config.capitalMode==='percent'?p.config.capital+'% del saldo':p.config.capital+' USDT'}</option>)}</select></label>
          <div className="guide-actions">
            {selectedRepeat&&<button type="button" className="button secondary" onClick={()=>configureRepeat(selectedRepeat)}>Editar robot seleccionado</button>}
            <button type="button" className="button secondary" disabled={hasImmediateRepeat} onClick={()=>configureRepeat()}>Crear robot para {pair}</button>
          </div>
          {hasImmediateRepeat&&!selectedRepeat&&<p className="hint">Ya existe un robot de repetición sin horario para esta moneda. Para usarlo aquí, debe estar detenido y pertenecer a esta cuenta.</p>}
          <p className="hint">Al confirmar se protege esta compra y se deja el robot activo en espera. Solo una venta completa confirmada habilita la siguiente entrada.</p>
        </>}
        {afterSaleChoice==='protect'&&<p className="hint">El seguimiento terminará cuando se venda. No habrá una nueva compra automática.</p>}
      </section>}
      {error&&<p className="alert" role="alert">{error}</p>}
      <div className="guide-actions"><button type="button" className="button secondary" onClick={onClose}>Cancelar</button>{savedPositionId&&<button type="button" className="button primary" disabled={!targetRepeat||busy} onClick={()=>void retryWait()}>Reintentar solo la espera</button>}<button type="submit" className="button primary" disabled={!!savedPositionId||!choices||(!resume&&(!buy||!afterSaleChoice||afterSaleChoice==='repeat'&&!repeatChoices.some(p=>p.id===targetRepeat)))||!profileId||(wantsFixedStop&&(!freshQuote||!stopPreview||!!stopError))||incompatibleExtra||!!(exit&&!replaceExit&&extraQuantity&&Number(extraQuantity)>0&&!acceptExistingQuantity)}>{resume?'Confirmar seguimiento':afterSaleChoice==='repeat'?'Proteger y activar espera de repetición':replaceExit?'Reemplazar stop y seguir tramos':exit?'Agregar y seguir tramos':'Agregar y proteger'}</button></div>
    </fieldset>
  </form>;
}

export function StopPositionsPage({profiles,environment,onSettings,onConfigureRepeat,onEditRobot,initialPosition,presets=[],activity}:{profiles:StopProtectionProfile[];environment:Environment;onSettings:()=>void;onConfigureRepeat:(editor:PurchaseRepeatEditor)=>void;onEditRobot?:(preset:RobotPresetView)=>void;initialPosition?:Bot;presets?:RobotPresetView[];activity:ReturnType<typeof useProtectionActivity>}){
  const [positions,setPositions]=useState<Bot[]>([]);
  const [positionsLoaded,setPositionsLoaded]=useState(false);
  const [error,setError]=useState('');
  const [form,setForm]=useState<{resume?:Bot;symbol?:string;exitId?:number}|undefined>(()=>initialPosition?{resume:initialPosition}:undefined);
  const [profilePosition,setProfilePosition]=useState<Bot>();
  const [pendingAction,setPendingAction]=useState<string>();
  const [removeConfirm,setRemoveConfirm]=useState<string>();
  const removedPositions=useRef(new Set<string>());
  const generationRef=useRef(0);
  const controllerRef=useRef<AbortController|undefined>(undefined);
  const inflightRef=useRef<Promise<boolean>|undefined>(undefined);
  const heldPositions=useRef<HeldPositionsVersion|undefined>(undefined);
  const mutatingRef=useRef<string|undefined>(undefined);
  const [editingStopOrderId,setEditingStopOrderId]=useState<number|undefined>(undefined);
  const [actionError,setActionError]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [afterSalePresets,setAfterSalePresets]=useState<RobotPresetView[]|undefined>();
  useEffect(()=>{setAfterSalePresets(undefined);},[presets]);
  async function refreshAfterSale(){
    try{const data=await api<{presets:RobotPresetView[]}>('/presets/state');setAfterSalePresets(data.presets);}catch(error){setActionError((error as Error).message);}
  }
  function invalidatePositions(){
    generationRef.current++;
    controllerRef.current?.abort();
    inflightRef.current=undefined;
    heldPositions.current=undefined;
  }
  async function fetchPositions(force=false):Promise<boolean>{
    if(inflightRef.current&&!force)return inflightRef.current;
    if(inflightRef.current&&force)invalidatePositions();
    if(force)heldPositions.current=undefined;
    const generation=++generationRef.current;
    const controller=new AbortController();controllerRef.current=controller;
    const run=async():Promise<boolean>=>{
      try{
        for(let attempt=0;attempt<2;attempt++){
          const profile=currentProfileScope();
          const path=attempt===0?versionedPositionsPath(heldPositions.current,profile):'/stop-protection/positions?view=versioned';
          const result=await api<unknown>(path,undefined,'GET',undefined,controller.signal);
          if(generation!==generationRef.current||controller.signal.aborted)return true;
          const decision=applyVersionedPositions(heldPositions.current,profile,result);
          if(decision.action==='keep'){setError('');return true;}
          if(decision.action==='replace'){
            heldPositions.current=decision.held;
            setPositions(decision.positions.filter(row=>!removedPositions.current.has(row.id)));
            setPositionsLoaded(true);setError('');return true;
          }
          heldPositions.current=undefined;
          if(attempt===1){setError('Respuesta de posiciones incompleta.');return false;}
        }
        return false;
      }catch(reason){
        if(generation!==generationRef.current||controller.signal.aborted||(reason as Error).name==='AbortError')return true;
        setError((reason as Error).message);return false;
      }finally{if(generation===generationRef.current)inflightRef.current=undefined;}
    };
    inflightRef.current=run();
    return inflightRef.current;
  }
  async function runMutation<T>(id:string,fn:()=>Promise<T>,apply:(result:T)=>void,report=true):Promise<T>{
    if(mutatingRef.current)throw new Error('Espera a que termine el cambio en curso antes de intentar otro.');
    mutatingRef.current=id;
    invalidatePositions();
    setPendingAction(id);setActionError('');
    try{
      const result=await fn();
      apply(result);
      return result;
    }catch(error){
      if(report)setActionError((error as Error).message);
      throw error;
    }finally{
      mutatingRef.current=undefined;setPendingAction(undefined);
      generationRef.current++;
      void fetchPositions(true);
    }
  }
  function editWaitingRepeat(preset:RobotPresetView){
    setActionError('');
    onConfigureRepeat({symbol:preset.config.symbol,environment:preset.environment,preset,onSaved:saved=>{
      setConfirmation(`Robot de repetición #${saved.sortOrder} actualizado. Sigue esperando la venta completa.`);
      void refreshAfterSale();
    }});
  }
  const [sort,setSort]=useState({key:'symbol',direction:1,rank:new Map<string,number>()});
  const [positionEnvFilter,setPositionEnvFilter]=useState('');
  const [positionSearch,setPositionSearch]=useState('');
  const [positionStatusGroup,setPositionStatusGroup]=useState('');
  const allRows=positions.map(positionRow);
  const statusCounts={
    review:allRows.filter(row=>row.status==='Salida por revisar').length,
    pending:allRows.filter(row=>row.status==='Protección pendiente').length,
    observing:allRows.filter(row=>row.status==='Solo observación').length,
    tracking:allRows.filter(row=>row.status==='En seguimiento').length,
  };
  const positionQuery=positionSearch.trim().toUpperCase();
  const rows=allRows.filter(row=>
    (!positionEnvFilter||row.bot.environment===positionEnvFilter)&&
    (!positionQuery||row.bot.config.symbol.includes(positionQuery))&&
    (!positionStatusGroup||(positionStatusGroup==='review'?row.status==='Salida por revisar':positionStatusGroup==='pending'?row.status==='Protección pendiente':positionStatusGroup==='observing'?row.status==='Solo observación':row.status==='En seguimiento'))).sort((a,b)=>
    (sort.rank.get(a.bot.id)??Infinity)-(sort.rank.get(b.bot.id)??Infinity)||bySymbol(a,b));
  function sortPositions(column:typeof positionColumns[number]){
    const direction=sort.key===column.key?-sort.direction:column.key==='symbol'||column.key==='status'?1:-1;
    const ordered=[...rows].sort((a,b)=>compareValues(column.get(a),column.get(b),direction)||bySymbol(a,b));
    setSort({key:column.key,direction,rank:new Map(ordered.map(({bot},index)=>[bot.id,index]))});
  }
  async function pause(id:string){
    try{await runMutation(id,()=>api<Bot>('/stop-protection/positions/'+id+'/pause',{}),bot=>setPositions(current=>current.map(row=>row.id===id?bot:row)));}
    catch{/* runMutation already reported the failure. */}
  }
  async function stopRobot(id:string){
    setConfirmation('');
    try{await runMutation(id,()=>api(`/bots/${id}/cancel`,{}),()=>setConfirmation('Detención solicitada. Binance confirmará la cancelación de la entrada y conservará la salida si ya compró.'));}
    catch{/* runMutation already reported the failure. */}
  }
  async function saveManualStop(id:string,change:ManualStopChange){
    setConfirmation('');
    await runMutation(id,()=>api<Bot>('/stop-protection/positions/'+id+'/manual-stop',change),bot=>{
      setPositions(current=>current.map(row=>row.id===id?bot:row));
      setConfirmation(bot.stopProtection?.pending?`Binance aún está confirmando el cambio de ${bot.config.symbol}.`:
        bot.exitOrder?.status==='FILLED'?`La nueva venta de ${bot.config.symbol} ya se ejecutó.`:`Stop personalizado de ${bot.config.symbol} confirmado.`);
    },false);
  }
  async function savePositionProfile(id:string,profile:PositionProfileChange){
    setConfirmation('');
    await runMutation(id,()=>api<Bot>('/stop-protection/positions/'+id+'/profile',profile,'PUT'),updated=>{
      setPositions(current=>current.map(row=>row.id===id?updated:row));
      setConfirmation('profileId' in profile
        ?`Perfil ${updated.config.stopProtection?.name??''} aplicado a ${updated.config.symbol}. Se conserva la venta vigente.`
        :`Tramos personalizados de ${updated.config.symbol} guardados.`);
    },false);
  }
  function openHolding(holding:UnprotectedHolding){
    setForm({resume:holding.position,symbol:holding.symbol,exitId:holding.existingExitId});
  }
  async function removeTracking(bot:Bot){
    setConfirmation('');
    try{
      await runMutation(bot.id,()=>api(`/bots/${bot.id}/remove-tracking`,{acknowledgeLocalRemoval:true}),()=>{
        removedPositions.current.add(bot.id);
        setPositions(current=>current.filter(row=>row.id!==bot.id));
        setForm(current=>current?.resume?.id===bot.id?undefined:current);
        setProfilePosition(current=>current?.id===bot.id?undefined:current);
        setEditingStopOrderId(current=>current===bot.exitOrder?.orderId?undefined:current);
        setRemoveConfirm(undefined);
        setConfirmation(`Seguimiento de ${bot.config.symbol} eliminado.`);
      });
    }catch{/* runMutation already reported the failure. */}
  }
  useEffect(()=>{
    let alive=true;
    const stopPolling=startVisualPolling({intervalMs:1000,run:async()=>alive?fetchPositions():true});
    return()=>{alive=false;stopPolling();controllerRef.current?.abort();};
  },[]);
  useEffect(()=>{
    if(!positionsLoaded)return;
    if(form?.resume&&!positions.some(bot=>bot.id===form.resume!.id)){setForm(undefined);setActionError('La posición ya no está disponible.');}
    if(profilePosition&&!positions.some(bot=>bot.id===profilePosition.id)){setProfilePosition(undefined);setActionError('La posición ya no está disponible.');}
    if(editingStopOrderId!==undefined&&!positions.some(bot=>bot.exitOrder?.orderId===editingStopOrderId)){setEditingStopOrderId(undefined);setActionError('La posición ya no está disponible.');}
  },[positions,positionsLoaded,form,profilePosition,editingStopOrderId]);
  return <>
    <div className="page-heading"><div><h1>Asegurar tramos</h1><p>Protección por tramos de compras de robots y compras manuales.</p></div><div className="guide-actions"><button className="button secondary" onClick={onSettings}>Configurar perfiles</button><button className="button primary" disabled={!profiles.length} onClick={()=>setForm({})}>Agregar compra manual</button></div></div>
    {!profiles.length&&<p className="hint">Crea un perfil para agregar una compra manual.</p>}
    {confirmation&&<div className="notice" role="status">{confirmation}</div>}
    {error&&<div className="alert" role="alert">{error}{positions.length>0&&<small>Se muestran las posiciones de la última lectura válida.</small>}<button type="button" className="button secondary" onClick={()=>void fetchPositions(true)}>Consultar de nuevo</button></div>}
    {actionError&&<div className="alert" role="alert">{actionError}<button type="button" className="button secondary" onClick={()=>void fetchPositions(true)}>Consultar de nuevo</button></div>}
    {!positionsLoaded&&!error&&<StatusMessage variant="loading" title="Consultando posiciones…"/>}
    {positionsLoaded&&!error&&positions.length===0&&<StatusMessage variant="empty" title="Aún no hay posiciones con seguimiento de tramos."/>}
    {positions.length>0&&<><div className="stop-position-filters" role="group" aria-label="Filtros de posiciones">
      <label>Buscar<input type="search" value={positionSearch} placeholder="Moneda" onChange={event=>setPositionSearch(event.target.value)}/></label>
      <label>Cuenta<select value={positionEnvFilter} onChange={event=>setPositionEnvFilter(event.target.value)}><option value="">Todas las cuentas</option>{(['demo','testnet','real'] as const).map(env=><option key={env} value={env}>{envNames[env]}</option>)}</select></label>
      {([['',`Todas ${allRows.length}`],['review',`Salida por revisar ${statusCounts.review}`],['pending',`Protección pendiente ${statusCounts.pending}`],['observing',`Solo observación ${statusCounts.observing}`],['tracking',`En seguimiento ${statusCounts.tracking}`]] as const).map(([value,label])=><button key={value} type="button" aria-pressed={positionStatusGroup===value} className={positionStatusGroup===value?'button primary':'button secondary'} onClick={()=>setPositionStatusGroup(value)}>{label}</button>)}
    </div>{rows.length===0&&<p className="hint" role="status">Sin posiciones para estos filtros.</p>}<p className="hint">Pulsa un encabezado para ordenar. El orden se conserva mientras se actualizan los valores.</p><div className="presets-scroll stop-positions-scroll" role="region" aria-label="Posiciones con Asegurar tramos"><table className="stop-table stop-positions-table">
      <thead><tr>{positionColumns.map(column=>{
        const active=sort.key===column.key;
        return <th key={column.key} scope="col" aria-sort={active?(sort.direction===1?'ascending':'descending'):undefined}>
          <button className="stop-sort" type="button" onClick={()=>sortPositions(column)}>{column.label}{active&&<span aria-hidden="true">{sort.direction===1?' ↑':' ↓'}</span>}</button>
        </th>;
      })}</tr></thead>
      <tbody>{rows.map(({bot,valuation,stop,status,currentTier})=>{
        const profile=bot.config.stopProtection,state=bot.stopProtection,order=bot.exitOrder;
        const applied=state?.applied??-1;
        const next=nextProtectionTier(bot),tier=next?.tier;
        const paused=pausedPosition(bot);
        const at=Date.parse(bot.priceUpdatedAt??'');
        const stale=!Number.isFinite(at)||Date.now()-at>8000;
        const qty=order&&working(order)?remainingOrderQty(order.origQty,order.executedQty):undefined;
        const peak=state?.peakPrice&&Number(bot.averageBuyPrice)>0?(Number(state.peakPrice)/Number(bot.averageBuyPrice)-1)*100:undefined;
        const pnl=valuation?.market,pnlClass=pnl&&Number(pnl.pnl)<0?'negative':'positive';
        const linkedPreset=!bot.manualPosition&&bot.presetId?(afterSalePresets??presets).find(item=>item.id===bot.presetId):undefined;
        const contextId=`position-context-${bot.id}`;
        return <tr key={bot.id} data-status={status}><td><span id={contextId} className="sr-only">{bot.config.symbol} · {envNames[bot.environment]} · {status}</span><strong><CoinLink environment={bot.environment} symbol={bot.config.symbol}/></strong><small>{bot.manualPosition?'Compra manual':bot.config.loop?'Repetición':'Robot normal'} · {envNames[bot.environment]}</small><small>{profile?.name??'Observación de venta sin tramos'} · compra a {displayPrice(bot.averageBuyPrice)} USDT</small><small className="mobile-row-status table-status" aria-hidden="true">{status}</small>{bot.manualPosition&&<RepeatAfterSale position={bot} presets={afterSalePresets??presets} onEdit={editWaitingRepeat} onUpdated={()=>void refreshAfterSale()}/>}</td>
          <td>{pnl?<strong className={pnlClass}>{value(pnl.percent)}%</strong>:'—'}</td>
          <td>{pnl?<strong className={pnlClass}>{displayUsdt(pnl.pnl)} USDT</strong>:'—'}<small>{stale?'Precio sin actualizar':displayPrice(bot.price)+' USDT · '+readableTime(at)}</small></td>
          <PositionStopCell bot={bot} stop={stop} busy={!!pendingAction} confirming={pendingAction===bot.id} editorOpen={editingStopOrderId!==undefined&&bot.exitOrder?.orderId===editingStopOrderId} onOpenEditor={()=>bot.exitOrder&&setEditingStopOrderId(bot.exitOrder.orderId)} onCloseEditor={()=>setEditingStopOrderId(undefined)} onSave={saveManualStop}/>
          <td className="position-valuation">{valuation?<>
            <div>Invertido <strong>{displayUsdt(valuation.invested)}</strong></div>
            <small>Valor actual {pnl?<strong>{displayUsdt(pnl.value)}</strong>:'—'}</small>
          </>:'—'}</td>
          <td>{state?.manualStopTier!==undefined&&working(order)?<>Personalizado{state.manualStopTier>=0&&<small>Desde el tramo {state.manualStopTier+1}</small>}</>:
            <>{currentTier}{state?.profileSwitchTier!==undefined&&state.reached===state.profileSwitchTier&&<small>Referencia del perfil</small>}</>}</td>
          <td className="position-next-tier">
            {next&&tier?<><strong>Tramo {next.index+1} al subir +{displayPercent(tier.rise,0)}%</strong>
              <small>{tier.mode==='stop'?`Stop fijo +${displayPercent(tier.gain,0)}% desde compra`:`Trailing ${displayPercent(tier.percent,0)}% desde máximo`}</small>
              {tier.mode==='stop'&&tier.fallback&&<small>{tier.fallback.mode==='trailing'?`Resguardo Trailing ${displayPercent(tier.fallback.percent,0)}%`:'Resguardo a mercado'}</small>}
            </>:<small>{profile?'Sin tramo pendiente':'Sin perfil de tramos'}</small>}
            {profile&&<button className="button secondary" type="button" disabled={!!pendingAction} aria-describedby={contextId} aria-label={`Ver y editar tramos de ${bot.config.symbol}`} onClick={()=>setProfilePosition(bot)}>Ver tramos</button>}
          </td>
          <td>{working(order)?<>{trailingDistance(bot)>0?'Trailing SELL '+displayPercent(trailingDistance(bot),0)+'%':'Stop '+displayPrice(order!.stopPrice)+' USDT'}{state?.profileSwitchTier!==undefined?<small>Orden conservada al cambiar de perfil</small>:state?.manualStopTier===undefined&&<small>{applied>=0?'Tramo '+(applied+1)+' confirmado':'Protección inicial'}</small>}{state?.fallback&&<small>Resguardo activo</small>}<small>Cantidad {displayQuantity(qty)} · #{order!.orderId}</small></>:bot.manualSaleWatch||bot.externalExit?<>Venta en observación, no administrada<small>{applied>=0?`Tramo ${applied+1} confirmado antes`:'Sin protección administrada'} · Cobertura actual incierta</small></>:<>{applied>=0?`Tramo ${applied+1} confirmado antes`:'Sin venta activa confirmada'}<small>Cobertura actual incierta</small></>}</td>
          <td>{bot.config.loop?value(bot.loopCumulativePnlPercent??'0')+'%':'—'}</td>
          <td>{bot.config.loop?displayUsdt(bot.loopCumulativePnlUsdt??'0')+' USDT':'—'}</td>
          <td>{bot.config.loop?<>
            <div>Compras: <strong>{bot.config.loopMaxBuys?`${bot.loopBuyCount??0}/${bot.config.loopMaxBuys}`:`${bot.loopBuyCount??0} (sin límite)`}</strong></div>
            <small>Pérdida máx.: {bot.config.loopMaxLossPercent?`-${displayPercent(bot.config.loopMaxLossPercent,2)}%`:'sin límite'}</small>
          </>:'—'}</td>
          <td>{status}{peak!==undefined&&<small>Máximo desde compra {peak>=0?'+':''}{value(peak)}%</small>}{bot.error&&<small>{bot.error}</small>}{bot.priceError&&<small>{bot.priceError}</small>}{state?.recovering&&!state.pending&&<button type="button" className="button secondary" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>void pause(bot.id)}>Pausar recuperación</button>}{bot.manualSaleWatch?<button type="button" className="button primary" disabled={!profiles.length||!!pendingAction} aria-describedby={contextId} onClick={()=>setForm({resume:bot})}>Activar tramos sin perder la espera</button>:!state?.pending&&!state?.recovering&&(paused||!working(order)?<button type="button" className="button secondary" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>setForm({resume:bot})}>Retomar seguimiento</button>:<button type="button" className="button secondary" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>void pause(bot.id)}>Pausar seguimiento</button>)}
            {linkedPreset&&onEditRobot&&<button type="button" className="button secondary" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>onEditRobot(linkedPreset)}>Editar robot</button>}
            {!bot.manualPosition&&bot.presetId&&!bot.tradingDisabled&&!bot.userStopRequested&&<button type="button" className="button secondary" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>void stopRobot(bot.id)}>Detener</button>}
            {canRemovePositionTracking(bot)&&(removeConfirm===bot.id
              ? <div className="inline-confirm" role="group" aria-label={`Eliminar seguimiento de ${bot.config.symbol}`}>
                <span>La compra saldrá de la tabla y podrás agregarla de nuevo. La orden de venta que esté abierta seguirá en Binance.</span>
                <button type="button" className="button danger" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>void removeTracking(bot)}>Sí, eliminar seguimiento</button>
                <button type="button" className="button secondary" disabled={!!pendingAction} onClick={()=>setRemoveConfirm(undefined)}>Volver</button>
              </div>
              : <button type="button" className="button delete-preset" disabled={!!pendingAction} aria-describedby={contextId} onClick={()=>{setActionError('');setRemoveConfirm(bot.id);}}>Eliminar del seguimiento</button>)}
          </td></tr>;
      })}</tbody>
    </table></div></>}
    {form&&<PositionForm key={`${form.resume?.id??'manual'}:${environment}:${form.symbol??''}`} initialSymbol={form.symbol} initialExitId={form.exitId} resume={form.resume} environment={environment} profiles={profiles} presets={afterSalePresets??presets} onConfigureRepeat={onConfigureRepeat} onSaved={notice=>{setForm(undefined);setConfirmation(notice??'Protección guardada.');void fetchPositions();void refreshAfterSale();}} onClose={()=>setForm(undefined)} onInvalidatePositions={invalidatePositions}/>}
    <section className="settings-card after-sale-summary" aria-label="Robots esperando venta"><h2>Robots activos esperando una venta</h2>{(afterSalePresets??presets).filter(p=>p.afterSale).length?(afterSalePresets??presets).filter(p=>p.afterSale).map(p=><p key={p.id}><strong>#{p.sortOrder} · {p.config.symbol} · {envNames[p.environment]} · ACTIVO EN ESPERA</strong><small>Venta completa pendiente de confirmar. {p.afterSale?.error??'Al venderse se encolará una sola activación.'}</small></p>):<p className="hint">No hay ningún robot de repetición programado para iniciar después de una venta.</p>}</section>
    <UnprotectedSpotHoldings environment={environment} canProtect={!!profiles.length} onProtect={openHolding}/>
    <ProtectionActivityPanel activity={activity}/>
    {profilePosition&&<PositionProfileDialog initial={profilePosition} position={positions.find(bot=>bot.id===profilePosition.id)} profiles={profiles} busy={!!pendingAction} onClose={()=>setProfilePosition(undefined)} onSave={profile=>savePositionProfile(profilePosition.id,profile)}/>}
  </>;
}
