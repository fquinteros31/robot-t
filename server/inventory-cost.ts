import Decimal from 'decimal.js';
import type { AccountTrade } from '../shared/types';

// Moving average of the remaining inventory, including base/USDT buy fees.
// Reconcile against the wallet: transfers, conversions and other pairs can
// make a USDT-only history insufficient. Do not report a fabricated gain.
export function inventoryCost(asset:string,quantity:string,trades:AccountTrade[],complete:boolean){
  if(!complete)return {note:'Historial extenso o incompleto; costo no disponible'};
  let qty=new Decimal(0),cost=new Decimal(0),otherFees=false;
  for(const trade of [...trades].sort((a,b)=>a.time-b.time||a.id-b.id)){
    if(typeof trade.isBuyer!=='boolean')return {note:'Historial sin dirección de compra/venta'};
    const fee=new Decimal(trade.commission);
    if(fee.gt(0)&&trade.commissionAsset!==asset&&trade.commissionAsset!=='USDT')otherFees=true;
    if(trade.isBuyer){
      const received=new Decimal(trade.qty).sub(trade.commissionAsset===asset?fee:0);
      if(received.lte(0))return {note:'Historial con cantidades inconsistentes'};
      qty=qty.add(received);cost=cost.add(trade.quoteQty).add(trade.commissionAsset==='USDT'?fee:0);
    }else{
      const removed=new Decimal(trade.qty).add(trade.commissionAsset===asset?fee:0);
      if(removed.gt(qty))return {note:'El historial USDT no explica las ventas; costo no disponible'};
      cost=qty.gt(0)?cost.mul(qty.sub(removed)).div(qty):new Decimal(0);qty=qty.sub(removed);
    }
  }
  if(qty.lte(0)||!qty.eq(quantity))return {note:'Saldo no conciliado con compras USDT: puede incluir transferencias, conversiones u otros pares'};
  return {cost:cost.toFixed(),averageCost:cost.div(qty).toFixed(),note:otherFees?'Estimado; excluye comisiones pagadas en otros activos':'Estimado según historial USDT y costo promedio'};
}
