import type { Bot } from './types';
import { isRepeatAttemptRestart } from './history';
export type BotAlert='scheduled'|'entry'|'trailing'|'partial'|'buy'|'protected'|'sell'|'cancelled'|'error';
export const alertLabels:Record<BotAlert,string>={scheduled:'Robot programado',entry:'Entrada aceptada',trailing:'Trailing de entrada activado',partial:'Compra parcial confirmada',buy:'Compra completa confirmada',protected:'Salida de protección aceptada',sell:'Venta completa confirmada',cancelled:'Robot cancelado',error:'Robot requiere atención'};
export function botAlerts(before:Bot|undefined,after:Bot):BotAlert[]{
  const events:BotAlert[]=[];
  if(!before&&after.status==='SCHEDULED')events.push('scheduled');
  if(after.entryOrder&&!before?.entryOrder)events.push('entry');
  if(after.entryTrackingAt&&!before?.entryTrackingAt)events.push('trailing');
  if(after.entryOrder?.status==='PARTIALLY_FILLED'&&before?.entryOrder?.status!=='PARTIALLY_FILLED')events.push('partial');
  if(after.entryOrder?.status==='FILLED'&&before?.entryOrder?.status!=='FILLED')events.push('buy');
  if(after.exitOrder&&!before?.exitOrder)events.push('protected');
  if(after.status==='COMPLETED'&&before?.status!=='COMPLETED')events.push('sell');
  if(after.status==='CANCELLED'&&before?.status!=='CANCELLED'&&!isRepeatAttemptRestart(after))events.push('cancelled');
  if(after.error&&after.error!==before?.error&&!isRepeatAttemptRestart(after))events.push('error');
  return events;
}
