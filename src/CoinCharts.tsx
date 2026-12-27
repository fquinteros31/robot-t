import { useId, useMemo, useRef, useState, useLayoutEffect } from 'react';
import type { CoinStats } from '../shared/coin-stats';
import { axisLabel, chartScale, dayIndexAt } from './coin-chart-scale';
import { amount, tone, shortDay } from './coin-format';

type Days=CoinStats['days'];
type Props={
  days:Days;
  selectedDay?:string;
  onSelectedDayChange:(day:string)=>void;
  historyDays:Map<string,number>;
};

const monthDay=new Intl.DateTimeFormat('es-CL',{day:'numeric',month:'short',timeZone:'UTC'});
const label=(day:string)=>monthDay.format(new Date(day+'T12:00:00Z')).replace('.','');
const countLabel=(n:number)=>n===1?'1 resultado':n+' resultados';

function Plot({days,index,width,field,historyDays,onSelect}:{
  days:Days;index:number;width:number;field:'accumulated'|'net';
  historyDays:Map<string,number>;onSelect:(n:number)=>void;
}){
  const id=useId().replaceAll(':','');
  const [inspecting,setInspecting]=useState(false);
  const cumulative=field==='accumulated';
  const title=cumulative?'Resultado acumulado':'Resultado diario';
  const point=days[index];
  const {min,max,ticks}=useMemo(()=>chartScale(days,field,cumulative?4:3),[days,field,cumulative]);
  const top=cumulative?21:10;
  const bottom=top+(cumulative?(width<480?140:175):84);
  const right=width-6,left=58;
  const plotWidth=right-left;
  const y=(value:number)=>bottom-(value-min)*(bottom-top)/(max-min);
  const x=(i:number)=>left+plotWidth*(i+.5)/days.length;
  const zero=y(0);
  const current=x(index);
  const barWidth=Math.min(40,plotWidth/days.length*.62);
  const path=useMemo(()=>cumulative?days.map((day,i)=>(i?'L':'M')+x(i)+','+y(day.accumulated)).join(''):'',
    [days,width,min,max,top,bottom,cumulative]);
  const density=Math.max(2,Math.floor(plotWidth/78));
  const labels=Array.from({length:Math.min(density,days.length)},(_,i)=>
    Math.round(i*(days.length-1)/Math.max(1,Math.min(density,days.length)-1)));
  const split=(zero-top)/(bottom-top);
  const progress = (event:React.PointerEvent<SVGSVGElement>)=>{
    const rect=event.currentTarget.getBoundingClientRect();
    const position=(event.clientX-rect.left)*width/rect.width-left;
    const next=dayIndexAt(position,plotWidth,days.length);
    if(next!==index)onSelect(next);
    setInspecting(true);
  };
  const markerCount=historyDays.get(point.day);
  return <figure>
    <figcaption>
      <span><i className={cumulative?'coin-line-key':'coin-bar-key'}/>{title}</span>
      <b className={tone(point[field])}>{amount(point[field])} <small>USDT</small></b>
    </figcaption>
    <svg viewBox={'0 0 '+width+' '+(bottom+(cumulative?10:32))} role="img"
      aria-label={title+' en USDT, '+shortDay(point.day)+', '+amount(point[field])}
      onPointerMove={progress} onPointerDown={progress}
      onPointerLeave={()=>setInspecting(false)} onPointerCancel={()=>setInspecting(false)}>
      {ticks.map(value=><g key={value}>
        <path d={'M'+left+' '+y(value)+'H'+right} stroke={value===0?'#486059':'#263d35'} strokeDasharray={value===0?'':'3 5'}/>
        <text textAnchor="end" x={left-9} y={y(value)+4}>{axisLabel(value)}</text>
      </g>)}
      {cumulative?<g>
        <defs>
          <linearGradient id={id+'line'} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={top} y2={bottom}>
            <stop offset={split} stopColor="var(--up)"/><stop offset={split} stopColor="var(--down)"/>
          </linearGradient>
          <linearGradient id={id+'area'} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={top} y2={bottom}>
            <stop stopColor="var(--up)" stopOpacity=".32"/>
            <stop offset={split} stopColor="var(--up)" stopOpacity=".02"/>
            <stop offset={split} stopColor="var(--down)" stopOpacity=".02"/>
            <stop offset="1" stopColor="var(--down)" stopOpacity=".28"/>
          </linearGradient>
        </defs>
        {days.length>1?<><path d={path+'V'+zero+'H'+x(0)+'Z'} fill={'url(#'+id+'area)'}/>
          <path d={path} fill="none" stroke={'url(#'+id+'line)'} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round"/></>:
          <path d={'M'+current+' '+zero+'V'+y(point.accumulated)} stroke="currentColor" strokeOpacity=".45" strokeDasharray="3 4"/>}
        {days.map((day,i)=>{
          const count=historyDays.get(day.day);
          if(!count&&days.length>14)return null;
          return <circle key={day.day} className={count?'coin-history-marker':undefined}
            cx={x(i)} cy={y(day.accumulated)} r={count?4.8:3.5} fill={count?'var(--gold)':day.accumulated<0?'var(--down)':'var(--up)'}
            stroke="var(--panel)" strokeWidth="1.7">{!!count&&<title>{count} eventos de tramos</title>}</circle>;
        })}
      </g>:days.map((day,i)=><rect key={day.day} x={x(i)-barWidth/2} width={barWidth}
        y={day.net===0?zero-1:Math.min(zero,y(day.net))} height={day.net===0?2:Math.abs(y(day.net)-zero)}
        fill={day.net===0?'#a9bbb4':day.net<0?'var(--down)':'var(--up)'} rx={Math.min(3,barWidth/4)}
        opacity={i===index?1:.78}/>)}
      <path d={'M'+current+' '+(top-7)+'V'+(bottom+6)} stroke="#acc9be" strokeDasharray="3 4" opacity=".85"/>
      {cumulative&&<g transform={'translate('+current+' '+y(point.accumulated)+')'}>
        <circle r="10" fill={markerCount?'var(--gold)':point.accumulated<0?'var(--down)':'var(--up)'} opacity=".2"/>
        <circle r="5" fill={markerCount?'var(--gold)':point.accumulated<0?'var(--down)':'var(--up)'} stroke="var(--panel)" strokeWidth="2"/>
      </g>}
      {!cumulative&&labels.map(i=><text key={i} x={Math.max(left+10,Math.min(right-20,x(i)))} y={bottom+24} textAnchor="middle">{label(days[i].day)}</text>)}
    </svg>
    {inspecting&&<div className="coin-tooltip" aria-hidden="true"
      style={current>width*.58?{right:width-current+12}:{left:current+12}}>
      <strong>{shortDay(point.day)}</strong>
      <span>Acumulado <b className={tone(point.accumulated)}>{amount(point.accumulated)}</b></span>
      <span>Diario <b className={tone(point.net)}>{amount(point.net)}</b></span>
    </div>}
  </figure>;
}

export function CoinCharts({days,selectedDay,onSelectedDayChange,historyDays}:Props){
  const ref=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(600);
  useLayoutEffect(()=>{
    if(!ref.current)return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.max(210,Math.floor(entry.contentRect.width))));
    observer.observe(ref.current);
    return ()=>observer.disconnect();
  },[]);
  const last=days.length-1;
  const found=days.findIndex(day=>day.day===selectedDay);
  const index=found<0?last:found;
  const point=days[index];
  const events=historyDays.get(point.day);
  const select=(i:number)=>onSelectedDayChange(days[i].day);
  const hasMarkers=days.some(d=>historyDays.has(d.day));
  return <section className="coin-box coin-chart" aria-label="Gráficos de rendimiento">
    <div className="coin-section-title"><h2>Evolución en USDT</h2>
      {hasMarkers&&<span className="coin-key"><i/>Eventos de tramos</span>}</div>
    <div className="coin-scrub">
      <button aria-label="Día con resultados anterior" disabled={!index} onClick={()=>select(index-1)}>‹</button>
      <output>{shortDay(point.day)}</output>
      <button aria-label="Día con resultados siguiente" disabled={index===last} onClick={()=>select(index+1)}>›</button>
      <span>{countLabel(point.count)}{events?' · '+events+(events===1?' evento':' eventos'):''}</span>
      {last>0&&<input type="range" aria-label="Día con resultados" min={0} max={last} value={index}
        aria-valuetext={shortDay(point.day)} onChange={e=>select(Number(e.target.value))}/>}
    </div>
    <div className="coin-charts" ref={ref}>
      {(['accumulated','net'] as const).map(field=><Plot key={field} {...{days,index,width,field,historyDays}} onSelect={select}/>)}
    </div>
    <p className="coin-chart-note">{last?days.length+' días con resultados. Selecciona un día en cualquiera de los gráficos.':'Solo hay un día con resultados en el período.'}</p>
  </section>;
}
