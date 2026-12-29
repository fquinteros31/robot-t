import {useEffect,useState} from 'react';
import type {Bot} from '../shared/types';

const clock=new Intl.DateTimeFormat('es-CL',{timeZone:'America/Santiago',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const account={demo:'Prueba local',testnet:'Testnet',real:'Real'};

function ChileClock({next}:{next?:number}){
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return()=>clearInterval(timer);
  },[]);
  const seconds=next===undefined?0:Math.ceil((next-now)/1000);
  const remaining=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    .map(part=>String(part).padStart(2,'0')).join(':');
  return <div><small>Hora de Chile</small><strong>{clock.format(now)}</strong>
    {next!==undefined&&<span>{seconds>0?'Faltan '+remaining:'Esperando confirmación de inicio'}</span>}
  </div>;
}

export function AccountOverview({robots,review}:{robots:Bot[];review:number}){
  const scheduled=robots.filter(b=>b.status==='SCHEDULED'&&Number.isFinite(Date.parse(b.scheduledAt??'')))
    .sort((a,b)=>Date.parse(a.scheduledAt!)-Date.parse(b.scheduledAt!));
  const next=scheduled[0];
  const problems=review+robots.filter(b=>b.error||b.preparation?.status==='error'||b.stopProtection?.recovering).length;
  const goToReview=()=>{
    const panel=document.getElementById('position-reviews');
    if(panel instanceof HTMLDetailsElement)panel.open=true;
  };
  const chileDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit'});
  const nextLabel=next?`${next.config.symbol} · ${chileDay.format(Date.parse(next.scheduledAt!))!==chileDay.format(Date.now())?new Date(next.scheduledAt!).toLocaleDateString('es-CL',{timeZone:'America/Santiago',day:'2-digit',month:'short'})+' · ':''}${clock.format(Date.parse(next.scheduledAt!))}`:'Sin inicios programados';
  return <section className="account-overview" aria-label="Resumen de ejecuciones de todas las cuentas">
    <ChileClock next={next?Date.parse(next.scheduledAt!):undefined}/>
    <div><small>Próximo inicio · Todas las cuentas</small>
      <strong>{nextLabel}</strong>
      {next&&<span>{account[next.environment]} · {next.preparation?.status==='ready'?'Preparado':next.preparation?.status==='error'?'Revisar preparación':next.preparation?.status==='checking'?'Comprobando preparación':'Pendiente de validación'}</span>}
    </div>
    <div><small>Programados</small><strong>{scheduled.length}</strong><span>Todas las cuentas</span></div>
    <div className={problems?'overview-warning':''}><small>Ejecuciones por revisar</small><strong>{problems}</strong>
      {review>0?<a href="#position-reviews" onClick={goToReview}>Ver posiciones ({review})</a>:<span>Todas las cuentas</span>}
    </div>
  </section>;
}
