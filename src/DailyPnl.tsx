import {useEffect,useState} from 'react';
import Decimal from 'decimal.js';
import {dailyRobotPnl} from '../shared/history-stats';
import type {Bot,Environment} from '../shared/types';
import type {ManualDailyPnl} from '../shared/manual-daily-pnl';
import {api} from './api';
import {startVisualPolling} from './visual-polling';
import {chileDay,date,fmt,money} from './ui-common';

export function dailyPnlGapLabel(reason:string){return reason==='disconnected'?'desconexión':reason==='abnormal-close'?'cierre sin confirmación posterior':reason==='service-stopped'?'servicio detenido':reason==='before-first-segment'?'antes del primer registro':'sin evidencia suficiente';}
export function dailyPnlSigned(value:Decimal.Value){return new Decimal(value).gt(0)?'+':'';}
export function dailyPnlAmount(value:Decimal.Value){return dailyPnlSigned(value)+money(new Decimal(value).toNumber());}
export function dailyPnlPercent(net:Decimal,cost:Decimal){return cost.gt(0)?net.div(cost).mul(100):new Decimal(0);}

export function DailyPnl({history,historyVersion,environment,loaded}:{history:Bot[];historyVersion?:string;environment:Environment;loaded:boolean}){
  const [selected,setSelected]=useState('');
  const [manualRead,setManualRead]=useState<{key:string;result?:ManualDailyPnl;error?:boolean}>();
  const today=chileDay(new Date().toISOString()),day=selected||today;
  const key=environment+':'+day;
  useEffect(()=>{
    if(environment==='demo')return;
    let alive=true,reading=false;
    const stopPolling=startVisualPolling({intervalMs:15000,run:async()=>{
      if(reading)return true;
      reading=true;
      try{
        const result=await api<ManualDailyPnl|null>(`/daily-pnl/manual?environment=${environment}&day=${day}`);
        if(alive)setManualRead({key,result:result??undefined});
        return true;
      }catch{
        if(alive)setManualRead(previous=>({key,result:previous?.key===key?previous.result:undefined,error:true}));
        return false;
      }finally{reading=false;}
    }});
    return()=>{alive=false;stopPolling();};
  },[key,environment,day]);
  const [robotRead,setRobotRead]=useState<{key:string;pnl?:ReturnType<typeof dailyRobotPnl>;error?:boolean}>();
  useEffect(()=>{
    if(!historyVersion)return;
    let current=true;
    void api<ReturnType<typeof dailyRobotPnl>>(`/daily-pnl/robots?environment=${environment}&day=${day}`)
      .then(pnl=>{if(current)setRobotRead({key,pnl});})
      .catch(()=>{if(current)setRobotRead(previous=>({key,pnl:previous?.key===key?previous.pnl:undefined,error:true}));});
    return()=>{current=false;};
  },[historyVersion,environment,day,key]);
  const manual=manualRead?.key===key?manualRead.result:undefined;
  const manualError=manualRead?.key===key&&manualRead.error;
  const captureDay=manual?.since===undefined?undefined:chileDay(new Date(manual.since).toISOString());
  const covered=environment==='demo'||captureDay!==undefined&&day>=captureDay;
  const robotPnl=historyVersion?(robotRead?.key===key?robotRead.pnl:undefined):dailyRobotPnl(history.filter(bot=>bot.status==='COMPLETED'&&bot.environment===environment&&chileDay(bot.finishedAt??bot.updatedAt)===day));
  const {robot,tramos,observed}=robotPnl??dailyRobotPnl([]);
  const pnlLoaded=loaded&&!!robotPnl;
  const net=new Decimal(robot.net).add(tramos.net).add(observed.net).add(manual?.net??0);
  const cost=new Decimal(robot.cost).add(tramos.cost).add(observed.cost).add(manual?.cost??0);
  const manualNet=new Decimal(observed.net).add(manual?.net??0);
  const coverage=manual?.coverage;
  const manualAvailable=environment==='demo'?true:(coverage?(coverage.status==='complete'||coverage.status==='partial'||observed.completed>0):(covered||observed.completed>0));
  const partial=!!manualError||!!manual?.pending||!manualAvailable||(coverage?coverage.status==='partial'||coverage.status==='unknown':(!covered||day===captureDay||day===today&&manual?.capturing===false));
  const estimate=!!manual?.estimated||!!manual?.interrupted;
  const percent=dailyPnlPercent(net,cost);
  return <section className="daily-pnl" aria-label="P/L realizado por fecha">
    <div><span>{day===today?'P/L de hoy':'P/L del día'}{partial?' · parcial':estimate?' · estimado':''}</span><strong className={net.lt(0)?'negative':net.gt(0)?'positive':''} title="Resultado registrado sobre el costo de las posiciones vendidas">{pnlLoaded?`${dailyPnlAmount(net)} · ${dailyPnlSigned(percent)}${fmt(percent.toNumber())}%`:'—'}</strong></div>
    <input type="date" aria-label="Fecha del P/L (Chile)" value={day} max={today} onChange={event=>{const value=event.target.value;if(value<=today)setSelected(value===today?'':value);}}/>
    {day!==today&&<button type="button" className="button secondary" onClick={()=>setSelected('')}>Hoy</button>}
    <details className="daily-pnl-details">
      <summary>Desglose</summary>
      <div className="daily-pnl-breakdown">
        <dl>
          <div><dt>Robot</dt><dd>{pnlLoaded?dailyPnlAmount(robot.net):'—'}</dd></div>
          <div><dt>Asegurar tramos</dt><dd>{pnlLoaded?dailyPnlAmount(tramos.net):'—'}</dd></div>
          <div><dt>Manual</dt><dd>{pnlLoaded&&manualAvailable?dailyPnlAmount(manualNet):'—'}</dd></div>
          <div><dt>{partial?'Total parcial':estimate?'Total estimado':'Total registrado'}</dt><dd>{pnlLoaded?dailyPnlAmount(net):'—'}</dd></div>
        </dl>
        {environment!=='demo'&&<p>{manual?.since===undefined?'Registro manual en vivo pendiente de confirmar.':`Registro manual desde el ${date(new Date(manual.since).toISOString())}, hora de Chile. Los cortes de conexión pueden dejar ejecuciones fuera.`}</p>}
        {historyVersion&&robotRead?.key===key&&robotRead.error&&<p role="status">No se pudo actualizar el P/L de robots.</p>}{manualError&&<p role="status">No se pudo actualizar el P/L manual.</p>}
        {manual?.capturing===false&&<p role="status">Registro manual en vivo desconectado.</p>}
        {!!manual?.pending&&<p>{manual.pending} ejecuciones de venta pendientes de calcular por falta de costo verificable en USDT.</p>}
        {!!manual?.estimated&&<p>{manual.estimated} ejecuciones incluyen comisiones en otra moneda todavía sin valorar.</p>}
        {!!manual?.interrupted&&<p>{manual.interrupted} ejecuciones usan costos estimados de compras registradas antes de una reconexión.</p>}
        {coverage?.status==='complete'&&<p>Cobertura de captura manual completa para este día.</p>}
        {coverage?.gaps.map(gap=><p key={gap.from}>Sin captura manual: {date(new Date(gap.from).toISOString())} – {date(new Date(gap.to).toISOString())} ({dailyPnlGapLabel(gap.reason)}).</p>)}
        {coverage?.degraded&&<p>Registro manual degradado: no se pudieron guardar todas las evidencias de captura; la protección de órdenes no se ve afectada.</p>}
        {environment!=='demo'&&covered&&<p>Las ventas manuales se calculan con las compras registradas más antiguas.</p>}
        {environment!=='demo'&&!manualAvailable&&<p className="coin-warning">Manual sin cobertura suficiente para este día: el total es parcial.</p>}
      </div>
    </details>
  </section>;
}
