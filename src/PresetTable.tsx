import {lazy, Suspense} from 'react';
import { robotIssues } from '../shared/robot-issues';
import { displayNumber } from './format-number';
import { CoinLink } from './CoinLink';
import { isRepeatAttemptRestart } from '../shared/history';
import { LivePnl } from './LivePnl';
import { openPositionPnl } from '../shared/open-pnl';
import { ReleaseTrackingDialog } from './ReleaseTrackingDialog';
import { lastExecution, presetStatusDetail } from './preset-details';
import { requiresPositionReview, presetExecuting } from '../shared/execution-state';
import { activationPending, type ActivationJob } from '../shared/activations';
import { canCancelRise } from '../shared/config-dependencies';
import { NumericInput } from './NumericInput';
import { useRef, useState } from 'react';
import type { Bot, RobotPresetView } from '../shared/types';
import { hasCapitalFallback } from '../shared/entry-capital';
import { DEFAULT_MARKET_OPENING_TIME, MARKET_SESSION_CLOSE } from '../shared/market-session';
import { effectiveEntryConfig } from '../shared/config-migration';
import { api } from './api';
import { presetIdentity } from '../shared/robot-kind';
import { blocksPresetDeletion, presetsInGroup, type PresetGroup } from '../shared/presets';
import { fmt, money, date, state, compactState, environmentName, Icon, Alert, configuredStart } from './ui-common';

const RobotCsvImportDialog=lazy(()=>import('./RobotCsvImportDialog').then(m=>({default:m.RobotCsvImportDialog})));

function ProbabilityCell({preset}:{preset:RobotPresetView}){
  const p=preset.probability;if(!p)return <span title={preset.probabilityError??'Consultando historial de Binance'}>—</span>;
  const detail=[`Sesión estimada: ${p.fecha_sesion} · 10:30 America/Santiago`,p.provisional?'Provisional: la sesión anterior todavía está abierta. Se actualiza cada minuto desde las 17:00 del día anterior hasta las 10:30 de esta sesión.':'Definitiva: la sesión anterior está cerrada.',`Actualizada: ${date(p.calculatedAt)}`,p.dataThrough?`Datos anteriores a: ${date(p.dataThrough)}`:'',preset.probabilityError??'',`Objetivo estimado: alcanzar +1,5% durante la sesión`,`Base: 68%`,`Sesión anterior${p.provisional?' (parcial)':''}: ${fmt(p.retorno_1d)}% → +${p.retorno_1d<=-3?12:0}`,`Últimas 3 sesiones${p.provisional?' (incluye sesión parcial)':''}: ${fmt(p.retorno_3d)}% → +${p.retorno_3d<=-5?7:0}`,`Racha negativa: ${p.racha_roja} sesiones → +${p.racha_roja>=3?3:0}`,`${p.movimiento_fuerte_5d?'Hubo':'No hubo'} movimiento fuerte últimos 5 días → ${p.movimiento_fuerte_5d?'+0':'-7'}`,`Probabilidad ${p.provisional?'provisional':'final'}: ${p.probabilidad}%`].filter(Boolean).join('\n');
  return <><span className={`probability-value probability-${p.probabilidad>=80?'very-favorable':p.probabilidad>=72?'favorable':p.probabilidad>=60?'normal':'weak'}`} title={detail} aria-label={detail} tabIndex={0}>{p.probabilidad}% · {p.clasificacion}</span><small className="probability-session">{p.fecha_sesion} · 10:30<br/>{p.provisional?'Provisional':'Definitiva'} · {new Date(p.calculatedAt).toLocaleTimeString('es-CL',{timeZone:'America/Santiago',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})}</small></>;
}
function RecentPnl({preset}:{preset:RobotPresetView}){
  const last=preset.lastRun;
  const results=preset.recentResults??(last?.status==='COMPLETED'&&last.realizedPercent!==undefined?[{id:last.id,realizedPercent:last.realizedPercent,realizedPnl:last.realizedPnl,finishedAt:last.finishedAt??last.updatedAt,feesComplete:last.feesComplete}]:[]);
  if(!results.length)return <span title="Sin operaciones cerradas con resultado">—</span>;
  return <div className="recent-pnl" aria-label="Últimos tres resultados, más reciente primero">{results.slice(0,3).map((result,index)=><span key={result.id} className={Number(result.realizedPercent)<0?'negative':Number(result.realizedPercent)>0?'positive':'neutral'} title={`${index===0?'Más reciente':`Resultado anterior ${index}`} · ${date(result.finishedAt)} · ${money(result.realizedPnl)}${result.feesComplete===false?' · Comisiones pendientes de valoración':''}`}><small>{index+1}</small><strong>{Number(result.realizedPercent)>0?'+':''}{fmt(result.realizedPercent)}%{result.feesComplete===false?' *':''}</strong></span>)}</div>;
}

type PresetSort='sortOrder'|'symbol'|'action'|'start'|'capital'|'trailing'|'activation'|'pursuit'|'exit'|'status'|'probability'|'pnl'|'session'|'sessionLowDistance'|'retorno_1d'|'retorno_3d'|'racha_roja'|'movimiento_fuerte_5d'|'repeatWindow'|'repeatBuys'|'active'|'lastExecution'|'cancelDrop'|'cancelAfter';
type PresetOrdering={key:PresetSort;direction:1|-1};
const defaultPresetOrdering:PresetOrdering={key:'active',direction:-1};
export function PresetTable({presets,openingTime,jobs,enqueue,cancelQueued,busy,action,onEdit,onReplicate,onTest}:{presets:RobotPresetView[];openingTime:string;jobs:ActivationJob[];enqueue:(presets:RobotPresetView[])=>Promise<void>;cancelQueued:(job:ActivationJob)=>Promise<void>;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>;onEdit:(preset:RobotPresetView)=>void;onReplicate:(preset:RobotPresetView)=>void;onTest:(preset:RobotPresetView)=>void}){
  const [group,setGroup]=useState<PresetGroup>('repeat');
  const [importTextOpen,setImportTextOpen]=useState(false);
  const [importPayload,setImportPayload]=useState<{text:string;label?:string}>();
  const [bulkConfirmOpen,setBulkConfirmOpen]=useState(false);
  const [bulkNotice,setBulkNotice]=useState('');
  const [trackingToRelease,setTrackingToRelease]=useState<Bot>();

  const showMarket=group!=='repeat';
  const groupName=group==='repeat'?'Repetición':group==='scheduled'?'Programados':'Ahora';
  const [sortByGroup,setSortByGroup]=useState<Partial<Record<PresetGroup,PresetOrdering>>>({});
  const sort=sortByGroup[group]??defaultPresetOrdering;
  function selectGroup(option:PresetGroup){
    setGroup(option);resetFilters();setDeleteConfirm(undefined);
  }
  const hasCurrentSession=(preset:RobotPresetView)=>(preset.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME)===openingTime;
  const activating=jobs.filter(activationPending);
  const pendingJob=(id:string)=>activating.find(job=>job.presetId===id);
  const presetIsActive=(preset:RobotPresetView)=>presetExecuting(preset)||!!pendingJob(preset.id);
  const [deleteConfirm,setDeleteConfirm]=useState<string>();const [deleteAllConfirm,setDeleteAllConfirm]=useState(false);const [bulkCapital,setBulkCapital]=useState('');const fileInput=useRef<HTMLInputElement>(null);
  const value=(p:RobotPresetView,key:PresetSort):string|number=>{
    const active=p.activeRun;
    if(key==='cancelDrop')return p.config.cancelOpenDropPercent??-Infinity;
    if(key==='cancelAfter')return p.config.cancelAfterMinutes??Infinity;
    if(key==='active')return Number(presetIsActive(p));
    if(key==='lastExecution')return lastExecution(p)?Date.parse(lastExecution(p)!):-Infinity;
    if(key==='sortOrder')return p.sortOrder;if(key==='symbol')return p.config.symbol;if(key==='action')return p.config.activationMode==='none'?'Trailing BUY':'Activation Price';
    if(key==='start')return p.config.scheduledLocal??'';if(key==='capital')return p.config.capital;if(key==='trailing')return p.config.entryTrailingPercent;
    if(key==='activation')return p.config.activationMode==='none'?-Infinity:p.config.activationValue;if(key==='pursuit')return p.config.loop?2:p.config.pursuit?1:0;
    if(key==='repeatWindow')return p.config.loopEntryTimeoutSeconds??Infinity;if(key==='repeatBuys')return p.config.loopMaxBuys??Infinity;
    if(key==='exit')return `${p.config.exitMode}:${p.config.exitPercent}`;if(key==='status')return active?.status??p.lastRun?.status??'NEW';
    if(key==='probability')return p.probability?.probabilidad??-Infinity;
    if(key==='retorno_1d'||key==='retorno_3d'||key==='racha_roja'||key==='movimiento_fuerte_5d')return p.probability?Number(p.probability[key]):-Infinity;
    if(key==='pnl')return Number(openPositionPnl(active)?.percent??p.recentResults?.[0]?.realizedPercent??(p.lastRun?.status==='COMPLETED'?p.lastRun.realizedPercent:undefined)??-Infinity);
    return hasCurrentSession(p)?Number(p.changes[key]??-Infinity):-Infinity;
  };
  const groupRows=presetsInGroup(presets,group);
  const [search,setSearch]=useState('');
  const [accountFilter,setAccountFilter]=useState('');
  const [statusFilter,setStatusFilter]=useState('');
  const [picked,setPicked]=useState(new Map<string,string>());
  function clearSelection(){setPicked(new Map());setDeleteAllConfirm(false);}
  function resetFilters(){setSearch('');setAccountFilter('');setStatusFilter('');clearSelection();}
  const canActivate=(p:RobotPresetView)=>(p.canPlay??(!p.activeRun&&!p.loopEnabled))&&!p.activationPending&&!pendingJob(p.id);
  const issues=statusFilter==='review'?new Set(robotIssues(groupRows,jobs).map(i=>i.preset.id)):undefined;
  const query=search.trim().toUpperCase();
  const visiblePresets=groupRows.filter(p=>
    (!query||p.config.symbol.includes(query)||String(p.sortOrder)===query)&&
    (!accountFilter||accountFilter===p.environment)&&
    (!statusFilter||(statusFilter==='ready'?canActivate(p):statusFilter==='active'?presetIsActive(p):
      statusFilter==='pending'?!!pendingJob(p.id)||p.activationPending:issues?.has(p.id))));
  const filtered=!!(query||accountFilter||statusFilter);
  const eligible=visiblePresets.filter(canActivate);
  const selected=eligible.filter(p=>picked.has(p.id)&&picked.get(p.id)===p.updatedAt);
  const scoped=filtered||picked.size>0;
  const selectionChanged=picked.size!==selected.length;
  const exportRows=picked.size?selected:visiblePresets;
  function toggleRow(p:RobotPresetView){
    const next=new Map(picked);
    if(next.has(p.id))next.delete(p.id);else next.set(p.id,p.updatedAt);
    setPicked(next);setDeleteAllConfirm(false);
  }
  const rows=visiblePresets.slice().sort((a,b)=>{const av=value(a,sort.key),bv=value(b,sort.key);const result=typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv),'es');return result*sort.direction||a.sortOrder-b.sortOrder;});
  const changeSort=(key:PresetSort)=>{
    const direction=sort.key===key?(sort.direction===1?-1:1):key==='active'||key==='probability'||key==='lastExecution'?-1:1;
    setSortByGroup(previous=>({...previous,[group]:{key,direction}}));
  };
  const sortButton=(key:PresetSort,label:string)=><button type="button" className="sort-button" aria-label={`Ordenar por ${label}`} onClick={()=>changeSort(key)}>{label}{sort.key===key?(sort.direction===1?' ↑':' ↓'):''}</button>;
  const header=(key:PresetSort,label:string,secondary?:[PresetSort,string])=><th scope="col" data-sort-key={key} aria-sort={sort.key===key||sort.key===secondary?.[0]?(sort.direction===1?'ascending':'descending'):'none'} className={key==='pnl'?'preset-pnl-column':key==='lastExecution'?'last-execution-column':undefined}>{sortButton(key,label)}{secondary&&sortButton(...secondary)}</th>;
  const save=(p:RobotPresetView,patch:{sortOrder?:number;capital?:number})=>{
    if(patch.capital!==undefined&&(!Number.isFinite(patch.capital)||patch.capital<=0))return;
    const payload:{revision:number;sortOrder?:number;capital?:number}={revision:p.revision??0};
    if(patch.sortOrder!==undefined)payload.sortOrder=patch.sortOrder;
    if(patch.capital!==undefined)payload.capital=patch.capital;
    return action(()=>api(`/presets/${p.id}`,payload,'PATCH'),'Configuración actualizada.');
  };
  const [stopPending,setStopPending]=useState<Set<string>>(new Set()),[stopError,setStopError]=useState(''),[stopInfo,setStopInfo]=useState('');
  const run=async(p:RobotPresetView)=>{if(stopPending.has(p.id))return;setStopError('');setStopPending(previous=>new Set(previous).add(p.id));try{await api(`/presets/${p.id}/stop`,{});setStopInfo(p.afterSale?'Espera cancelada. El stop de la compra manual se conserva.':`Detención solicitada para ${p.config.symbol}. El servicio confirmará la cancelación de la entrada; si ya compró, conservará su salida.`);}catch(error){setStopError((error as Error).message);}finally{setStopPending(previous=>{const next=new Set(previous);next.delete(p.id);return next;});}};
  const pendingStops=presets.filter(p=>p.activeRun?.userStopRequested&&!p.activeRun.tradingDisabled);
  const retainedStops=presets.filter(p=>p.activeRun?.userStopRequested&&p.activeRun.tradingDisabled);


  const variation=(value?:string)=><span className={`market-value ${value===undefined?'':Number(value)<0?'negative':'positive'}`}>{value===undefined?'—':`${Number(value)>0?'+':''}${fmt(value)}%`}</span>;
  const scheduledEligible=eligible.filter(p=>!!p.config.scheduledLocal);
  const activePresets=visiblePresets.filter(p=>!!pendingJob(p.id)||p.activationPending||p.loopEnabled||(p.activeRun&&blocksPresetDeletion(p.activeRun)));
  const activateMany=(scheduledOnly:boolean)=>enqueue(scheduledOnly?scheduledEligible:eligible);
  const bulkRealCount=visiblePresets.filter(p=>p.environment==='real').length;
  const bulkPercentCount=visiblePresets.filter(p=>p.config.capitalMode==='percent').length;
  const bulkLoopCount=visiblePresets.filter(p=>!!p.loopEnabled).length;
  const updateAllCapital=()=>{
    const capital=Number(bulkCapital);
    if(!Number.isFinite(capital)||capital<=0)return;
    setBulkConfirmOpen(false);setBulkNotice('');
    const expected=visiblePresets.map(p=>({id:p.id,revision:p.revision??0}));
    return action(async()=>{
      const result=await api<{updated:number;capital:number;deferred?:string[];validationDeferred?:boolean}>(`/presets/capital?scope=${group}`,{capital,expected},'PUT');
      setBulkNotice(`Monto actualizado a ${fmt(result.capital)} USDT en ${result.updated} robots.${result.validationDeferred&&result.deferred?.length?` Validación de mercado aplazada en: ${result.deferred.join(', ')}.`:''}`);
    });
  };
  const download=async()=>{try{const {exportPresetsCsv}=await import('../shared/robot-csv');const blob=new Blob([`\uFEFF${exportPresetsCsv(exportRows,group==='repeat'?'repeat':'single')}`],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`robots-${group}-${new Date().toISOString().slice(0,10)}.csv`;link.click();URL.revokeObjectURL(url);}catch{setStopError('No se pudo descargar el CSV. Vuelve a intentarlo.');}};
  const upload=async(file?:File)=>{
    if(!file)return;
    try{
      const content=await file.text();
      setImportPayload({text:content,label:file.name});
      setImportTextOpen(true);
    }catch{setStopError('No se pudo leer el archivo CSV.');}
    finally{if(fileInput.current)fileInput.current.value='';}
  };
  return <section className="presets-panel" aria-labelledby="presets-title">{trackingToRelease&&<ReleaseTrackingDialog bot={trackingToRelease} busy={busy} action={action} onClose={()=>setTrackingToRelease(undefined)}/>}{importTextOpen&&<Suspense fallback={<p role="status">Cargando importador…</p>}><RobotCsvImportDialog busy={busy} action={action} initialText={importPayload?.text} sourceLabel={importPayload?.label} onClose={()=>{setImportTextOpen(false);setImportPayload(undefined);}}/></Suspense>} {stopError&&<Alert onClose={()=>setStopError('')}>{stopError}</Alert>}{stopInfo&&<p className="notice" role="status">{stopInfo}</p>}{bulkNotice&&<p className="notice" role="status">{bulkNotice}</p>}{pendingStops.length>0&&<div className="alert" role="status"><strong>Detención pendiente de confirmación en Binance</strong><p>La repetición y las nuevas compras de estos robots están desactivadas. Se está cancelando o verificando la entrada; una consulta lenta, una respuesta incierta o una compra simultánea puede demorar la confirmación. Puedes detener otros robots o reintentar la detención.</p>{pendingStops.slice(0,5).map(p=><small key={p.id}>{p.config.symbol}: {p.activeRun?.error??'Solicitud registrada; esperando al servicio y a Binance.'}</small>)}</div>}{retainedStops.length>0&&<p className="hint" role="status">Detener no está disponible en {retainedStops.length} robots porque ya están desactivados. Su salida puede seguir alojada en Binance; si aparece «Revisar salida», requiere atención.</p>}{busy&&<p className="hint" role="status">Hay una configuración o acción en proceso. Sus controles quedan temporalmente bloqueados; Detener sigue disponible para los robots con ejecución registrada.</p>}{activating.length>0&&<p className="hint" role="status">Hay {activating.length} activaciones en cola o en preparación. Puedes cancelar las que están en cola. Detener estará disponible en cada robot cuando el servicio registre su ejecución.</p>}<div className="preset-group-selector" role="group" aria-label="Tabla de robots">{(['repeat','scheduled','immediate'] as const).map(option=><button key={option} type="button" className={`button ${group===option?'primary':'secondary'}`} aria-pressed={group===option} disabled={busy} onClick={()=>selectGroup(option)}>{option==='repeat'?'Repetición':option==='scheduled'?'Programados':'Ahora'} <small>{presetsInGroup(presets,option).length}</small></button>)}</div><div className="section-heading presets-heading"><div><h2 id="presets-title">Robots {groupName} <span>{visiblePresets.length}</span></h2><p className="hint">Pulsa un encabezado para ordenar. Edita el número y el monto directamente; los datos relacionados se muestran juntos.</p></div><div className="robot-filters" role="group" aria-label="Filtros de robots">
      <label>Buscar<input type="search" placeholder="Moneda o número" value={search} onChange={e=>{setSearch(e.target.value);clearSelection();}}/></label>
      <label>Cuenta<select value={accountFilter} onChange={e=>{setAccountFilter(e.target.value);clearSelection();}}>
        <option value="">Todas las cuentas</option>
        {(['demo','testnet','real'] as const).map(env=><option key={env} value={env}>{environmentName[env]}</option>)}
      </select></label>
      <label>Estado<select value={statusFilter} onChange={e=>{setStatusFilter(e.target.value);clearSelection();}}>
        <option value="">Todos los estados</option><option value="ready">Disponibles para activar</option>
        <option value="active">En ejecución</option><option value="pending">En cola o activando</option><option value="review">Por revisar</option>
      </select></label>
      <span aria-live="polite">{visiblePresets.length} de {groupRows.length} robots</span>
      {filtered&&<button type="button" className="button secondary" onClick={resetFilters}>Limpiar filtros</button>}
      <button type="button" className="button secondary" disabled={!picked.size&&!eligible.length} onClick={()=>{
        if(picked.size)clearSelection();
        else{setPicked(new Map(eligible.map(p=>[p.id,p.updatedAt])));setDeleteAllConfirm(false);}
      }}>{picked.size?'Quitar selección':'Seleccionar disponibles ('+eligible.length+')'}</button>
    </div>
    {selectionChanged&&<p role="alert" className="hint">Cambió una configuración seleccionada. Quita la selección y vuelve a elegir los robots.</p>}
    <div className="preset-toolbar">{scoped?<button className="button primary" disabled={busy||!selected.length||selectionChanged} onClick={()=>{void enqueue(selected);clearSelection();}}>Activar selección ({selected.length})</button>:<><button className="button primary" disabled={busy||eligible.length===0} onClick={()=>void activateMany(false)}>▶ Activar todos <small>{eligible.length}</small></button><button className="button secondary" disabled={busy||scheduledEligible.length===0} onClick={()=>void activateMany(true)}>Activar todos con inicio <small>{scheduledEligible.length}</small></button><div className="bulk-capital"><label htmlFor="bulk-capital">Monto para todos</label><span><NumericInput id="bulk-capital" aria-label="Monto para todos los robots" min="0.01" step="any" placeholder="Ej. 100" value={bulkCapital} onChange={e=>{setBulkCapital(e.target.value);setBulkConfirmOpen(false);}}/><b>USDT</b></span>{bulkConfirmOpen?<div className="delete-all-confirm" role="group" aria-label="Confirmar monto masivo"><span>¿Aplicar {fmt(Number(bulkCapital))} USDT a {visiblePresets.length} robots de {groupName}?{bulkRealCount?` (${bulkRealCount} Real)`:''}{bulkPercentCount?` · ${bulkPercentCount} pasarán de % a fijo`:''}{bulkLoopCount?` · ${bulkLoopCount} loop(s) usarán el nuevo monto en ciclos futuros`:''}</span><button type="button" className="button primary" disabled={busy} onClick={()=>void updateAllCapital()}>Confirmar monto</button><button type="button" className="button secondary" onClick={()=>setBulkConfirmOpen(false)}>Cancelar</button></div>:<button type="button" className="button secondary" disabled={busy||visiblePresets.length===0||!Number.isFinite(Number(bulkCapital))||Number(bulkCapital)<=0} onClick={()=>setBulkConfirmOpen(true)}>Aplicar a todos</button>}</div></>}<button className="button secondary" disabled={!exportRows.length||selectionChanged} onClick={download}>{picked.size?'CSV de selección':filtered?'CSV filtrado':'Descargar CSV'}</button><button className="button secondary" disabled={busy} onClick={()=>fileInput.current?.click()}>Importar CSV</button><button className="button secondary" disabled={busy} onClick={()=>{setImportPayload(undefined);setImportTextOpen(true);}}>Importar robot desde texto</button>{scoped?null:deleteAllConfirm?<div className="delete-all-confirm" role="group" aria-label="Confirmar eliminación de todos los robots"><span>¿Eliminar {visiblePresets.length} robots de {groupName}?</span><button type="button" className="button danger" disabled={busy} onClick={()=>void action(()=>api(`/presets?scope=${group}`,undefined,'DELETE'),`${visiblePresets.length} robots de ${groupName} eliminados.`).then(()=>setDeleteAllConfirm(false))}>Sí, eliminar todos</button><button type="button" className="button secondary" onClick={()=>setDeleteAllConfirm(false)}>Cancelar</button></div>:<button type="button" className="button delete-preset" disabled={busy||visiblePresets.length===0||activePresets.length>0} title={activePresets.length?`Detén ${activePresets.length} robots activos antes de eliminar todos`:'Eliminar todos los robots configurados'} onClick={()=>setDeleteAllConfirm(true)}>Eliminar todos</button>}<input ref={fileInput} className="sr-only" type="file" accept=".csv,text/csv" onChange={e=>void upload(e.target.files?.[0])}/></div><p className="bulk-capital-note">{scoped?'Marca los robots que quieras activar. Al cambiar filtros se limpia la selección. Para editar montos o eliminar en grupo, limpia los filtros y la selección.':<>Activar, aplicar monto, descargar CSV y eliminar todos afectan solo a la tabla {groupName}. Cada tipo tiene su CSV propio. Importar detecta el tipo por sus columnas y clasifica los normales según su inicio. El monto masivo se guarda como USDT fijo para próximas ejecuciones. Los robots activos conservan el monto con el que comenzaron. Eliminar configuraciones no borra su historial.</>}</p></div>
    {!visiblePresets.length&&filtered?<div className="empty-state compact"><h3>Sin coincidencias en {groupName}</h3><button className="button secondary" onClick={resetFilters}>Mostrar todo el grupo</button></div>:visiblePresets.length===0?<div className="empty-state compact"><div className="empty-icon"><Icon name="bot" size={28}/></div><h3>No hay robots en {groupName}</h3><p>Crea una y después podrás activarla todas las veces que quieras.</p></div>:<div className="presets-scroll" role="region" aria-label="Tabla de robots con desplazamiento horizontal" tabIndex={0}><table className={`presets-table readable-presets${showMarket?'':' repeat-presets'}`}><caption className="sr-only">Robots {groupName}</caption><thead><tr>{header('sortOrder','N.º')}{header('symbol','Moneda')}{header('start','Inicio',['action','Tipo de entrada'])}{header('capital','Monto')}{header('trailing','Trailing BUY',['activation','Activation Price'])}{header('cancelDrop','Límites del open',['cancelAfter','Plazo general'])}{group==='repeat'?header('repeatWindow','Ventana',['repeatBuys','Compras']):header('pursuit','Persecución por caída')}{header('exit','Venta')}{header('status','Estado')}{header('active','Activo')}{showMarket&&header('probability','Probabilidad')}{header('pnl','P/L abierto · Últimas 3')}{showMarket&&<>{header('session',`Sesión ${openingTime}–${MARKET_SESSION_CLOSE}`,['sessionLowDistance','Al mínimo'])}{header('retorno_1d','Retorno 1 día',['retorno_3d','Retorno 3 días'])}{header('racha_roja','Racha roja',['movimiento_fuerte_5d','Mov. fuerte 5 días'])}</>}{header('lastExecution','Última ejecución')}<th className="preset-controls-column" scope="col">Controles</th></tr></thead><tbody>{rows.map(p=>{
      const active=p.activeRun;const job=pendingJob(p.id);const isActive=presetIsActive(p);const canStop=!!p.afterSale||!!p.loopEnabled||!!active&&!(active.userStopRequested&&active.tradingDisabled);const deletionBlocked=!!p.afterSale||!!job||!!p.activationPending||!!p.loopEnabled||!!active&&blocksPresetDeletion(active);const waiting=p.loopEnabled&&!active&&!!p.lastRun?.loopRestartAt&&Date.parse(p.lastRun.loopRestartAt)>Date.now();const brokenExit=!!active?.exitOrder&&['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(active.exitOrder.status);const restartAttempt=!!p.lastRun&&isRepeatAttemptRestart(p.lastRun);const status=p.afterSale?'Esperando venta manual':brokenExit?'Revisar salida':p.loopEnabled&&p.loopRetryAt?'Reintentando conexión':waiting?'Esperando siguiente compra':job?(job.status==='queued'?'En cola':'Activando…'):active?(active.userStopRequested&&active.tradingDisabled?'Inactivo · salida activa':active.userStopRequested?'Detención pendiente':compactState[active.status]):p.loopEnabled?'Repetición activa':p.lastRun?(restartAttempt?'Reinicio de intento':compactState[p.lastRun.status]):'Nuevo';const runError=p.afterSale?.error??p.loopError??active?.error??(restartAttempt?undefined:p.lastRun?.error);const statusDetail=presetStatusDetail(p,status,[job?.error,waiting?`Esperando siguiente compra hasta ${date(p.lastRun!.loopRestartAt!)}`:active?state[active.status]:p.lastRun?(restartAttempt?'Reinicio del intento de compra':state[p.lastRun.status]):'Configuración lista para activar',runError].filter(Boolean).join(' · '));
      const shown=effectiveEntryConfig(p.config);
      return <tr key={p.id} className={selected.includes(p)?'picked-row':isActive?'preset-active':''}><td><input type="checkbox" className="pick-robot" aria-label={`Seleccionar ${p.config.symbol} número ${p.sortOrder}`} checked={selected.includes(p)} disabled={!canActivate(p)} onChange={()=>toggleRow(p)}/><NumericInput className="cell-input order-input" aria-label={`Número de ${p.config.symbol}`} defaultValue={p.sortOrder} key={`${p.sortOrder}-order`} onBlur={e=>{const n=Number(e.target.value);if(!Number.isInteger(n)){e.target.value=String(p.sortOrder);return;}if(n!==p.sortOrder)void save(p,{sortOrder:n});}}/></td><th scope="row"><strong className="locked-symbol" title={`ID: ${p.identity??presetIdentity(p.config)}`}>{p.config.symbol}</strong><small>{p.environment==='real'?<CoinLink symbol={p.config.symbol}>{environmentName[p.environment]}</CoinLink>:environmentName[p.environment]}</small></th><td>{p.afterSalePositionId||p.afterSaleExternal?'Al vender compra manual':p.config.scheduledLocal?<>{configuredStart(p.config.scheduledLocal)}<small>Hora de Chile</small></>:'Ahora'}{!p.config.loop&&<small>Espera {p.config.startDelaySeconds??0} s{canCancelRise(p.config)&&p.config.cancelRisePercent!==undefined?` · Cancela +${fmt(p.config.cancelRisePercent)}%`:''}</small>}<small>{shown.activationMode==='none'?'Trailing BUY':'Con activación'}</small></td><td><span className="cell-money"><NumericInput className="cell-input amount-input" aria-label={`Monto de ${p.config.symbol}`} min="0.01" step="any" defaultValue={p.config.capital} key={`${p.config.capital}-capital`} onBlur={e=>{const capital=Number(e.target.value);if(!Number.isFinite(capital)||capital<=0){e.target.value=String(p.config.capital);return;}if(capital!==p.config.capital)void save(p,{capital});}}/><span>{p.config.capitalMode==='amount'?'USDT':'%'}</span></span>{hasCapitalFallback(p.config)&&<small>Respaldo {displayNumber(p.config.capitalFallbackPercent)}%</small>}</td><td><div className="cell-detail"><span>Trailing <b>{fmt(shown.entryTrailingPercent)}%</b></span><span>Activation Price <b>{shown.activationMode==='none'?'Sin activación':shown.activationMode==='percent'?`+${fmt(shown.activationValue)}%`:money(shown.activationValue)}</b></span>{p.config.loopActivationDropPercent!==undefined&&<span>Caída para activar <b>{fmt(Math.abs(p.config.loopActivationDropPercent))}%</b></span>}</div></td><td className="cancellation-cell"><div className="cell-detail"><span>Subida <b>{canCancelRise(p.config)&&p.config.cancelRisePercent!==undefined?`${fmt(p.config.cancelRisePercent)}% · ${p.config.cancelRiseMode==='at-start'?'al enviar':'al tocar'}`:'Desactivada'}</b></span><span>Caída desde open <b>{canCancelRise(p.config)&&p.config.cancelOpenDropPercent!==undefined?`${fmt(p.config.cancelOpenDropPercent)}% · ${p.config.cancelOpenDropMode==='at-start'?'al enviar':'al tocar'}`:'Desactivada'}</b></span><span>Plazo general <b>{p.config.cancelAfterMinutes===undefined?'Sin límite':`${p.config.cancelAfterMinutes} min`}</b></span></div></td>{group==='repeat'?<td><div className="cell-detail">{p.config.loopActivationDropPercent!==undefined&&p.config.loopDropReference==='rolling-high'&&<span>Máximo móvil <b>{p.config.loopDropWindowMinutes??5} min</b></span>}{p.config.loopActivationDropPercent!==undefined&&p.config.loopDropReference!=='rolling-high'&&<span>Inicio de cada intento · espera de caída <b>{p.config.loopEntryTimeoutSeconds?`${fmt(p.config.loopEntryTimeoutSeconds/60)} min`:'Sin ventana'}</b></span>}<span>Compras <b>{active?.loopBuyCount??p.lastRun?.loopBuyCount??0} / {p.config.loopMaxBuys??'sin límite'}</b></span><span>Espera <b>{p.config.loopBuyWaitMinutes??0} min</b></span></div>{waiting&&<small>Próximo intento: {date(p.lastRun!.loopRestartAt!)}</small>}{(active??p.lastRun)?.loopRiseStopped&&<small className="negative">Nuevas compras detenidas por subida de sesión</small>}{(active??p.lastRun)?.loopLimitReached&&<small>Límite alcanzado · salida conservada</small>}</td>:<td>{p.config.pursuit?<div className="cell-detail">{p.config.pursuitOnly&&<small>Solo persecución · principal omitida</small>}<span>Compra tras caída <b>{fmt(p.config.cancelDropPercent)}%</b></span><span>Trailing BUY <b>{fmt(p.config.pursuit.entryTrailingPercent)}%</b></span></div>:'Sin persecución'}</td>}<td>{shown.exitMode==='stop'?'Stop Loss':'Trailing Stop'} · {fmt(shown.exitPercent)}%</td><td><span className={`table-status ${isActive?'running':''}`} title={statusDetail} aria-label={statusDetail} tabIndex={0}>{status}{runError&&' ⚠'}</span><small className={active?.preparation?.status==='error'?'negative':'hint'} title={active?.preparation?`${active.preparation.message}${active.preparation.checkedAt?` · ${date(active.preparation.checkedAt)}`:''}`:undefined}>{active?.status==='SCHEDULED'&&active.preparation?(active.preparation.status==='ready'?'Preparado':active.preparation.status==='error'?'Revisar preparación':'Comprobando preparación'):null}</small>{active?.status==='SCHEDULED'&&active.preparation?.status==='error'&&<small className="negative">{active.preparation.message}</small>}</td><td className="execution-cell"><span className={isActive?'execution-yes':'execution-no'}>{isActive?'Sí':'No'}</span></td>{showMarket&&<td><ProbabilityCell preset={p}/></td>}<td className="preset-pnl-cell"><LivePnl bot={p.activeRun}/><RecentPnl preset={p}/></td>{showMarket&&<><td title={hasCurrentSession(p)?p.marketError:undefined}><div className="cell-detail"><span>Sesión {variation(hasCurrentSession(p)?p.changes.session:undefined)}</span><span>Al mínimo {variation(hasCurrentSession(p)?p.changes.sessionLowDistance:undefined)}</span></div></td><td><div className="cell-detail"><span>1 día {variation(p.probability?.retorno_1d?.toString())}</span><span>3 días {variation(p.probability?.retorno_3d?.toString())}</span></div></td><td><div className="cell-detail"><span>Racha roja <b>{p.probability?.racha_roja??'—'}</b></span><span>Mov. fuerte <b>{p.probability?(p.probability.movimiento_fuerte_5d?'Sí':'No'):'—'}</b></span><small>Últimos 5 días</small></div></td></>}<td className="last-execution-cell" title="Inicio real de la última ejecución, hora de Chile">{lastExecution(p)?<time dateTime={lastExecution(p)}>{date(lastExecution(p)!)}</time>:'Nunca inició'}</td><td>{deleteConfirm===p.id?<div className="table-actions delete-actions"><small>¿Eliminar?</small><button type="button" className="button danger" disabled={busy} onClick={()=>void action(()=>api(`/presets/${p.id}`,undefined,'DELETE'),'Robot configurado eliminado.')}>Sí</button><button type="button" className="button secondary" onClick={()=>setDeleteConfirm(undefined)}>No</button></div>:<div className="table-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>onTest(p)}>Probar</button><button type="button" className="button secondary" disabled={busy} onClick={()=>onReplicate(p)}>Replicar</button><button type="button" className="button secondary" disabled={busy||!!job} onClick={()=>onEdit(p)}>Configurar</button>{active&&requiresPositionReview(active)&&<button type="button" className="button primary" disabled={busy||!!job||!!p.loopEnabled} title={p.loopEnabled?'Detén la repetición antes de liberar':'Dejar de seguir la salida anterior y habilitar otro Play'} onClick={()=>setTrackingToRelease(active)}>Liberar configuración</button>}{job?job.status==='queued'?<button type="button" className="button secondary" disabled={job.id.startsWith('pending-')} onClick={()=>void cancelQueued(job)}>Cancelar cola</button>:<button type="button" className={active?"button danger":"button secondary"} disabled={!active||stopPending.has(p.id)} onClick={()=>void run(p)}>{active?'■ Detener':'Activando…'}</button>:canStop?<button type="button" className="button danger" disabled={stopPending.has(p.id)} onClick={()=>void run(p)}>{p.afterSale?'Cancelar espera':stopPending.has(p.id)?'Solicitando…':active?.userStopRequested?'Reintentar detención':'■ Detener'}</button>:!active&&(p.canPlay??true)?<button type="button" className="button primary" disabled={busy} onClick={()=>void enqueue([p])}>▶ Play</button>:<button type="button" className="button secondary" disabled>{brokenExit?'Revisar salida':active?.userStopRequested?(active.tradingDisabled?'Salida conservada':'Deteniendo'):active?.tradingDisabled?'Salida activa':p.activationPending?'En cola':'En ejecución'}</button>}<button type="button" className="button delete-preset" disabled={busy||deletionBlocked} title={deletionBlocked?'Detén el robot antes de eliminarlo':'Eliminar robot configurado'} onClick={()=>setDeleteConfirm(p.id)}>Eliminar</button></div>}</td></tr>;
    })}</tbody></table></div>}
  </section>;
}
