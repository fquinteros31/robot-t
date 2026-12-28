import {lazy, Suspense, type ReactNode} from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { LivePnl } from './LivePnl';
import { dailyRobotPnl } from '../shared/history-stats';
import { SystemStatus } from './SystemStatus';
import { TelegramAlertSettingsCard } from './TelegramAlertSettings';
import { AccountOverview } from './AccountOverview';
import { PublicIp } from './PublicIp';
import { CoinLink,CoinNavigation } from './CoinLink';
import { isHistoryRun } from '../shared/history';
import Decimal from 'decimal.js';
import { usePresetState } from './usePresetState';
import { RobotIssuesPanel } from './RobotIssuesPanel';
import { isDashboardActiveRun, requiresPositionReview } from '../shared/execution-state';
import { useActivations } from './useActivations';
import { ActivationQueuePanel } from './ActivationQueuePanel';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Bot, Dashboard, Environment, RobotPresetView } from '../shared/types';
import type { ManualDailyPnl } from '../shared/manual-daily-pnl';
import { DEFAULT_MARKET_OPENING_TIME, isMarketOpeningTime, MARKET_SESSION_CLOSE } from '../shared/market-session';
import { effectiveEntryConfig } from '../shared/config-migration';
import { api, getClientSession, markClientLoggedOut, subscribeClientSession } from './api';
import { type RobotKind } from '../shared/robot-kind';
import { DEFAULT_CHILE_START_TIME } from '../shared/schedule';
import { useBotSounds } from './sounds';
import { ProtectionAlertStepControl, useProtectionActivity } from './ProtectionActivity';
import { startVisualPolling } from './visual-polling';
import type { PurchaseRepeatEditor } from './StopProtection';
import { fmt, money, date, environmentName, Icon, Alert, type Settings, finished, defaultConfig, repeatDefaultConfig, chileDay } from './ui-common';
import { displayPrice, displayQuantity } from './format-number';
import { botStatusSummary } from '../shared/status-summary';

const CoinStatsPage=lazy(()=>import('./CoinStatsPage'));
const GuidePage=lazy(()=>import('./GuidePage').then(m=>({default:m.GuidePage})));
const HistoryView=lazy(()=>import('./HistoryView').then(m=>({default:m.HistoryView})));
const RobotForm=lazy(()=>import('./RobotForm').then(m=>({default:m.RobotForm})));
const PresetTable=lazy(()=>import('./PresetTable').then(m=>({default:m.PresetTable})));
const BacktestPage=lazy(()=>import('./BacktestPage').then(m=>({default:m.BacktestPage})));
const BStocksPage=lazy(()=>import('./BStocksPage').then(m=>({default:m.BStocksPage})));
const StopProfilesSettings=lazy(()=>import('./StopProfilesSettings').then(m=>({default:m.StopProfilesSettings})));
const PasskeysSettings=lazy(()=>import('./PasskeysSettings').then(m=>({default:m.PasskeysSettings})));
const InvitationsSettings=lazy(()=>import('./PasskeysSettings').then(m=>({default:m.InvitationsSettings})));
const EmergencyPauseCard=lazy(()=>import('./PasskeysSettings').then(m=>({default:m.EmergencyPauseCard})));
const StopPositionsPage=lazy(()=>import('./StopProtection').then(m=>({default:m.StopPositionsPage})));

function SectionLoader({children}:{children:ReactNode}){
  return <ErrorBoundary><Suspense fallback={<p role="status" className="hint">Cargando sección…</p>}>{children}</Suspense></ErrorBoundary>;
}

export function App(){
  const clientSession=useSyncExternalStore(subscribeClientSession,getClientSession,getClientSession);
  const [menuOpen,setMenuOpen]=useState(false);
  const remote=clientSession.mode==='local-google'||clientSession.mode==='vps';
  const canInvite=remote&&(clientSession.canInvite??clientSession.profileId==='personal');
  async function logout(all=false){
    try{await api(all?'/logout-all':'/logout',{},'POST');markClientLoggedOut();}
    catch{setError('No se pudo confirmar el cierre de sesión. Comprueba la conexión y vuelve a intentarlo.');}
  }
  const [protectionTarget,setProtectionTarget]=useState<Bot>();
  const [purchaseRepeat,setPurchaseRepeat]=useState<PurchaseRepeatEditor>();
  function openProtection(bot:Bot){
    if(bot.config.stopProtection){setProtectionTarget(bot);setTab('protection');return;}
    setTab('dashboard');
    requestAnimationFrame(()=>{const row=document.getElementById('position-review-'+bot.id);const details=row?.closest('details');if(details)details.open=true;row?.scrollIntoView({block:'center'});});
  }
  const [coinTarget,setCoinTarget]=useState<{symbol:string;environment?:Environment}>();
  const [tab,setTab]=useState<'coin'|'bstocks'|'dashboard'|'robots'|'protection'|'backtest'|'history'|'guide'|'settings'>('protection');const [dashboard,setDashboard]=useState<Dashboard>();const [settings,setSettings]=useState<Settings>();const [marketPresets,setPresets]=useState<RobotPresetView[]>([]);const [error,setError]=useState('');const [notice,setNotice]=useState('');const [readErrors,setReadErrors]=useState<Record<string,string>>({});const refreshing=useRef(new Set<string>());const readError=Object.values(readErrors).filter(Boolean).join(' · ');const [editing,setEditing]=useState<RobotPresetView|null|undefined>();const [creationKind,setCreationKind]=useState<RobotKind>('single');const [template,setTemplate]=useState<RobotPresetView>();const [testing,setTesting]=useState<RobotPresetView>();const [busy,setBusy]=useState(false);const [updated,setUpdated]=useState('');
  const botsVersion=useRef<string|undefined>(undefined);
  const historyVersion=useRef<string|undefined>(undefined);
  const removedRunIds=useRef(new Set<string>());
  const removeTrackedBot=(id:string)=>{removedRunIds.current.add(id);setDashboard(previous=>previous?{...previous,bots:previous.bots.filter(bot=>bot.id!==id)}:previous);};
  const runtimeState=usePresetState();
  const presets=useMemo(()=>{
    const byId=new Map(marketPresets.map(p=>[p.id,p]));
    return runtimeState.snapshot?.map(p=>{const market=byId.get(p.id);return {...market,...p,afterSale:p.afterSale,afterSalePositionId:p.afterSalePositionId,afterSaleExternal:p.afterSaleExternal,changes:market?.changes??{},probability:market?.probability,probabilityError:market?.probabilityError,marketError:market?.marketError};})??marketPresets;
  },[marketPresets,runtimeState.snapshot]);
  const sounds=useBotSounds(dashboard?.bots,dashboard?.terminalBots);
  const protectionActivity=useProtectionActivity(tab==='protection'||sounds.enabled,sounds.protectionMovements,sounds.enabled);
  const marketVisible=tab==='robots'||tab==='bstocks';
  const refresh=useCallback(async()=>{
    async function read<T>(url:string,label:string,apply:(value:T)=>string|void){
      const path=url.split('?')[0];
      if(refreshing.current.has(path))return;refreshing.current.add(path);
      try{const value=await api<T>(url);const message=apply(value);setReadErrors(previous=>({...previous,[path]:message??''}));}
      catch(error){setReadErrors(previous=>({...previous,[path]:`${label}: ${(error as Error).message}`}));}
      finally{refreshing.current.delete(path);}
    }
    const dashboardQuery=new URLSearchParams({view:'active'});
    if(botsVersion.current)dashboardQuery.set('since',botsVersion.current);
    if(historyVersion.current)dashboardQuery.set('historySince',historyVersion.current);
    await Promise.allSettled([
      read<Dashboard>('/dashboard?'+dashboardQuery,'Saldo y operaciones',value=>{
        if(!value.bots&&(!value.botsVersion||value.botsVersion!==botsVersion.current))throw new Error('Respuesta incompleta del panel');
        botsVersion.current=value.botsVersion;
        historyVersion.current=value.historyVersion;
        setDashboard(previous=>({...value,bots:value.bots?.filter(bot=>!removedRunIds.current.has(bot.id))??previous!.bots}));
        setUpdated(new Date().toLocaleTimeString('es-CL',{timeZone:'America/Santiago'}));return value.error;}),
      read<Settings>('/settings','Configuración',value=>setSettings(value)),
      marketVisible&&!document.hidden&&read<RobotPresetView[]>('/presets','Datos de mercado',value=>setPresets(value))
    ]);
  },[marketVisible]);
  useEffect(()=>{
    const visible=()=>{if(!document.hidden)void refresh();};
    void refresh();
    const timer=setInterval(()=>{if(!document.hidden||sounds.enabled)void refresh();},5000);
    document.addEventListener('visibilitychange',visible);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[refresh,sounds.enabled]);
  async function action(fn:()=>Promise<unknown>,message?:string){setBusy(true);setNotice('');setError('');try{await fn();if(message)setNotice(message);}catch(e){setError((e as Error).message);}finally{setBusy(false);void refresh();void runtimeState.refresh();}}
  const activations=useActivations(runtimeState.refresh);
  const robots=dashboard?.bots.filter(isDashboardActiveRun)??[];const positionReviews=dashboard?.bots.filter(requiresPositionReview)??[];const history=useMemo(()=>dashboard?.bots.filter(isHistoryRun)??[],[dashboard?.bots]);
  const historyCount=dashboard?.historyCount??history.length;
  const accountRobots=robots.filter(bot=>bot.environment===dashboard?.environment);
  const activeRobotCapital=dashboard?accountRobots.reduce((total,bot)=>total.add(bot.capitalReserved),new Decimal(0)).toFixed():undefined;
  const robotCapitalDifference=dashboard?.available!==undefined&&activeRobotCapital!==undefined?new Decimal(dashboard.available).sub(activeRobotCapital):undefined;
  return <CoinNavigation.Provider value={(symbol,environment)=>{setCoinTarget({symbol,environment});setTab('coin');window.scrollTo(0,0);}}>
    <div className="app-shell horizontal-shell">
    <aside className="sidebar">
      <a className="brand" href="/" aria-label="Spot inicio"><span className="brand-icon"><Icon name="bot" size={24}/></span>spot<span className="brand-dot">.</span></a>
      <button type="button" className="workspace-menu" aria-controls="workspace-pages" aria-expanded={menuOpen} onClick={()=>setMenuOpen(!menuOpen)}>
        <Icon name="grid" size={16}/>{menuOpen?'Cerrar menú':'Menú'}
      </button>
      <nav id="workspace-pages" aria-label="Secciones" className={menuOpen?'is-open':''}>
        {([['dashboard','grid','Mi cuenta'],['robots','bot','Robots'],['bstocks','chart','bStocks'],['protection','shield','Asegurar tramos'],['backtest','chart','Probar robot'],['history','clock','Historial'],['coin','chart','Por moneda'],['guide','book','Guía y CSV'],['settings','settings','Configuración']] as const).map(([id,icon,label])=><button key={id} aria-current={tab===id?'page':undefined} className={`nav-item ${tab===id?'active':''}`} onClick={()=>{if(id==='coin')setCoinTarget(undefined);if(id==='backtest')setTesting(undefined);if(id==='protection')setProtectionTarget(undefined);setTab(id);setMenuOpen(false);window.scrollTo(0,0);}}><Icon name={icon}/>{label}{id==='history'&&historyCount>0&&<span className="count">{historyCount}</span>}</button>)}
      </nav>
      <button className="profile-link" type="button" title={clientSession.email??'Configuración de tu perfil'} onClick={()=>{setMenuOpen(false);setTab('settings');window.scrollTo(0,0);}}>
        <span className="dot"/><span>{clientSession.profileName??'Personal'}</span>
        <small>{clientSession.mode==='vps'?'VPS':'Local'}</small>
      </button>
    </aside>
    <main><header className="topbar">
      <DailyPnl history={history} historyVersion={dashboard?.historyVersion} environment={settings?.environment??dashboard?.environment??'demo'} loaded={!!dashboard}/>
      <button type="button" className="sound-toggle" aria-pressed={sounds.enabled} onClick={()=>void sounds.toggle()} title="Avisos de operaciones mientras esta página esté abierta">{sounds.enabled?'Sonido activado':'Activar sonido'}</button>
      {tab==='protection'&&<ProtectionAlertStepControl activity={protectionActivity}/>}
      <select data-mode={settings?.environment??dashboard?.environment??'demo'} className="account-selector" aria-label="Cuenta mostrada" value={settings?.environment??dashboard?.environment??'demo'} disabled={busy} onChange={e=>void action(()=>api('/environment',{environment:e.target.value}))}>{(['demo','testnet','real'] as const).map(env=><option key={env} value={env} disabled={env!=='demo'&&!settings?.availableModes[env]}>{environmentName[env]}</option>)}</select>
    </header>
    <div className="content">{runtimeState.error&&<p role="status" className="hint">{runtimeState.error}</p>}{sounds.message&&<p className="sound-message" role="status">{sounds.message}</p>}{error&&<Alert onClose={()=>setError('')}>{error}</Alert>}{readError&&<Alert onClose={()=>setReadErrors({})}>{readError}{updated&&<small>Última lectura correcta: {updated}. Los datos pueden estar desactualizados.</small>}</Alert>}{notice&&<div className="notice" role="status">✓ {notice}<button className="icon-button" aria-label="Cerrar aviso" onClick={()=>setNotice('')}><Icon name="close" size={16}/></button></div>}
    {!!dashboard?.deniedEnvironments?.length&&<Alert>Binance rechazó consultas privadas en {dashboard.deniedEnvironments.map(env=>environmentName[env]).join(', ')}. Los datos pueden estar desactualizados. Verifica las órdenes directamente en Binance y revisa la clave, la IP y los permisos.</Alert>}
    {dashboard?.backgroundPaused&&<div className="notice" role="status"><strong>Prioridad de ejecución</strong><p>{dashboard.backgroundPauseReason}. Saldo, precios visuales, estadísticas y pruebas históricas en pausa. Se reanudarán automáticamente; las órdenes y la protección siguen funcionando.</p></div>}
    {tab==='robots'&&<section className="robots-usdt-balance" aria-label="Saldo USDT disponible">
      <div className="robots-usdt-label"><Icon name="wallet" size={20}/><div><span>USDT disponibles</span><small>{environmentName[dashboard?.environment??settings?.environment??'demo']}</small></div></div>
      <strong>{money(dashboard?.available)}</strong>
      <div className="robots-capital-summary robots-active-capital"><span>Total en robots activos</span><strong>{money(activeRobotCapital)}</strong><small>{accountRobots.length} {accountRobots.length===1?'robot':'robots'} · Monto asignado, incluidos los programados</small></div>
      <div className="robots-capital-summary robots-capital-difference"><span>Diferencia</span><strong className={robotCapitalDifference?.isNegative()?'negative':''}>{money(robotCapitalDifference?.toFixed())}</strong><small>{robotCapitalDifference===undefined?'Esperando saldo disponible':robotCapitalDifference.isNegative()?'USDT que faltan para cubrir los robots':robotCapitalDifference.isZero()?'El saldo cubre justo el total de los robots':'USDT que sobran al cubrir los robots'}</small></div>
      <small className={dashboard?.balanceError?'robots-usdt-warning':''}>{dashboard?.balanceError?`Saldo sin actualizar${dashboard.balanceUpdatedAt?` · Última lectura: ${date(dashboard.balanceUpdatedAt)}`:''}. ${dashboard.balanceError}`:dashboard?.balanceUpdatedAt?`Última lectura: ${date(dashboard.balanceUpdatedAt)}`:'Consultando saldo USDT…'}</small>
    </section>}
    {(tab==='robots'||tab==='dashboard')&&<RobotIssuesPanel presets={presets} jobs={activations.jobs} error={activations.error} busy={busy} onRetry={activations.retryNow} onEdit={preset=>{setTemplate(undefined);setEditing(preset);}} onCancel={activations.cancel} onClearError={activations.clearError} onProtect={openProtection}/>}
    {tab==='dashboard'&&<><div className="page-heading"><div><div className="eyebrow">TU CAPITAL, BAJO CONTROL</div><h1>Mi cuenta</h1><p>Configura muchos robots y activa los que quieras.</p></div><div className="guide-actions"><button className="button primary" onClick={()=>{setCreationKind('single');setTemplate(undefined);setEditing(null);}} disabled={!settings}><Icon name="plus"/>Nueva configuración</button></div></div>
    {dashboard?.environment==='demo'&&<div className="demo-banner"><span className="demo-mark">PRUEBA LOCAL</span><p>Explora con <strong>1.000 USDT ficticios</strong>. Los eventos de compra y venta se activan manualmente; no se envían órdenes a Binance.</p><button onClick={()=>setTab('settings')}>Conectar Binance <Icon name="arrow" size={16}/></button></div>}
    {dashboard?.balanceError&&<Alert>Consulta de saldo USDT: {dashboard.balanceError}<small>{dashboard.balanceUpdatedAt?`Se conserva la lectura del ${date(dashboard.balanceUpdatedAt)}. Puede estar desactualizada.`:'Aún no hay una lectura de saldo disponible.'}</small></Alert>}
    <section className="capital-panel"><div className="balance-main"><div className="label"><Icon name="wallet" size={18}/> USDT disponibles</div><div className="big-balance">{fmt(dashboard?.available)} <span>USDT</span></div><span className="balance-caption">{dashboard?.environment==='demo'?'Capital ficticio para pruebas':'Saldo libre informado por Binance'}</span></div><div className="capital-grid"><div><span>Capital solicitado por entradas</span><strong>{money(dashboard?.reserved)}</strong><small>Puede superar el saldo disponible</small></div><div><span>Invertido en robots</span><strong>{money(dashboard?.invested)}</strong><small>Posiciones pendientes de salida</small></div><div className="available"><span>Saldo libre actual</span><strong>{money(dashboard?.available)}</strong><small>{dashboard?.balanceUpdatedAt?`Lectura: ${date(dashboard.balanceUpdatedAt)}`:'Consultando saldo USDT…'}</small></div></div><div className="usage"><span>Capital utilizado <strong>{fmt(dashboard?.utilization??0,1)}%</strong></span><div className="progress"><i style={{width:`${dashboard?.utilization??0}%`}}/></div><span>{money(dashboard?.usdtLocked)} bloqueados en Binance</span></div><div className="capital-footnote">Puedes activar configuraciones por un total mayor al saldo. Las primeras compras confirmadas usan el dinero; Binance cancelará las posteriores si ya no queda saldo suficiente.</div></section>
    <div className="metrics-row"><div className="metric"><span>P/L abierto de robots</span>{(dashboard?.openPositionsCount??0)>0&&dashboard?.openPositionsUnpriced===dashboard?.openPositionsCount?<strong>Sin cotización</strong>:<strong className={Number(dashboard?.openPnl??0)<0?'negative':'positive'}>{Number(dashboard?.openPnl??0)>0?'+':''}{money(dashboard?.openPnl)} <small>{fmt(dashboard?.openPnlPercent)}%</small>{(dashboard?.openPositionsUnpriced??0)>0&&<small> · Parcial ({dashboard!.openPositionsCount!-dashboard!.openPositionsUnpriced!}/{dashboard!.openPositionsCount})</small>}{(dashboard?.openPositionsStale??0)>0&&<small> · {dashboard!.openPositionsStale} desact.</small>}</strong>}</div><div className="metric"><span>Robots esperando entrada</span><strong>{robots.filter(b=>!b.tradingDisabled).length}<small>Una compra por robot</small></strong></div><div className="metric"><span>Solo monitoreo</span><strong>{robots.filter(b=>b.tradingDisabled).length}<small>Salida alojada en Binance</small></strong></div></div>
    {dashboard&&<AccountOverview robots={robots} review={positionReviews.length}/>}
    <div className="section-heading"><h2>Ejecuciones activas <span>{robots.length}</span></h2><span className="sync"><span className="dot"/>{dashboard?.stream??'Conectando al servidor…'}</span></div>
    {robots.length===0?<p className="hint active-empty">No hay ejecuciones activas. Pulsa Play en una configuración para comenzar.</p>:<div className="bot-grid">{robots.map(bot=><BotCard key={bot.id} bot={bot} busy={busy} action={action} onTrackingRemoved={removeTrackedBot}/>)}</div>}
    {positionReviews.length>0&&<details className="stopped-position-review" aria-label="Robots detenidos con posiciones por revisar"><summary>Robots detenidos · posiciones por revisar <strong>{positionReviews.length}</strong></summary><p className="hint">Estas ejecuciones están detenidas y su salida fue cancelada o rechazada. Eliminar la configuración no borra la compra histórica ni confirma una venta en Binance. Aquí puedes revisar sus datos y volver a proteger solo si lo decides.</p><div className="bot-grid">{positionReviews.map(bot=><div key={bot.id} id={'position-review-'+bot.id}>{bot.presetId&&!presets.some(preset=>preset.id===bot.presetId)&&<p className="hint deleted-configuration">Configuración eliminada · ejecución histórica</p>}<BotCard bot={bot} busy={busy} action={action} onTrackingRemoved={removeTrackedBot}/></div>)}</div></details>}
    <footer><Icon name="shield" size={15}/><span>Trailing nativo de Binance · Persecución opcional · Protección por tramos opcional</span><span className="last-update">Actualizado {updated||'—'}</span></footer></>}
    <SectionLoader key={tab}>
    {tab==='robots'&&<><div className="page-heading"><div><div className="eyebrow">CONFIGURACIONES REUTILIZABLES</div><h1>Robots configurados</h1><p>Activa, detén y ordena todos tus robots desde esta tabla.</p></div><div className="guide-actions"><button className="button primary" onClick={()=>{setCreationKind('single');setTemplate(undefined);setEditing(null);}} disabled={!settings}><Icon name="plus"/>Nuevo robot normal</button><button className="button secondary" onClick={()=>{setCreationKind('repeat');setTemplate(undefined);setEditing(null);}} disabled={!settings}><Icon name="plus"/>Nuevo robot de repetición</button></div></div><PresetTable presets={presets} openingTime={settings?.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME} jobs={activations.jobs} enqueue={activations.enqueue} cancelQueued={activations.cancel} busy={busy} action={action} onEdit={preset=>{setTemplate(undefined);setEditing(preset);}} onReplicate={preset=>{setCreationKind(preset.config.loop?'repeat':'single');setTemplate(preset);setEditing(null);}} onTest={preset=>{setTesting(preset);setTab('backtest');}}/></>}
    {tab==='bstocks'&&<BStocksPage presets={presets} busy={busy} onEdit={preset=>{setTemplate(undefined);setEditing(preset);}} onPlay={preset=>activations.enqueue([preset])} onCreate={(symbol,kind)=>{const repeat=kind==='repeat';setCreationKind(repeat?'repeat':'single');setTemplate({id:'',sortOrder:1,environment:settings?.environment??'demo',createdAt:'',updatedAt:'',changes:{},config:{...(repeat?repeatDefaultConfig:defaultConfig),symbol,scheduledLocal:kind==='scheduled'?DEFAULT_CHILE_START_TIME:undefined}});setEditing(null);}}/>}
    {tab==='backtest'&&<BacktestPage key={testing?.id??'standalone'} preset={testing} profiles={settings?.stopProtectionProfiles} onUpdated={()=>{void refresh();setNotice('Configuración del robot actualizada desde la prueba histórica.');}}/>}
    {tab==='coin'&&<CoinStatsPage key={coinTarget?.symbol??''} initial={coinTarget} account={settings?.environment??dashboard?.environment??'demo'} dashboard={dashboard} presets={presets} jobs={activations.jobs}/>}
    {tab==='history'&&<HistoryView history={history} historyVersion={dashboard?.historyVersion} busy={busy} action={action}/>}
    {tab==='guide'&&<GuidePage/>}
    {tab==='protection'&&<StopPositionsPage presets={presets} initialPosition={protectionTarget} profiles={settings?.stopProtectionProfiles??[]} environment={settings?.environment??'demo'} activity={protectionActivity} onConfigureRepeat={setPurchaseRepeat} onSettings={()=>{setTab('settings');requestAnimationFrame(()=>document.getElementById('stop-profiles')?.scrollIntoView());}}/>}
    {tab==='settings'&&<div className="workspace-settings">
      <div className="page-heading"><div><div className="eyebrow">TU PERFIL</div><h1>Configuración</h1>
        <p>Gestiona tus conexiones, permisos y preferencias de operación.</p>
      </div></div>
      <nav className="settings-links" aria-label="Ir a una sección de configuración">
        <a href="#connections">Binance</a><a href="#security">Llaves de acceso</a><a href="#emergency">Pausa de emergencia</a>
        <a href="#telegram">Telegram</a>{canInvite&&<a href="#invitations">Invitaciones</a>}<a href="#stop-profiles">Tramos</a>
      </nav>
      {remote&&<section className="settings-card session-card">
        <div><h2>{clientSession.profileName??'Personal'}</h2><span>{clientSession.email}</span></div>
        <div><strong>{clientSession.remembered?'Dispositivo de confianza':'Sesión temporal'}</strong>
          {clientSession.remembered?<p>Se renueva al usar este equipo. Cierra sesión para olvidarlo.</p>
            :<a href="/auth/google/start?remember=1">Mantener mi sesión con Google en este equipo</a>}</div>
        <span className="session-actions"><button type="button" className="button secondary" onClick={()=>void logout(false)}>Cerrar sesión</button><button type="button" className="button secondary" onClick={()=>void logout(true)}>Cerrar todas las sesiones</button></span>
      </section>}
      <div id="emergency"><EmergencyPauseCard/></div>
      <div className="access-grid">
        <div id="security"><PasskeysSettings/></div>
        <div id="telegram"><TelegramAlertSettingsCard/></div>
      </div>
      {canInvite&&<div id="invitations"><InvitationsSettings/></div>}
      <div id="connections"><SettingsPage settings={settings} busy={busy} action={action}/></div>
      <StopProfilesSettings profiles={settings?.stopProtectionProfiles??[]} busy={busy} action={action}/>
      <SystemStatus/>
    </div>}
    </SectionLoader>
    <ActivationQueuePanel jobs={activations.jobs} error={activations.error} onCancel={activations.cancel}
      receipts={activations.receipts} unconfirmed={activations.unconfirmed} onResolve={activations.resolveReceipt}/>
    </div></main><SectionLoader>{editing!==undefined&&<RobotForm executionActive={!!editing&&(presets.find(p=>p.id===editing.id)?.canPlay===false||!!presets.find(p=>p.id===editing.id)?.activeRun||!!presets.find(p=>p.id===editing.id)?.loopEnabled)} kind={creationKind} settings={settings} preset={editing??undefined} template={template} onClose={()=>{setEditing(undefined);setTemplate(undefined);}} onSaved={(executed,deferred,waitingSale)=>{setEditing(undefined);setTemplate(undefined);void refresh();void runtimeState.refresh();setNotice((waitingSale?'Robot configurado: esperando la venta completa de la compra manual.':executed?'Configuración guardada y activación encolada.':'Configuración de robot guardada. Pulsa Play cuando quieras activarla.')+(deferred?' La validación de mercado se completará antes de enviar una compra.':''));}}/>}
    {purchaseRepeat&&<RobotForm kind="repeat" settings={settings} preset={purchaseRepeat.preset} purchaseRepeat={{...purchaseRepeat,onSaved:saved=>{
      purchaseRepeat.onSaved(saved);setPurchaseRepeat(undefined);void refresh();void runtimeState.refresh();
    }}} onClose={()=>setPurchaseRepeat(undefined)}/>}</SectionLoader>
  </div></CoinNavigation.Provider>;
}

function BotCard({bot,busy,action,onTrackingRemoved}:{bot:Bot;busy:boolean;onTrackingRemoved:(id:string)=>void;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const entryConfig=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');
  const [cancelConfirm,setCancelConfirm]=useState(false),[stopBusy,setStopBusy]=useState(false),[stopError,setStopError]=useState('');
  const [reprotectConfirm,setReprotectConfirm]=useState(false);
  const exitUnprotected=bot.exitOrder&&['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(bot.exitOrder.status);
  const canReprotect=bot.status==='MONITORING_ONLY'&&bot.tradingDisabled&&exitUnprotected&&Number(bot.exitOrder!.origQty)>Number(bot.exitOrder!.executedQty);
  const [removeTrackingConfirm,setRemoveTrackingConfirm]=useState(false);
  const summary=botStatusSummary(bot);
  const stop=async()=>{setStopBusy(true);setStopError('');try{await api(`/bots/${bot.id}/cancel`,{});setCancelConfirm(false);}catch(error){setStopError((error as Error).message);}finally{setStopBusy(false);}};
  return <article className={`bot-card ${summary.alert?'has-error':''}`}><div className="bot-title"><div className="coin-symbol">{bot.config.symbol.slice(0,1)}</div><div><h3><CoinLink environment={bot.environment} symbol={bot.config.symbol}>{bot.config.symbol.replace('USDT','')}<span> / USDT</span></CoinLink></h3><small>{environmentName[bot.environment]} · {date(bot.createdAt)}</small></div></div><div className={`bot-status tone-${summary.tone} ${bot.tradingDisabled&&!exitUnprotected?'protected':''}`}><strong>{summary.label}</strong><span className="status-detail">{summary.detail}</span><small>Entorno: {environmentName[bot.environment]} · Par: {bot.config.symbol} · Última comprobación: {date(summary.lastCheckedAt)} · Acción: {summary.action}</small></div>{bot.scheduledAt&&<div className="schedule-note"><Icon name="clock" size={17}/><span>Inicio: <strong>{date(bot.scheduledAt)} · Chile</strong>{bot.startedAt&&<small>Entrada enviada: {date(bot.startedAt)}</small>}</span></div>}{stopError&&<Alert onClose={()=>setStopError('')}>{stopError}<small>Entorno: {environmentName[bot.environment]} · Par: {bot.config.symbol} · Última comprobación: {date(summary.lastCheckedAt)} · Acción: revisar el error antes de repetir.</small></Alert>}
  <dl className="bot-data">{bot.config.loop&&bot.config.loopMaxLossPercent!==undefined&&<div><dt>Pérdida máxima de sesión</dt><dd>−{bot.config.loopMaxLossPercent}%<small>Acumulado neto: {fmt(bot.loopCumulativePnlPercent??0)}%{bot.loopLossStopped?' · Repetición detenida':''}</small></dd></div>}{bot.config.loop&&bot.config.nearLow&&<div><dt>Cercanía al mínimo</dt><dd>{bot.config.nearLow.mode==='since'?`Desde ${bot.config.nearLow.sinceLocal} Chile`:bot.config.nearLow.mode==='manual'?`Mínimo inicial ${displayPrice(bot.config.nearLow.initialPrice)} USDT`:`Últimas ${bot.config.nearLow.lookbackMinutes/60} h`} · hasta +{bot.config.nearLow.distancePercent}%<small>{bot.nearLowState?.reason??(bot.nearLowState?.acceptedAt?'Cercanía validada':'Esperando cercanía; activa en cuanto cumpla')}</small>{bot.nearLowState?.low&&<small>Mínimo {displayPrice(bot.nearLowState.low)} · distancia {fmt(bot.nearLowState.distancePercent)}%</small>}</dd></div>}{bot.config.pullback&&<><div><dt>Ruta de compra</dt><dd>{bot.entryStrategy==='pullback'?'Pullback desde máximo':bot.entryStrategy==='pursuit'?'Rebote desde apertura':bot.config.pursuitOnly?'Observando rebotes':'Principal'}</dd></div><div><dt>Pullback</dt><dd>{bot.pullbackState?.invalidated?'Invalidado':bot.pullbackState?.attempted?'Trailing enviado':'Observando subida y corrección'}{bot.pullbackState&&<small>Máximo {displayPrice(Number(bot.pullbackState.high))}{bot.pullbackState.armedHigh?` · corrección desde ${displayPrice(Number(bot.pullbackState.armedHigh))}`:''}</small>}{bot.pullbackState?.reason&&<small>{bot.pullbackState.reason}</small>}</dd></div></>}{entryConfig.activationTimeoutSeconds!==undefined&&<div><dt>Tiempo sin compra tras activar</dt><dd>{entryConfig.activationTimeoutSeconds} segundos<small>{bot.entryTrackingAt||bot.weaknessActivatedAt?`Desde ${new Date(bot.entryTrackingAt??bot.weaknessActivatedAt!).toLocaleTimeString('es-CL')}`:'Espera activar el seguimiento'}</small></dd></div>}{entryConfig.weaknessPercent!==undefined&&<div><dt>Pérdida de fuerza</dt><dd>{fmt(entryConfig.weaknessPercent)}%{bot.weaknessActivationPrice?<small>Referencia fija {displayPrice(bot.weaknessActivationPrice)} · cancela en {displayPrice(Number(bot.weaknessActivationPrice)*(1-entryConfig.weaknessPercent/100))}</small>:<small>Espera activar el trailing</small>}</dd></div>}{bot.config.loopStopRisePercent!==undefined&&<div><dt>Protección por subida de sesión</dt><dd>{bot.loopRiseStopped?'Nuevas compras detenidas':`Límite +${fmt(bot.config.loopStopRisePercent)}%`}{bot.loopSessionStartPrice&&<small>Inicio fijo {displayPrice(bot.loopSessionStartPrice)} · detiene en {displayPrice(Number(bot.loopSessionStartPrice)*(1+bot.config.loopStopRisePercent/100))}</small>}</dd></div>}{bot.config.loopActivationDropPercent!==undefined&&<div><dt>Activar después de caída</dt><dd>{fmt(Math.abs(bot.config.loopActivationDropPercent))}%<small>{bot.config.loopDropReference==='rolling-high'?`Máximo móvil de ${bot.config.loopDropWindowMinutes??5} min`:'Precio al comenzar cada intento'}</small>{bot.dropReferencePrice&&<small>Referencia {displayPrice(bot.dropReferencePrice)} · activa en {money(Number(bot.dropReferencePrice)*(1+bot.config.loopActivationDropPercent/100))}</small>}</dd></div>}<div><dt>Caída de persecución</dt><dd>{!bot.config.pursuit||bot.config.cancelDropPercent===undefined?'Desactivada':`${fmt(bot.config.cancelDropPercent)}% desde ${displayPrice(bot.cancellationReferencePrice)}`}</dd></div><div><dt>Plazo general</dt><dd>{bot.generalCancelRequested?'Agotado · nuevas compras detenidas':bot.config.cancelAfterMinutes===undefined?'Sin límite':`${bot.config.cancelAfterMinutes} minutos`}</dd></div>{bot.config.pursuit&&<div><dt>Persecución por caída</dt><dd>{bot.config.pursuitOnly?(bot.pursuitUsed?'Solo persecución · entrada enviada':'Solo persecución · esperando caída'):bot.pursuitUsed?'Segunda entrada':bot.pursuitCancelRequested?'Confirmando cancelación':`Primera entrada · plazo ${bot.config.cancelDropPercent}% de caída`}</dd></div>}<div><dt>Capital reservado</dt><dd>{money(bot.capitalReserved)}</dd></div><div><dt>Trailing BUY</dt><dd>{fmt(entryConfig.entryTrailingPercent)}%</dd></div><div><dt>Activation Price</dt><dd>{entryConfig.activationMode==='none'?'Sin activación adicional':entryConfig.activationMode==='percent'?`+${fmt(entryConfig.activationValue)}%`:displayPrice(entryConfig.activationValue)}</dd></div><div><dt>Salida {exitUnprotected?'cancelada':bot.tradingDisabled?'alojada':'elegida'}</dt><dd>{effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback').exitMode==='stop'?'Stop Loss Market':'Trailing SELL'} · {fmt(effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback').exitPercent)}%</dd></div><div><dt>Posición a vender</dt><dd>{fmt(bot.config.sellPercent,0)}%</dd></div>{bot.averageBuyPrice&&<><div><dt>Compra media</dt><dd>{displayPrice(bot.averageBuyPrice)}</dd></div><div><dt>Precio actual</dt><dd>{displayPrice(bot.price)}</dd></div><div><dt>{exitUnprotected?'Cantidad pendiente de protección':'Cantidad protegida'}</dt><dd>{displayQuantity(exitUnprotected?Math.max(0,Number(bot.exitOrder!.origQty)-Number(bot.exitOrder!.executedQty)):bot.exitQty)}</dd></div><div><dt>Máximo / mínimo observado</dt><dd>{fmt(bot.highest)} / {fmt(bot.lowest)}</dd></div><div><dt>Drawdown máximo observado</dt><dd>{fmt(bot.maxDrawdown)}%</dd></div></>}{bot.exitOrder?.stopPrice&&<div><dt>Stop Price</dt><dd>{displayPrice(bot.exitOrder.stopPrice)}</dd></div>}</dl>
  <LivePnl bot={bot}/>
  {!bot.buyCost&&<EntryMovement bot={bot}/>}
  {bot.config.sellPercent<100&&<p className="partial-note">El {fmt(100-bot.config.sellPercent,0)}% restante no será administrado por este robot.</p>}
  <div className="order-note">{exitUnprotected?<><span className="dot"/><span>Venta cancelada en Binance: posición sin protección activa.</span></>:bot.externalExit?<><Icon name="shield" size={16}/><span>Venta externa {bot.exitOrder?.type} en Binance: {bot.exitOrder?.status}. El robot la vigila y no enviará otra SELL.</span></>:bot.tradingDisabled?<><Icon name="shield" size={16}/><span>Salida alojada en Binance: {bot.exitOrder?.status}<br/>Robot desactivado para trading.</span></>:<><span className="dot"/><span>Estado de entrada: {bot.entryOrder?.status??'Sin confirmar'}</span></>}</div>
  {canReprotect&&(reprotectConfirm?<div className="inline-confirm"><span>Se comprobarán saldo y órdenes abiertas antes de crear una nueva venta para la cantidad pendiente.</span><button className="button danger" disabled={busy} onClick={()=>void action(async()=>{const result=await api(`/bots/${bot.id}/reprotect`,{});setReprotectConfirm(false);return result;})}>Sí, volver a proteger</button><button className="button secondary" disabled={busy} onClick={()=>setReprotectConfirm(false)}>Volver</button></div>:<button className="button secondary full" disabled={busy} onClick={()=>setReprotectConfirm(true)}>Volver a proteger</button>)}
  {requiresPositionReview(bot)&&(removeTrackingConfirm?<div className="inline-confirm"><span>Se quitará esta ejecución del panel y se conservará un registro de auditoría. Tu saldo y cualquier resto en Binance quedan intactos; no se envían órdenes.</span><button type="button" className="button danger" disabled={busy} onClick={()=>void action(async()=>{await api(`/bots/${bot.id}/remove-tracking`,{acknowledgeLocalRemoval:true});onTrackingRemoved(bot.id);},'Seguimiento eliminado.')}>Sí, eliminar seguimiento</button><button type="button" className="button secondary" disabled={busy} onClick={()=>setRemoveTrackingConfirm(false)}>Volver</button></div>:<button type="button" className="button delete-preset full" disabled={busy} onClick={()=>{setReprotectConfirm(false);setRemoveTrackingConfirm(true);}}>Eliminar del seguimiento</button>)}
  {!finished(bot)&&!exitUnprotected&&!(bot.userStopRequested&&bot.tradingDisabled)&&(cancelConfirm?<div className="inline-confirm"><span>¿Desactivar el robot? Se cancelará la compra pendiente y se conservará la salida si ya compró.</span><button className="button danger" disabled={stopBusy} onClick={()=>void stop()}>Sí, cancelar</button><button className="button secondary" onClick={()=>setCancelConfirm(false)}>Volver</button></div>:<button className="button secondary full" disabled={stopBusy} onClick={()=>setCancelConfirm(true)}>{bot.userStopRequested?'Reintentar detención':bot.entrySubmitted?'Desactivar robot':'Cancelar programación'}</button>)}
  {bot.environment==='demo'&&<div className="demo-controls"><span>EVENTOS DE PRUEBA · MANUALES</span>{!bot.tradingDisabled&&['ENTRY_PENDING','ENTRY_PARTIALLY_FILLED'].includes(bot.status)?<><button disabled={busy||bot.status==='ENTRY_PARTIALLY_FILLED'} onClick={()=>void action(()=>api(`/demo/${bot.id}/event`,{event:'partial'}))}>Compra parcial</button><button disabled={busy} onClick={()=>void action(()=>api(`/demo/${bot.id}/event`,{event:'filled'}))}>Compra completa</button></>:bot.tradingDisabled&&bot.status==='MONITORING_ONLY'&&!exitUnprotected&&<><button disabled={busy} onClick={()=>void action(()=>api(`/demo/${bot.id}/event`,{event:'price',price:String(Number(bot.price??bot.averageBuyPrice)*1.02)}))}>Precio +2%</button><button disabled={busy} onClick={()=>void action(()=>api(`/demo/${bot.id}/event`,{event:'sell'}))}>Ejecutar venta</button></>}</div>}
  <details><summary>Identificadores de órdenes</summary><p className="order-ids">BUY: {bot.entryOrder?.orderId??'—'} · {bot.entryClientId}<br/>SELL: {bot.exitOrder?.orderId??'—'} · {bot.exitClientId}<br/>Última confirmación BUY: {bot.entryConfirmedAt?date(bot.entryConfirmedAt):'Pendiente'}<br/>Última confirmación SELL: {bot.exitConfirmedAt?date(bot.exitConfirmedAt):'Pendiente'}{bot.exitOrderHistory?.map(order=><span key={order.orderId}><br/>SELL anterior: {order.orderId} / {order.clientOrderId}</span>)}</p></details></article>;
}

function EntryMovement({bot}:{bot:Bot}){
  const entryConfig=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');
  const current=bot.entryCurrentPrice;
  const reference=bot.entryTrackingPrice??bot.entryReferencePrice;
  const change=current!==undefined&&reference!==undefined&&Number(reference)>0?(Number(current)/Number(reference)-1)*100:undefined;
  const rebound=current!==undefined&&bot.entryObservedLow&&Number(bot.entryObservedLow)>0?(Number(current)/Number(bot.entryObservedLow)-1)*100:undefined;
  const requestedTarget=bot.entryParams?.stopPrice??bot.entryOrder?.stopPrice;
  const target=requestedTarget&&Number(requestedTarget)>0?requestedTarget:undefined;
  const progress=rebound===undefined?undefined:Math.max(0,Math.min(100,rebound/entryConfig.entryTrailingPercent*100));
  const status=bot.status==='SCHEDULED'?'Inicio programado; entrada aún no enviada':bot.entryTrackingAt?'Trailing activo confirmado por Binance':bot.entryOrder?.trailingTime===-1?'Esperando activación del trailing':bot.environment==='demo'?'Prueba local: compra mediante eventos manuales':'Esperando confirmación de activación de Binance';
  return <section className="entry-movement" aria-label="Movimiento antes de la compra"><h4>Movimiento antes de la compra</h4><p className="hint">{status}</p>
    {bot.entryMarketError&&<Alert>{bot.entryMarketError}</Alert>}
    <div className="entry-current"><span>Precio actual</span><strong>{current===undefined?'Esperando precio':`${displayPrice(current)} USDT`}</strong><small className={change!==undefined&&change<0?'negative':'positive'}>{change===undefined?'Sin referencia todavía':`${change>0?'+':''}${fmt(change)}% desde ${bot.entryTrackingPrice?'el inicio observado del trailing':'la referencia inicial'}`}</small></div>
    <dl className="bot-data"><div><dt>Referencia inicial</dt><dd>{displayPrice(bot.entryReferencePrice)} USDT</dd></div>
      <div><dt>Activación configurada</dt><dd>{target?`${displayPrice(target)} USDT`:bot.status==='SCHEDULED'&&entryConfig.activationMode!=='none'?'Se calcula al iniciar':'Desde el siguiente trade'}</dd></div>
      {bot.entryTrackingAt&&<><div><dt>Trailing activado · Chile</dt><dd>{date(bot.entryTrackingAt)}</dd></div><div><dt>Precio inicial del trailing (aprox.)</dt><dd>{displayPrice(bot.entryTrackingPrice)} USDT</dd></div><div><dt>Mínimo observado</dt><dd>{displayPrice(bot.entryObservedLow)} USDT</dd></div><div><dt>Rebote desde mínimo observado</dt><dd>{fmt(rebound)}% / {fmt(entryConfig.entryTrailingPercent)}%</dd></div><div><dt>Nivel de compra estimado</dt><dd>{bot.entryObservedLow?`${displayPrice(Number(bot.entryObservedLow)*(1+entryConfig.entryTrailingPercent/100))} USDT`:'—'}</dd></div></>}
    </dl>{progress!==undefined&&<div className="progress" role="progressbar" aria-label="Rebote observado hacia la entrada" aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}><i style={{width:`${progress}%`}}/></div>}
    <p className="hint">Lecturas aproximadas cada 15 segundos; Binance decide la ejecución con sus trades. El mínimo observado puede diferir del mínimo real. {bot.entryTrackingPriceSource==='sample'&&'La referencia de activación es el precio al detectarla, no necesariamente el primer trade.'}</p>{bot.entryPriceUpdatedAt&&<small className="price-updated">Precio leído: {date(bot.entryPriceUpdatedAt)}</small>}
  </section>;
}

function DailyPnl({history,historyVersion,environment,loaded}:{history:Bot[];historyVersion?:string;environment:Environment;loaded:boolean}){
  const [selected,setSelected]=useState('');
  const [manualRead,setManualRead]=useState<{key:string;result?:ManualDailyPnl;error?:boolean}>();
  const today=chileDay(new Date().toISOString()),day=selected||today;
  const key=environment+':'+day;
  useEffect(()=>{
    if(environment==='demo')return;
    let alive=true,reading=false;
    const stopPolling=startVisualPolling({intervalMs:15000,run:async()=>{
      if(reading)return true;
      reading=true;
      try{
        const result=await api<ManualDailyPnl|null>(`/daily-pnl/manual?environment=${environment}&day=${day}`);
        if(alive)setManualRead({key,result:result??undefined});
        return true;
      }catch{
        if(alive)setManualRead(previous=>({key,result:previous?.key===key?previous.result:undefined,error:true}));
        return false;
      }finally{reading=false;}
    }});
    return()=>{alive=false;stopPolling();};
  },[key,environment,day]);
  const [robotRead,setRobotRead]=useState<{key:string;pnl?:ReturnType<typeof dailyRobotPnl>;error?:boolean}>();
  useEffect(()=>{
    if(!historyVersion)return;
    let current=true;
    void api<ReturnType<typeof dailyRobotPnl>>(`/daily-pnl/robots?environment=${environment}&day=${day}`)
      .then(pnl=>{if(current)setRobotRead({key,pnl});})
      .catch(()=>{if(current)setRobotRead(previous=>({key,pnl:previous?.key===key?previous.pnl:undefined,error:true}));});
    return()=>{current=false;};
  },[historyVersion,environment,day,key]);
  const manual=manualRead?.key===key?manualRead.result:undefined;
  const manualError=manualRead?.key===key&&manualRead.error;
  const captureDay=manual?.since===undefined?undefined:chileDay(new Date(manual.since).toISOString());
  const covered=environment==='demo'||captureDay!==undefined&&day>=captureDay;
  const robotPnl=historyVersion?(robotRead?.key===key?robotRead.pnl:undefined):dailyRobotPnl(history.filter(bot=>bot.status==='COMPLETED'&&bot.environment===environment&&chileDay(bot.finishedAt??bot.updatedAt)===day));
  const {robot,tramos,observed}=robotPnl??dailyRobotPnl([]);
  const pnlLoaded=loaded&&!!robotPnl;
  const net=new Decimal(robot.net).add(tramos.net).add(observed.net).add(manual?.net??0);
  const cost=new Decimal(robot.cost).add(tramos.cost).add(observed.cost).add(manual?.cost??0);
  const manualNet=new Decimal(observed.net).add(manual?.net??0);
  const coverage=manual?.coverage;
  const manualAvailable=environment==='demo'?true:(coverage?(coverage.status==='complete'||coverage.status==='partial'||observed.completed>0):(covered||observed.completed>0));
  const partial=!!manualError||!!manual?.pending||(coverage?coverage.status==='partial'||coverage.status==='unknown':(!covered||day===captureDay||day===today&&manual?.capturing===false));
  const gapLabel=(reason:string)=>reason==='disconnected'?'desconexión':reason==='abnormal-close'?'cierre sin confirmación posterior':reason==='service-stopped'?'servicio detenido':reason==='before-first-segment'?'antes del primer registro':'sin evidencia suficiente';
  const estimate=!!manual?.estimated||!!manual?.interrupted;
  const signed=(value:Decimal.Value)=>new Decimal(value).gt(0)?'+':'';
  const amount=(value:Decimal.Value)=>signed(value)+money(new Decimal(value).toNumber());
  const percent=cost.gt(0)?net.div(cost).mul(100):new Decimal(0);
  return <section className="daily-pnl" aria-label="P/L realizado por fecha">
    <div><span>{day===today?'P/L de hoy':'P/L del día'}{partial?' · parcial':estimate?' · estimado':''}</span><strong className={net.lt(0)?'negative':net.gt(0)?'positive':''} title="Resultado registrado sobre el costo de las posiciones vendidas">{pnlLoaded?`${amount(net)} · ${signed(percent)}${fmt(percent.toNumber())}%`:'—'}</strong></div>
    <input type="date" aria-label="Fecha del P/L (Chile)" value={day} max={today} onChange={event=>{const value=event.target.value;if(value<=today)setSelected(value===today?'':value);}}/>
    {day!==today&&<button type="button" className="button secondary" onClick={()=>setSelected('')}>Hoy</button>}
    <details className="daily-pnl-details">
      <summary>Desglose</summary>
      <div className="daily-pnl-breakdown">
        <dl>
          <div><dt>Robot</dt><dd>{pnlLoaded?amount(robot.net):'—'}</dd></div>
          <div><dt>Asegurar tramos</dt><dd>{pnlLoaded?amount(tramos.net):'—'}</dd></div>
          <div><dt>Manual</dt><dd>{pnlLoaded&&manualAvailable?amount(manualNet):'—'}</dd></div>
          <div><dt>{partial?'Total parcial':estimate?'Total estimado':'Total registrado'}</dt><dd>{pnlLoaded?amount(net):'—'}</dd></div>
        </dl>
        {environment!=='demo'&&<p>{manual?.since===undefined?'Registro manual en vivo pendiente de confirmar.':`Registro manual desde el ${date(new Date(manual.since).toISOString())}, hora de Chile. Los cortes de conexión pueden dejar ejecuciones fuera.`}</p>}
        {historyVersion&&robotRead?.key===key&&robotRead.error&&<p role="status">No se pudo actualizar el P/L de robots.</p>}{manualError&&<p role="status">No se pudo actualizar el P/L manual.</p>}
        {manual?.capturing===false&&<p role="status">Registro manual en vivo desconectado.</p>}
        {!!manual?.pending&&<p>{manual.pending} ejecuciones de venta pendientes de calcular por falta de costo verificable en USDT.</p>}
        {!!manual?.estimated&&<p>{manual.estimated} ejecuciones incluyen comisiones en otra moneda todavía sin valorar.</p>}
        {!!manual?.interrupted&&<p>{manual.interrupted} ejecuciones usan costos estimados de compras registradas antes de una reconexión.</p>}
        {coverage?.status==='complete'&&<p>Cobertura de captura manual completa para este día.</p>}
        {coverage?.gaps.map(gap=><p key={gap.from}>Sin captura manual: {date(new Date(gap.from).toISOString())} – {date(new Date(gap.to).toISOString())} ({gapLabel(gap.reason)}).</p>)}
        {coverage?.degraded&&<p>Registro manual degradado: no se pudieron guardar todas las evidencias de captura; la protección de órdenes no se ve afectada.</p>}
        {environment!=='demo'&&covered&&<p>Las ventas manuales se calculan con las compras registradas más antiguas.</p>}
      </div>
    </details>
  </section>;
}

function MarketSessionSettings({openingTime,busy,action}:{openingTime:string;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const [draft,setDraft]=useState(openingTime);
  function save(event:React.FormEvent){
    event.preventDefault();
    if(!isMarketOpeningTime(draft)||draft===openingTime)return;
    void action(()=>api('/settings/market-session',{openingTime:draft},'PUT'),'Hora de apertura guardada.');
  }
  return <section className="settings-card market-session-card" aria-labelledby="market-session-title">
    <h2 id="market-session-title"><Icon name="clock"/>Sesión de mercado</h2>
    <p className="hint">Define desde qué hora de Chile calcular la variación de sesión y la distancia al mínimo en los robots normales. La sesión cierra a las {MARKET_SESSION_CLOSE}.</p>
    <form onSubmit={save}><fieldset disabled={busy}>
      <label className="field">Hora de apertura<input type="time" required max="17:59" value={draft} onChange={event=>setDraft(event.target.value)}/></label>
      <button className="button primary" disabled={!isMarketOpeningTime(draft)||draft===openingTime}>Guardar hora de apertura</button>
    </fieldset></form>
  </section>;
}
function SettingsPage({settings,busy,action}:{settings?:Settings;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const [apiKey,setKey]=useState('');const [apiSecret,setSecret]=useState('');const [env,setEnv]=useState<'testnet'|'real'>('testnet');const [result,setResult]=useState('');const [testing,setTesting]=useState(false);const [deleting,setDeleting]=useState(false);
  const [replacing,setReplacing]=useState(false);const [proposal,setProposal]=useState<{proposalId:string;accountLabel:string;expiresAt:string}|null>(null);
  const profile=settings?.profiles.find(p=>p.environment===env);
  const connection=settings?.connections?.find(item=>item.environment===env);
  const reconnect=connection?.linked&&!profile?.configured;
  function clearSecrets(){setKey('');setSecret('');}
  function selectProfile(value:'testnet'|'real'){if(proposal){void api('/settings/binance/cancel',{proposalId:proposal.proposalId},'POST').catch(()=>{});}setEnv(value);clearSecrets();setResult('');setDeleting(false);setReplacing(false);setProposal(null);}
  async function test(){setTesting(true);setResult('');try{const r=await api<{message:string}>('/settings/test',apiKey||apiSecret?{apiKey,apiSecret,environment:env}:{environment:env});setResult(`${r.message}${apiSecret?' Vuelve a introducir el Secret si deseas guardar estas credenciales.':''}`);}catch(e){setResult((e as Error).message);}finally{clearSecrets();setTesting(false);}}
  async function save(e:React.FormEvent){e.preventDefault();try{await action(()=>api('/settings',{apiKey,apiSecret,environment:env},'PUT'),'Credenciales cifradas y conexión comprobada.');}finally{clearSecrets();}}
  async function prepareReplace(e:React.FormEvent){
    e.preventDefault();setTesting(true);setResult('');
    try{
      const prepared=await api<{proposalId:string;accountLabel:string;expiresAt:string}>('/settings/binance/prepare',{environment:env,intent:reconnect?'recover':'replace',apiKey,apiSecret},'POST');
      setProposal(prepared);setResult(`Cambio preparado para ${prepared.accountLabel}. Vence ${date(prepared.expiresAt)}.`);
    }catch(error){setResult((error as Error).message);}
    finally{clearSecrets();setTesting(false);}
  }
  async function confirmReplace(){
    if(!proposal)return;setTesting(true);
    try{
      await action(async()=>{
        try{
          const applied=await api<{credentialVersion:number}>('/settings/binance/confirm',{proposalId:proposal.proposalId},'POST');
          setProposal(null);setReplacing(false);setResult(`Clave reemplazada. La cuenta y su historial se conservan en ${environmentName[env]} (versión ${applied.credentialVersion}).`);
        }catch(error){setResult((error as Error).message);throw error;}
      });
    }finally{setTesting(false);}
  }
  async function cancelReplace(){
    const current=proposal;setProposal(null);setReplacing(false);setResult('');
    if(current){try{await api('/settings/binance/cancel',{proposalId:current.proposalId},'POST');}catch{/* expired proposals are discarded on the server */}}
  }
  return <div className="settings-grid"><section className="settings-card" aria-label="Conexión Binance">
    <h2><Icon name="settings"/>Conexión Binance</h2>
    {settings?.vps&&<p className="test-result" role="status">{settings.vps.realEnabled
      ?`VPS · Topes por perfil de ${settings.vps.maxOrderUsdt} USDT por orden y ${settings.vps.maxExposureUsdt} USDT de exposición. Tu perfil puede tener límites inferiores.`
      :'VPS en ensayo · Solo puedes usar Prueba local y Testnet. Binance Real está deshabilitado en el servidor.'}</p>}
    <p className="hint">Configura Testnet y Real por separado. Las claves se guardan cifradas en el servidor. Puedes copiar su IP para limitar el acceso desde Binance.</p>
    <PublicIp/>
  <div className="segmented">{(['testnet','real'] as const).map(value=>{const configured=settings?.profiles.find(p=>p.environment===value)?.configured;const blocked=value==='real'&&settings?.vps?.realEnabled===false;return <button type="button" key={value} className={env===value?'selected':''} disabled={busy||testing||blocked} onClick={()=>selectProfile(value)}>{environmentName[value]} {blocked?'· Deshabilitada':configured?'· Activa ✓':'· Sin configurar'}</button>;})}</div>
  {profile?.configured||reconnect?<>
    {profile?.configured?<div className="configured active-connection" role="status" aria-label={`Cuenta ${environmentName[env]} activa`}>
      <strong className="active-badge">✓ Cuenta activa · {environmentName[env]}</strong>
      {connection&&<span>Cuenta <strong>{connection.accountLabel}</strong></span>}
      <span>API Key <strong>Ingresada (oculta)</strong></span>
      <span>Secret <strong>Ingresado (oculto)</strong></span>
    </div>:<p className="test-result">Esta cuenta conserva su historial. Vuelve a conectarla con una clave del mismo usuario de Binance.</p>}
    <p className="hint">Para cambiar la clave sin perder el historial, usa «Reemplazar clave». Verificaremos que el identificador de Binance coincida con el de tu cuenta.</p>
    {profile?.activeBots&&<Alert>Hay robots pendientes, programados o activaciones en cola en {environmentName[env]}. Conserva sus credenciales para mantener el inicio y el monitoreo.</Alert>}
    <div className="settings-actions">{!reconnect&&<button type="button" className="button secondary" disabled={testing||busy} onClick={()=>void test()}>{testing?'Comprobando…':'Probar conexión'}</button>}<button type="button" className="button primary" disabled={testing||busy||replacing} onClick={()=>{setReplacing(true);setResult('');}}>{reconnect?'Volver a conectar':'Reemplazar clave'}</button></div>
    {replacing&&<form onSubmit={prepareReplace} aria-label="Reemplazar clave de Binance"><p className="hint">La nueva API Key debe pertenecer a la misma cuenta de Binance.</p><fieldset disabled={busy||testing}><label className="field">Nueva API Key de {environmentName[env]}<input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e=>setKey(e.target.value)} placeholder="Nueva API Key" minLength={16} required/></label><label className="field">Nuevo API Secret<input type="password" autoComplete="new-password" spellCheck={false} value={apiSecret} onChange={e=>setSecret(e.target.value)} placeholder="Solo se envía al backend" minLength={16} required/></label><div className="settings-actions"><button type="button" className="button secondary" disabled={testing||busy} onClick={()=>void cancelReplace()}>Cancelar reemplazo</button><button className="button primary" disabled={testing||busy||!apiKey||!apiSecret}>{testing?'Verificando…':'Preparar reemplazo'}</button></div></fieldset></form>}
    {proposal&&<div className="inline-confirm" role="status"><span>Cambio preparado para {proposal.accountLabel}. La clave anterior no se modificó.</span><button type="button" className="button primary" disabled={testing||busy} onClick={()=>void confirmReplace()}>Confirmar reemplazo</button><button type="button" className="button secondary" disabled={testing||busy} onClick={()=>void cancelReplace()}>Cancelar</button></div>}
    {result&&<div className="test-result" role="status">{result}</div>}
    {!reconnect&&(deleting?<div className="inline-confirm"><span>¿Eliminar las credenciales de {environmentName[env]}?</span><button className="button danger" disabled={busy||profile?.activeBots} onClick={()=>{void action(()=>api('/settings',{environment:env},'DELETE'),'Credenciales de este entorno eliminadas.');setDeleting(false);}}>Confirmar eliminación</button><button className="button secondary" onClick={()=>setDeleting(false)}>Volver</button></div>:<button className="text-danger" disabled={busy||profile?.activeBots} onClick={()=>setDeleting(true)}>Eliminar credenciales de este entorno</button>)}
  </>:<>
    {profile?.activeBots&&<Alert>Hay robots pendientes, programados o activaciones en cola en {environmentName[env]}. Conserva sus credenciales para mantener el inicio y el monitoreo.</Alert>}
    <form onSubmit={save}><fieldset disabled={busy||testing||profile?.activeBots}><label className="field">API Key de {environmentName[env]}<input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e=>setKey(e.target.value)} placeholder="API Key de este entorno" minLength={16} required/></label><label className="field">API Secret<input type="password" autoComplete="new-password" spellCheck={false} value={apiSecret} onChange={e=>setSecret(e.target.value)} placeholder="Solo se envía al backend" minLength={16} required/></label><div className="settings-actions"><button type="button" className="button secondary" disabled={testing||busy||!apiKey||!apiSecret} onClick={()=>void test()}>{testing?'Comprobando…':'Probar conexión'}</button><button className="button primary">Guardar y conectar</button></div></fieldset></form>{result&&<div className="test-result" role="status">{result}</div>}
  </>}
  </section><div>{settings&&<MarketSessionSettings key={settings.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME} openingTime={settings.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME} busy={busy} action={action}/>}<section className="settings-card"><h2><Icon name="shield"/>Antes de comenzar</h2><ul className="check-list"><li>Usa una API Key con permiso Spot Trading.</li><li>Mantén deshabilitados los retiros.</li><li>Probar conexión consulta permisos de la clave en Real, cuenta Spot y balances, sin enviar órdenes.</li><li>Para inicios programados, mantén el equipo encendido, sin suspensión, y el backend abierto.</li><li>El saldo de reserva reduce el capital disponible, pero no limita el gasto Market.</li></ul><a href="https://testnet.binance.vision/" target="_blank" rel="noreferrer" className="external-link">Crear credenciales Testnet →</a></section><section className="settings-card mode-card"><h2>Prueba y compra real</h2><p>Al crear cada robot puedes elegir Prueba local, Binance Testnet o Compra real. Las cuentas y reservas se mantienen separadas, incluso con robots de distintos modos en ejecución.</p><button className="button secondary" disabled={busy||settings?.environment==='demo'} onClick={()=>void action(()=>api('/environment',{environment:'demo'}),'Mostrando la cuenta de prueba local.')}>Ver cuenta de prueba</button><p className="hint">El selector de cuenta cambia los balances mostrados; no cambia el modo de los robots existentes. Testnet valida órdenes nativas con fondos ficticios y sus propias credenciales.</p></section></div></div>;
}
