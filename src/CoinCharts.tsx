import { useId, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { coinDayHasClosings, type CoinDay, type CoinStats } from '../shared/coin-stats';
import { accumulatedSegments, axisLabel, chartScale, dayIndexAt, expandCoinDays, missingCoinDayRanges } from './coin-chart-scale';
import { amount, dayStateLabel, tone, shortDay } from './coin-format';

type Days=CoinStats['days'];
type Props={
  days:Days;
  selectedDay?:string;
  onSelectedDayChange:(day:string)=>void;
  historyDays:Map<string,number>;
  from?:string;
  to?:string;
  missingDayRanges?:CoinStats['missingDayRanges'];
};

const monthDay=new Intl.DateTimeFormat('es-CL',{day:'numeric',month:'short',timeZone:'UTC'});
const label=(day:string)=>monthDay.format(new Date(day+'T12:00:00Z')).replace('.','');
const countLabel=(n:number)=>n===1?'1 resultado':n+' resultados';
const hasClosings=coinDayHasClosings;

function Plot({days,index,width,field,historyDays,onSelect}:{
  days:Days;index:number;width:number;field:'accumulated'|'net';
  historyDays:Map<string,number>;onSelect:(n:number)=>void;
}){
  const id=useId().replaceAll(':','');
  const [inspecting,setInspecting]=useState(false);
  const cumulative=field==='accumulated';
  const title=cumulative?'Resultado acumulado':'Resultado diario';
  const point=days[index];
  const missingPoint=!hasClosings(point);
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
  // Break the accumulated line at every day without closings: no segment
  // joins across a gap, so nothing is interpolated over unclosed days.
  const segments=useMemo(()=>accumulatedSegments(days),[days]);
  const segmentPath=(start:number,end:number)=>{
    let path='';
    for(let i=start;i<=end;i++)path+=(i===start?'M':'L')+x(i)+','+y(days[i].accumulated);
    return path;
  };
  const path=cumulative?segments.map(segment=>segmentPath(segment.start,segment.end)).join(''):'';
  const areaPaths=cumulative?segments.filter(segment=>segment.end>segment.start)
    .map(segment=>segmentPath(segment.start,segment.end)+'V'+zero+'H'+x(segment.start)+'Z'):[];
  const isolated=cumulative?segments.filter(segment=>segment.end===segment.start).map(segment=>segment.start):[];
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
  const markerCount=missingPoint?undefined:historyDays.get(point.day);
  // A day without closings is a hollow diamond on the zero line in both
  // plots: visible and titled, but never a bar or an accumulated point.
  const noClosingMarker=(day:CoinDay,i:number)=><path key={'missing-'+day.day} data-day={day.day}
    className={'coin-no-closing-marker'+(i===index?' is-selected':'')}
    d={'M'+x(i)+' '+(zero-6)+'L'+(x(i)+6)+' '+zero+'L'+x(i)+' '+(zero+6)+'L'+(x(i)-6)+' '+zero+'Z'}
    fill="none" stroke={i===index?'var(--gold)':'#9bb4a9'} strokeWidth={i===index?2.2:1.6}>
    <title>{shortDay(day.day)}: sin cierres</title></path>;
  return <figure>
    <figcaption>
      <span><i className={cumulative?'coin-line-key':'coin-bar-key'}/>{title}</span>
      {missingPoint?<b className="coin-no-closings-value">Sin cierres</b>:
        <b className={tone(point[field])}>{amount(point[field])} <small>USDT</small></b>}
    </figcaption>
    <svg viewBox={'0 0 '+width+' '+(bottom+(cumulative?10:32))} role="img"
      aria-label={missingPoint?title+' en USDT, '+shortDay(point.day)+', sin cierres':
        title+' en USDT, '+shortDay(point.day)+', '+amount(point[field])}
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
        {areaPaths.map((d,i)=><path key={i} d={d} fill={'url(#'+id+'area)'}/>)}
        {segments.some(segment=>segment.end>segment.start)&&
          <path d={path} fill="none" stroke={'url(#'+id+'line)'} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round"/>}
        {isolated.map(i=><path key={'tick-'+days[i].day} d={'M'+x(i)+' '+zero+'V'+y(days[i].accumulated)}
          stroke="currentColor" strokeOpacity=".45" strokeDasharray="3 4"/>)}
        {days.map((day,i)=>{
          if(!hasClosings(day))return null;
          const count=historyDays.get(day.day);
          if(!count&&days.length>14)return null;
          return <circle key={day.day} className={count?'coin-history-marker':undefined}
            cx={x(i)} cy={y(day.accumulated)} r={count?4.8:3.5} fill={count?'var(--gold)':day.accumulated<0?'var(--down)':'var(--up)'}
            stroke="var(--panel)" strokeWidth="1.7">{!!count&&<title>{count} eventos de tramos</title>}</circle>;
        })}
        {days.map((day,i)=>hasClosings(day)?null:noClosingMarker(day,i))}
      </g>:days.map((day,i)=>!hasClosings(day)?noClosingMarker(day,i):<rect key={day.day} x={x(i)-barWidth/2} width={barWidth}
        y={day.net===0?zero-1:Math.min(zero,y(day.net))} height={day.net===0?2:Math.abs(y(day.net)-zero)}
        fill={day.net===0?'#a9bbb4':day.net<0?'var(--down)':'var(--up)'} rx={Math.min(3,barWidth/4)}
        opacity={i===index?1:.78}/>)}
      <path d={'M'+current+' '+(top-7)+'V'+(bottom+6)} stroke="#acc9be" strokeDasharray="3 4" opacity=".85"/>
      {cumulative&&!missingPoint&&<g transform={'translate('+current+' '+y(point.accumulated)+')'}>
        <circle r="10" fill={markerCount?'var(--gold)':point.accumulated<0?'var(--down)':'var(--up)'} opacity=".2"/>
        <circle r="5" fill={markerCount?'var(--gold)':point.accumulated<0?'var(--down)':'var(--up)'} stroke="var(--panel)" strokeWidth="2"/>
      </g>}
      {!cumulative&&labels.map(i=><text key={i} x={Math.max(left+10,Math.min(right-20,x(i)))} y={bottom+24} textAnchor="middle">{label(days[i].day)}</text>)}
    </svg>
    {inspecting&&<div className="coin-tooltip" aria-hidden="true"
      style={current>width*.58?{right:width-current+12}:{left:current+12}}>
      <strong>{shortDay(point.day)}</strong>
      {missingPoint?<>
        <span>Estado <b>Sin cierres</b></span>
        <span>Diario <b>—</b></span>
        <span>Acumulado <b>—</b></span>
      </>:<>
        <span>Acumulado <b className={tone(point.accumulated)}>{amount(point.accumulated)}</b></span>
        <span>Diario <b className={tone(point.net)}>{amount(point.net)}</b></span>
      </>}
    </div>}
  </figure>;
}

export function CoinCharts({days,selectedDay,onSelectedDayChange,historyDays,from,to,missingDayRanges:fallbackRanges}:Props){
  const ref=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(600);
  useLayoutEffect(()=>{
    if(!ref.current)return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.max(210,Math.floor(entry.contentRect.width))));
    observer.observe(ref.current);
    return ()=>observer.disconnect();
  },[]);
  // Older payloads carry only days with closings; expand them over the
  // requested range so gaps and edges become selectable, marked days.
  const series=useMemo(()=>expandCoinDays(days,from,to),[days,from,to]);
  const ranges=useMemo(()=>{
    const computed=missingCoinDayRanges(series,from,to);
    return computed.length||(from&&to)?computed:(fallbackRanges??computed);
  },[series,from,to,fallbackRanges]);
  if(!series.length)return null;
  const last=series.length-1;
  const found=series.findIndex(day=>day.day===selectedDay);
  // With no explicit selection the cursor stays on the last day with
  // closings, as before; unclosed edge days are still selectable positions.
  const lastWithClosings=series.reduce((acc,day,i)=>hasClosings(day)?i:acc,-1);
  const index=found<0?(lastWithClosings>=0?lastWithClosings:last):found;
  const point=series[index];
  const missingPoint=!hasClosings(point);
  const events=missingPoint?undefined:historyDays.get(point.day);
  const select=(i:number)=>onSelectedDayChange(series[i].day);
  const hasMarkers=series.some(d=>historyDays.has(d.day));
  const activeCount=series.reduce((n,day)=>n+(hasClosings(day)?1:0),0);
  const missingDays=ranges.length?ranges.reduce((n,range)=>n+range.days,0):series.length-activeCount;
  const hasMissing=missingDays>0;
  const seriesByDay=new Map(series.map(day=>[day.day,day]));
  const supplementalRanges=ranges.filter(range=>!seriesByDay.has(range.from));
  const tableRows=[
    ...series.map(day=>({key:day.day,day:day.day,labelText:shortDay(day.day),missing:!hasClosings(day),selectable:true})),
    ...supplementalRanges.map(range=>({key:'missing-'+range.from,day:range.from,
      labelText:range.from===range.to?shortDay(range.from):shortDay(range.from)+' – '+shortDay(range.to),
      missing:true,selectable:false})),
  ].sort((a,b)=>a.day<b.day?-1:a.day>b.day?1:0);
  const note=activeCount===1&&!hasMissing?'Solo hay un día con resultados en el período.':
    !hasMissing?(last?series.length+' días con resultados. Selecciona un día en cualquiera de los gráficos.':''):
    activeCount+' '+(activeCount===1?'día con cierres':'días con cierres')+' · '+missingDays+' '+
      (missingDays===1?'día sin cierres':'días sin cierres')+' (rombo hueco en los gráficos).'+
      (supplementalRanges.length?' Los intervalos sin días enumerados aparecen en la tabla por fecha.':'')+
      (last?' Selecciona un día en cualquiera de los gráficos.':'');
  return <section className="coin-box coin-chart" aria-label="Gráficos de rendimiento">
    <div className="coin-section-title"><h2>Evolución en USDT</h2>
      <span className="coin-chart-keys">
        {hasMarkers&&<span className="coin-key"><i/>Eventos de tramos</span>}
        {hasMissing&&<span className="coin-key coin-key-no-closings"><i/>Sin cierres</span>}
      </span></div>
    <div className="coin-scrub">
      <button aria-label="Día anterior" disabled={!index} onClick={()=>select(index-1)}>‹</button>
      <output>{shortDay(point.day)}</output>
      <button aria-label="Día siguiente" disabled={index===last} onClick={()=>select(index+1)}>›</button>
      {missingPoint?<span>{dayStateLabel(point)}</span>:
        <span>{countLabel(point.count)}{events?' · '+events+(events===1?' evento':' eventos'):''} · Diario <b className={tone(point.net)}>{amount(point.net)}</b> · Acumulado <b className={tone(point.accumulated)}>{amount(point.accumulated)}</b></span>}
      {last>0&&<input type="range" aria-label="Día del gráfico" min={0} max={last} value={index}
        aria-valuetext={missingPoint?shortDay(point.day)+', sin cierres':shortDay(point.day)} onChange={e=>select(Number(e.target.value))}/>}
    </div>
    <div className="coin-charts" ref={ref}>
      {(['accumulated','net'] as const).map(field=><Plot key={field} {...{days:series,index,width,field,historyDays}} onSelect={select}/>)}
    </div>
    <details className="coin-day-table"><summary>Ver valores por día</summary><div className="coin-table" tabIndex={0} role="region" aria-label="Valores por día"><table><thead><tr><th>Fecha</th><th>Neto</th><th>Acumulado</th><th>Resultados</th><th>Eventos</th></tr></thead><tbody>{tableRows.map(row=>{
      const entry=seriesByDay.get(row.day);
      return <tr key={row.key} data-day={row.day} className={row.missing?'coin-day-no-closings':undefined}
        aria-current={row.day===point.day?'date':undefined} title={row.missing?'Sin cierres':undefined}
        onClick={row.selectable?()=>onSelectedDayChange(row.day):undefined}>
        <td>{row.labelText}</td>
        <td>{row.missing?'— Sin cierres':amount(entry?.net??0)}</td>
        <td>{row.missing?'—':amount(entry?.accumulated??0)}</td>
        <td>{entry?.count??0}</td>
        <td>{historyDays.get(row.day)??0}</td>
      </tr>;
    })}</tbody></table></div></details>
    <p className="coin-chart-note">{note}</p>
  </section>;
}
