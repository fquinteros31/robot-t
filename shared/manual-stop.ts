import Decimal from 'decimal.js';

export interface ManualStopInput {existingExitId?:number;initialStop?:string;initialStopPercent?:number;acceptExistingQuantity?:boolean;replaceExistingExit?:boolean;}
export function purchasePnlPercent(average:string,market:string):string{
  const buy=new Decimal(average),current=new Decimal(market);
  if(!buy.isFinite()||!current.isFinite()||buy.lte(0)||current.lte(0))throw new Error('Precio de compra o actual inválido');
  return current.div(buy).sub(1).mul(100).toFixed();
}
export function purchaseStopPrice(average:string,percent:number):string{
  const buy=new Decimal(average),gain=new Decimal(percent);
  if(!buy.isFinite()||buy.lte(0)||!gain.isFinite()||gain.lte(-100))throw new Error('El porcentaje del stop debe ser mayor que −100%');
  return buy.mul(gain.div(100).add(1)).toFixed();
}
export function validateInitialStop(level:string,market:string){
  const stop=new Decimal(level),current=new Decimal(market);
  if(!stop.isFinite()||stop.lte(0))throw new Error('Indica un precio de stop positivo');
  if(!current.isFinite()||current.lte(0))throw new Error('Precio actual no disponible');
  if(stop.gte(current))throw new Error('El stop fijo debe quedar por debajo del precio actual. Su porcentaje desde la compra debe ser menor que el P/L actual (sin comisiones).');
}
