import { historyPage, realizedSummary } from '../shared/history-stats';
import { HistoryMetrics } from './HistoryMetrics';
import { HistoryPerformance } from './HistoryPerformance';
import { CoinLink } from './CoinLink';
import { useEffect, useMemo, useState } from 'react';
import type { Bot, Environment } from '../shared/types';
import { effectiveEntryConfig } from '../shared/config-migration';
import { api } from './api';
import { fmt, money, date, state, environmentName, Icon, Alert, chileDay } from './ui-common';

type HistoryResult='completed'|'cancelled'|'missed'|'error'|'all';
export function HistoryView({history,busy,action}:{history:Bot[];busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const [selected,setSelected]=useState('');const [environment,setEnvironment]=useState<Environment|'all'>(()=>history.some(bot=>bot.environment==='real')?'real':'all');const [result,setResult]=useState<HistoryResult>('completed');
  const [confirmBulk,setConfirmBulk]=useState(false);
  const [search,setSearch]=useState('');
  const [requested,setPage]=useState(1);
  const [size,setSize]=useState(25);
  const query=search.trim().toUpperCase().replaceAll('_','').replaceAll('/','');
  useEffect(()=>{setPage(1);setConfirmBulk(false);},[environment,result,selected,query,size]);
  const ordered=useMemo(()=>history.slice().sort((a,b)=>Date.parse(b.finishedAt??b.updatedAt)-Date.parse(a.finishedAt??a.updatedAt)),[history]);
  const byEnvironment=useMemo(()=>ordered.filter(b=>(environment==='all'||b.environment===environment)&&b.config.symbol.includes(query)),[ordered,environment,query]);
  const {days,byDay,visible,total,mixed}=useMemo(()=>{
    const byDay=new Map<string,Bot[]>(),dates=new Set<string>(),visible:Bot[]=[];
    const statuses={completed:'COMPLETED',cancelled:'CANCELLED',missed:'SCHEDULE_MISSED',error:'ERROR'};
    for(const bot of byEnvironment){
      if(result!=='all'&&bot.status!==statuses[result])continue;
      const day=chileDay(bot.finishedAt??bot.updatedAt);
      dates.add(day);
      if(selected&&day!==selected)continue;
      visible.push(bot);
      const group=byDay.get(day);
      if(group)group.push(bot);else byDay.set(day,[bot]);
    }
    const mixed=new Set(visible.map(b=>b.environment)).size>1;
    return {days:[...dates],byDay,visible,mixed,total:realizedSummary(mixed?[]:visible)};
  },[byEnvironment,result,selected]);
  const {page,pages,groups,start,end,count}=historyPage(byDay,requested,size);
  const navigation=<div className="history-pages">
    <span aria-live="polite">{start+1}–{end} de {count}</span>
    <label>Por página <select value={size} onChange={e=>setSize(Number(e.target.value))}>
      {[10,25,50,100].map(n=><option value={n} key={n}>{n}</option>)}
    </select></label>
    <button className="button secondary" disabled={page===1} onClick={()=>setPage(page-1)}>Anterior</button>
    <span>Página {page} de {pages}</span>
    <button className="button secondary" disabled={page===pages} onClick={()=>setPage(page+1)}>Siguiente</button>
  </div>;
  const counts=(env:Environment)=>history.filter(bot=>bot.environment===env).length;
  return <><div className="page-heading"><div><div className="eyebrow">CADA OPERACIÓN CUENTA</div><h1>Historial</h1><p>Separa operaciones reales y pruebas para que tus resultados sean claros.</p></div><span className="pill">{visible.length} operaciones</span></div>
    <div className="history-filter"><div className="history-selectors"><label className="field">Moneda<input type="search" placeholder="BTC o BTCUSDT" value={search} onChange={e=>{setSearch(e.target.value);setSelected('');}}/></label><label className="field">Cuenta<select value={environment} onChange={e=>{setEnvironment(e.target.value as Environment|'all');setSelected('');}}><option value="real">Binance Real ({counts('real')})</option><option value="testnet">Binance Testnet ({counts('testnet')})</option><option value="demo">Prueba local ({counts('demo')})</option><option value="all">Todas ({history.length})</option></select></label><label className="field">Resultado<select value={result} onChange={e=>{setResult(e.target.value as HistoryResult);setSelected('');}}><option value="completed">Finalizados ({byEnvironment.filter(bot=>bot.status==='COMPLETED').length})</option><option value="cancelled">Cancelados ({byEnvironment.filter(bot=>bot.status==='CANCELLED').length})</option><option value="missed">Inicio omitido ({byEnvironment.filter(bot=>bot.status==='SCHEDULE_MISSED').length})</option><option value="error">Con error ({byEnvironment.filter(bot=>bot.status==='ERROR').length})</option><option value="all">Todos ({byEnvironment.length})</option></select></label><label className="field">Día<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Todos los días</option>{days.map(day=><option key={day} value={day}>{new Date(`${day}T12:00:00Z`).toLocaleDateString('es-CL',{dateStyle:'full',timeZone:'America/Santiago'})}</option>)}</select></label></div>{mixed?<p className="hint">Hay operaciones de varias cuentas. Elige una cuenta para ver sus resultados por separado.</p>:!total.completed?<p className="hint">Sin resultados realizados para estos filtros.</p>:<div className="history-summary"><div><span>Ganancias</span><strong className="positive">+{money(total.gains)}</strong></div><div><span>Pérdidas</span><strong className="negative">{money(total.losses)}</strong></div><div><span>Resultado neto</span><strong className={total.net<0?'negative':'positive'}>{total.net>0?'+':''}{money(total.net)} <small>{total.percent>0?'+':''}{fmt(total.percent)}%</small></strong></div></div>}</div>
    {!mixed&&<HistoryMetrics stats={total}/>}
    {!mixed&&total.completed>0&&<HistoryPerformance rows={visible}/>}
    {count>0&&navigation}
    {result==='cancelled'&&search.trim()&&<p className="hint">Limpia la búsqueda de moneda para habilitar la eliminación de cancelados por cuenta y día.</p>}
    {result==='cancelled'&&!search.trim()&&<div className="history-bulk-actions"><button type="button" className="button danger" disabled={busy||!visible.length} onClick={()=>setConfirmBulk(true)}>Eliminar todos</button><small>Incluye todas las páginas de la cuenta y el día seleccionados.</small></div>}
    {result==='cancelled'&&!search.trim()&&confirmBulk&&<div className="inline-confirm history-confirm"><span>¿Eliminar los {visible.length} registros cancelados de todas las páginas? No modifica órdenes en Binance.</span><button type="button" className="button danger" disabled={busy||!visible.length} onClick={()=>void action(async()=>{const deleted=await api<{deleted:number;retained:number}>('/bots/history/cancelled',{environment,...(selected?{day:selected}:{})},'DELETE');setConfirmBulk(false);if(deleted.retained)throw new Error(`Se eliminaron ${deleted.deleted} registros y se conservaron ${deleted.retained} porque sostienen una repetición activa.`);},'Registros cancelados eliminados de esta vista.')}>Sí, eliminar todos</button><button type="button" className="button secondary" disabled={busy} onClick={()=>setConfirmBulk(false)}>Volver</button></div>}
    {history.length===0?<div className="empty-state"><div className="empty-icon"><Icon name="clock" size={32}/></div><h3>Todo queda registrado</h3><p>Aquí aparecerán tus robots finalizados y cancelados.</p></div>:visible.length===0?<div className="empty-state compact"><div className="empty-icon"><Icon name="clock" size={28}/></div><h3>No hay operaciones en esta vista</h3><p>Revisa la moneda, la cuenta, el resultado o el día seleccionado.</p></div>:groups.map(group=>{const daySummary=realizedSummary(mixed?[]:group.all);return <section className="history-day" key={group.day}><div className="history-day-heading"><div><h2>{new Date(`${group.day}T12:00:00Z`).toLocaleDateString('es-CL',{dateStyle:'full',timeZone:'America/Santiago'})}</h2><small>{group.bots.length<group.all.length?group.bots.length+' de ':''}{group.all.length} operaciones del día{!mixed&&' · '+daySummary.completed+' con resultado'}</small></div>{!mixed&&daySummary.completed>0&&<div><span>Ganancias <b className="positive">+{money(daySummary.gains)}</b></span><span>Pérdidas <b className="negative">{money(daySummary.losses)}</b></span><span>Neto <b className={daySummary.net<0?'negative':'positive'}>{daySummary.net>0?'+':''}{money(daySummary.net)}</b></span></div>}</div><div className="history-list">{group.bots.map(bot=><HistoryCard key={bot.id} bot={bot} busy={busy} action={action}/>)}</div></section>;})}<EventLog/></>;
}

function HistoryCard({bot,busy,action}:{bot:Bot;busy:boolean;action:(fn:()=>Promise<unknown>,message?:string)=>Promise<void>}){
  const [confirmDelete,setConfirmDelete]=useState(false);
  return <article className="history-card">
    <div className="history-top"><div><strong><CoinLink symbol={bot.config.symbol}/></strong><small>{environmentName[bot.environment]} · {date(bot.finishedAt??bot.updatedAt)}</small></div><span className="pill">{state[bot.status]}</span><strong className={Number(bot.realizedPnl??0)<0?'negative':'positive'}>{bot.realizedPnl===undefined?'—':`${Number(bot.realizedPnl)>0?'+':''}${money(bot.realizedPnl)}`}<small>{fmt(bot.realizedPercent)}%</small></strong><button type="button" className="history-delete" aria-label={`Eliminar ejecución de ${bot.config.symbol}`} disabled={busy} onClick={()=>setConfirmDelete(true)}>Eliminar</button></div>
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
