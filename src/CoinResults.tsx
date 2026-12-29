import { CoinCharts } from './CoinCharts';
import { amount, compactAmount, exactAmount, precise, tone } from './coin-format';
import { coinDayHasClosings,coinPageSize,matchesOrigin,type CoinStats,type CoinSource,type CoinOrigin } from '../shared/coin-stats';
import type { ProtectionHistoryEntry,ProtectionHistoryRead } from '../shared/protection-activity';
import { displayPrice, displayQuantity, displayUsdt } from './format-number';
import type { Environment } from '../shared/types';
import { chileDay,date,fmt,state,Icon } from './ui-common';

const labels:Record<CoinSource,string>={robot:'Robot',manual:'Manual directo',tiers:'Manual con tramos',observed:'Venta observada'};
const gapLabel=(reason:string)=>reason==='disconnected'?'desconexión':reason==='abnormal-close'?'cierre sin confirmación posterior':reason==='service-stopped'?'servicio detenido':reason==='before-first-segment'?'antes del primer registro':'sin evidencia suficiente';
const historyLabel=(entry:ProtectionHistoryEntry)=>{
  switch(entry.kind){
    case 'price':return `Nivel ${entry.direction==='up'?'↑':'↓'} ${entry.level}% · precio ${displayPrice(entry.price)} USDT`;
    case 'reached':return `Tramo alcanzado (observado) ${entry.tierIndex+1} · máximo ${displayPrice(entry.peakPrice)} USDT${entry.observedVia==='history'?' · acreditado por historial':''}`;
    case 'tier':return `Tramo aplicado ${entry.tierIndex+1}${entry.stopPrice?' · stop '+displayPrice(entry.stopPrice)+' USDT':''} · orden #${entry.orderId}${entry.remainingQty?' · quedan '+displayQuantity(entry.remainingQty):''}`;
    case 'paused':return entry.reason==='user'?'Seguimiento pausado por ti':'Seguimiento pausado automáticamente';
    case 'resumed':return 'Seguimiento reanudado';
    case 'sale':return `Venta de protección ejecutada · orden #${entry.orderId}${entry.pnl!==undefined?' · P/L '+amount(Number(entry.pnl))+' USDT':''}`;
  }
};

function Distribution({data,origin}:{data:CoinStats;origin:CoinOrigin}){
  const {summary:s,sources}=data;
  const outcomes=[
    {label:'Positivos',count:s.wins,color:'var(--up)'},
    {label:'Negativos',count:s.losing,color:'var(--down)'},
    {label:'Neutros',count:s.flat,color:'#94a9a3'},
  ];
  const rows=(Object.keys(labels) as CoinSource[]).filter(source=>matchesOrigin(source,origin));
  const maxSource=Math.max(...rows.map(source=>Math.abs(sources[source].net)));
  return <aside className="coin-box coin-breakdown" aria-label="Distribución de resultados">
    <div className="coin-section-title"><h2>Aciertos</h2><span>{s.completed} {s.completed===1?'resultado':'resultados'}</span></div>
    <div className="coin-outcomes">
      <div className="coin-ring">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {outcomes.map(({count,label,color},i)=>{
            const portion=100*count/s.completed;
            const offset=outcomes.slice(0,i).reduce((n,item)=>n+item.count,0)*100/s.completed;
            return !count?null:<circle key={label} cx="50" cy="50" r="44" fill="none" stroke={color}
              strokeWidth="9" pathLength="100" strokeDasharray={portion+' 100'} strokeDashoffset={-offset}/>;
          })}
        </svg>
        <b>{fmt(s.wins*100/s.completed,1)}%</b>
      </div>
      <dl>{outcomes.map(item=><div key={item.label}>
        <dt><i style={{background:item.color}}/>{item.label}</dt><dd>{item.count}</dd>
      </div>)}</dl>
    </div>
    <dl className="coin-totals">
      <div><dt>Ganancias</dt><dd className="positive">{amount(s.gains)} USDT</dd></div>
      <div><dt>Pérdidas</dt><dd className="negative">{amount(s.losses)} USDT</dd></div>
    </dl>
    <div className="coin-section-title"><h2>Por origen</h2><span>Resultado neto · USDT</span></div>
    <dl className="coin-sources">{rows.map(source=>{
      const {net,count}=sources[source];
      return <div key={source}>
        <dt>{labels[source]} <small>({count})</small></dt>
        <dd className={tone(net)}>{count?amount(net):'—'}</dd>
        <dd aria-hidden="true" className="coin-source-track"><i className={tone(net)}
          style={{width:(maxSource?100*Math.abs(net)/maxSource:0)+'%'}}/></dd>
      </div>;
    })}</dl>
  </aside>;
}

export function CoinResults({data,origin,environment,from,to,selectedDay,onSelectedDayChange,history,markersByDay}:{
  data:CoinStats;origin:CoinOrigin;environment:Environment;from:string;to?:string;selectedDay?:string;onSelectedDayChange:(day:string)=>void;history?:ProtectionHistoryRead;markersByDay?:Array<{day:string;count:number}>;
}){
  const {summary:s,days,since,capturing,coverage}=data;
  const historyDays=new Map<string,number>();
  if(markersByDay){
    for(const marker of markersByDay)historyDays.set(marker.day,marker.count);
  }else{
    for(const entry of history?.entries??[]){
      if(entry.kind==='tier'||entry.kind==='reached'||entry.kind==='sale')historyDays.set(entry.day,(historyDays.get(entry.day)??0)+1);
    }
  }
  const partial=origin!=='robot'&&environment!=='demo'&&(coverage?coverage.status==='partial'||coverage.status==='unknown':(!since||chileDay(new Date(since).toISOString())>=from||!capturing));
  const estimated=!!(s.incompleteFees||s.interrupted);
  const manual=origin!=='robot'&&environment!=='demo';
  const incomplete=!!(partial||s.pending||s.missingCost||coverage?.degraded);
  return <>
    <section className="coin-box coin-summary" aria-label="Rendimiento realizado">
      <div className="coin-section-title"><h2>Resultados del período</h2><span>Hora de Chile</span></div>
      {s.completed?<div className="coin-metrics">
        <div><span>Resultado neto <small>USDT</small>
          {(incomplete||estimated)&&<a href="#coin-coverage">{incomplete?'Parcial':'Estimado'}</a>}</span>
          <strong title={exactAmount(s.net)} className={tone(s.net)}>{compactAmount(s.net,true)}</strong></div>
        <div><span>Retorno sobre costo</span><strong className={s.percent!==undefined?tone(s.percent):''}>{s.percent===undefined?'—':fmt(s.percent)+'%'}</strong></div>
        <div><span>Costo vendido <small>USDT</small></span><strong title={s.missingCost?undefined:precise(s.cost)}>{s.missingCost?'—':compactAmount(s.cost)}</strong></div>
        <div><span>Promedio <small>USDT</small></span><strong title={exactAmount(s.net/s.completed)}>{compactAmount(s.net/s.completed,true)}</strong></div>
        <div><span>Caída máxima <small>USDT</small></span><strong title={precise(s.maxDrop)}>{compactAmount(s.maxDrop)}</strong></div>
      </div>:<div className="coin-blank" role="status"><Icon name="chart" size={30}/>
        <div><h2>Sin resultados realizados</h2><p>Prueba otro período u origen. Las compras abiertas aún no cuentan como cierres.</p></div></div>}
    </section>
    {incomplete&&<p className="coin-warning">Cobertura incompleta: revisa el detalle del cálculo.</p>}{estimated&&!incomplete&&<p className="coin-warning">Resultado estimado: revisa el detalle del cálculo.</p>}
    {days.some(coinDayHasClosings)&&<div className="coin-analysis">
      <CoinCharts days={days} selectedDay={selectedDay} onSelectedDayChange={onSelectedDayChange} historyDays={historyDays} from={from} to={to} missingDayRanges={data.missingDayRanges}/>
      <Distribution data={data} origin={origin}/>
    </div>}
    <section className="coin-box coin-coverage" id="coin-coverage" aria-label="Detalle del cálculo">
      <div className="coin-section-title"><h2>{incomplete?'Resultados parciales':estimated?'Resultados estimados':'Detalle del cálculo'}</h2>
        <span>{s.cancelled} cancelados · {s.missed} omitidos · {s.errors} con error</span></div>
      {manual&&coverage?.status==='complete'&&<p>Cobertura de captura manual completa en este período.</p>}
      {manual&&partial&&!coverage?.gaps.length&&<p className="coin-warning">No se puede confirmar el registro completo de las ventas manuales del período.</p>}
      {manual&&coverage?.gaps.slice(0,5).map(gap=><p key={gap.from} className="coin-warning">Sin captura manual: {date(new Date(gap.from).toISOString())} – {date(new Date(gap.to).toISOString())} ({gapLabel(gap.reason)}).</p>)}
      {manual&&coverage&&coverage.gaps.length>5&&<p className="coin-warning">Hay otros {coverage.gaps.length-5} intervalos sin captura.</p>}
      {manual&&(coverage?.degraded||data.degraded)&&<p className="coin-warning">Faltan registros de captura manual. La protección de órdenes sigue activa.</p>}
      {manual&&capturing===false&&<p className="coin-warning">Captura manual desconectada.</p>}
      {!!s.pending&&<p className="coin-warning">{s.pending} ventas o cierres sin costo o resultado verificable, excluidos del total.</p>}
      {!!s.missingCost&&<p className="coin-warning">Falta el costo de {s.missingCost} cierres. No se calcula el retorno porcentual.</p>}
      {estimated&&<p className="coin-warning">Resultado estimado · {s.incompleteFees} con comisiones sin valorar · {s.interrupted} con costos anteriores a una reconexión.</p>}
      <details><summary>Cómo se calculan los resultados</summary>
        {!!s.completed&&<p>Importes en USDT con mayor precisión · Neto {exactAmount(s.net)} · Costo vendido {s.missingCost?'—':precise(s.cost)} · Promedio {exactAmount(s.net/s.completed)} · Caída máxima {precise(s.maxDrop)}</p>}
        <p>Se cuenta cada venta manual directa con costo conocido y cada cierre registrado por el motor. Las compras abiertas quedan fuera. El retorno divide el resultado neto por el costo vendido. La caída máxima mide el descenso desde el mejor acumulado al cierre diario.</p>
        {origin!=='robot'&&<p>Manual reúne ventas directas, compras protegidas por tramos y ventas en observación. {since?
          'Registro manual directo desde '+date(new Date(since).toISOString())+'. Se usan primero las compras más antiguas.':
          'Sin registro de operaciones manuales directas en este perfil.'} Los cierres del motor incluyen el perfil vigente y los registros sin atribución.</p>}
      </details>
    </section>
  </>;
}

export function CoinTimeline({history}:{history:import('./useProtectionHistory').ProtectionHistoryView}){
  const data=history.data;
  return <section className="coin-box coin-timeline" aria-label="Historial de tramos">
    <div className="coin-section-title"><h2><Icon name="shield" size={18}/>Historial de tramos · todos los orígenes ({data?.count??0})</h2><span>Período seleccionado</span></div>
    {history.status==='loading'&&!data&&<p role="status">Consultando historial de tramos…</p>}
    {history.status==='error'&&!data&&<><p className="alert" role="alert">{history.error}</p>
      <button type="button" className="button secondary" onClick={history.retry}>Reintentar historial de tramos</button></>}
    {data&&<>
      {history.error&&<p className="alert" role="alert">{history.error} <button type="button" className="button secondary" onClick={history.retry}>Reintentar historial de tramos</button></p>}
      {history.stale&&<p role="status">Hay cambios más recientes mientras recorres el historial. <button type="button" className="button secondary" onClick={history.resetToFirst}>Actualizar desde el inicio</button></p>}
      {history.markersPartial&&<p role="status">Marcadores parciales: el gráfico puede no mostrar todos los días con tramos.</p>}
      {data.count?<><p>{history.rangeLabel?'Eventos '+history.rangeLabel+'. ':''}
        {data.coverage.oldestAt?'Disponible desde '+date(new Date(data.coverage.oldestAt).toISOString()):''}
        {data.coverage.truncated?' · Cobertura anterior desconocida. Se conservan hasta 180 días y 100.000 eventos por perfil.':''}</p>
        <ol className="coin-history-list" tabIndex={0} role="region" aria-label="Cronología de tramos">
          {data.entries.map(entry=><li key={entry.id}>
            <time>{date(new Date(entry.at).toISOString())}</time><span>{historyLabel(entry)}</span>
          </li>)}
        </ol>
      </>:<p role="status">Sin eventos de tramos registrados para esta moneda en el período.</p>}
    </>}
    {data&&<div className="coin-pager">
      <button type="button" disabled={!history.canPrev||history.loading} onClick={history.goPrev}>Anteriores</button>
      <button type="button" disabled={!history.canNext||history.loading} onClick={history.goNext}>Siguientes</button>
    </div>}
  </section>;
}

export function CoinMovements({data,onPage}:{data:CoinStats;onPage:(page:number)=>void}){
  const {count,page,movements}=data;
  const pages=Math.ceil(count/coinPageSize);
  if(!count)return null;
  return <section className="coin-box coin-movements">
      <div className="coin-section-title"><h2>Movimientos ({count})</h2><span>Hora de Chile · Importes en USDT</span></div>
      <div className="coin-table" tabIndex={0} role="region" aria-label="Movimientos de la moneda">
        <table><thead><tr>{['Fecha de Chile','Origen','Movimiento','Precio compra','Precio venta','Costo vendido','P/L · USDT'].map(t=><th key={t}>{t}</th>)}</tr></thead>
          <tbody>{movements.map((m,i)=><tr key={i}>
            <td>{date(new Date(m.time).toISOString())}</td><td>{labels[m.source]}</td>
            <td>{m.kind==='BUY'?'Compra':m.kind==='SELL'?'Venta':state[m.kind]} {m.quantity&&<small> · {displayQuantity(m.quantity)} {m.kind==='SELL'?'vendidas':'compradas'}</small>}</td>
            <td data-label="Precio compra" title={m.buyPrice}>{displayPrice(m.buyPrice)}</td><td data-label="Precio venta" title={m.sellPrice}>{displayPrice(m.sellPrice)}</td><td data-label="Costo vendido" title={m.cost}>{displayUsdt(m.cost)}</td>
            <td data-label="P/L · USDT" className={tone(Number(m.net))}>{m.net===undefined?m.kind==='SELL'||m.kind==='COMPLETED'?'Pendiente':'—':amount(Number(m.net))}
              {(m.incompleteFees||m.interrupted)&&<small> · estimado</small>}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {pages>1&&<div className="coin-pager">
        <button disabled={page<=1} onClick={()=>onPage(page-1)}>Anterior</button> <span>Página {page} de {pages}</span>
        <button disabled={page>=pages} onClick={()=>onPage(page+1)}>Siguiente</button>
      </div>}
  </section>;
}
