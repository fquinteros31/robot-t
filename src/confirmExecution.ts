import type {RobotPreset} from '../shared/types';
import Decimal from 'decimal.js';
import type { ActivationProposal, ActivationSelection } from '../shared/activations';
import { api } from './api';

type ConfirmationRow=Pick<RobotPreset,'config'|'environment'|'afterSalePositionId'|'afterSaleExternal'>;

export async function prepareAndConfirmActivation(selection:ActivationSelection):Promise<string|null|undefined>{
  if(!Object.keys(selection.confirmedReal??{}).length)return undefined;
  const proposal=await api<ActivationProposal>('/activations/prepare',selection);
  const rows=proposal?.rows;
  if(!proposal?.id||!Array.isArray(rows)||rows.length!==selection.ids.length||
    selection.ids.some(id=>!rows.some(row=>row.id===id))||
    Object.entries(selection.confirmedReal??{}).some(([id,version])=>
      !rows.some(row=>row.id===id&&row.environment==='real'&&row.updatedAt===version&&!!row.config))){
    throw new Error('No se pudo comprobar la propuesta de activación.');
  }
  const approved=confirmExecution(rows,selection.retryNow,false,proposal);
  return approved?proposal.id:null;
}

export function confirmExecution(rows:ConfirmationRow[],retry=false,afterSale=false,proposal?:ActivationProposal){
  const real=rows.filter(row=>row.environment==='real');
  if(!real.length)return true;
  const fixed=real.filter(row=>row.config.capitalMode==='amount');
  const total=fixed.reduce((sum,row)=>sum.plus(row.config.capital),new Decimal(0));
  const actualReal=proposal?.rows.filter(row=>row.environment==='real');
  const details=real.map(({config:c,afterSalePositionId,afterSaleExternal},index)=>{
    const actual=actualReal?.[index];
    const start=actual?.linkedSaleAlreadyCompleted?'La compra vinculada ya se vendió. El robot iniciará ahora.':
      retry?'Reintentar ahora':afterSale||actual?.effectiveStart==='afterSale'||afterSalePositionId||afterSaleExternal?'Al confirmar la venta completa':c.scheduledLocal?c.scheduledLocal+' Chile':'Ahora';
    return c.symbol+' · '+c.capital+(c.capitalMode==='amount'?' USDT':' %')+' · '+start+
      (c.loop?' · '+(c.loopMaxBuys?c.loopMaxBuys+' compras como máximo':'Repetición sin límite de compras'):'')+
      (c.capitalFallbackPercent?' · Respaldo '+c.capitalFallbackPercent+' %':'');
  });
  return window.confirm([
    'Binance REAL · '+real.length+' de '+rows.length+' robots con dinero real',
    proposal?.account?'Cuenta '+proposal.account:'',
    proposal?.maxStartTime?'Hora máxima de inicio · '+proposal.maxStartTime+' Chile':'',
    ...details,
    fixed.length?'Monto fijo solicitado por ronda · '+total.toFixed()+' USDT':'',
    real.length>fixed.length?'Los porcentajes se calculan al ejecutar y se suman aparte.':'',
    '¿Confirmas la activación?'
  ].filter(Boolean).join('\n'));
}
