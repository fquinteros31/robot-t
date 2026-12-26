import { groupHistory, historyPage, realizedSummary, type HistoryOverview, type HistoryRead } from '../shared/history-stats';
import type { HistoryFilter, HistoryResult } from '../shared/history';
import { HistoryMetrics } from './HistoryMetrics';
import { HistoryPerformance } from './HistoryPerformance';
import { CoinLink } from './CoinLink';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bot, Environment } from '../shared/types';
import { effectiveEntryConfig } from '../shared/config-migration';
import { api } from './api';
import { fmt, money, date, state, environmentName, Icon, Alert } from './ui-common';

function localHistory(history:Bot[],filter:HistoryFilter,requested:number,size:number):HistoryRead{
  const ordered=history.slice().sort((a,b)=>Date.parse(b.finishedAt??b.updatedAt)-Date.parse(a.finishedAt??a.updatedAt));
  const {byDay,overview}=groupHistory(ordered,filter);
  const {page,pages,groups,start,end,count}=historyPage(byDay,requested,size);
  return {revision:0,start,end,count,previous:page>1?String(page-1):undefined,next:page<pages?String(page+1):undefined,
    groups:groups.map(({day,all,bots})=>({day,bots,count:all.length,total:realizedSummary(overview.mixed?[]:all)})),overview};
}

export function HistoryView({history,historyVersion,busy,action}:{history:Bot[];historyVersion?:string;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const [selected,setSelected]=useState('');
  const [environment,setEnvironment]=useState<Environment|'all'|undefined>(()=>historyVersion?undefined:history.some(bot=>bot.environment==='real')?'real':'all');
  const [result,setResult]=useState<HistoryResult>('completed');
  const [confirmedRevision,setConfirmedRevision]=useState<number>();
  const [search,setSearch]=useState('');
  const [cursor,setCursor]=useState<string>();
  const [size,setSize]=useState(25);
  const [refresh,setRefresh]=useState(0);
  const symbol=search.trim().toUpperCase().replaceAll('_','').replaceAll('/','');
  const filter=useMemo<HistoryFilter>(()=>({environment:environment??'all',result,symbol,day:selected||undefined}),[environment,result,symbol,selected]);
  const filterKey=JSON.stringify(filter);
  const [remote,setRemote]=useState<{key:string;page?:HistoryRead;error?:string}>();
  const lastOverview=useRef<{key:string;revision:number;overview:HistoryOverview}|undefined>(undefined);
  const remoteKey=JSON.stringify([historyVersion,filterKey,cursor,size,refresh]);
  const lastOverviewKey=JSON.stringify([historyVersion,filterKey]);
  const resetPage=()=>{setCursor(undefined);setConfirmedRevision(undefined);};

  useEffect(()=>{
    if(!historyVersion)return;
    let current=true;
    const timer=window.setTimeout(async()=>{
      const params=new URLSearchParams({environment:filter.environment,result:filter.result,symbol:filter.symbol,size:String(size)});
      if(filter.day)params.set('day',filter.day);
      if(cursor)params.set('cursor',cursor);
      const cached=lastOverview.current?.key===lastOverviewKey?lastOverview.current:undefined;
      if(cached)params.set('overviewRevision',String(cached.revision));
      try{
        const page=await api<HistoryRead>('/history?'+params);
        if(!current)return;
        const overview=page.overview??(cached?.revision===page.revision?cached.overview:undefined);
        if(!overview)throw new Error('Respuesta incompleta del historial');
        if(environment===undefined&&overview.accounts.real){setEnvironment('real');return;}
        lastOverview.current={key:lastOverviewKey,revision:page.revision,overview};
        setRemote({key:remoteKey,page:{...page,overview}});
      }catch(error){
        if(current)setRemote(previous=>({key:remoteKey,page:previous?.page,error:(error as Error).message}));
      }
    },150);
    return()=>{current=false;window.clearTimeout(timer);};
  },[historyVersion,filter,cursor,size,environment,remoteKey,lastOverviewKey]);

  const legacy=useMemo(()=>historyVersion?undefined:localHistory(history,filter,Number(cursor??1),size),[historyVersion,history,filter,cursor,size]);
  const page=legacy??remote?.page;
  const pending=!!historyVersion&&remote?.key!==remoteKey;
  const readError=remote?.key===remoteKey?remote?.error:undefined;
  const locked=busy||pending||!!readError;
  const overview=page?.overview;
  if(!page||!overview)return <section className="page-heading"><h1>Historial</h1>{remote?.key===remoteKey&&remote.error?<Alert>{remote.error}</Alert>:<p role="status">Consultando historial…</p>}</section>;
  const {count,start,end,groups,previous,next,revision}=page;
  const {accounts,results,days,mixed,total,performance,protectedCount}=overview;
  const historyCount=accounts.real+accounts.testnet+accounts.demo;
  const navigate=(target:string|undefined)=>{setCursor(target);setConfirmedRevision(undefined);};
  const navigation=<div className="history-pages">
    <span aria-live="polite">{start+1}–{end} de {count}</span>
    <label>Por página <select value={size} onChange={e=>{setSize(Number(e.target.value));resetPage();}}>
      {[10,25,50,100].map(n=><option value={n} key={n}>{n}</option>)}
    </select></label>
    <button className="button secondary" disabled={locked||!previous} onClick={()=>navigate(previous)}>Anterior</button>
    <button className="button secondary" disabled={locked||!next} onClick={()=>navigate(next)}>Siguiente</button>
  </div>;
  return <><div className="page-heading"><div><div className="eyebrow">CADA OPERACIÓN CUENTA</div><h1>Historial</h1><p>Separa operaciones reales y pruebas para que tus resultados sean claros.</p></div><span className="pill">{count} operaciones</span></div>
    {pending&&<p role="status">Actualizando historial…</p>}{readError&&<Alert>{readError}</Alert>}
    <div className="history-filter"><div className="history-selectors">
      <label className="field">Moneda<input type="search" placeholder="BTC o BTCUSDT" maxLength={40} value={search} onChange={e=>{setSearch(e.target.value);setSelected('');resetPage();}}/></label>
      <label className="field">Cuenta<select value={filter.environment} onChange={e=>{setEnvironment(e.target.value as Environment|'all');setSelected('');resetPage();}}><option value="real">Binance Real ({accounts.real})</option><option value="testnet">Binance Testnet ({accounts.testnet})</option><option value="demo">Prueba local ({accounts.demo})</option><option value="all">Todas ({historyCount})</option></select></label>
      <label className="field">Resultado<select value={result} onChange={e=>{setResult(e.target.value as HistoryResult);setSelected('');resetPage();}}><option value="completed">Finalizados ({results.completed})</option><option value="cancelled">Cancelados ({results.cancelled})</option><option value="missed">Inicio omitido ({results.missed})</option><option value="error">Con error ({results.error})</option><option value="all">Todos ({results.all})</option></select></label>
      <label className="field">Día<select value={selected} onChange={e=>{setSelected(e.target.value);resetPage();}}><option value="">Todos los días</option>{days.map(day=><option key={day} value={day}>{new Date(`${day}T12:00:00Z`).toLocaleDateString('es-CL',{dateStyle:'full',timeZone:'America/Santiago'})}</option>)}</select></label>
    </div>{mixed?<p className="hint">Hay operaciones de varias cuentas. Elige una cuenta para ver sus resultados por separado.</p>:!total.completed?<p className="hint">Sin resultados realizados para estos filtros.</p>:<div className="history-summary"><div><span>Ganancias</span><strong className="positive">+{money(total.gains)}</strong></div><div><span>Pérdidas</span><strong className="negative">{money(total.losses)}</strong></div><div><span>Resultado neto</span><strong className={total.net<0?'negative':'positive'}>{total.net>0?'+':''}{money(total.net)} <small>{total.percent>0?'+':''}{fmt(total.percent)}%</small></strong></div></div>}</div>
    {!mixed&&<HistoryMetrics stats={total}/>}
    {performance&&<HistoryPerformance environment={groups[0]?.bots[0]?.environment} stats={performance}/>}
    {count>0&&navigation}
    {result==='cancelled'&&search.trim()&&<p className="hint">Limpia la búsqueda de moneda para habilitar la eliminación de cancelados por cuenta y día.</p>}
    {result==='cancelled'&&!search.trim()&&<div className="history-bulk-actions"><button type="button" className="button danger" disabled={locked||count<=protectedCount} onClick={()=>setConfirmedRevision(revision)}>Eliminar todos</button><small>Incluye todas las páginas de la cuenta y el día seleccionados.</small></div>}
    {result==='cancelled'&&!search.trim()&&!locked&&confirmedRevision===revision&&<div className="inline-confirm history-confirm"><span>¿Eliminar {count-protectedCount} registros cancelados de todas las páginas? {protectedCount>0&&`Se conservarán ${protectedCount} registros vinculados a robots.`}</span><button type="button" className="button danger" disabled={locked||count<=protectedCount} onClick={()=>void action(async()=>{resetPage();const deleted=await api<{deleted:number;retained:number}>('/bots/history/cancelled',{environment:filter.environment,...(selected?{day:selected}:{}),...(historyVersion?{revision,presetRevision:page.presetRevision}:{})},'DELETE').finally(()=>setRefresh(value=>value+1));if(deleted.retained>protectedCount)throw new Error(`Se eliminaron ${deleted.deleted} registros y se conservaron ${deleted.retained} vinculados a robots.`);},'Registros cancelados eliminados de esta vista.')}>Sí, eliminar todos</button><button type="button" className="button secondary" onClick={()=>setConfirmedRevision(undefined)}>Volver</button></div>}
    {historyCount===0?<div className="empty-state"><div className="empty-icon"><Icon name="clock" size={32}/></div><h3>Todo queda registrado</h3><p>Aquí aparecerán tus robots finalizados y cancelados.</p></div>:count===0?<div className="empty-state compact"><div className="empty-icon"><Icon name="clock" size={28}/></div><h3>No hay operaciones en esta vista</h3><p>Revisa la moneda, la cuenta, el resultado o el día seleccionado.</p></div>:groups.map(group=>{const daySummary=group.total;return <section className="history-day" key={group.day}><div className="history-day-heading"><div><h2>{new Date(`${group.day}T12:00:00Z`).toLocaleDateString('es-CL',{dateStyle:'full',timeZone:'America/Santiago'})}</h2><small>{group.bots.length<group.count?group.bots.length+' de ':''}{group.count} operaciones del día{!mixed&&' · '+daySummary.completed+' con resultado'}</small></div>{!mixed&&daySummary.completed>0&&<div><span>Ganancias <b className="positive">+{money(daySummary.gains)}</b></span><span>Pérdidas <b className="negative">{money(daySummary.losses)}</b></span><span>Neto <b className={daySummary.net<0?'negative':'positive'}>{daySummary.net>0?'+':''}{money(daySummary.net)}</b></span></div>}</div><div className="history-list">{group.bots.map(bot=><HistoryCard key={bot.id} bot={bot} busy={locked} action={action}/>)}</div></section>;})}<EventLog/></>;
}

function HistoryCard({bot,busy,action}:{bot:Bot;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const [confirmDelete,setConfirmDelete]=useState(false);
  return <article className="history-card">
    <div className="history-top"><div><strong><CoinLink environment={bot.environment} symbol={bot.config.symbol}/></strong><small>{environmentName[bot.environment]} · {date(bot.finishedAt??bot.updatedAt)}</small></div><span className="pill">{state[bot.status]}</span><strong className={Number(bot.realizedPnl??0)<0?'negative':'positive'}>{bot.realizedPnl===undefined?'—':`${Number(bot.realizedPnl)>0?'+':''}${money(bot.realizedPnl)}`}<small>{fmt(bot.realizedPercent)}%</small></strong><button type="button" className="history-delete" aria-label={`Eliminar ejecución de ${bot.config.symbol}`} disabled={busy} onClick={()=>setConfirmDelete(true)}>Eliminar</button></div>
    {confirmDelete&&<div className="inline-confirm history-confirm"><span>¿Eliminar este registro local? No modifica órdenes ni movimientos en Binance.</span><button className="button danger" disabled={busy} onClick={()=>void action(()=>api(`/bots/${bot.id}/history`,undefined,'DELETE'),'Registro eliminado del historial.')}>Sí, eliminar</button><button className="button secondary" disabled={busy} onClick={()=>setConfirmDelete(false)}>Volver</button></div>}
    {bot.error&&<Alert>{bot.error}</Alert>}
    <details><summary>Ver detalle de la operación</summary><dl className="bot-data">
      {bot.scheduledAt&&<div><dt>Inicio programado · Chile</dt><dd>{date(bot.scheduledAt)}</dd></div>}
      {bot.startedAt&&<div><dt>Entrada enviada · Chile</dt><dd>{date(bot.startedAt)}</dd></div>}
      <div><dt>Capital utilizado / referencia reservada</dt><dd>{money(bot.buyCost)} / {money(bot.capitalReserved)}</dd></div>
      <div><dt>Precio entrada / salida</dt><dd>{fmt(bot.averageBuyPrice)} / {fmt(bot.averageSellPrice)}</dd></div>
      <div><dt>Sistema de salida</dt><dd>{effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback').exitMode==='stop'?'Stop Loss Market':'Trailing SELL'} {effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback').exitPercent}%</dd></div>
      <div><dt>Porcentaje destinado a venta</dt><dd>{bot.config.sellPercent}%</dd></div>
      <div><dt>Cantidad vendida</dt><dd>{fmt([...(bot.exitOrderHistory??[]),...(bot.exitOrder?[bot.exitOrder]:[])].reduce((sum,order)=>sum+Number(order.executedQty),0),8)}</dd></div>
      <div><dt>Comisiones por activo</dt><dd>{Object.entries(bot.fees??{}).map(([a,v])=>`${fmt(v,8)} ${a}`).join(' · ')||'—'}</dd></div>
      <div><dt>Comisiones USDT aproximadas</dt><dd>{money(bot.feesUsdt)}</dd></div>
      <div><dt>Máximo observado</dt><dd>{money(bot.highest)}</dd></div>
      <div><dt>Cantidad restante sin administrar</dt><dd>{fmt(bot.remainingQty,8)}</dd></div>
    </dl>{bot.feesComplete===false&&<Alert>Resultado provisional: quedan comisiones en otros activos sin valoración histórica en USDT.</Alert>}<p className="hint">El resultado corresponde a la cantidad efectivamente vendida. La parte restante no se administra.</p></details>
  </article>;
}

function EventLog(){const [events,setEvents]=useState<{id:number;kind:string;created_at:string;bot_id:string|null}[]>([]);const [error,setError]=useState('');useEffect(()=>{void api<typeof events>('/events').then(setEvents).catch(e=>setError((e as Error).message));},[]);return <details className="event-log"><summary>Registro de eventos del servidor</summary>{error&&<Alert>{error}</Alert>}<div className="event-table">{events.map(e=><div key={e.id}><time>{date(e.created_at)}</time><code>{e.kind}</code><small>{e.bot_id?.slice(0,8)??'Sistema'}</small></div>)}</div></details>;}
