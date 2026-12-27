import { useEffect, useState } from 'react';
import { UNPROTECTED_MIN_USDT, type UnprotectedHolding, type UnprotectedSnapshot } from '../shared/stop-protection';
import type { Environment } from '../shared/types';
import { api } from './api';
import { CoinLink } from './CoinLink';
import { displayQuantity, displayUsdt } from './format-number';
import { startVisualPolling } from './visual-polling';

export function UnprotectedSpotHoldings({environment,canProtect,onProtect}:{environment:Environment;canProtect:boolean;onProtect:(holding:UnprotectedHolding)=>void}){
  const [loaded,setLoaded]=useState<{environment:Environment;data:UnprotectedSnapshot}>();
  const [error,setError]=useState('');
  const data=loaded?.environment===environment?loaded.data:undefined;
  useEffect(()=>{
    let alive=true,reading=false,refresh=true;
    setError('');
    const stopPolling=startVisualPolling({intervalMs:5000,run:async()=>{
      if(reading)return true;
      reading=true;
      try{
        const data=await api<UnprotectedSnapshot>('/stop-protection/unprotected?environment='+environment+(refresh?'&refresh=true':''));
        refresh=false;
        if(alive){setLoaded({environment,data});setError('');}return true;
      }catch(reason){if(alive)setError((reason as Error).message);return false;}
      finally{reading=false;}
    }});
    return()=>{alive=false;stopPolling();};
  },[environment]);
  return <section className="settings-card unprotected-spot" aria-labelledby="unprotected-spot-title">
    <h2 id="unprotected-spot-title">Saldos Spot sin tramos configurados</h2>
    <p className="hint">Muestra los saldos sin tramos que superan {UNPROTECTED_MIN_USDT} USDT en la cuenta seleccionada, incluidos los que ya tienen un stop. Se revisan al abrir esta pantalla y cada minuto mientras esté abierta.</p>
    {(error||data?.error)&&<p role="status" className="hint">No se pudo actualizar la revisión. {error||data?.error}</p>}
    {data?.paused&&<p role="status" className="hint">Revisión en pausa por prioridad de ejecución.</p>}
    {data?.unverified!==undefined&&data.unverified>0&&<p role="status" className="hint">Quedaron {data.unverified} pares sin verificar por errores al consultar precios u órdenes.</p>}
    {data?.at&&<p className="hint">Última revisión terminada {new Date(data.at).toLocaleString('es-CL',{timeZone:'America/Santiago'})}</p>}
    {!data?.paused&&(data?.pending||!data?.at&&!error&&!data?.error)&&<p role="status">{data?.progress?`Monedas revisadas ${data.progress.checked} de ${data.progress.total}…`:'Revisando saldos…'}</p>}
    {data?.rows.length?<div className="presets-scroll" role="region" aria-label="Saldos Spot sin tramos configurados">
      <table className="stop-table unprotected-spot-table"><thead><tr><th scope="col">Moneda</th><th scope="col">Cantidad sin tramos</th><th scope="col">Valor sin tramos</th><th scope="col">Stop en Binance</th><th scope="col">Acción</th></tr></thead>
        <tbody>{data.rows.map(row=><tr key={row.symbol}>
          <th scope="row"><CoinLink environment={environment} symbol={row.symbol}/></th>
          <td>{displayQuantity(row.withoutTiersQuantity)}</td><td>{displayUsdt(row.withoutTiersValue)} USDT</td><td>{row.hasStop?'Stop activo':'Sin stop'}</td>
          <td><button type="button" className="button secondary" disabled={!canProtect||!row.canLinkStop&&Number(row.free)<=0} onClick={()=>onProtect(row)}>Agregar tramos</button>{!row.canLinkStop&&Number(row.free)<=0&&<small>{row.hasStop?'Stop no vinculable desde la app':'Saldo bloqueado'}</small>}</td>
        </tr>)}</tbody>
      </table>
    </div>:data?.at&&!data.pending&&!data.progress&&!data.unverified&&<p className="hint">La última revisión no encontró saldos sin tramos sobre el umbral.</p>}
  </section>;
}
