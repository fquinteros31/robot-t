import {lazy, Suspense} from 'react';
import { robotIssues } from '../shared/robot-issues';
import { displayPercent, displayPrice } from './format-number';
import { CoinLink,CoinStatsButton } from './CoinLink';
import { isRepeatAttemptRestart } from '../shared/history';
import { LivePnl } from './LivePnl';
import { openPositionPnl } from '../shared/open-pnl';
import { ReleaseTrackingDialog } from './ReleaseTrackingDialog';
import { lastExecution, presetStatusDetail } from './preset-details';
import { requiresPositionReview, presetExecuting } from '../shared/execution-state';
import { activationPending, type ActivationJob } from '../shared/activations';
import { botStatusSummary, activationStatusSummary, STATUS_LABELS } from '../shared/status-summary';
import { canCancelRise } from '../shared/config-dependencies';
import { NumericInput } from './NumericInput';
import { useEffect, useMemo, useRef, useState } from 'react';
import { scopedKey } from './profile-scope';
import { buildPendingJobIndex, buildPresetRows, paginatePresetRows, presetMobileSelectionState, presetSortKey, togglePresetDetails, type PresetOrdering, type PresetSort } from './preset-rows';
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
  return <div className="recent-pnl" aria-label="Últimos tres resultados, más reciente primero">
    {results.slice(0,3).map((result,index)=>{
      const percent=Number(result.realizedPercent);
      const pnl=result.realizedPnl;
      const amount=pnl?.trim()&&Number.isFinite(Number(pnl))?`${Number(pnl)>0?'+':''}${money(pnl)}`:'—';
      const sign=percent||Number(pnl);
      return <span key={result.id} className={sign<0?'negative':sign>0?'positive':'neutral'}
        title={`${date(result.finishedAt)}${result.feesComplete===false?' · Comisiones pendientes de valoración':''}`}>
        <small>{index+1}</small>
        <strong>{percent>0?'+':''}{fmt(result.realizedPercent)}%{result.feesComplete===false?' *':''}</strong>
        <span className="recent-pnl-amount">{amount}</span>
      </span>;
    })}
  </div>;
}


const defaultPresetOrdering:PresetOrdering={key:'active',direction:-1};
export interface PresetTableFilters {group?:PresetGroup;search?:string;accountFilter?:string;statusFilter?:string}
type PresetView='completa'|'operacion'|'mercado';
const MARKET_SORT_KEYS=['probability','session','sessionLowDistance','retorno_1d','retorno_3d','racha_roja','movimiento_fuerte_5d'];
const MERCADO_HIDDEN_SORT_KEYS=['start','capital','trailing','activation','cancelDrop','cancelAfter','pursuit','repeatWindow','repeatBuys','exit','pnl','lastExecution'];
const SORT_LABELS:Record<string,string>={probability:'Probabilidad',session:'Sesión',sessionLowDistance:'Al mínimo',retorno_1d:'Retorno 1 día',retorno_3d:'Retorno 3 días',racha_roja:'Racha roja',movimiento_fuerte_5d:'Mov. fuerte 5 días',start:'Inicio',capital:'Monto',trailing:'Trailing BUY',activation:'Activation Price',cancelDrop:'Límites del open',cancelAfter:'Plazo general',pursuit:'Persecución por caída',repeatWindow:'Ventana',repeatBuys:'Compras',exit:'Salida',pnl:'P/L',lastExecution:'Última ejecución'};
export function PresetTable({presets,openingTime,jobs,enqueue,cancelQueued,busy,action,onEdit,onReplicate,onTest,initialFilters,onFiltersChange}:{presets:RobotPresetView[];openingTime:string;jobs:ActivationJob[];enqueue:(presets:RobotPresetView[])=>Promise<void>;cancelQueued:(job:ActivationJob)=>Promise<void>;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>;onEdit:(preset:RobotPresetView)=>void;onReplicate:(preset:RobotPresetView)=>void;onTest:(preset:RobotPresetView)=>void;initialFilters?:PresetTableFilters;onFiltersChange?:(filters:Required<PresetTableFilters>)=>void}){
  const [group,setGroup]=useState<PresetGroup>(initialFilters?.group??'repeat');
  const [importTextOpen,setImportTextOpen]=useState(false);
  const [importPayload,setImportPayload]=useState<{text:string;label?:string}>();
  const [bulkSnapshot,setBulkSnapshot]=useState<{group:PresetGroup;capital:number;expected:Array<{id:string;revision:number}>}>();
  const [forceComplete,setForceComplete]=useState(false);
  const [openDetails,setOpenDetails]=useState<ReadonlySet<string>>(new Set());
  const [bulkNotice,setBulkNotice]=useState('');
  const [trackingToRelease,setTrackingToRelease]=useState<Bot>();

  const showMarket=group!=='repeat';
  const groupName=group==='repeat'?'Repetición':group==='scheduled'?'Programados':'Ahora';
  const [sortByGroup,setSortByGroup]=useState<Partial<Record<PresetGroup,PresetOrdering>>>({});
  const sort=sortByGroup[group]??defaultPresetOrdering;
  const [page,setPage]=useState(1);
  function freezeVersions(rows:RobotPresetView[]):Array<{id:string;revision:number}>{
    return rows.map(p=>({id:p.id,revision:p.revision??0})).sort((a,b)=>a.id.localeCompare(b.id));
  }
  function sameFrozenVersions(a:Array<{id:string;revision:number}>,b:Array<{id:string;revision:number}>){
    return a.length===b.length&&a.every((item,index)=>item.id===b[index].id&&item.revision===b[index].revision);
  }
  function selectGroup(option:PresetGroup){
    setGroup(option);resetFilters();setPage(1);setDeleteSnapshot(undefined);setBulkSnapshot(undefined);setDeleteAllSnapshot(undefined);setOpenDetails(new Set());
  }
  const hasCurrentSession=(preset:RobotPresetView)=>(preset.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME)===openingTime;
  const pendingById=useMemo(()=>buildPendingJobIndex(jobs),[jobs]);
  const activating=useMemo(()=>[...pendingById.values()],[pendingById]);
  const pendingJob=(id:string)=>pendingById.get(id);
  const presetIsActive=(preset:RobotPresetView)=>presetExecuting(preset)||!!pendingJob(preset.id);
  const [deleteSnapshot,setDeleteSnapshot]=useState<{id:string;revision:number}>();const [deleteAllSnapshot,setDeleteAllSnapshot]=useState<{group:PresetGroup;expected:Array<{id:string;revision:number}>}>();const [bulkCapital,setBulkCapital]=useState('');const fileInput=useRef<HTMLInputElement>(null);
  const value=(p:RobotPresetView,key:PresetSort):string|number=>presetSortKey(p,key,{pendingById,openingTime});
  const groupRows=useMemo(()=>presetsInGroup(presets,group),[presets,group]);
  const groupCounts=useMemo(()=>({repeat:presetsInGroup(presets,'repeat').length,scheduled:presetsInGroup(presets,'scheduled').length,immediate:presetsInGroup(presets,'immediate').length}),[presets]);
  const [viewByGroup,setViewByGroup]=useState<Partial<Record<PresetGroup,PresetView>>>({});
  const storedView=(target:PresetGroup):PresetView|undefined=>{
    try{const value=typeof window==='undefined'?null:window.localStorage.getItem(scopedKey(`preset-view:${target}`));return value==='operacion'||value==='mercado'||value==='completa'?value:undefined;}catch{return undefined;}
  };
  const view:PresetView=viewByGroup[group]??storedView(group)??'completa';
  const changeView=(next:PresetView)=>{
    setViewByGroup(previous=>({...previous,[group]:next}));
    try{window.localStorage.setItem(scopedKey(`preset-view:${group}`),next);}catch{/* preference stays in memory for this tab */}
  };
  const sortHidden=(view==='operacion'&&MARKET_SORT_KEYS.includes(sort.key))||(view==='mercado'&&MERCADO_HIDDEN_SORT_KEYS.includes(sort.key));
  const [search,setSearch]=useState(initialFilters?.search??'');
  const [accountFilter,setAccountFilter]=useState(initialFilters?.accountFilter??'');
  const [statusFilter,setStatusFilter]=useState(initialFilters?.statusFilter??'');
  useEffect(()=>{onFiltersChange?.({group,search,accountFilter,statusFilter});},[group,search,accountFilter,statusFilter]);
  const [picked,setPicked]=useState(new Map<string,string>());
  function clearSelection(){setPicked(new Map());setDeleteAllSnapshot(undefined);setBulkSnapshot(undefined);}
  function resetFilters(){setSearch('');setAccountFilter('');setStatusFilter('');clearSelection();setPage(1);}
  const canActivate=(p:RobotPresetView)=>(p.canPlay??(!p.activeRun&&!p.loopEnabled))&&!p.activationPending&&!pendingJob(p.id);
  const issues=useMemo(()=>statusFilter==='review'?new Set(robotIssues(groupRows,jobs).map(i=>i.preset.id)):undefined,[statusFilter,groupRows,jobs]);
  const query=search.trim().toUpperCase();
  const visiblePresets=useMemo(()=>groupRows.filter(p=>
    (!query||p.config.symbol.includes(query)||String(p.sortOrder)===query)&&
    (!accountFilter||accountFilter===p.environment)&&
    (!statusFilter||(statusFilter==='ready'?canActivate(p):statusFilter==='active'?presetIsActive(p):
      statusFilter==='pending'?!!pendingJob(p.id)||p.activationPending:issues?.has(p.id)))),[groupRows,query,accountFilter,statusFilter,pendingById,issues]);
  const filtered=!!(query||accountFilter||statusFilter);
  const eligible=visiblePresets.filter(canActivate);
  const selected=eligible.filter(p=>picked.has(p.id)&&picked.get(p.id)===p.updatedAt);
  const scoped=filtered||picked.size>0;
  const selectionChanged=picked.size!==selected.length;
  const exportRows=picked.size?selected:visiblePresets;
  function toggleRow(p:RobotPresetView){
    const next=new Map(picked);
    if(next.has(p.id))next.delete(p.id);else next.set(p.id,p.updatedAt);
    setPicked(next);setDeleteAllSnapshot(undefined);setBulkSnapshot(undefined);
  }
  const rows=useMemo(()=>buildPresetRows(visiblePresets,sort,{pendingById,openingTime}),[visiblePresets,sort,pendingById,openingTime]);
  // M33: solo se dibuja la página actual; visiblePresets/rows completos siguen
  // alimentando selección, lotes, capital masivo, borrado y exportación CSV.
  const pagination=useMemo(()=>paginatePresetRows(rows,page),[rows,page]);
  const pageRows=pagination.pageRows;
  const selectedSet=useMemo(()=>new Set(selected.map(p=>p.id)),[selected]);
  const changeSort=(key:PresetSort)=>{
    const direction=sort.key===key?(sort.direction===1?-1:1):key==='active'||key==='probability'||key==='lastExecution'?-1:1;
    setSortByGroup(previous=>({...previous,[group]:{key,direction}}));
  };
  const sortButton=(key:PresetSort,label:string)=><button type="button" className="sort-button" aria-label={`Ordenar por ${label}`} onClick={()=>changeSort(key)}>{label}{sort.key===key?(sort.direction===1?' ↑':' ↓'):''}</button>;
  const header=(key:PresetSort,label:string,secondary?:[PresetSort,string])=><th scope="col" data-column={key} data-sort-key={key} aria-sort={sort.key===key||sort.key===secondary?.[0]?(sort.direction===1?'ascending':'descending'):'none'} className={key==='pnl'?'preset-pnl-column':key==='lastExecution'?'last-execution-column':undefined}>{sortButton(key,label)}{secondary&&sortButton(...secondary)}</th>;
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
  const bulkStale=!!bulkSnapshot&&(bulkSnapshot.group!==group||bulkSnapshot.capital!==Number(bulkCapital)||!sameFrozenVersions(bulkSnapshot.expected,freezeVersions(visiblePresets)));
  const deleteAllStale=!!deleteAllSnapshot&&(deleteAllSnapshot.group!==group||activePresets.length>0||!sameFrozenVersions(deleteAllSnapshot.expected,freezeVersions(visiblePresets)));
  const updateAllCapital=()=>{
    if(!bulkSnapshot||bulkStale)return;
    const {capital,expected,group:scope}=bulkSnapshot;
    if(!Number.isFinite(capital)||capital<=0)return;
    setBulkSnapshot(undefined);setBulkNotice('');
    return action(async()=>{
      const result=await api<{updated:number;capital:number;deferred?:string[];validationDeferred?:boolean}>(`/presets/capital?scope=${scope}`,{capital,expected},'PUT');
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
  const mobileSelectionBar=presetMobileSelectionState({pickedCount:picked.size,selectedCount:selected.length,selectionChanged,busy});
  return <section className={`presets-panel${forceComplete?' force-complete':''}${mobileSelectionBar.visible?' mobile-selection-active':''}`} aria-labelledby="presets-title">{trackingToRelease&&<ReleaseTrackingDialog bot={trackingToRelease} busy={busy} action={action} onClose={()=>setTrackingToRelease(undefined)}/>}{importTextOpen&&<Suspense fallback={<p role="status">Cargando importador…</p>}><RobotCsvImportDialog busy={busy} action={action} initialText={importPayload?.text} sourceLabel={importPayload?.label} onClose={()=>{setImportTextOpen(false);setImportPayload(undefined);}}/></Suspense>} {stopError&&<Alert onClose={()=>setStopError('')}>{stopError}</Alert>}{stopInfo&&<p className="notice" role="status">{stopInfo}</p>}{bulkNotice&&<p className="notice" role="status">{bulkNotice}</p>}{pendingStops.length>0&&<div className="alert" role="status"><strong>{STATUS_LABELS.stopping}</strong><span>Detención pendiente de confirmación en Binance</span><p>La repetición y las nuevas compras de estos robots están desactivadas. Se está cancelando o verificando la entrada; una consulta lenta, una respuesta incierta o una compra simultánea puede demorar la confirmación. Puedes detener otros robots o reintentar la detención.</p>{pendingStops.slice(0,5).map(p=>{const summary=botStatusSummary(p.activeRun!);return <small key={p.id}>Entorno: {summary.environmentLabel} · Par: {p.config.symbol} · Última comprobación: {date(summary.lastCheckedAt)} · Acción: {summary.action} · {p.activeRun?.error??'Solicitud registrada; esperando al servicio y a Binance.'}</small>;})}</div>}{retainedStops.length>0&&<p className="hint" role="status">Detener no está disponible en {retainedStops.length} robots porque ya están desactivados. Su salida puede seguir alojada en Binance; si aparece «Revisar salida», requiere atención.</p>}{busy&&<p className="hint" role="status">Hay una configuración o acción en proceso. Sus controles quedan temporalmente bloqueados; Detener sigue disponible para los robots con ejecución registrada.</p>}{activating.length>0&&<p className="hint" role="status">Hay {activating.length} activaciones en cola o en preparación. Puedes cancelar las que están en cola. Detener estará disponible en cada robot cuando el servicio registre su ejecución.</p>}<div className="preset-group-selector" role="group" aria-label="Tabla de robots">{(['repeat','scheduled','immediate'] as const).map(option=><button key={option} type="button" className={`button ${group===option?'primary':'secondary'}`} aria-pressed={group===option} disabled={busy} onClick={()=>selectGroup(option)}>{option==='repeat'?'Repetición':option==='scheduled'?'Programados':'Ahora'} <small>{groupCounts[option]}</small></button>)}</div><div className="section-heading presets-heading"><div><h2 id="presets-title">Robots {groupName} <span>{visiblePresets.length}</span></h2><p className="hint">Pulsa un encabezado para ordenar. Edita el número y el monto directamente; los datos relacionados se muestran juntos.</p></div><div className="robot-filters" role="group" aria-label="Filtros de robots">
      <label>Buscar<input type="search" placeholder="Moneda o número" value={search} onChange={e=>{setSearch(e.target.value);clearSelection();setPage(1);}}/></label>
      <label>Cuenta<select value={accountFilter} onChange={e=>{setAccountFilter(e.target.value);clearSelection();setPage(1);}}>
        <option value="">Todas las cuentas</option>
        {(['demo','testnet','real'] as const).map(env=><option key={env} value={env}>{environmentName[env]}</option>)}
      </select></label>
      <label>Estado<select value={statusFilter} onChange={e=>{setStatusFilter(e.target.value);clearSelection();setPage(1);}}>
        <option value="">Todos los estados</option><option value="ready">Disponibles para activar</option>
        <option value="active">En ejecución</option><option value="pending">En cola o activando</option><option value="review">Por revisar</option>
      </select></label>
      <label>Vista<select aria-label="Vista de la tabla" value={view} onChange={event=>changeView(event.target.value as PresetView)}>
        <option value="completa">Completa</option><option value="operacion">Operación</option><option value="mercado">Mercado</option>
      </select></label>
      <button type="button" className="button secondary mobile-complete-toggle" onClick={()=>setForceComplete(value=>!value)}>{forceComplete?'Vista compacta':'Tabla completa'}</button>
      <span aria-live="polite">{visiblePresets.length} de {groupRows.length} robots</span>
      {filtered&&<button type="button" className="button secondary" onClick={resetFilters}>Limpiar filtros</button>}
      <button type="button" className="button secondary" disabled={!picked.size&&!eligible.length} onClick={()=>{
        if(picked.size)clearSelection();
        else{setPicked(new Map(eligible.map(p=>[p.id,p.updatedAt])));setDeleteAllSnapshot(undefined);setBulkSnapshot(undefined);}
      }}>{picked.size?'Quitar selección':'Seleccionar disponibles ('+eligible.length+')'}</button>
    </div>
    {selectionChanged&&<p role="alert" className="hint">Cambió una configuración seleccionada. Quita la selección y vuelve a elegir los robots.</p>}
    {sortHidden&&<p className="hint" role="status">Orden actual: {SORT_LABELS[sort.key]??sort.key} (columna oculta en esta vista) <button type="button" className="button secondary" onClick={()=>setSortByGroup(previous=>({...previous,[group]:defaultPresetOrdering}))}>Restablecer orden</button></p>}
    <div className="preset-toolbar">{scoped?<button className="button primary" disabled={busy||!selected.length||selectionChanged} onClick={()=>{void enqueue(selected);clearSelection();}}>Activar selección ({selected.length})</button>:<><button className="button primary" disabled={busy||eligible.length===0} onClick={()=>void activateMany(false)}>▶ Activar todos <small>{eligible.length}</small></button><button className="button secondary" disabled={busy||scheduledEligible.length===0} onClick={()=>void activateMany(true)}>Activar todos con inicio <small>{scheduledEligible.length}</small></button><div className="bulk-capital"><label htmlFor="bulk-capital">Monto para todos</label><span><NumericInput id="bulk-capital" aria-label="Monto para todos los robots" min="0.01" step="any" placeholder="Ej. 100" value={bulkCapital} onChange={e=>{setBulkCapital(e.target.value);setBulkSnapshot(undefined);}}/><b>USDT</b></span>{bulkSnapshot?<div className="delete-all-confirm" role="group" aria-label="Confirmar monto masivo"><span>¿Aplicar {fmt(Number(bulkCapital))} USDT a {visiblePresets.length} robots de {groupName}?{bulkRealCount?` (${bulkRealCount} Real)`:''}{bulkPercentCount?` · ${bulkPercentCount} pasarán de % a fijo`:''}{bulkLoopCount?` · ${bulkLoopCount} loop(s) usarán el nuevo monto en ciclos futuros`:''}</span>{bulkStale&&<span role="alert">La lista cambió. Revisa de nuevo las {bulkSnapshot.expected.length} configuraciones.</span>}<button type="button" className="button primary" disabled={busy||bulkStale} onClick={()=>void updateAllCapital()}>Confirmar monto</button><button type="button" className="button secondary" onClick={()=>setBulkSnapshot(undefined)}>Cancelar</button></div>:<button type="button" className="button secondary" disabled={busy||visiblePresets.length===0||!Number.isFinite(Number(bulkCapital))||Number(bulkCapital)<=0} onClick={()=>setBulkSnapshot({group,capital:Number(bulkCapital),expected:freezeVersions(visiblePresets)})}>Aplicar a todos</button>}</div></>}<button className="button secondary" disabled={!exportRows.length||selectionChanged} onClick={download}>{picked.size?'CSV de selección':filtered?'CSV filtrado':'Descargar CSV'}</button><button className="button secondary" disabled={busy} onClick={()=>fileInput.current?.click()}>Importar CSV</button><button className="button secondary" disabled={busy} onClick={()=>{setImportPayload(undefined);setImportTextOpen(true);}}>Importar robot desde texto</button>{scoped?null:deleteAllSnapshot?<div className="delete-all-confirm" role="group" aria-label="Confirmar eliminación de todos los robots"><span>¿Eliminar {deleteAllSnapshot.expected.length} robots de {groupName}?</span>{deleteAllStale&&<span role="alert">La lista cambió. Revisa de nuevo las {deleteAllSnapshot.expected.length} configuraciones.</span>}<button type="button" className="button danger" disabled={busy||deleteAllStale} onClick={()=>{const snapshot=deleteAllSnapshot;void action(async()=>{const result=await api<{deleted:number}>(`/presets?scope=${snapshot.group}`,{expected:snapshot.expected},'DELETE');setDeleteAllSnapshot(undefined);return `${result.deleted} robots de ${groupName} eliminados.`;},'Robots eliminados.');}}>Sí, eliminar todos</button><button type="button" className="button secondary" onClick={()=>setDeleteAllSnapshot(undefined)}>Cancelar</button></div>:<button type="button" className="button delete-preset" disabled={busy||visiblePresets.length===0||activePresets.length>0} title={activePresets.length?`Detén ${activePresets.length} robots activos antes de eliminar todos`:'Eliminar todos los robots configurados'} onClick={()=>setDeleteAllSnapshot({group,expected:freezeVersions(visiblePresets)})}>Eliminar todos</button>}<input ref={fileInput} className="sr-only" type="file" accept=".csv,text/csv" onChange={e=>void upload(e.target.files?.[0])}/></div><p className="bulk-capital-note">{scoped?'Marca los robots que quieras activar. Al cambiar filtros se limpia la selección. Para editar montos o eliminar en grupo, limpia los filtros y la selección.':<>Activar, aplicar monto, descargar CSV y eliminar todos afectan solo a la tabla {groupName}. Cada tipo tiene su CSV propio. Importar detecta el tipo por sus columnas y clasifica los normales según su inicio. El monto masivo se guarda como USDT fijo para próximas ejecuciones. Los robots activos conservan el monto con el que comenzaron. Eliminar configuraciones no borra su historial.</>}</p></div>
    {!visiblePresets.length&&filtered?<div className="empty-state compact"><h3>Sin coincidencias en {groupName}</h3><button className="button secondary" onClick={resetFilters}>Mostrar todo el grupo</button></div>:visiblePresets.length===0?<div className="empty-state compact"><div className="empty-icon"><Icon name="bot" size={28}/></div><h3>No hay robots en {groupName}</h3><p>Crea una y después podrás activarla todas las veces que quieras.</p></div>:<div className="presets-scroll" role="region" aria-label="Tabla de robots con desplazamiento horizontal" tabIndex={0}><table className={`presets-table readable-presets${showMarket?'':' repeat-presets'}`} data-view={view}><caption className="sr-only">Robots {groupName}</caption><thead><tr>{header('sortOrder','N.º')}{header('symbol','Moneda')}{header('start','Inicio',['action','Tipo de entrada'])}{header('capital','Monto')}{header('trailing','Trailing BUY',['activation','Activation Price'])}{header('cancelDrop','Límites del open',['cancelAfter','Plazo general'])}{group==='repeat'?header('repeatWindow','Ventana',['repeatBuys','Compras']):header('pursuit','Persecución por caída')}{header('exit','Venta')}{header('status','Estado')}{header('active','Activo')}{showMarket&&header('probability','Probabilidad')}{header('pnl','P/L abierto · Últimas 3')}{showMarket&&<>{header('session',`Sesión ${openingTime}–${MARKET_SESSION_CLOSE}`,['sessionLowDistance','Al mínimo'])}{header('retorno_1d','Retorno 1 día',['retorno_3d','Retorno 3 días'])}{header('racha_roja','Racha roja',['movimiento_fuerte_5d','Mov. fuerte 5 días'])}</>}{header('lastExecution','Última ejecución')}<th className="preset-controls-column" scope="col">Controles</th><th scope="col" data-column="detailsToggle" className="mobile-details-column"><span className="sr-only">Detalles</span></th></tr></thead><tbody>{pageRows.map(p=>{
      const active=p.activeRun;const job=pendingJob(p.id);const activeSummary=active?botStatusSummary(active):undefined;const jobSummary=job?activationStatusSummary(job):undefined;const isActive=presetIsActive(p);const canStop=!!p.afterSale||!!p.loopEnabled||!!active&&!(active.userStopRequested&&active.tradingDisabled);const deletionBlocked=!!p.afterSale||!!job||!!p.activationPending||!!p.loopEnabled||!!active&&blocksPresetDeletion(active);const breakWaiting=p.loopEnabled&&!active&&p.config.loopReentry==='lower-low'&&p.lastRun?.status==='COMPLETED';const waiting=p.loopEnabled&&!breakWaiting&&!active&&!!p.lastRun?.loopRestartAt&&Date.parse(p.lastRun.loopRestartAt)>Date.now();const brokenExit=!!active?.exitOrder&&['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(active.exitOrder.status);const restartAttempt=!!p.lastRun&&isRepeatAttemptRestart(p.lastRun);const status=p.afterSale?'Esperando venta manual':brokenExit?STATUS_LABELS.reviewExit:p.loopEnabled&&p.loopRetryAt?'Reintentando conexión':breakWaiting?'Esperando ruptura del mínimo':waiting?'Esperando siguiente compra':job?(job.status==='queued'?'En cola':jobSummary!.label):active?activeSummary!.label:p.loopEnabled?'Repetición activa':p.lastRun?(restartAttempt?'Reinicio de intento':compactState[p.lastRun.status]):'Nuevo';const runError=p.afterSale?.error??p.loopError??active?.error??(restartAttempt?undefined:p.lastRun?.error);const statusDetail=presetStatusDetail(p,status,[job?.error,breakWaiting&&p.lastRun?.loopReentryLow?'Precio inferior a '+displayPrice(p.lastRun.loopReentryLow):waiting?`Esperando siguiente compra hasta ${date(p.lastRun!.loopRestartAt!)}`:active?activeSummary!.detail:p.lastRun?(restartAttempt?'Reinicio del intento de compra':state[p.lastRun.status]):'Configuración lista para activar',runError].filter(Boolean).join(' · '));
      const shown=effectiveEntryConfig(p.config);
      const contextId=`robot-context-${p.id}`;
      const rowId=`robot-row-${p.id}`;
      return <tr key={p.id} id={rowId} className={`${selectedSet.has(p.id)?'picked-row':isActive?'preset-active':''} ${openDetails.has(p.id)?'details-open':''}`} data-status={status} data-details-open={openDetails.has(p.id)?'true':undefined}><td data-column="sortOrder"><input type="checkbox" className="pick-robot" aria-label={`Seleccionar ${p.config.symbol} número ${p.sortOrder}`} checked={selectedSet.has(p.id)} disabled={!canActivate(p)} onChange={()=>toggleRow(p)}/><NumericInput className="cell-input order-input" aria-label={`Número de ${p.config.symbol}`} defaultValue={p.sortOrder} key={`${p.sortOrder}-order`} onBlur={e=>{const n=Number(e.target.value);if(!Number.isInteger(n)){e.target.value=String(p.sortOrder);return;}if(n!==p.sortOrder)void save(p,{sortOrder:n});}}/></td><th scope="row" data-column="symbol"><span id={contextId} className="sr-only" tabIndex={-1}>{p.config.symbol} · {environmentName[p.environment]}</span><strong className="locked-symbol" title={`ID: ${p.identity??presetIdentity(p.config)}`}>{p.config.symbol}<CoinStatsButton symbol={p.config.symbol} environment={p.environment} navFocusId={contextId}/></strong><small>{p.environment==='real'?<CoinLink stats={false} symbol={p.config.symbol}>{environmentName[p.environment]}</CoinLink>:environmentName[p.environment]}</small><small className={`mobile-row-status table-status tone-${activeSummary?.tone??'neutral'} ${isActive?'running':''}`} aria-hidden="true">{status}</small></th><td data-column="start">{p.afterSalePositionId||p.afterSaleExternal?'Al vender compra manual':p.config.scheduledLocal?<>{configuredStart(p.config.scheduledLocal)}<small>Hora de Chile</small></>:'Ahora'}{!p.config.loop&&<small>Espera {p.config.startDelaySeconds??0} s{canCancelRise(p.config)&&p.config.cancelRisePercent!==undefined?` · Cancela +${fmt(p.config.cancelRisePercent)}%`:''}</small>}<small>{shown.activationMode==='none'?'Trailing BUY':'Con activación'}</small></td><td data-column="capital"><span className="cell-money"><NumericInput className="cell-input amount-input" aria-label={`Monto de ${p.config.symbol}`} min="0.01" step="any" defaultValue={p.config.capital} key={`${p.config.capital}-capital`} onBlur={e=>{const capital=Number(e.target.value);if(!Number.isFinite(capital)||capital<=0){e.target.value=String(p.config.capital);return;}if(capital!==p.config.capital)void save(p,{capital});}}/><span>{p.config.capitalMode==='amount'?'USDT':'%'}</span></span>{hasCapitalFallback(p.config)&&<small>Respaldo {displayPercent(p.config.capitalFallbackPercent,0)}%</small>}</td><td data-column="trailing"><div className="cell-detail"><span>Trailing <b>{fmt(shown.entryTrailingPercent)}%</b></span><span>Activation Price <b>{shown.activationMode==='none'?'Sin activación':shown.activationMode==='percent'?`+${fmt(shown.activationValue)}%`:displayPrice(shown.activationValue)}</b></span>{p.config.loopActivationDropPercent!==undefined&&<span>Caída para activar <b>{fmt(Math.abs(p.config.loopActivationDropPercent))}%</b></span>}</div></td><td data-column="cancelDrop" className="cancellation-cell"><div className="cell-detail"><span>Subida <b>{canCancelRise(p.config)&&p.config.cancelRisePercent!==undefined?`${fmt(p.config.cancelRisePercent)}% · ${p.config.cancelRiseMode==='at-start'?'al enviar':'al tocar'}`:'Desactivada'}</b></span><span>Caída desde open <b>{canCancelRise(p.config)&&p.config.cancelOpenDropPercent!==undefined?`${fmt(p.config.cancelOpenDropPercent)}% · ${p.config.cancelOpenDropMode==='at-start'?'al enviar':'al tocar'}`:'Desactivada'}</b></span><span>Plazo general <b>{p.config.cancelAfterMinutes===undefined?'Sin límite':`${p.config.cancelAfterMinutes} min`}</b></span></div></td>{group==='repeat'?<td data-column="repeatWindow"><div className="cell-detail">{p.config.loopActivationDropPercent!==undefined&&p.config.loopDropReference==='rolling-high'&&<span>Máximo móvil <b>{p.config.loopDropWindowMinutes??5} min</b></span>}{p.config.loopActivationDropPercent!==undefined&&p.config.loopDropReference!=='rolling-high'&&<span>Inicio de cada intento · espera de caída <b>{p.config.loopEntryTimeoutSeconds?`${fmt(p.config.loopEntryTimeoutSeconds/60)} min`:'Sin ventana'}</b></span>}<span>Compras <b>{active?.loopBuyCount??p.lastRun?.loopBuyCount??0} / {p.config.loopMaxBuys??'sin límite'}</b></span>{p.config.loopReentry==='lower-low'?<span>Rearme <b>Ruptura del mínimo</b></span>:<span>Espera <b>{p.config.loopBuyWaitMinutes??0} min</b></span>}</div>{breakWaiting&&<small>{p.lastRun?.loopReentryLow?'Esperando precio inferior a '+displayPrice(p.lastRun.loopReentryLow):'Buscando el mínimo anterior'}</small>}{waiting&&<small>Próximo intento: {date(p.lastRun!.loopRestartAt!)}</small>}{(active??p.lastRun)?.loopRiseStopped&&<small className="negative">Nuevas compras detenidas por subida de sesión</small>}{(active??p.lastRun)?.loopLimitReached&&<small>Límite alcanzado · salida conservada</small>}</td>:<td data-column="pursuit">{p.config.pursuit?<div className="cell-detail">{p.config.pursuitOnly&&<small>Solo persecución · principal omitida</small>}<span>Compra tras caída <b>{fmt(p.config.cancelDropPercent)}%</b></span><span>Trailing BUY <b>{fmt(p.config.pursuit.entryTrailingPercent)}%</b></span></div>:'Sin persecución'}</td>}<td data-column="exit">{shown.exitMode==='stop'?'Stop Loss':'Trailing Stop'} · {fmt(shown.exitPercent)}%</td><td data-column="status"><span className={`table-status ${isActive?'running':''}`} title={statusDetail} aria-label={statusDetail} tabIndex={0}>{status}{runError&&' ⚠'}</span><small className={active?.preparation?.status==='error'?'negative':'hint'} title={active?.preparation?`${active.preparation.message}${active.preparation.checkedAt?` · ${date(active.preparation.checkedAt)}`:''}`:undefined}>{active?.status==='SCHEDULED'&&active.preparation?(active.preparation.status==='ready'?'Preparado':active.preparation.status==='error'?'Revisar preparación':'Comprobando preparación'):null}</small>{active?.status==='SCHEDULED'&&active.preparation?.status==='error'&&<small className="negative">{active.preparation.message}</small>}</td><td data-column="active" className="execution-cell"><span className={isActive?'execution-yes':'execution-no'}>{isActive?'Sí':'No'}</span></td>{showMarket&&<td data-column="probability"><ProbabilityCell preset={p}/></td>}<td data-column="pnl" className="preset-pnl-cell"><LivePnl bot={p.activeRun}/><RecentPnl preset={p}/></td>{showMarket&&<><td data-column="session" title={hasCurrentSession(p)?p.marketError:undefined}><div className="cell-detail"><span>Sesión {variation(hasCurrentSession(p)?p.changes.session:undefined)}</span><span>Al mínimo {variation(hasCurrentSession(p)?p.changes.sessionLowDistance:undefined)}</span></div></td><td data-column="retorno_1d"><div className="cell-detail"><span>1 día {variation(p.probability?.retorno_1d?.toString())}</span><span>3 días {variation(p.probability?.retorno_3d?.toString())}</span></div></td><td data-column="racha_roja"><div className="cell-detail"><span>Racha roja <b>{p.probability?.racha_roja??'—'}</b></span><span>Mov. fuerte <b>{p.probability?(p.probability.movimiento_fuerte_5d?'Sí':'No'):'—'}</b></span><small>Últimos 5 días</small></div></td></>}<td data-column="lastExecution" className="last-execution-cell" title="Inicio real de la última ejecución, hora de Chile">{lastExecution(p)?<time dateTime={lastExecution(p)}>{date(lastExecution(p)!)}</time>:'Nunca inició'}</td><td data-column="controls">{deleteSnapshot?.id===p.id?<div className="table-actions delete-actions"><small>¿Eliminar?</small>{(p.revision??0)!==deleteSnapshot.revision&&<small role="alert">La configuración cambió. Revisa de nuevo antes de eliminar.</small>}<button type="button" className="button danger" disabled={busy||(p.revision??0)!==deleteSnapshot.revision} onClick={()=>{const snapshot=deleteSnapshot;void action(async()=>{await api(`/presets/${snapshot.id}`,{revision:snapshot.revision},'DELETE');setDeleteSnapshot(undefined);},'Robot configurado eliminado.');}}>Sí</button><button type="button" className="button secondary" onClick={()=>setDeleteSnapshot(undefined)}>No</button></div>:<div className="table-actions"><button type="button" className="button secondary" disabled={busy} aria-describedby={contextId} onClick={()=>onTest(p)}>Probar</button><button type="button" className="button secondary" disabled={busy} aria-describedby={contextId} onClick={()=>onReplicate(p)}>Replicar</button><button type="button" className="button secondary" disabled={busy||!!job} aria-describedby={contextId} onClick={()=>onEdit(p)}>Configurar</button>{active&&requiresPositionReview(active)&&<button type="button" className="button primary" disabled={busy||!!job||!!p.loopEnabled} title={p.loopEnabled?'Detén la repetición antes de liberar':'Dejar de seguir la salida anterior y habilitar otro Play'} onClick={()=>setTrackingToRelease(active)}>Liberar configuración</button>}{job?job.status==='queued'?<button type="button" className="button secondary" disabled={job.id.startsWith('pending-')} onClick={()=>void cancelQueued(job)}>Cancelar cola</button>:<button type="button" className={active?"button danger":"button secondary"} disabled={!active||stopPending.has(p.id)} aria-describedby={contextId} onClick={()=>void run(p)}>{active?'■ Detener':'Activando…'}</button>:canStop?<button type="button" className="button danger" disabled={stopPending.has(p.id)} aria-describedby={contextId} onClick={()=>void run(p)}>{p.afterSale?'Cancelar espera':stopPending.has(p.id)?'Solicitando…':active?.userStopRequested?'Reintentar detención':'■ Detener'}</button>:!active&&(p.canPlay??true)?<button type="button" className="button primary" disabled={busy} aria-describedby={contextId} onClick={()=>void enqueue([p])}>▶ Play</button>:<button type="button" className={brokenExit?'button secondary review-exit-button':'button secondary'} disabled>{brokenExit?'Revisar salida':active?.userStopRequested?(active.tradingDisabled?'Salida conservada':'Deteniendo'):active?.tradingDisabled?'Salida activa':p.activationPending?'En cola':'En ejecución'}</button>}<button type="button" className="button delete-preset" disabled={busy||deletionBlocked} aria-describedby={contextId} title={deletionBlocked?'Detén el robot antes de eliminarlo':'Eliminar robot configurado'} onClick={()=>setDeleteSnapshot({id:p.id,revision:p.revision??0})}>Eliminar</button></div>}</td><td data-column="detailsToggle" className="mobile-details-cell"><button type="button" className="mobile-details-toggle" aria-label="Detalles" aria-expanded={openDetails.has(p.id)} aria-controls={rowId} onClick={()=>setOpenDetails(previous=>togglePresetDetails(previous,p.id))}>Detalles</button></td></tr>;
    })}</tbody></table></div>}{pagination.totalPages>1&&<nav className="preset-pagination" aria-label="Paginación de robots"><span>Página {pagination.page} de {pagination.totalPages} · mostrando {pageRows.length} de {pagination.total} robots filtrados</span><button type="button" className="button secondary" disabled={pagination.page<=1} onClick={()=>setPage(pagination.page-1)}>Anterior</button><button type="button" className="button secondary" disabled={pagination.page>=pagination.totalPages} onClick={()=>setPage(pagination.page+1)}>Siguiente</button></nav>}{mobileSelectionBar.visible&&<div className="mobile-selection-bar" role="region" aria-label="Selección de robots"><span role="status">{mobileSelectionBar.label}</span>{selectionChanged&&<span role="alert">Cambió una configuración seleccionada.</span>}<button type="button" className="button secondary" onClick={clearSelection}>Quitar selección</button><button type="button" className="button primary" disabled={!mobileSelectionBar.canActivate} onClick={()=>{void enqueue(selected);clearSelection();}}>Activar selección ({selected.length})</button></div>}
  </section>;
}
