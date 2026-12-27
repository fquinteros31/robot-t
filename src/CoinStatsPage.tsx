import { useEffect, useRef, useState } from 'react';
import { activationPending, type ActivationJob } from '../shared/activations';
import { coinSource,type CoinOrigin,type CoinStats } from '../shared/coin-stats';
import { isActiveRun } from '../shared/execution-state';
import { chileLocal } from '../shared/schedule';
import { botStatusSummary } from '../shared/status-summary';
import { nextProtectionTier } from '../shared/stop-protection';
import { normalizeSymbol } from '../shared/symbol';
import type { Bot,Dashboard,Environment,RobotPresetView } from '../shared/types';
import { api } from './api';
import { CoinLink } from './CoinLink';
import { CoinMovements,CoinResults,precise } from './CoinResults';
import { LivePnl } from './LivePnl';
import { activityLabel,activityPrice } from './ProtectionActivity';
import { PROTECTION_ACTIVITY_LIMIT, type ProtectionHistoryRead } from '../shared/protection-activity';
import { Alert,date,environmentName,Icon,money } from './ui-common';
import './coin-stats.css';

type Props={
  initial?:{symbol:string;environment?:Environment};account:Environment;
  dashboard?:Dashboard;presets:RobotPresetView[];jobs:ActivationJob[];
};
const today=()=>chileLocal(new Date()).slice(0,10);
const thisMonth=(day=today())=>({from:day.slice(0,8)+'01',to:day});

export default function CoinStatsPage({initial,account,dashboard,presets,jobs}:Props){
  const [environment,setEnvironment]=useState(initial?.environment??account);
  const [symbol,setSymbol]=useState(initial?.symbol??'');
  const [input,setInput]=useState(symbol);
  const [range,setRange]=useState(()=>thisMonth());
  const [autoRange,setAutoRange]=useState(true);
  const [origin,setOrigin]=useState<CoinOrigin>('both');
  const [chartDay,setChartDay]=useState<string>();
  const [page,setPage]=useState(1);
  const [reload,setReload]=useState(0);
  const [symbols,setSymbols]=useState<{environment:Environment;list:string[];failed?:boolean}>();
  const [read,setRead]=useState<{key:string;data?:CoinStats;error?:string}>();
  const [historyRead,setHistoryRead]=useState<{key:string;data?:ProtectionHistoryRead}>();
  const {from,to}=range;
  const valid=!!from&&!!to&&from<=to;
  const paused=dashboard?.backgroundPaused;
  const key=symbol&&valid?new URLSearchParams({environment,symbol,from,to,origin,page:String(page)}).toString():'';
  const response=read?.key===key?read:undefined;
  const historyKey=symbol&&valid?new URLSearchParams({environment,symbol,from,to,size:'200'}).toString():'';
  const history=historyRead?.key===historyKey?historyRead.data:undefined;
  useEffect(()=>{
    if(!historyKey||paused)return;
    const controller=new AbortController();
    api<ProtectionHistoryRead>('/stop-protection/history?'+historyKey,undefined,'GET',undefined,controller.signal)
      .then(data=>{if(!controller.signal.aborted)setHistoryRead({key:historyKey,data});})
      .catch(()=>{/* The brief activity section remains available; history retries on the next refresh. */});
    return ()=>controller.abort();
  },[historyKey,paused,reload,dashboard?.historyVersion]);
  const serverPage=response?.data?.page;
  useEffect(()=>{
    if(serverPage!==undefined&&serverPage!==page)setPage(serverPage);
  },[serverPage,page]);
  const normalized=normalizeSymbol(input.replaceAll('/','').replace(/\s/g,''));
  const validSymbol=/^[A-Z0-9]+USDT$/.test(normalized)&&normalized.length<=40;
  const select=(pair:string)=>{setSymbol(pair);setInput(pair);setPage(1);};
  const applyRange=(value:typeof range,automatic:boolean)=>{setAutoRange(automatic);setRange(value);setPage(1);};
  const updateRange=(value:typeof range)=>applyRange(value,false);
  const activateAutoRange=()=>applyRange(thisMonth(),true);
  const shiftMonth=(delta:number)=>{
    const month=new Date((from||today()).slice(0,7)+'-01T12:00Z');
    month.setUTCMonth(month.getUTCMonth()+delta);
    const start=month.toISOString().slice(0,10);
    month.setUTCMonth(month.getUTCMonth()+1,0);
    updateRange({from:start,to:start.slice(0,7)===today().slice(0,7)?today():month.toISOString().slice(0,10)});
  };
  const lastCheckedDay=useRef(today());
  useEffect(()=>{
    if(!autoRange)return;
    const checkDay=()=>{
      const currentDay=today();
      if(currentDay===lastCheckedDay.current)return;
      lastCheckedDay.current=currentDay;
      setRange(thisMonth(currentDay));
      setPage(1);
    };
    const onVisibility=()=>{if(!document.hidden)checkDay();};
    document.addEventListener('visibilitychange',onVisibility);
    const timer=setInterval(onVisibility,15_000);
    checkDay();
    return ()=>{document.removeEventListener('visibilitychange',onVisibility);clearInterval(timer);};
  },[autoRange]);

  useEffect(()=>{
    if(paused)return;
    const controller=new AbortController();
    api<string[]>('/coin-symbols?environment='+environment,undefined,'GET',undefined,controller.signal)
      .then(list=>{if(!controller.signal.aborted)setSymbols({environment,list});})
      .catch(()=>{if(!controller.signal.aborted)setSymbols({environment,list:[],failed:true});});
    return ()=>controller.abort();
  },[environment,paused,reload,dashboard?.historyVersion]);

  useEffect(()=>{
    if(!key||paused)return;
    const controller=new AbortController();
    let pending=false;
    async function load(){
      if(pending)return;
      pending=true;
      try{
        const data=await api<CoinStats>('/coin-stats?'+key,undefined,'GET',undefined,controller.signal);
        if(!controller.signal.aborted)setRead({key,data});
      }catch(error){
        if(!controller.signal.aborted)setRead({key,error:(error as Error).message});
      }finally{pending=false;}
    }
    const debounce=setTimeout(load,150);
    const timer=setInterval(()=>{if(!document.hidden)void load();},60_000);
    return ()=>{clearTimeout(debounce);clearInterval(timer);controller.abort();};
  },[key,paused,reload,dashboard?.historyVersion]);

  const bots=(dashboard?.bots??[]).filter(b=>b.environment===environment&&isActiveRun(b));
  const configs=presets.filter(p=>p.environment===environment);
  const pending=jobs.filter(job=>job.environment===environment&&activationPending(job));
  const options=[...new Set([...bots.map(b=>b.config.symbol),...pending.map(j=>j.symbol),...configs.map(p=>p.config.symbol),
    ...(symbols?.environment===environment?symbols.list:[])])];
  const live=bots.filter(b=>b.config.symbol===symbol);
  const linked=configs.filter(p=>p.config.symbol===symbol);
  const queued=pending.filter(j=>j.symbol===symbol);
  return <div className="coin-page">
    <div className="page-heading"><div><div className="eyebrow">ESTADÍSTICAS POR MONEDA</div>
      <h1>{symbol?<CoinLink symbol={symbol} stats={false}/>: 'Por moneda'}</h1>
      <p>{environmentName[environment]} · Resultados en USDT · Hora de Chile</p></div>
      <button className="button secondary" onClick={()=>{setRead(undefined);setReload(n=>n+1);}}>Actualizar</button>
    </div>
    <section className="coin-box" aria-label="Filtros por moneda">
      <div className="coin-controls">
        <form onSubmit={event=>{event.preventDefault();if(validSymbol)select(normalized);}}>
          <label className="field">Moneda<input type="search" placeholder="BTC o BTC/USDT" list="known-pairs" maxLength={40}
            value={input} onChange={e=>setInput(e.target.value)}/></label>
          <datalist id="known-pairs">{options.map(pair=><option key={pair} value={pair}/>)}</datalist>
          <button type="submit" className="button primary" disabled={!validSymbol}>Buscar</button>
        </form>
        <label className="field">Entorno del análisis<select value={environment} onChange={e=>{setEnvironment(e.target.value as Environment);setPage(1);}}>
          {(['demo','testnet','real'] as const).map(env=><option key={env} value={env}>{environmentName[env]}</option>)}
        </select></label>
        <label className="field">Desde<input type="date" value={from} onChange={e=>updateRange({...range,from:e.target.value})}/></label>
        <label className="field">Hasta<input type="date" value={to} onChange={e=>updateRange({...range,to:e.target.value})}/></label>
        <div className="coin-month">
          <button aria-label="Mes anterior" disabled={!from||from<='0100-01-01'} onClick={()=>shiftMonth(-1)}>‹</button>
          <button onClick={activateAutoRange}>Mes actual</button>
          <button aria-label="Mes siguiente" disabled={!from||from.slice(0,7)>=today().slice(0,7)} onClick={()=>shiftMonth(1)}>›</button>
        </div>
      </div>
      <div className="coin-controls coin-options"><div role="group" aria-label="Origen de la compra">
        {([['both','Ambos'],['manual','Manual'],['robot','Robot']] as const).map(([id,label])=>
          <button key={id} aria-pressed={origin===id} onClick={()=>{setOrigin(id);setPage(1);}}>{label}</button>)}
      </div><span>Manual incluye compras protegidas por tramos y ventas en observación.</span></div>
      {environment!==account&&<p className="coin-warning">La cuenta de la barra superior sigue en {environmentName[account]}. Este análisis es independiente.</p>}
      {symbols?.environment===environment&&symbols.failed&&<p className="coin-warning">No se pudieron cargar las sugerencias históricas. Puedes escribir el par y buscarlo.</p>}
      {!valid&&<Alert>Completa ambas fechas y verifica que Desde sea anterior o igual a Hasta.</Alert>}
      {input&&!validSymbol&&<Alert>Escribe una moneda o un par con USDT.</Alert>}
    </section>
    {!symbol?<section className="coin-box"><h2>Elige una moneda para ver su rendimiento</h2>
      <p>Busca por símbolo o selecciona uno de los pares registrados en este entorno.</p>
      <div className="coin-pairs">{options.filter(p=>p.includes(input.trim().toUpperCase())).slice(0,24).map(pair=>
        <button key={pair} onClick={()=>select(pair)}><Icon name="chart" size={15}/>{pair}</button>)}</div>
    </section>:<>
      {key&&!response&&!paused&&<p role="status">Consultando movimientos…</p>}
      {response?.error&&<Alert>{response.error}</Alert>}
      {response?.data&&<CoinResults data={response.data} origin={origin} environment={environment} from={from} selectedDay={chartDay} onSelectedDayChange={setChartDay} history={history}/>}
      <section className="coin-box" aria-label="Seguimiento actual"><h2>Robots y tramos actuales · {symbol}</h2>
        <p>Todos los orígenes en {environmentName[environment]}, independientemente de las fechas. El P/L abierto se muestra aparte.</p>
        {!dashboard?<p>Consultando estado…</p>:!live.length&&!queued.length&&<p>Sin ejecuciones activas ni activaciones pendientes.</p>}
        <div className="coin-grid">{live.map(bot=><LivePosition key={bot.id} bot={bot}/>)}
          {queued.map(job=><article key={job.id}>Activación {job.status==='queued'?'en cola':'en preparación'} · {date(job.createdAt)}</article>)}
        </div>
        {!!response?.data?.activity.length&&<details>
          <summary>Actividad de tramos en las fechas seleccionadas ({response.data.activity.length})</summary>
          <p>Todos los orígenes. Se consultan los últimos {PROTECTION_ACTIVITY_LIMIT} avisos globales conservados por la aplicación.</p>
          {response.data.activity.map(entry=><p key={entry.id}>{date(new Date(entry.at).toISOString())} · {activityLabel(entry)} · {activityPrice(entry)}</p>)}
        </details>}
        {!!linked.length&&<details><summary>Configuraciones de robot ({linked.length})</summary>
          {linked.map(p=><p key={p.id}>#{p.sortOrder} · {p.config.loop?'Repetición':'Normal'} · {p.afterSale?'Espera venta manual':p.activationPending?'En cola':p.loopEnabled?'Repetición habilitada':p.activeRun?'Con ejecución':'Guardado'} · {p.config.capitalMode==='amount'?money(p.config.capital):p.config.capital+'% del saldo'} {p.loopError}</p>)}
        </details>}
      </section>
      {response?.data&&<CoinMovements data={response.data} onPage={setPage}/>}
    </>}
  </div>;
}

function LivePosition({bot}: {bot:Bot}){
  const status=botStatusSummary(bot),tiers=bot.stopProtection,next=nextProtectionTier(bot);
  const activeExit=bot.exitOrder&&['NEW','PARTIALLY_FILLED'].includes(bot.exitOrder.status);
  return <article>
    <strong>{coinSource(bot)==='robot'?bot.config.loop?'Robot de repetición':'Robot normal':bot.manualSaleWatch?'Venta en observación':'Compra manual'} · {status.label}</strong>
    <p>{status.detail}</p>
    <p>{bot.scheduledAt?'Inicio previsto '+date(bot.scheduledAt):'Creado '+date(bot.createdAt)} · {bot.buyCost?'Costo '+money(bot.buyCost):'Reserva '+money(bot.capitalReserved)}</p>
    {bot.averageBuyPrice&&<p>Compra media {precise(bot.averageBuyPrice)} · Precio {precise(bot.price)} USDT</p>}
    {bot.config.stopProtection&&<>
      <p>{bot.config.stopProtection.name} · Tramo alcanzado {(tiers?.reached??-1)+1} · Aplicado {activeExit&&tiers&&tiers.applied>=0?tiers.applied+1:'—'}</p>
      <p>{next?'Próximo tramo '+(next.index+1)+' en +'+next.tier.rise+'%':'Sin tramos siguientes'} {tiers?.paused||tiers?.userPaused?' · Seguimiento pausado':''}</p>
    </>}
    {bot.exitOrder&&<p>Salida {bot.exitOrder.status} · Stop {precise(bot.exitOrder.stopPrice)} · Vendido {precise(bot.exitOrder.executedQty)} de {precise(bot.exitOrder.origQty)}</p>}
    <LivePnl bot={bot}/>
  </article>;
}
