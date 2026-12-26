import { useState } from 'react';
import { coinPageSize,matchesOrigin,type CoinStats,type CoinSource,type CoinOrigin } from '../shared/coin-stats';
import type { Environment } from '../shared/types';
import { chileDay,date,fmt,state } from './ui-common';

const labels:Record<CoinSource,string>={robot:'Robot',manual:'Manual directo',tiers:'Manual con tramos',observed:'Venta observada'};
const number=new Intl.NumberFormat('es-CL',{maximumFractionDigits:12});
export const precise=(v?:string|number)=>v===undefined?'—':number.format(Number(v));
const amount=(v:number)=> (v>0?'+':'')+precise(v);
const tone=(v:number)=>v<0?'negative':v>0?'positive':'';
const shortDay=(day:string)=>day.split('-').reverse().join('/');

function CoinCharts({days}:{days:CoinStats['days']}){
  const [selected,setSelected]=useState<number>();
  const last=days.length-1,index=Math.min(selected??last,last);
  const point=days[index];
  const x=(i:number)=>18+(i+0.5)*564/days.length;
  return <section className="coin-box" aria-label="Gráficos de rendimiento">
    <div className="coin-charts">
      {(['accumulated','net'] as const).map(field=>{
        const cumulative=field==='accumulated';
        const title=cumulative?'Resultado acumulado':'Resultado diario';
        const high=days.reduce((n,d)=>Math.max(n,d[field]),0);
        const low=days.reduce((n,d)=>Math.min(n,d[field]),0);
        const y=(n:number)=>high===low?90:15+150*(high-n)/(high-low);
        return <figure key={field}>
          <figcaption>{title} <strong className={tone(point[field])}>{amount(point[field])} USDT</strong></figcaption>
          <svg viewBox="0 0 600 180" role="img" aria-label={title+' en USDT, '+shortDay(point.day)+', '+amount(point[field])}
            onPointerMove={event=>{
              const rect=event.currentTarget.getBoundingClientRect();
              setSelected(Math.min(last,Math.max(0,Math.floor(((event.clientX-rect.left)*600/rect.width-18)*days.length/564))));
            }}>
            {[15,90,165].map(v=><path key={v} d={'M10 '+v+'H590'} stroke="var(--line)" strokeDasharray="4 5"/>)}
            <path d={'M10 '+y(0)+'H590'} stroke="#7f998c"/>
            {cumulative?<polyline points={['10,'+y(0),...days.map((d,i)=>x(i)+','+y(d.accumulated))].join(' ')}
              fill="none" stroke="#6bd5c2" strokeWidth="3" strokeLinejoin="round"/>:
              days.map((d,i)=><line key={d.day} x1={x(i)} x2={x(i)} y1={y(0)} y2={y(d.net)}
                stroke={d.net<0?'#ff947e':'#83d899'} strokeWidth={Math.min(38,405/days.length)}/>)}
            <path d={'M'+x(index)+' 6V174'} stroke="#caddd2" strokeDasharray="4 3"/>
            <circle cx={x(index)} cy={y(point[field])} fill="#f1fbf6" stroke="#163829" strokeWidth="2" r="6"/>
          </svg>
          <div className="coin-axis"><span>{shortDay(days[0].day)}</span><span>Rango {precise(low)} a {precise(high)}</span><span>{shortDay(days[last].day)}</span></div>
        </figure>;
      })}
    </div>
    <div className="coin-scrub">
      <output>{shortDay(point.day)} · {point.count} {point.count===1?'resultado':'resultados'}</output>
      {last>0&&<input type="range" aria-label="Día con resultados" min={0} max={last} value={index}
        aria-valuetext={shortDay(point.day)} onChange={e=>setSelected(Number(e.target.value))}/>}
      <span>Solo días con resultados calculados</span>
    </div>
  </section>;
}

export function CoinResults({data,origin,environment,from}:{
  data:CoinStats;origin:CoinOrigin;environment:Environment;from:string;
}){
  const {summary:s,days,sources,since,capturing}=data;
  const partial=origin!=='robot'&&environment!=='demo'&&(!since||chileDay(new Date(since).toISOString())>=from||!capturing);
  return <>
    <section className="coin-box" aria-label="Rendimiento realizado">
      <h2>Rendimiento realizado {partial||s.pending?'· parcial':''}</h2>
      {s.completed?<div className="coin-metrics">
        <div><span>P/L neto · USDT</span><strong className={tone(s.net)}>{amount(s.net)}</strong></div>
        <div><span>Retorno sobre costo</span><strong>{s.percent===undefined?'—':fmt(s.percent)+'%'}</strong></div>
        <div><span>Costo vendido · USDT</span><strong>{s.missingCost?'—':precise(s.cost)}</strong></div>
        <div><span>Aciertos · {s.completed} resultados</span><strong>{fmt(s.wins*100/s.completed,1)}%</strong></div>
        <div><span>Ganancias · USDT</span><strong>{amount(s.gains)}</strong></div>
        <div><span>Pérdidas · USDT</span><strong>{amount(s.losses)}</strong></div>
        <div><span>Promedio · USDT</span><strong>{amount(s.net/s.completed)}</strong></div>
        <div><span>Caída máxima al cierre diario</span><strong>{precise(s.maxDrop)} USDT</strong></div>
      </div>:<p role="status">Sin resultados realizados calculables para este período y origen.</p>}
      <p>{s.wins} positivos · {s.losing} negativos · {s.flat} neutros · {s.cancelled} cancelados · {s.missed} omitidos · {s.errors} con error</p>
      <div className="coin-sources">{(Object.keys(labels) as CoinSource[]).filter(k=>matchesOrigin(k,origin)).map(k=>
        <div key={k}>{labels[k]} ({sources[k].count}) <b className={tone(sources[k].net)}>{sources[k].count?amount(sources[k].net)+' USDT':'—'}</b></div>)}</div>
      <p>Se cuenta cada ejecución de venta manual directa con costo conocido y cada cierre registrado por el motor. Las compras abiertas quedan fuera del resultado.</p>
      {origin!=='robot'&&<p className={partial?'coin-warning':''}>{since?
        'Registro manual directo desde '+date(new Date(since).toISOString())+'. Se usan primero las compras más antiguas. Puede haber cortes de conexión.':
        'Sin registro de operaciones manuales directas en este perfil.'} {capturing===false&&'Captura desconectada.'} Los cierres del motor pertenecen al entorno y pueden incluir perfiles anteriores.</p>}
      {!!s.pending&&<p className="coin-warning">{s.pending} ventas o cierres sin costo o resultado verificable, excluidos del total.</p>}
      {!!s.missingCost&&<p className="coin-warning">Falta el costo de {s.missingCost} cierres. No se calcula el retorno porcentual.</p>}
      {!!(s.incompleteFees||s.interrupted)&&<p className="coin-warning">Resultado estimado · {s.incompleteFees} con comisiones sin valorar · {s.interrupted} con costos anteriores a una reconexión.</p>}
    </section>
    {!!days.length&&<CoinCharts days={days}/>}
  </>;
}

export function CoinMovements({data,onPage}:{data:CoinStats;onPage:(page:number)=>void}){
  const {count,page,movements}=data;
  const pages=Math.ceil(count/coinPageSize);
  if(!count)return null;
  return <section className="coin-box">
      <h2>Movimientos ({count})</h2>
      <div className="coin-table" tabIndex={0} role="region" aria-label="Movimientos de la moneda">
        <table><thead><tr>{['Fecha de Chile','Origen','Movimiento','Precio compra','Precio venta','Costo vendido','P/L · USDT'].map(t=><th key={t}>{t}</th>)}</tr></thead>
          <tbody>{movements.map((m,i)=><tr key={i}>
            <td>{date(new Date(m.time).toISOString())}</td><td>{labels[m.source]}</td>
            <td>{m.kind==='BUY'?'Compra':m.kind==='SELL'?'Venta':state[m.kind]} {m.quantity&&<small> · {precise(m.quantity)} {m.kind==='SELL'?'vendidas':'compradas'}</small>}</td>
            <td>{precise(m.buyPrice)}</td><td>{precise(m.sellPrice)}</td><td>{precise(m.cost)}</td>
            <td className={tone(Number(m.net))}>{m.net===undefined?m.kind==='SELL'||m.kind==='COMPLETED'?'Pendiente':'—':amount(Number(m.net))}
              {(m.incompleteFees||m.interrupted)&&<small> · estimado</small>}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {pages>1&&<div className="coin-options coin-controls">
        <button disabled={page<=1} onClick={()=>onPage(page-1)}>Anterior</button> {page} de {pages}
        <button disabled={page>=pages} onClick={()=>onPage(page+1)}>Siguiente</button>
      </div>}
  </section>;
}
