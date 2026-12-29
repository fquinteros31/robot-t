import {useEffect,useId,useState} from 'react';
import Decimal from 'decimal.js';
import type {Bot,Environment,ExternalSaleSource,Order} from '../shared/types';
import {normalizeSymbol} from '../shared/symbol';
import {api} from './api';
import {startVisualPolling} from './visual-polling';
import {mergeDescribedBy} from './NumericInput';

interface Sources {positions:Bot[];buys:{orderId:number;time:number;quantity:string;netQuantity?:string;cost:string}[];exits:Order[];}
export function RepeatSaleSourceFields({symbol,environment,positionId,external,onChange,onExternalChange,disabled,describedBy,invalid}:{symbol:string;environment:Environment;positionId:string;external?:ExternalSaleSource|null;onChange:(id:string)=>void;onExternalChange:(source:ExternalSaleSource|null)=>void;disabled?:boolean;describedBy?:string;invalid?:boolean}){
  const uid=useId().replace(/[^A-Za-z0-9_-]/g,''),loadErrorId=`${uid}-repeat-sale-load-error`;
  const [sources,setSources]=useState<Sources>({positions:[],buys:[],exits:[]}),[error,setError]=useState(''),[loaded,setLoaded]=useState(false);
  const pair=normalizeSymbol(symbol);
  useEffect(()=>{
    let alive=true,reading=false;setSources({positions:[],buys:[],exits:[]});setLoaded(false);setError('');
    if(!/^[A-Z0-9]+USDT$/.test(pair))return;
    async function read():Promise<boolean>{
      if(reading)return true;reading=true;
      try{
        let data:Sources,warning='';
        try{
          data=await api<Sources>('/after-sale/sources?environment='+environment+'&symbol='+encodeURIComponent(pair));
          if(!Array.isArray(data.positions)||!Array.isArray(data.buys)||!Array.isArray(data.exits))throw new Error('La API todavía no ofrece la consulta directa');
        }catch{
          // Keep the existing selector usable while the updated API awaits a safe restart.
          const positions=await api<Bot[]>('/stop-protection/positions');
          data={positions:positions.filter(p=>p.manualPosition&&p.environment===environment&&p.config.symbol===pair&&p.exitOrder&&['NEW','PARTIALLY_FILLED'].includes(p.exitOrder.status)),buys:[],exits:[]};
          warning='La consulta directa de Binance no está disponible en la API actual. Mientras se carga la actualización solo se muestran posiciones ya incorporadas.';
        }
        if(alive){setSources(data);setLoaded(true);setError(warning);}
        return true;
      }catch(error){if(alive)setError((error as Error).message);return false;}finally{reading=false;}
    }
    const stop=startVisualPolling({intervalMs:10000,run:read});return()=>{alive=false;stop();};
  },[pair,environment]);
  const positions=sources.positions.filter(p=>p.config.sellPercent===100),buy=external?sources.buys.find(b=>b.orderId===external.buyOrderId):undefined,exit=external?sources.exits.find(o=>o.orderId===external.exitOrderId):undefined;
  const extra=buy?.netQuantity&&exit?Decimal.max(0,new Decimal(exit.origQty).sub(buy.netQuantity)).toFixed():undefined;
  const describedByAll=mergeDescribedBy(describedBy,error?loadErrorId:undefined);
  // El error de grupo afterSale marca solo el control al que falta el dato:
  // la compra manual (select principal) o la venta protectora (select externo).
  const sourceInvalid=!!invalid&&!positionId&&!external?.buyOrderId;
  const exitInvalid=!!invalid&&!!external&&!external.exitOrderId;
  return <div className="repeat-sale-source">
    <label className="field">Compra manual cuya venta inicia la repetición<select data-field="afterSale" aria-invalid={sourceInvalid} aria-describedby={describedByAll} value={positionId||(external?'buy:'+external.buyOrderId:'')} disabled={disabled} required onChange={e=>{
      if(e.target.value.startsWith('buy:')){onChange('');onExternalChange({buyOrderId:Number(e.target.value.slice(4)),exitOrderId:sources.exits.length===1?sources.exits[0].orderId:0});}
      else{onExternalChange(null);onChange(e.target.value);}
    }}><option value="">Selecciona una compra de Binance o en seguimiento</option>
      {positionId&&!positions.some(p=>p.id===positionId)&&<option value={positionId}>Posición guardada: ya no está abierta en esta moneda y cuenta</option>}
      {external&&!buy&&<option value={'buy:'+external.buyOrderId}>Compra guardada #{external.buyOrderId} · se verificará al iniciar</option>}
      {!!positions.length&&<optgroup label="Posiciones ya incorporadas">{positions.map(p=><option key={p.id} value={p.id}>{pair} · compra #{p.entryOrder?.orderId} · stop #{p.exitOrder?.orderId} · {p.manualSaleWatch?'Observación de venta':'Protección por tramos'}</option>)}</optgroup>}
      {!!sources.buys.length&&<optgroup label="Compras de Binance sin incorporar">{sources.buys.map(b=><option key={b.orderId} value={'buy:'+b.orderId}>{pair} · compra #{b.orderId} · {new Date(b.time).toLocaleString('es-CL',{timeZone:'America/Santiago'})} · {b.quantity} · {Number(b.cost).toFixed(2)} USDT</option>)}</optgroup>}
    </select></label>
    {external&&<><label className="field">Venta protectora existente en Binance<select data-field="afterSaleExitOrder" aria-invalid={exitInvalid} aria-describedby={describedByAll} required value={external.exitOrderId||''} disabled={disabled} onChange={e=>onExternalChange({...external,exitOrderId:Number(e.target.value),acceptExistingQuantity:false})}><option value="">Selecciona el stop que venderá esta compra</option>{external.exitOrderId&&!exit&&<option value={external.exitOrderId}>Venta guardada #{external.exitOrderId} · se verificará al iniciar</option>}{sources.exits.map(o=><option key={o.orderId} value={o.orderId}>#{o.orderId} · {o.origQty} · {o.trailingDelta?'Trailing '+o.trailingDelta/100+'%':'Stop '+o.stopPrice}</option>)}</select></label>
      <p className="hint">Solo observará esta venta. No necesita perfil de Asegurar tramos y no creará, cancelará ni reemplazará órdenes. Si cancelas el stop, no se iniciará una compra.</p>
      {extra&&Number(extra)>0&&<label className="checkbox"><input type="checkbox" data-field="afterSaleAcceptQuantity" aria-describedby={describedByAll} required disabled={disabled} checked={!!external.acceptExistingQuantity} onChange={e=>onExternalChange({...external,acceptExistingQuantity:e.target.checked})}/>Acepto incluir {extra} de saldo adicional del stop. Solo se admite una diferencia menor a un paso de cantidad por comisión o redondeo.</label>}
      {loaded&&!sources.exits.length&&<p className="hint">No se encontraron stops individuales abiertos disponibles de esta moneda y cuenta.</p>}
    </>}
    <p className="hint">Play o Guardar y ejecutar espera la venta completa. Si la compra vinculada ya se vendió y no queda otra compra manual en seguimiento, inicia como Ahora. La compra manual no cuenta en el límite de compras del robot.</p>
    {loaded&&!positions.length&&!sources.buys.length&&<p className="hint">No hay compras disponibles de {pair} en esta cuenta. No es necesario agregarlas a Asegurar tramos.</p>}
    {error&&<p id={loadErrorId} className="hint" role="status">No se pudieron consultar las compras y ventas de Binance: {error}</p>}
  </div>;
}
