import {lazy,Suspense,type ReactNode} from 'react';
import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {ErrorBoundary} from './ErrorBoundary';
import {AccountOverview} from './AccountOverview';
import {CoinNavigation} from './CoinLink';
import {isHistoryRun} from '../shared/history';
import Decimal from 'decimal.js';
import {usePresetState} from './usePresetState';
import type {PresetTableFilters} from './PresetTable';
import {currentProfileEpoch} from './profile-scope';
import {AccountCapitalSummary} from './AccountCapitalSummary';
import {openPnlCoverage} from '../shared/open-pnl';
import {RobotIssuesPanel} from './RobotIssuesPanel';
import {isDashboardActiveRun,requiresPositionReview} from '../shared/execution-state';
import {ActivationQueuePanel} from './ActivationQueuePanel';
import type {Bot,Environment,RobotPreset,RobotPresetView} from '../shared/types';
import type {StrategySelection} from './StrategyReview';
import {StrategyPresets} from './StrategyPresets';
import {DEFAULT_MARKET_OPENING_TIME} from '../shared/market-session';
import {api,getClientSession,markClientLoggedOut,subscribeClientSession} from './api';
import type {RobotKind} from '../shared/robot-kind';
import {DEFAULT_CHILE_START_TIME} from '../shared/schedule';
import {useEmergencyState} from './useEmergencyState';
import {ExecutionReviewHost} from './ExecutionReviewDialog';
import {emergencyConfirmedPaused} from './emergency-state';
import {ProtectionAlertStepControl} from './ProtectionActivity';
import type {PurchaseRepeatEditor} from './StopProtection';
import {Alert,Icon,StatusMessage,date,defaultConfig,environmentName,fmt,money,repeatDefaultConfig} from './ui-common';
import {DailyPnl} from './DailyPnl';
import {AccountBotCard} from './AccountBotCard';
import {SettingsPage} from './SettingsPage';

const CoinStatsPage=lazy(()=>import('./CoinStatsPage'));
const MarketReportsPage=lazy(()=>import('./MarketReportsPage'));
const GuidePage=lazy(()=>import('./GuidePage').then(m=>({default:m.GuidePage})));
const HistoryView=lazy(()=>import('./HistoryView').then(m=>({default:m.HistoryView})));
const RobotForm=lazy(()=>import('./RobotForm').then(m=>({default:m.RobotForm})));
const PresetTable=lazy(()=>import('./PresetTable').then(m=>({default:m.PresetTable})));
const BacktestPage=lazy(()=>import('./BacktestPage').then(m=>({default:m.BacktestPage})));
const StrategyReview=lazy(()=>import('./StrategyReview').then(m=>({default:m.StrategyReview})));
const BStocksPage=lazy(()=>import('./BStocksPage').then(m=>({default:m.BStocksPage})));
const StopPositionsPage=lazy(()=>import('./StopProtection').then(m=>({default:m.StopPositionsPage})));

const SECTIONS=[
  {id:'dashboard',icon:'grid',label:'Mi cuenta'},
  {id:'robots',icon:'bot',label:'Robots'},
  {id:'bstocks',icon:'chart',label:'bStocks'},
  {id:'protection',icon:'shield',label:'Asegurar tramos'},
  {id:'backtest',icon:'chart',label:'Probar robot'},
  {id:'history',icon:'clock',label:'Historial'},
  {id:'coin',icon:'chart',label:'Por moneda'},
  {id:'reports',icon:'book',label:'Informes'},
  {id:'guide',icon:'book',label:'Guía y CSV'},
  {id:'settings',icon:'settings',label:'Configuración'},
] as const;
type SectionId=typeof SECTIONS[number]['id'];
interface NavOrigin {section:SectionId;scrollY:number;focusId?:string;label:string;filters?:PresetTableFilters;coinTarget?:{symbol:string;environment:Environment}}
interface PendingRestore {anchor?:string;focusId?:string;scrollY?:number;openDetails?:boolean;heading?:boolean}

function MountReporter({children,onReady}:{children:ReactNode;onReady?:()=>void}){
  useEffect(()=>{onReady?.();},[]);
  return <>{children}</>;
}
function SectionLoader({children,onReady}:{children:ReactNode;onReady?:()=>void}){
  return <ErrorBoundary><Suspense fallback={<StatusMessage variant="loading" title="Cargando sección…"/>}><MountReporter onReady={onReady}>{children}</MountReporter></Suspense></ErrorBoundary>;
}

function useSectionNavigation(){
  const [menuOpen,setMenuOpen]=useState(false);
  const [protectionTarget,setProtectionTarget]=useState<Bot>();
  const [coinTarget,setCoinTarget]=useState<{symbol:string;environment?:Environment}>();
  const [tab,setTab]=useState<SectionId>('protection');
  const tabRef=useRef<SectionId>('protection');
  const navTokenRef=useRef(0);
  const currentNavRef=useRef(0);
  const originsRef=useRef(new Map<number,NavOrigin>());
  // Origin to restore when Back lands on the entry navigation started from (keyed by that entry's token).
  const returnOriginsRef=useRef(new Map<number,NavOrigin>());
  const sessionIdRef=useRef('');
  if(!sessionIdRef.current)sessionIdRef.current=`${currentProfileEpoch()}:${crypto.randomUUID()}`;
  const pendingRestoreRef=useRef<PendingRestore|undefined>(undefined);
  const [coinOrigin,setCoinOrigin]=useState<NavOrigin|null>(null);
  const [presetFilters,setPresetFilters]=useState<PresetTableFilters>({});
  const menuButtonRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{tabRef.current=tab;},[tab]);
  useEffect(()=>{
    if(!menuOpen)return;
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setMenuOpen(false);menuButtonRef.current?.focus();}};
    document.addEventListener('keydown',onKey);
    return ()=>document.removeEventListener('keydown',onKey);
  },[menuOpen]);
  const [testing,setTesting]=useState<RobotPresetView>();
  function applyNavigation(id:SectionId,opts:{anchor?:string;coinTarget?:{symbol:string;environment:Environment};testing?:RobotPresetView;protectionTarget?:Bot;origin?:NavOrigin;restore?:NavOrigin;focusId?:string;openDetails?:boolean}={}){
    if(id==='coin')setCoinTarget(opts.coinTarget);
    if(id==='backtest'&&tabRef.current!=='backtest'&&!opts.testing)setTesting(undefined);
    if(opts.testing)setTesting(opts.testing);
    if(id==='protection'&&!opts.protectionTarget&&!opts.restore)setProtectionTarget(undefined);
    if(opts.protectionTarget)setProtectionTarget(opts.protectionTarget);
    if(opts.restore?.filters)setPresetFilters(opts.restore.filters);
    if(id==='coin')setCoinOrigin(opts.origin??opts.restore??null);
    setTab(id);setMenuOpen(false);
    pendingRestoreRef.current={anchor:opts.anchor,focusId:opts.focusId??opts.restore?.focusId,scrollY:opts.restore?.scrollY,openDetails:opts.openDetails,heading:!opts.anchor&&!opts.focusId&&!opts.restore?.focusId};
    if(!opts.restore&&!opts.anchor)window.scrollTo(0,0);
  }
  function navigateToSection(id:SectionId,opts:Parameters<typeof applyNavigation>[1]={}){
    const sourceToken=currentNavRef.current;
    const token=++navTokenRef.current;
    const returned=opts.restore??opts.origin;
    if(returned){
      // Back lands on the source entry; Forward lands on this new entry. Record the origin under both tokens.
      returnOriginsRef.current.set(sourceToken,returned);
      originsRef.current.set(token,returned);
    }else{
      // Leaving the source by plain navigation supersedes an older return snapshot for it.
      returnOriginsRef.current.delete(sourceToken);
    }
    currentNavRef.current=token;
    try{window.history.pushState({nav:token,section:id,session:sessionIdRef.current},'',opts.anchor?`#${opts.anchor}`:`${window.location.pathname}${window.location.search}`);}catch{/* history is optional */}
    applyNavigation(id,opts);
  }
  useEffect(()=>{
    // Token 0 is the initial entry, so Back to it can restore an origin captured when leaving it.
    currentNavRef.current=0;
    try{window.history.replaceState({nav:0,section:'protection',session:sessionIdRef.current},'');}catch{/* history is optional */}
  },[]);
  useEffect(()=>{
    const onPop=(event:PopStateEvent)=>{
      const state=event.state as {nav?:number;section?:string;session?:string}|null;
      const known=!!state&&SECTIONS.some(section=>section.id===state.section);
      if(!state||state.session!==sessionIdRef.current||!known||typeof state.nav!=='number'){
        currentNavRef.current=0;
        setCoinOrigin(null);setTab('protection');
        try{window.history.replaceState({nav:0,section:'protection',session:sessionIdRef.current},'',`${window.location.pathname}${window.location.search}`);}catch{/* optional */}
        return;
      }
      currentNavRef.current=state.nav;
      const origin=returnOriginsRef.current.get(state.nav)??originsRef.current.get(state.nav);
      applyNavigation(state.section as SectionId,{restore:origin,coinTarget:origin?.coinTarget});
    };
    window.addEventListener('popstate',onPop);
    return ()=>window.removeEventListener('popstate',onPop);
  },[]);
  function flushPendingRestore(){
    const pending=pendingRestoreRef.current;if(!pending)return;pendingRestoreRef.current=undefined;
    const focusHeading=()=>{const heading=document.querySelector('#main-content h1');if(heading instanceof HTMLElement){heading.tabIndex=-1;heading.focus({preventScroll:true});}};
    if(pending.anchor){
      const target=document.getElementById(pending.anchor);
      if(target){target.scrollIntoView({block:'start'});focusHeading();return;}
    }
    if(pending.focusId){
      const target=document.getElementById(pending.focusId);
      if(target){
        if(pending.openDetails){const details=target.closest('details');if(details instanceof HTMLDetailsElement)details.open=true;}
        target.tabIndex=-1;target.focus({preventScroll:true});
        window.scrollTo(0,pending.scrollY??window.scrollY);
        return;
      }
    }
    focusHeading();
}
  return {protectionTarget,setProtectionTarget,coinTarget,tab,tabRef,menuOpen,setMenuOpen,menuButtonRef,coinOrigin,presetFilters,setPresetFilters,testing,setTesting,navigateToSection,flushPendingRestore};
}

export function App(){
  const clientSession=useSyncExternalStore(subscribeClientSession,getClientSession,getClientSession);
  const remote=clientSession.mode==='local-google'||clientSession.mode==='vps';
  const canInvite=remote&&(clientSession.canInvite??clientSession.profileId==='personal');
  const {protectionTarget,coinTarget,tab,tabRef,menuOpen,setMenuOpen,menuButtonRef,coinOrigin,presetFilters,setPresetFilters,testing,setTesting,navigateToSection,flushPendingRestore}=useSectionNavigation();
  const {presets,dashboard,settings,refresh,refreshPresets,presetError,readError,clearReadErrors,updated,switchingAccount,changeAccount,removeTrackedBot,sounds,protectionActivity,activations,busy,actionError:error,setActionError:setError,notice,setNotice,action}=usePresetState({marketVisible:tab==='robots'||tab==='bstocks',protectionActive:tab==='protection'});
  const emergency=useEmergencyState(clientSession.profileId??clientSession.status);
  const emergencyPausedValue=emergency.read.phase==='ready'&&emergency.read.value.paused?emergency.read.value:emergency.read.phase==='error'&&emergency.read.last?.paused?emergency.read.last:undefined;
  const emergencyStale=emergency.read.phase==='error'&&!!emergencyPausedValue;
  async function logout(all=false){
    try{await api(all?'/logout-all':'/logout',{},'POST');markClientLoggedOut();}
    catch{setError('No se pudo confirmar el cierre de sesión. Comprueba la conexión y vuelve a intentarlo.');}
  }
  function openProtection(bot:Bot){
    if(bot.config.stopProtection){navigateToSection('protection',{protectionTarget:bot});return;}
    navigateToSection('dashboard',{focusId:`position-review-${bot.id}`,openDetails:true});
  }
  const [purchaseRepeat,setPurchaseRepeat]=useState<PurchaseRepeatEditor>();
  const [editing,setEditing]=useState<RobotPresetView|null|undefined>();
  const [creationKind,setCreationKind]=useState<RobotKind>('single');
  const [strategyEditor,setStrategyEditor]=useState<{preset?:RobotPreset;copy?:RobotPreset;selection?:StrategySelection;initialSimulation?:boolean}>();
  const [template,setTemplate]=useState<RobotPresetView>();
  const presetsById=useMemo(()=>new Map(presets.map(preset=>[preset.id,preset])),[presets]);
  const pendingQueueCount=activations.jobs.filter(job=>job.status==='queued'||job.status==='running').length+activations.unconfirmed.length;
  const robots=dashboard?.bots.filter(isDashboardActiveRun)??[];const positionReviews=dashboard?.bots.filter(requiresPositionReview)??[];const history=useMemo(()=>dashboard?.bots.filter(isHistoryRun)??[],[dashboard?.bots]);
  const historyCount=dashboard?.historyCount??history.length;
  const accountRobots=robots.filter(bot=>bot.environment===dashboard?.environment);
  const activeRobotCapital=dashboard?accountRobots.reduce((total,bot)=>total.add(bot.capitalReserved),new Decimal(0)).toFixed():undefined;
  const robotCapitalDifference=dashboard?.available!==undefined&&activeRobotCapital!==undefined?new Decimal(dashboard.available).sub(activeRobotCapital):undefined;
  const pnlCoverage=openPnlCoverage(dashboard??{});
  return <CoinNavigation.Provider value={(symbol,environment,originInfo)=>{
    const resolved=environment??settings?.environment??dashboard?.environment??'demo';
    const activeId=document.activeElement instanceof HTMLElement?document.activeElement.id:'';
    const origin:NavOrigin={section:tabRef.current,scrollY:window.scrollY,focusId:originInfo?.focusId||(activeId||undefined),label:SECTIONS.find(section=>section.id===tabRef.current)?.label??tabRef.current,filters:presetFilters,coinTarget:{symbol,environment:resolved}};
    navigateToSection('coin',{coinTarget:{symbol,environment:resolved},origin});
  }}>
    <a className="skip-link" href="#main-content">Saltar al contenido</a>
    <div className="app-shell horizontal-shell">
    <aside className="sidebar">
      <a className="brand" href="/" aria-label="Spot inicio" onClick={event=>{event.preventDefault();navigateToSection('protection');}}><span className="brand-icon"><Icon name="bot" size={24}/></span>spot<span className="brand-dot">.</span></a>
      <button ref={menuButtonRef} type="button" className="workspace-menu" aria-controls="workspace-pages" aria-expanded={menuOpen} onClick={()=>setMenuOpen(!menuOpen)}>
        <Icon name="grid" size={16}/>{menuOpen?'Cerrar menú':'Menú'}
      </button>
      <nav id="workspace-pages" aria-label="Secciones" className={menuOpen?'is-open':''}>
        {SECTIONS.map(({id,icon,label})=><button key={id} aria-current={tab===id?'page':undefined} className={`nav-item ${tab===id?'active':''}`} onClick={()=>navigateToSection(id)}><Icon name={icon}/>{label}{id==='history'&&historyCount>0&&<span className="count">{historyCount}</span>}</button>)}
      </nav>
      <button className="profile-link" type="button" title={clientSession.email??'Configuración de tu perfil'} onClick={()=>navigateToSection('settings')}>
        <span className="dot"/><span>{clientSession.profileName??'Personal'}</span>
        <small>{clientSession.mode==='vps'?'VPS':'Local'}</small>
      </button>
    </aside>
    <main id="main-content" tabIndex={-1}><header className="topbar">
      <DailyPnl history={history} historyVersion={dashboard?.historyVersion} environment={settings?.environment??dashboard?.environment??'demo'} loaded={!!dashboard}/>
      {!emergencyConfirmedPaused(emergency.read)&&<button type="button" className="button danger emergency-pause-button" disabled={emergency.busy} aria-describedby="emergency-scope-hint" title="Afecta a todas las cuentas de este perfil. Las entradas ya enviadas pueden ejecutarse. Las salidas siguen bajo seguimiento." onClick={()=>void emergency.pause()}>{emergency.read.phase==='loading'?'Consultando pausa…':'Pausar entradas'}</button>}
      <span id="emergency-scope-hint" className="sr-only">Afecta a todas las cuentas de este perfil. Las entradas ya enviadas pueden ejecutarse. Las salidas siguen bajo seguimiento.</span>
      <details className="topbar-more"><summary>{sounds.enabled?'Sonido activado':'Sonido desactivado'}</summary>
      <button type="button" className="sound-toggle" aria-pressed={sounds.enabled} onClick={()=>void sounds.toggle()} title="Avisos de operaciones mientras esta página esté abierta">{sounds.enabled?'Sonido activado':'Activar sonido'}</button>
      {tab==='protection'&&<ProtectionAlertStepControl activity={protectionActivity}/>}
      </details>
      <select data-mode={switchingAccount??settings?.environment??dashboard?.environment??'demo'} className="account-selector" aria-label="Cuenta mostrada" value={switchingAccount??settings?.environment??dashboard?.environment??'demo'} disabled={busy||!!switchingAccount} onChange={e=>void changeAccount(e.target.value as Environment)}>{(['demo','testnet','real'] as const).map(env=><option key={env} value={env} disabled={env!=='demo'&&!settings?.availableModes[env]}>{environmentName[env]}</option>)}</select>{switchingAccount&&<span role="status">Cambiando cuenta…</span>}
    </header>
    <div className="content">{emergencyPausedValue&&<div className="notice emergency-strip" role="status"><strong>Entradas pausadas</strong><span>{emergencyPausedValue.at?` · ${date(emergencyPausedValue.at)}`:''}{emergencyPausedValue.reason?` · ${emergencyPausedValue.reason}`:''} · Entradas ya enviadas que aún pueden ejecutarse: {emergencyPausedValue.openEntries??'Sin información'} · Activaciones en cola: {emergencyPausedValue.queuedActivations??'Sin información'}{emergencyStale?' · Último valor conocido · Sin actualizar':''}</span><button type="button" className="button secondary" onClick={()=>navigateToSection('settings',{anchor:'emergency'})}>Revisar pausa</button></div>}{presetError&&<p role="status" className="hint">{presetError}</p>}{sounds.message&&<p className="sound-message" role="status">{sounds.message}</p>}{error&&<Alert onClose={()=>setError('')}>{error}</Alert>}{readError&&<Alert onClose={clearReadErrors}>{readError}{updated&&<small>Última lectura correcta: {updated}. Los datos pueden estar desactualizados.</small>}</Alert>}{notice&&<div className="notice" role="status">✓ {notice}<button className="icon-button" aria-label="Cerrar aviso" onClick={()=>setNotice('')}><Icon name="close" size={16}/></button></div>}
    {!!dashboard?.deniedEnvironments?.length&&<Alert>Binance rechazó consultas privadas en {dashboard.deniedEnvironments.map(env=>environmentName[env]).join(', ')}. Los datos pueden estar desactualizados. Verifica las órdenes directamente en Binance y revisa la clave, la IP y los permisos.</Alert>}
    {dashboard?.backgroundPaused&&<div className="notice" role="status"><strong>Lecturas secundarias en pausa</strong><p>{dashboard.backgroundPauseReason}. Saldo, precios visuales, estadísticas y pruebas históricas en pausa. Se reanudarán automáticamente; las órdenes y la protección siguen funcionando.</p></div>}
    {tab==='robots'&&<AccountCapitalSummary dashboard={dashboard} assigned={activeRobotCapital} switching={!!switchingAccount} variant="compact"/>}
    {(tab==='robots'||tab==='dashboard')&&<RobotIssuesPanel presets={presets} jobs={activations.jobs} error={activations.error} busy={busy} onRetry={activations.retryNow} onEdit={preset=>{setTemplate(undefined);setEditing(preset);}} onCancel={activations.cancel} onClearError={activations.clearError} onProtect={openProtection}/>}
    {tab==='dashboard'&&<><div className="page-heading"><div><div className="eyebrow">TU CAPITAL, BAJO CONTROL</div><h1>Mi cuenta</h1><p>Configura muchos robots y activa los que quieras.</p></div><div className="guide-actions"><button className="button primary" onClick={()=>{setCreationKind('single');setTemplate(undefined);setEditing(null);}} disabled={!settings}><Icon name="plus"/>Nueva configuración</button></div></div>
    {dashboard?.environment==='demo'&&<div className="demo-banner"><span className="demo-mark">PRUEBA LOCAL</span><p>Explora con <strong>1.000 USDT ficticios</strong>. Los eventos de compra y venta se activan manualmente; no se envían órdenes a Binance.</p><button onClick={()=>navigateToSection('settings')}>Conectar Binance <Icon name="arrow" size={16}/></button></div>}
    {dashboard?.balanceError&&<Alert>Consulta de saldo USDT: {dashboard.balanceError}<small>{dashboard.balanceUpdatedAt?`Se conserva la lectura del ${date(dashboard.balanceUpdatedAt)}. Puede estar desactualizada.`:'Aún no hay una lectura de saldo disponible.'}</small></Alert>}
    <AccountCapitalSummary dashboard={dashboard} assigned={activeRobotCapital} switching={!!switchingAccount} variant="full"/>
    <div className="metrics-row"><div className="metric"><span>P/L abierto de robots</span>{pnlCoverage.kind==='none'&&<strong>Sin posiciones abiertas</strong>}{pnlCoverage.kind==='unvalued'&&<strong>Sin valoración</strong>}{pnlCoverage.kind==='partial'&&<><strong>P/L estimado de {pnlCoverage.priced} de {pnlCoverage.total} posiciones</strong><small>El % usa solo el costo de las posiciones con precio.</small>{pnlCoverage.stale>0&&<small> · {pnlCoverage.stale} con precio atrasado</small>}</>}{pnlCoverage.kind==='full'&&<strong className={Number(dashboard?.openPnl??0)<0?'negative':'positive'}>{Number(dashboard?.openPnl??0)>0?'+':''}{money(dashboard?.openPnl)} <small>{fmt(dashboard?.openPnlPercent)}%</small>{pnlCoverage.stale>0&&<small> · {pnlCoverage.stale} con precio atrasado</small>}</strong>}</div><div className="metric"><span>Robots esperando entrada</span><strong>{robots.filter(b=>!b.tradingDisabled).length}<small>Una compra por robot</small></strong></div><div className="metric"><span>Solo monitoreo</span><strong>{robots.filter(b=>b.tradingDisabled).length}<small>Salida alojada en Binance</small></strong></div></div>
    {positionReviews.length>0&&<details className="stopped-position-review" id="position-reviews" aria-label="Robots detenidos con posiciones por revisar"><summary>Robots detenidos · posiciones por revisar <strong>{positionReviews.length}</strong></summary><p className="hint">Estas ejecuciones están detenidas y su salida fue cancelada o rechazada. Eliminar la configuración no borra la compra histórica ni confirma una venta en Binance. Aquí puedes revisar sus datos y volver a proteger solo si lo decides.</p><div className="bot-grid">{positionReviews.map(bot=><div key={bot.id} id={'position-review-'+bot.id}>{bot.presetId&&!presets.some(preset=>preset.id===bot.presetId)&&<p className="hint deleted-configuration">Configuración eliminada · ejecución histórica</p>}<AccountBotCard bot={bot} busy={busy} action={action} onTrackingRemoved={removeTrackedBot}/></div>)}</div></details>}
    {dashboard&&<AccountOverview robots={robots} review={positionReviews.length}/>}
    <div className="section-heading"><h2>Ejecuciones activas <span>{robots.length}</span></h2><span className="sync"><span className="dot"/>{dashboard?.stream??'Conectando al servidor…'}</span></div>
    {robots.length===0?<p className="hint active-empty">No hay ejecuciones activas. Pulsa Play en una configuración para comenzar. Guardar una configuración no envía órdenes.</p>:<div className="bot-grid">{robots.map(bot=><AccountBotCard key={bot.id} bot={bot} busy={busy} action={action} onTrackingRemoved={removeTrackedBot}/>)}</div>}
        <footer><Icon name="shield" size={15}/><span>Trailing nativo de Binance · Persecución opcional · Protección por tramos opcional</span><span className="last-update">Actualizado {updated||'—'}</span></footer></>}
    {tab==='coin'&&coinOrigin&&<div className="coin-origin-bar"><button type="button" className="button secondary" onClick={()=>navigateToSection(coinOrigin.section,{restore:coinOrigin})}>Volver a {coinOrigin.label}</button></div>}
    <SectionLoader key={tab} onReady={flushPendingRestore}>
    {tab==='robots'&&<><div className="page-heading"><div><div className="eyebrow">CONFIGURACIONES REUTILIZABLES</div><h1>Robots configurados</h1><p>Activa, detén y ordena tus robots.</p></div><div className="guide-actions"><button className="button primary" onClick={()=>{setCreationKind('single');setTemplate(undefined);setEditing(null);}} disabled={!settings}><Icon name="plus"/>Nuevo robot normal</button><button className="button secondary" onClick={()=>{setCreationKind('repeat');setTemplate(undefined);setEditing(null);}} disabled={!settings}><Icon name="plus"/>Nuevo robot de repetición</button><button className="button secondary" disabled={!settings} onClick={()=>setStrategyEditor({})}><Icon name="plus"/>Nueva estrategia</button></div></div><ErrorBoundary fallbackTitle="No se pudo mostrar la tabla de robots"><PresetTable presets={presets.filter(preset=>!preset.config.marketStrategy)} openingTime={settings?.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME} jobs={activations.jobs} initialFilters={presetFilters} onFiltersChange={setPresetFilters} enqueue={activations.enqueue} cancelQueued={activations.cancel} busy={busy} action={action} onEdit={preset=>{setTemplate(undefined);setEditing(preset);}} onReplicate={preset=>{setCreationKind(preset.config.loop?'repeat':'single');setTemplate(preset);setEditing(null);}} onTest={preset=>navigateToSection('backtest',{testing:preset})}/></ErrorBoundary>
      <StrategyPresets presets={presets} jobs={activations.jobs} busy={busy||!settings} onCancel={activations.cancel}
        onEdit={preset=>setStrategyEditor({preset})} onCopy={copy=>setStrategyEditor({copy})}
        onTest={preset=>setStrategyEditor({preset,initialSimulation:true})}
        onStop={id=>void action(()=>api(`/presets/${id}/stop`,{},'POST'),'Detención solicitada.')}
        onDelete={preset=>void action(()=>api(`/presets/${preset.id}`,{revision:preset.revision??0},'DELETE'),'Robot eliminado.')}/>
    </>}
    {tab==='bstocks'&&<BStocksPage presets={presets.filter(preset=>!preset.config.marketStrategy)} busy={busy} onEdit={preset=>{setTemplate(undefined);setEditing(preset);}} onPlay={preset=>activations.enqueue([preset])} onCreate={(symbol,kind)=>{const repeat=kind==='repeat';setCreationKind(repeat?'repeat':'single');setTemplate({id:'',sortOrder:1,environment:settings?.environment??'demo',createdAt:'',updatedAt:'',changes:{},config:{...(repeat?repeatDefaultConfig:defaultConfig),symbol,scheduledLocal:kind==='scheduled'?DEFAULT_CHILE_START_TIME:undefined}});setEditing(null);}}/>}
    {tab==='backtest'&&<BacktestPage key={testing?.id??'standalone'} preset={testing?.config.marketStrategy?undefined:testing}
      presets={presets} onChoose={preset=>preset?.config.marketStrategy?setStrategyEditor({preset,initialSimulation:true}):setTesting(preset)} profiles={settings?.stopProtectionProfiles}
      onUpdated={saved=>{
        setTesting(current=>current?.id===saved.id&&(current.revision??0)<=(saved.revision??0)?saved:current);
        void refresh();void refreshPresets();
      }}/>}
    {tab==='coin'&&<CoinStatsPage key={coinTarget?`${coinTarget.environment??'demo'}:${coinTarget.symbol}`:'free'} initial={coinTarget} account={settings?.environment??dashboard?.environment??'demo'} dashboard={dashboard} presets={presets} jobs={activations.jobs}/>}
    {tab==='reports'&&<MarketReportsPage key={clientSession.profileId??'personal'}
      onReview={settings?(selection,initialSimulation)=>setStrategyEditor({selection,initialSimulation}):undefined}/>}
    {tab==='history'&&<HistoryView history={history} historyVersion={dashboard?.historyVersion} busy={busy} action={action}/>}
    {tab==='guide'&&<GuidePage/>}
    {tab==='protection'&&<ErrorBoundary fallbackTitle="No se pudo mostrar Asegurar tramos"><StopPositionsPage presets={presets} initialPosition={protectionTarget} profiles={settings?.stopProtectionProfiles??[]} environment={settings?.environment??'demo'} activity={protectionActivity} onConfigureRepeat={setPurchaseRepeat} onEditRobot={preset=>{if(preset.config.marketStrategy)setStrategyEditor({preset});else{setTemplate(undefined);setEditing(preset);}}} onSettings={()=>navigateToSection('settings',{anchor:'stop-profiles'})}/> </ErrorBoundary>}
    {tab==='settings'&&<SettingsPage settings={settings} busy={busy} action={action} canInvite={canInvite} remote={remote} profileName={clientSession.profileName} email={clientSession.email} remembered={clientSession.remembered} emergencyState={emergency} onLogout={logout}/>}
    </SectionLoader>
    <SectionLoader>{strategyEditor&&settings&&<StrategyReview {...strategyEditor} settings={settings}
      onClose={()=>setStrategyEditor(undefined)} onSaved={()=>{void refresh();void refreshPresets();}}
      onActivate={(preset,reviewId)=>activations.enqueue([{...preset,changes:{}}],false,undefined,reviewId)}/>}</SectionLoader>
    {pendingQueueCount>0&&<p className="hint queue-pending-link"><a href="#activation-queue" onClick={event=>{event.preventDefault();document.getElementById('activation-queue')?.focus();}}>{pendingQueueCount} pendientes en la cola</a></p>}
    <ActivationQueuePanel jobs={activations.jobs} error={activations.error} onCancel={activations.cancel}
      receipts={activations.receipts} unconfirmed={activations.unconfirmed} storageWarning={activations.storageWarning} onResolve={activations.resolveReceipt} onCheck={id=>activations.checkReceipt(id)} onViewSale={()=>navigateToSection('protection')} presetsById={presetsById}/>
    <ExecutionReviewHost/>
    </div></main><SectionLoader>{editing!==undefined&&<RobotForm executionActive={!!editing&&(presets.find(p=>p.id===editing.id)?.canPlay===false||!!presets.find(p=>p.id===editing.id)?.activeRun||!!presets.find(p=>p.id===editing.id)?.loopEnabled)} kind={creationKind} settings={settings} preset={editing??undefined} template={template} onClose={()=>{setEditing(undefined);setTemplate(undefined);}} onSaved={(executed,deferred,waitingSale)=>{setEditing(undefined);setTemplate(undefined);void refresh();void refreshPresets();setNotice((waitingSale?'Robot configurado: esperando la venta completa de la compra manual.':executed?'Configuración guardada y activación encolada.':'Configuración de robot guardada. Pulsa Play cuando quieras activarla.')+(deferred?' La validación de mercado se completará antes de enviar una compra.':''));}}/>}
    {purchaseRepeat&&<RobotForm kind="repeat" settings={settings} preset={purchaseRepeat.preset} purchaseRepeat={{...purchaseRepeat,onSaved:saved=>{
      purchaseRepeat.onSaved(saved);setPurchaseRepeat(undefined);void refresh();void refreshPresets();
    }}} onClose={()=>setPurchaseRepeat(undefined)}/>}</SectionLoader>
  </div></CoinNavigation.Provider>;
}
