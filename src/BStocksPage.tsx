import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { scopedKey } from './profile-scope';
import type { BStock, BStockMetric, BStocksSnapshot } from '../shared/bstocks';
import type { RobotPresetView } from '../shared/types';
import { chileLocal, chileToUtc } from '../shared/schedule';
import { MARKET_SESSION_CLOSE } from '../shared/market-session';
import { buildRobotIndex, classification, compareBStockSortValues, createBStockFilterStore, formatBStockDataAge, hasAnyRobot, historyDistances, isValidBStockDays, isValidBStockThreshold, isValidBStockTime, visibleRetracement, type BStockFilterStore, type BStockFilters, type RobotKind } from '../shared/bstocks';
import { CoinLink } from './CoinLink';
import { displayNumber } from './format-number';
import { startVisualPolling } from './visual-polling';

type Data=BStocksSnapshot&{metrics:Record<string,BStockMetric>;paused:boolean;opening:string};
const validDays=isValidBStockDays;
const validThreshold=isValidBStockThreshold;
const validTime=isValidBStockTime;
const todayInChile=()=>chileLocal(new Date()).slice(0,10);
const browserFilterStorage={getItem:(key:string)=>window.localStorage.getItem(key),setItem:(key:string,value:string)=>window.localStorage.setItem(key,value)};
let filterStoreInstance:BStockFilterStore|undefined;
function bstockFilterStore():BStockFilterStore{
  return filterStoreInstance??=createBStockFilterStore(browserFilterStorage,scopedKey,todayInChile);
}
const number=displayNumber;
const percent=(v?:number)=>v===undefined?'—':`${v>0?'+':''}${v.toFixed(2)}%`;
function Percentage({value}:{value?:number}){return <span className={value===undefined||value===0?'neutral':value<0?'negative':'positive'}>{percent(value)}</span>;}
function Retracement({value,peakRise}:{value?:number;peakRise?:number}){
  return value===undefined?<span className="neutral">—</span>:<><span className={value>0?'negative':'neutral'}>{value.toFixed(2)}%</span><small>Subida máx. {percent(peakRise)}</small></>;
}
type SortKey='symbol'|'probability'|'retorno_1d'|'retorno_3d'|'sessionChange'|'sessionLowDistance'|'sessionRetracement'|'interval'|'intervalLowDistance'|'intervalRetracement'|'distance'|'price'|'redStreak'|'greenStreak'|'movimiento_fuerte_5d'|'volume'|'scheduled'|'now'|'repeat'|'at'|'athDistance'|'atlDistance';
export function BStocksPage({presets,busy,onEdit,onCreate,onPlay}:{presets:RobotPresetView[];busy:boolean;onEdit:(p:RobotPresetView)=>void;onCreate:(symbol:string,kind:'scheduled'|'now'|'repeat')=>void;onPlay:(p:RobotPresetView)=>Promise<void>}){
  const [loaded,setLoaded]=useState<{data:Data;days:string;from:string;to:string}>();
  const [error,setError]=useState(''),[filterError,setFilterError]=useState(''),[search,setSearch]=useState(''),[onlyEmpty,setOnlyEmpty]=useState(false);
  const [ordering,setOrdering]=useState<{key:SortKey;direction:1|-1}>({key:'symbol',direction:1});
  const [filtersStore]=useState(bstockFilterStore);
  const [initialFilters]=useState(()=>filtersStore.load());
  const [applied,setApplied]=useState<BStockFilters>(initialFilters.filters),[draft,setDraft]=useState(applied);
  const [storageUnavailable,setStorageUnavailable]=useState(initialFilters.storageUnavailable);
  const [nowTick,setNowTick]=useState(()=>Date.now());
  useEffect(()=>{const id=setInterval(()=>setNowTick(Date.now()),30000);return()=>clearInterval(id);},[]);
  const todayChile=todayInChile();
  const {days,day,start,end,now,peakThreshold}=applied;
  const threshold=Number(peakThreshold);
  const from=`${day}T${start}`,to=now?'':`${day}T${end}`;
  const data=loaded?.data,lowMatches=loaded?.days===days,intervalMatches=loaded?.from===from&&loaded?.to===to;
  useEffect(()=>{
    let alive=true,working=false;
    const params=new URLSearchParams({days,search});
    // A saved hour can fall in a daylight-saving transition on a different day.
    try{chileToUtc(from);if(to)chileToUtc(to);params.set('from',from);if(to)params.set('to',to);}catch{/* Load the listing without prices for this interval. */}
    const stopPolling=startVisualPolling({intervalMs:3000,initialDelayMs:200,run:async()=>{
      if(working)return true;
      working=true;
      try{
        const result=await api<Data>('/bstocks?'+params);
        if(alive){setLoaded({data:result,days,from,to});setError('');}return true;
      }catch(e){if(alive)setError((e as Error).message);return false;}
      finally{working=false;}
    }});
    return()=>{alive=false;stopPolling();};
  },[days,from,to,search]);
  function apply(){
    setFilterError('');
    try{
      const from=chileToUtc(`${draft.day}T${draft.start}`);
      if(!draft.now&&chileToUtc(`${draft.day}T${draft.end}`)<=from)throw new Error('El fin del intervalo debe ser posterior al inicio.');
    }catch(e){setFilterError((e as Error).message);return;}
    // The valid draft applies even when persisting fails; the store keeps it in memory for this tab.
    setStorageUnavailable(!filtersStore.save(draft));
    setApplied(draft);
  }
  const robotIndex=useMemo(()=>buildRobotIndex(presets),[presets]);
  function matchingRobots(symbol:string,kind:RobotKind){
    return robotIndex.get(symbol)?.[kind]??[];
  }
  function sortValue(row:BStock):string|number|undefined{
    const key=ordering.key,metric=data?.metrics[row.symbol],stats=metric?.stats,c=intervalMatches?metric?.comparison:undefined;
    if(key==='symbol')return row.symbol;
    if(key==='scheduled'||key==='now'||key==='repeat')return robotIndex.get(row.symbol)?.[key].length??0;
    if(key==='interval')return c?.returnPercent;
    if(key==='intervalLowDistance')return c?.lowDistance;
    if(key==='intervalRetracement')return visibleRetracement(c?.peakRise,c?.retracement,threshold);
    if(key==='sessionChange')return metric?.session?.returnPercent;
    if(key==='sessionLowDistance')return metric?.session?.lowDistance;
    if(key==='sessionRetracement')return visibleRetracement(metric?.session?.peakRise,metric?.session?.retracement,threshold);
    if(key==='price')return metric?.price??stats?.price;
    if(!lowMatches&&key==='distance')return undefined;
    if(key==='at')return metric?.priceAt?Date.parse(metric.priceAt):undefined;
    if(key==='athDistance'||key==='atlDistance'){
      const extremes=historyDistances(metric?.historical,metric?.price??stats?.price);
      return key==='athDistance'?extremes?.highDistance:extremes?.lowDistance;
    }
    const value=stats?.[key];return typeof value==='boolean'?Number(value):value;
  }
  const rows=(data?.rows.filter(row=>(row.symbol+' '+row.name).toLowerCase().includes(search.toLowerCase())&&(!onlyEmpty||!hasAnyRobot(robotIndex.get(row.symbol))))??[]).sort((a,b)=>{
    // Missing readings always stay at the bottom, in either direction.
    return compareBStockSortValues(sortValue(a),sortValue(b),ordering.direction)||a.symbol.localeCompare(b.symbol);
  });
  function sortButton(key:SortKey,label:string){
    const active=ordering.key===key;
    return <button type="button" className={`bstocks-sort${active?' selected':''}`} aria-label={`Ordenar por ${label}`} title={active?`Orden ${ordering.direction===1?'ascendente':'descendente'}. Pulsa para invertir.`:'Pulsa para ordenar'} onClick={()=>setOrdering(previous=>({key,direction:previous.key===key?(previous.direction===1?-1:1):key==='symbol'?1:-1}))}>{label}<span aria-hidden="true">{active?(ordering.direction===1?' ↑':' ↓'):' ↕'}</span></button>;
  }
  function header(key:SortKey,label:string,secondary?:{key:SortKey;label:string},column?:string){
    const active=ordering.key===key||ordering.key===secondary?.key;
    return <th scope="col" data-column={column??String(key)} aria-sort={active?(ordering.direction===1?'ascending':'descending'):'none'}>{sortButton(key,label)}{secondary&&<div className="bstocks-sort-secondary">{sortButton(secondary.key,secondary.label)}</div>}</th>;
  }
  function historicalCell(metric:BStockMetric|undefined,kind:'high'|'low'){
    const history=metric?.historical,price=metric?.price??metric?.stats?.price,extremes=historyDistances(history,price);
    const title=history?`Historial del par en Binance desde ${new Date(history.firstOpen).toISOString().slice(0,10)}. Última lectura: ${new Date(history.at).toLocaleString('es-CL',{timeZone:'America/Santiago'})}. Distancia = (precio actual / extremo − 1) × 100.`:undefined;
    return <td data-column={kind==='high'?'athDistance':'atlDistance'} className={`bstock-historical bstock-historical-${kind}`} title={title}>
      {extremes?<><Percentage value={kind==='high'?extremes.highDistance:extremes.lowDistance}/><small>Desde {new Date(history!.firstOpen).toISOString().slice(0,10)}</small>{price===undefined&&<small>Esperando precio actual…</small>}{metric?.historyPending&&<small>Actualizando histórico…</small>}</>:<small>{metric?.historyError?'Histórico no disponible':data?.paused?'Histórico en pausa':'Calculando histórico…'}</small>}
      {metric?.historyError&&<small className="negative" role="status">{metric.historyError}. Se reintentará.</small>}
    </td>;
  }
  function robots(symbol:string,kind:'scheduled'|'now'|'repeat'){
    const list=matchingRobots(symbol,kind);
    return <div className="bstock-robots">{list.map(p=><div key={p.id}><button onClick={()=>onEdit(p)}>{p.environment} · #{p.sortOrder}{p.afterSale?' ? Esperando venta':p.activeRun?' · Activo':p.activationPending?' · En cola':''}</button><button disabled={busy||p.canPlay===false||!!p.activeRun||p.activationPending} onClick={()=>void onPlay(p)}>Iniciar</button></div>)}{!list.length&&<small>Sin robot</small>}<button onClick={()=>onCreate(symbol,kind)}>+ Configurar</button></div>;
  }
  return <><div className="page-heading"><div><div className="eyebrow">EXPLORAR MERCADOS</div><h1>bStocks</h1><p>Acciones tokenizadas de Binance · pares USDT, incluidos los que aún no tienen robot.</p></div></div>
    <section className="bstocks-controls">
      <label>Buscar<input value={search} onChange={e=>setSearch(e.target.value)} maxLength={100} placeholder="Símbolo o empresa"/></label>
      <label>Días para el mínimo<input type="number" min="1" max="90" value={draft.days} onChange={e=>setDraft({...draft,days:e.target.value})}/></label>
      <label>Subida mínima para retroceso (%)<input type="number" min="0" step="any" value={draft.peakThreshold} onChange={e=>setDraft({...draft,peakThreshold:e.target.value})}/></label>
      <label><input type="checkbox" checked={onlyEmpty} onChange={e=>setOnlyEmpty(e.target.checked)}/> Solo sin robot</label>
      <label>Día (Chile)<input type="date" value={draft.day} onChange={e=>setDraft({...draft,day:e.target.value})}/></label>
      <label>Desde<input type="time" value={draft.start} onChange={e=>setDraft({...draft,start:e.target.value})}/></label>
      <label><input type="checkbox" checked={draft.now} onChange={e=>setDraft({...draft,now:e.target.checked})}/> Hasta ahora</label>
      {!draft.now&&<label>Hasta<input type="time" value={draft.end} onChange={e=>setDraft({...draft,end:e.target.value})}/></label>}
      <button className="button secondary" disabled={!validDays(draft.days)||!validThreshold(draft.peakThreshold)||!draft.day||!validTime(draft.start)||!draft.now&&!validTime(draft.end)} onClick={apply}>Aplicar</button>
    </section>
    {storageUnavailable&&<p role="status" className="hint">Filtros aplicados solo en esta pestaña</p>}
    {(filterError||error)&&<p role="alert" className="alert">{filterError||error}</p>}{data?.warning&&<p role="status" className="hint">Catálogo conservado: {data.warning}</p>}{data?.paused&&<p role="status">Estadísticas en pausa por prioridad de ejecución.</p>}
    <p className="hint">{rows.length} pares · Catálogo: {data?.at?new Date(data.at).toLocaleString('es-CL',{timeZone:'America/Santiago'}):'Consultando…'} · Renovación cada 24 horas mientras el servicio esté encendido. Estadísticas cada minuto, en cola.</p>
    <p className="hint">Mínimo de días corridos hasta ahora. Rachas de sesiones cerradas; no excluyen festivos. Probabilidad heurística de alcanzar +1,5%, según las reglas existentes; sin calibración estadística. El intervalo usa la apertura del minuto elegido o el último precio con «Hasta ahora». Si el intervalo coincide con la sesión de hoy, ambos usan la misma lectura. Excluye comisiones.</p>
    <p className="hint">Máximo y mínimo históricos del par USDT desde su primera vela disponible en Binance. Se guardan y actualizan cada hora, en una cola independiente. Al máximo indica cuánto está por debajo; al mínimo, cuánto está por encima. No incluyen cotizaciones de la acción anteriores a su listado en Binance.</p>
    <p className="hint">El retroceso mide cuánto se devolvió de la subida desde el inicio hasta el máximo. Solo se muestra si esa subida supera el {number(threshold)} %. Un 100 % indica que el precio volvió al inicio.</p>
    <p className="hint">Intervalo aplicado (Chile): {from.replace('T',' ')} → {to?to.replace('T',' '):'ahora'}.</p>
    <p className="hint">Si «Hasta ahora» está marcado, el intervalo conserva la fecha y hora iniciales aplicadas aunque pase medianoche en Chile; para medir desde hoy elige el nuevo día y vuelve a aplicar. Los intervalos con hora de fin explícita no cambian al pasar medianoche.</p>
    {applied.now&&todayChile!==applied.day&&<p role="status" className="hint">«Hasta ahora» conserva su fecha inicial ({applied.day}), aunque hoy en Chile es {todayChile}. Vuelve a aplicar el nuevo día para empezar desde hoy.</p>}
    <p className="bstocks-session-hours"><strong>Horario de sesión (Chile)</strong> {data?.opening? `${data.opening}–${MARKET_SESSION_CLOSE} · lunes a viernes`:'Consultando…'}</p>
    <div className="bstocks-table" role="region" aria-label="Estadísticas y robots bStocks" tabIndex={0}><table><thead><tr className="bstocks-group-row">
      <th scope="colgroup" colSpan={4}>Resumen</th><th scope="colgroup" colSpan={3}>Sesión</th><th scope="colgroup" colSpan={3}>Intervalo seleccionado</th><th scope="colgroup" colSpan={3}>Máximos y mínimos</th><th scope="colgroup" colSpan={4}>Precio, rachas y volumen</th><th scope="colgroup" colSpan={3}>Robots</th><th scope="colgroup">Actualización</th>
    </tr><tr>
      {header('symbol','bStock')}{header('probability','Probabilidad')}{header('retorno_1d','Retorno 1 día')}{header('retorno_3d','Retorno 3 días')}{header('sessionChange','Sesión')}{header('sessionLowDistance','Al mínimo de sesión')}{header('sessionRetracement','Retroceso de sesión')}{header('interval','Cambio intervalo')}{header('intervalLowDistance','Al mínimo del intervalo')}{header('intervalRetracement','Retroceso del intervalo')}{header('distance',`Al mínimo (${days} días)`)}{header('athDistance','Al máximo histórico')}{header('atlDistance','Al mínimo histórico')}{header('price','Precio USDT')}{header('redStreak','Racha roja',{key:'greenStreak',label:'Racha verde'},'streak')}{header('movimiento_fuerte_5d','Mov. fuerte 5 días')}{header('volume','Volumen 24h USDT')}{header('scheduled','Programado')}{header('now','Ahora')}{header('repeat','Repetición')}{header('at','Actualización')}
    </tr></thead><tbody>{rows.map(row=>{const metric=data?.metrics[row.symbol],s=metric?.stats,session=metric?.session,c=intervalMatches?metric?.comparison:undefined;const dataAge=metric?.priceAt?formatBStockDataAge(metric.priceAt,nowTick):undefined;const sessionNote=!session?(metric?.sessionState==='error'?<small className="negative" role="status">{metric.sessionError??'Error del proveedor'}</small>:metric?.sessionState==='out-of-session'?<small>Sesión sin actividad</small>:metric?.sessionState==='paused'?<small>Estadísticas en pausa</small>:<small>Calculando sesión…</small>):undefined;return <tr key={row.symbol}>
      <th scope="row" data-column="symbol"><strong><CoinLink symbol={row.symbol}/></strong><small>{row.name}</small><small>{row.status}</small></th>
      <td data-column="probability" className="bstock-probability">{s?.probability===undefined?<><span>—</span><small>{s?.probabilityReason??(metric?.error?'No disponible':'Calculando…')}</small></>:<span className={`probability-value probability-${s.probability>=80?'very-favorable':s.probability>=72?'favorable':s.probability>=60?'normal':'weak'}`} title={`Estimación heurística de alcanzar +1,5%. Retorno anterior: ${percent(s.retorno_1d)}. Retorno de 3 sesiones: ${percent(s.retorno_3d)}. Racha roja: ${s.redStreak}. Mov. fuerte 5 sesiones: ${s.movimiento_fuerte_5d?'Sí':'No'}.`} tabIndex={0}>{s.probability}%<small>{classification(s.probability)}</small></span>}</td>
      <td data-column="retorno_1d"><Percentage value={s?.retorno_1d}/></td><td data-column="retorno_3d"><Percentage value={s?.retorno_3d}/></td>
      <td data-column="sessionChange" title={session?`${number(session.fromPrice)} → ${number(session.toPrice)} USDT`:undefined}><Percentage value={session?.returnPercent}/>{sessionNote}</td>
      <td data-column="sessionLowDistance"><Percentage value={session?.lowDistance}/></td>
      <td data-column="sessionRetracement" className="bstock-session-retracement"><Retracement value={visibleRetracement(session?.peakRise,session?.retracement,threshold)} peakRise={session?.peakRise}/></td>
      <td data-column="interval" className="bstock-comparison">{intervalMatches?<><span title={c?`${c.fromAt} (${number(c.fromPrice)}) → ${c.toAt} (${number(c.toPrice)})`:undefined}><Percentage value={c?.returnPercent}/></span>{metric?.comparisonPending&&<small>Calculando intervalo…</small>}{metric?.comparisonError&&<small className="negative" role="status">{metric.comparisonError}</small>}{c&&<small>{number(c.fromPrice)} → {number(c.toPrice)} USDT</small>}</>:<><span className="neutral">—</span><small>Esperando intervalo aplicado…</small></>}</td>
      <td data-column="intervalLowDistance" className="bstock-interval-low">{intervalMatches?<Percentage value={c?.lowDistance}/>:<><span className="neutral">—</span><small>Esperando intervalo aplicado…</small></>}</td>
      <td data-column="intervalRetracement" className="bstock-interval-retracement">{intervalMatches?<Retracement value={visibleRetracement(c?.peakRise,c?.retracement,threshold)} peakRise={c?.peakRise}/>:<><span className="neutral">—</span><small>Esperando intervalo aplicado…</small></>}</td>
      <td data-column="distance">{lowMatches?<><Percentage value={s?.distance}/>{metric?.lowPending&&s?.low===undefined&&<small>Calculando mínimo…</small>}{metric?.lowError&&<small role="status">{metric.lowError}</small>}{s?.warning&&<small>{s.warning}</small>}</>:<><span className="neutral">—</span><small>Esperando mínimo de {days} días…</small></>}</td>{historicalCell(metric,'high')}{historicalCell(metric,'low')}<td data-column="price">{number(metric?.price??s?.price)}</td>
      <td data-column="streak">{s?<span className={s.redStreak?'negative':s.greenStreak?'positive':'neutral'}>{s.redStreak?`${s.redStreak} rojas`:`${s.greenStreak} verdes`}{s.streakComplete?'':' o más'}</span>:'—'}</td>
      <td data-column="movimiento_fuerte_5d">{s?.movimiento_fuerte_5d===undefined?'—':s.movimiento_fuerte_5d?'Sí':'No'}<small>Al menos ±4% en una sesión</small></td><td data-column="volume">{number(s?.volume)}</td>
      <td data-column="scheduled">{robots(row.symbol,'scheduled')}</td><td data-column="now">{robots(row.symbol,'now')}</td><td data-column="repeat">{robots(row.symbol,'repeat')}</td>
      <td data-column="at" className="bstock-at">{metric?.priceAt?<><span className="bstock-time">{new Date(metric.priceAt).toLocaleTimeString('es-CL',{timeZone:'America/Santiago',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})}</span>{dataAge&&<small>{dataAge}</small>}</>:<small>Pendiente</small>}{metric?.pending&&<small>Actualizando…</small>}{metric?.error&&<small role="status">{metric.error}</small>}</td>
    </tr>;})}</tbody></table></div>{data&&!rows.length&&<p>No hay bStocks para estos filtros.</p>}</>;
}
