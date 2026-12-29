import { memo, useMemo, useState } from 'react';
import type { BacktestDay, BacktestEvent, BacktestResult } from '../shared/types';
import { backtestNumber as number, dayStatusName as statusName, eventTime, signedPercent as signed } from './backtest-format';
import { displayExactPrice as price } from './format-number';

const tone=(value:number)=>value>0?'positive':value<0?'negative':'';
const pageSize=25;

function downloadDays(result:BacktestResult){
  const header='fecha_chile;estado;compras;cerradas;abiertas;resultado_bruto_pct';
  const lines=result.days.map(day=>{
    const closed=day.trades.filter(trade=>trade.status==='completed').length;
    return [day.date,statusName[day.status],day.trades.length,closed,day.trades.length-closed,String(day.pnlPercent).replace('.',',')].join(';');
  });
  for(const date of result.missingDates??[])lines.push(date+';Historial incompleto;;;;');
  const url=URL.createObjectURL(new Blob(['\uFEFF'+[header,...lines.sort()].join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;link.download=`prueba-${result.symbol}-${result.dateFrom}-${result.dateTo}.csv`;
  link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export const BacktestReport=memo(function BacktestReport({result}:{result:BacktestResult}){
  const {summary,days,missingDates=[]}=result;
  const [index,setIndex]=useState(0);
  const day=days[index];
  const [page,setPage]=useState(0);
  const single=result.dateFrom===result.dateTo;
  function select(next:number){setIndex(next);setPage(Math.floor(next/pageSize));}
  return <>
    <div className="backtest-report-head">
      <div><span>RESULTADO DE LA PRUEBA</span>
        <h2>{result.symbol} · {single?result.dateFrom:result.dateFrom+' → '+result.dateTo}</h2>
        <p>{result.startTime}–{result.endTime} Chile · {result.precision} · {days.length} de {result.requestedDays??days.length+missingDates.length} días con historial completo</p>
      </div>
      <button type="button" className="button secondary" onClick={()=>downloadDays(result)}>Descargar resumen CSV</button>
    </div>
    {missingDates.length>0&&<details className="bt-incomplete"><summary>Se omitieron {missingDates.length} días sin historial completo. Ver fechas</summary>
      <p>{missingDates.join(', ')}</p></details>}
    <div className="backtest-metrics">
      <Metric label={single?'P/L del período':'P/L acumulado'} value={signed(summary.totalPnlPercent)} color={tone(summary.totalPnlPercent)} detail="Sin comisiones ni deslizamiento"/>
      <Metric label={single?'P/L medio por operación':'P/L promedio diario'} value={single&&!day.trades.length?'—':signed(single?summary.averageTradePnlPercent:summary.averageDailyPnlPercent)} detail={`${summary.daysWithEntry} de ${summary.days} días con entrada`}/>
      <Metric label="Operaciones cerradas" value={String(summary.completedTrades)} detail={`${summary.wins} ganadoras · ${summary.losses} perdedoras`}/>
      <Metric label="Tasa de acierto" value={summary.completedTrades?number(summary.winRate,1)+'%':'—'} detail={`${summary.openTrades} abiertas al cierre`}/>
    </div>
    {summary.openTrades>0&&<p className="hint">El resultado incluye posiciones abiertas valoradas al último precio disponible. Su venta no está confirmada.</p>}
    <details className="bt-help">
      <summary>Más métricas, fuente y supuestos</summary>
      <dl className="bt-stats">
        <div><dt>P/L promedio por operación</dt><dd>{summary.daysWithEntry?signed(summary.averageTradePnlPercent):'—'}</dd></div>
        <div><dt>P/L compuesto por día</dt><dd>{signed(summary.compoundedPnlPercent)}</dd></div>
        <div><dt>Ganancia máxima media</dt><dd>{summary.daysWithEntry?signed(summary.averageMaxGainPercent):'—'}</dd></div>
        <div><dt>Retroceso máximo medio</dt><dd>{summary.daysWithEntry?signed(summary.averageMaxDrawdownPercent):'—'}</dd></div>
      </dl>
      <p>{result.source}</p><ul>{result.assumptions.map(item=><li key={item}>{item}</li>)}</ul>
    </details>
    {single&&result.points.length>0&&<PriceChart result={result}/>}
    <div className={single?'bt-single-detail':'bt-range-detail'}>
      {!single&&<section className="backtest-card"><h3>Qué ocurrió cada día</h3>
        <p className="hint">Elige una fecha para revisar sus operaciones y eventos.</p>
        <div className="backtest-table-wrap" tabIndex={0} role="region" aria-label="Resultados diarios">
          <table className="backtest-table"><thead><tr><th>Fecha</th><th>Estado</th><th>Compras</th><th>P/L</th></tr></thead>
            <tbody>{days.slice(page*pageSize,(page+1)*pageSize).map((row,i)=>
              <tr key={row.date} className={row===day?'bt-picked':''}>
                <td><button type="button" aria-pressed={row===day} onClick={()=>select(page*pageSize+i)}>{row.date}</button></td>
                <td>{statusName[row.status]}</td><td>{row.trades.length}</td><td className={tone(row.pnlPercent)}>{signed(row.pnlPercent)}</td>
              </tr>)}</tbody>
          </table>
        </div>
        <Pager page={page} count={days.length} onPage={p=>select(p*pageSize)}/>
      </section>}
      <section className="backtest-card bt-day">
        <div className="bt-tools">
          <h3>{day.date} · {statusName[day.status]} · <span className={tone(day.pnlPercent)}>{signed(day.pnlPercent)}</span></h3>
          {days.length>1&&<>
            <button type="button" disabled={!index} className="button secondary" onClick={()=>select(index-1)}>Día anterior</button>
            <button type="button" disabled={index+1===days.length} className="button secondary" onClick={()=>select(index+1)}>Día siguiente</button>
          </>}
        </div>
        <DayDetails key={day.date} day={day}/>
      </section>
    </div>
  </>;
});

function Metric({label,value,detail,color}:{label:string;value:string;detail:string;color?:string}){
  return <div><span>{label}</span><strong className={color}>{value}</strong><small>{detail}</small></div>;
}

export function Pager({page,count,onPage,size=pageSize}:{page:number;count:number;onPage:(page:number)=>void;size?:number}){
  if(count<=size)return null;
  return <div className="bt-pager">
    <button type="button" className="button secondary" onClick={()=>onPage(page-1)} disabled={page===0}>Anterior</button>
    <span role="status">{page*size+1}–{Math.min((page+1)*size,count)} de {count}</span>
    <button type="button" className="button secondary" onClick={()=>onPage(page+1)} disabled={(page+1)*size>=count}>Siguiente</button>
  </div>;
}

function DayDetails({day}:{day:BacktestDay}){
  const [tradePage,setTradePage]=useState(0);
  const [eventPage,setEventPage]=useState(0);
  const [tradesOnly,setTradesOnly]=useState(false);
  const events=useMemo(()=>tradesOnly?day.events.filter(e=>['entry','exit','open'].includes(e.kind)):day.events,[day,tradesOnly]);
  return <div className="bt-day-content">
    <div><h3>Entradas y salidas ({day.trades.length})</h3>
      {!day.trades.length?<p className="hint">No se produjo ninguna compra. Consulta la cronología para ver las condiciones observadas.</p>:
      <div className="backtest-trades">{day.trades.slice(tradePage*pageSize,(tradePage+1)*pageSize).map((trade,i)=>
        <article key={trade.entryTime+'-'+i}>
          <span>Operación {tradePage*pageSize+i+1} · {trade.strategy==='pullback'?'pullback desde máximo':trade.secondOpportunityUsed?'segunda oportunidad':trade.pursuitUsed?'persecución':'entrada principal'}</span>
          <div><b>Entrada</b><strong>{price(trade.entryPrice)}</strong><small>{eventTime(trade.entryTime)}</small></div>
          <div><b>{trade.status==='completed'?'Salida':'Último precio'}</b><strong>{trade.exitPrice===undefined?'Abierta':price(trade.exitPrice)}</strong><small>{trade.exitTime?eventTime(trade.exitTime):'Al terminar el tramo'}</small></div>
          <em className={tone(trade.pnlPercent)}>{signed(trade.pnlPercent)}</em>
        </article>)}</div>}
      <Pager page={tradePage} count={day.trades.length} onPage={setTradePage}/>
    </div>
    <section className="backtest-timeline"><h3>Cómo funcionó el robot ({events.length})</h3>
      <label className="checkbox"><input type="checkbox" checked={tradesOnly} onChange={e=>{setTradesOnly(e.target.checked);setEventPage(0);}}/>Solo compras, ventas y posiciones abiertas</label>
      {!events.length?<p className="hint">No hubo eventos para esta selección.</p>:<ol>{events.slice(eventPage*pageSize,(eventPage+1)*pageSize).map((event,i)=>
        <li key={event.time+'-'+i} className={'event-'+event.kind}><time>{eventTime(event.time)}</time><span>{event.label}</span>{event.price!==undefined&&<strong>{price(event.price)} USDT</strong>}</li>)}</ol>}
      <Pager page={eventPage} count={events.length} onPage={setEventPage}/>
    </section>
  </div>;
}

function chartGeometry(result:BacktestResult){
  const points=result.points;
  const first=points[0].time,last=points[points.length-1].time;
  const x=(time:number)=>1000*(time-first)/Math.max(1,last-first);
  let low=Infinity,high=-Infinity;
  for(const point of points){low=Math.min(low,point.low);high=Math.max(high,point.high);}
  const y=(p:number)=>high===low?120:12+(high-p)*216/(high-low);
  // Preserve the visible extremes of each time bucket in their original order.
  const sampled=new Set<number>([0,points.length-1]);
  const step=Math.max(1,Math.ceil(points.length/800));
  for(let start=0;start<points.length;start+=step){
    let min=start,max=start;
    for(let i=start+1;i<Math.min(points.length,start+step);i++){
      if(points[i].close<points[min].close)min=i;
      if(points[i].close>points[max].close)max=i;
    }
    sampled.add(Math.min(min,max));sampled.add(Math.max(min,max));
  }
  const path=[...sampled].sort((a,b)=>a-b).map((index,i)=>{
    const p=points[index];return `${i?'L':'M'}${x(p.time).toFixed(2)},${y(p.close).toFixed(2)}`;
  }).join(' ');
  const markers=result.days[0].events.filter((event):event is BacktestEvent&{price:number}=>
    event.price!==undefined&&['activation','entry','exit','open'].includes(event.kind));
  return {path,x,y,high,low,markers};
}

function PriceChart({result}:{result:BacktestResult}){
  const {path,x,y,high,low,markers}=useMemo(()=>chartGeometry(result),[result]);
  const points=result.points;
  const [index,setIndex]=useState(points.length-1);
  const selected=points[index];
  return <section className="backtest-chart">
    <div className="backtest-chart-title"><h3>Precio segundo a segundo</h3>
      <div><span><i className="entry-dot"/>Entrada</span><span><i className="exit-dot"/>Salida</span></div>
    </div>
    <div className="bt-ohlc"><strong>{eventTime(selected.time)} Chile</strong>
      <span>Apertura {price(selected.open)}</span><span>Máximo {price(selected.high)}</span>
      <span>Mínimo {price(selected.low)}</span><span>Cierre {price(selected.close)} USDT</span></div>
    <svg viewBox="0 0 1000 240" role="img" aria-label={'Precio histórico de '+result.symbol} preserveAspectRatio="none"
      onPointerDown={e=>{
        const rect=e.currentTarget.getBoundingClientRect();
        const fraction=Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width));
        setIndex(Math.round(fraction*(points.length-1)));
      }}>
      {[12,66,120,174,228].map(py=><line key={py} x1="0" x2="1000" y1={py} y2={py} className="chart-grid"/>)}
      <path d={path} className="chart-price"/>
      {markers.map((event,i)=><circle key={i} cx={x(event.time)} cy={y(event.price)} r="5" className={'chart-event '+event.kind}>
        <title>{event.label} · {eventTime(event.time)} · {price(event.price)} USDT</title>
      </circle>)}
      <line x1={x(selected.time)} x2={x(selected.time)} y1="0" y2="240" stroke="currentColor" strokeDasharray="5 3"/>
      <circle cx={x(selected.time)} cy={y(selected.close)} r="5" fill="white"/>
    </svg>
    <input className="bt-scrubber" type="range" min={0} max={points.length-1} value={index}
      aria-label="Explorar el precio por segundo" aria-valuetext={eventTime(selected.time)+' · '+price(selected.close)+' USDT'}
      onChange={e=>setIndex(Number(e.target.value))}/>
    <div className="bt-ohlc"><span>{eventTime(points[0].time)}</span>
      <span>Mínimo {price(low)} · Máximo {price(high)} USDT</span><span>{eventTime(points[points.length-1].time)}</span></div>
  </section>;
}
