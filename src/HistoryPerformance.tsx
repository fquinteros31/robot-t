import { CoinStatsButton } from './CoinLink';
import type { Environment } from '../shared/types';
import {memo,useMemo,useState} from 'react';
import {historyPerformance} from '../shared/history-stats';
import {displayNumber} from './format-number';
import './history-performance.css';

const stamp=new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',dateStyle:'short',timeStyle:'medium'});
const signed=(value:number)=>(value>0?'+':'')+displayNumber(value,2,4);
const tone=(value:number)=>value>0?'positive':value<0?'negative':'';

function chartData(stats:ReturnType<typeof historyPerformance>){
  const last=stats.points.length-1;
  let high=0,low=0;
  for(const point of stats.points){high=Math.max(high,point.net);low=Math.min(low,point.net);}
  if(high===low){high=1;low=-1;}
  const y=(n:number)=>8+134*(high-n)/(high-low);
  const x=(index:number)=>index*600/last;
  const line=stats.points.map((p,i)=>x(i).toFixed(2)+','+y(p.net).toFixed(2)).join(' ');
  const scale=stats.ranking.reduce((max,row)=>Math.max(max,Math.abs(row.net)),0);
  return {...stats,high,low,x,y,last,line,scale};
}

export const HistoryPerformance=memo(function HistoryPerformance({stats,environment}:{environment?:Environment;stats:ReturnType<typeof historyPerformance>}){
  const data=useMemo(()=>chartData(stats),[stats]);
  const {points,ranking,maxDrop,from,to,line,x,y,high,low,last,scale}=data;
  const [cursor,setCursor]=useState<{data:typeof data;index:number}>();
  const index=cursor?.data===data?cursor.index:last;
  const current=points[index];
  const when=(i:number)=>i?stamp.format(points[i].time):'Inicio del filtro';
  return <div className="history-performance">
    <section>
      <h3>Resultado acumulado <small>USDT</small></h3>
      <div className="curve-value" aria-live="polite">
        <strong className={tone(current.net)}>{signed(current.net)} USDT</strong>
        <span>{when(index)}{index>0?' · Cambio '+signed(current.change):''}</span>
      </div>
      <div className="pnl-plot">
        <div><span>{displayNumber(high)}</span><span>{displayNumber(low)}</span></div>
        <svg viewBox="0 0 600 150" preserveAspectRatio="none" aria-hidden="true">
          {to>0&&<rect x={x(from)} width={x(to)-x(from)} height="150" fill="#efac6220"/>}
          <path d={'M0 '+y(0)+' H600'} stroke="#83a494" strokeDasharray="5 4"/>
          <polyline points={line} stroke="#74ddac" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
          <path d={'M'+x(index)+' 0 v150'} stroke="#ecf8ef"/>
          <circle cx={x(index)} cy={y(current.net)} r="4" fill="#fff"/>
        </svg>
        <input type="range" aria-label="Explorar cierres en orden cronológico" aria-valuetext={when(index)+' · '+signed(current.net)+' USDT'}
          min={0} max={last} value={index} onChange={e=>setCursor({data,index:Number(e.target.value)})}/>
      </div>
      <div className="curve-caption"><span>Por cierre · Hora de Chile</span>
        <button type="button" disabled={index===last} onClick={()=>setCursor(undefined)}>Último cierre</button>
      </div>
      <p>Caída máxima desde un pico <strong>{displayNumber(maxDrop,2,4)} USDT</strong></p>
      {to>0&&<small className="drop-period">{when(from)} → {when(to)}</small>}
      <small>El acumulado parte de cero y solo incluye resultados cerrados del filtro. Los cierres simultáneos se agrupan.</small>
    </section>
    <section>
      <h3>Resultado por moneda <small>USDT</small></h3>
      <div className="symbol-results" tabIndex={0} role="region" aria-label="Resultados por moneda">
        <table><thead><tr><th>Par</th><th>Cierres</th><th>Aciertos</th><th>Neto</th></tr></thead>
          <tbody>{ranking.map(row=><tr key={row.symbol}>
            <th scope="row">{row.symbol}<CoinStatsButton symbol={row.symbol} environment={environment}/></th><td>{row.count}</td>
            <td>{displayNumber(100*row.wins/row.count,1,1)} %</td>
            <td className={tone(row.net)}>{signed(row.net)}
              <i aria-hidden="true" style={{width:(scale?100*Math.abs(row.net)/scale:0)+'%'}}/>
            </td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
  </div>;
});
