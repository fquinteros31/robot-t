import { activationPending, type ActivationJob } from './activations';
import { isActiveRun, requiresPositionReview } from './execution-state';
import type { Bot, Environment } from './types';

export const ENVIRONMENT_LABELS:Record<Environment,string>={demo:'Prueba local',testnet:'Binance Testnet',real:'Binance Real'};
export const STATUS_LABELS={
  validating:'Validando',
  scheduled:'Programado',
  unconfirmed:'Orden enviada sin confirmar',
  partial:'Compra parcial',
  pendingProtection:'Protección pendiente',
  observing:'Solo observación',
  reviewExit:'Salida por revisar',
  stopping:'Detención solicitada',
} as const;
export type OperationalStatus=typeof STATUS_LABELS[keyof typeof STATUS_LABELS];
export const OPERATIONAL_STATUS_DETAILS:Record<OperationalStatus,{meaning:string;action:string}>={
  [STATUS_LABELS.validating]:{meaning:'Comprobando condiciones o preparando el envío; todavía no hay una compra confirmada.',action:'Esperar la validación o detener el robot'},
  [STATUS_LABELS.scheduled]:{meaning:'El inicio está registrado para la hora de Chile elegida.',action:'Esperar el inicio o detener la programación'},
  [STATUS_LABELS.unconfirmed]:{meaning:'La orden salió hacia Binance y falta confirmar su estado.',action:'Revisar Binance y no reenviar'},
  [STATUS_LABELS.partial]:{meaning:'Binance confirmó una compra parcial; falta conciliar el resto y la protección.',action:'Esperar conciliación o detener'},
  [STATUS_LABELS.pendingProtection]:{meaning:'La compra está confirmada y falta confirmar la venta de protección.',action:'Esperar confirmación de Binance'},
  [STATUS_LABELS.observing]:{meaning:'La salida está alojada en Binance y el robot no envía nuevas compras.',action:'Revisar la salida en Binance'},
  [STATUS_LABELS.reviewExit]:{meaning:'La salida fue cancelada o rechazada y la posición requiere revisión.',action:'Revisar y volver a proteger'},
  [STATUS_LABELS.stopping]:{meaning:'La detención se solicitó y falta confirmación de Binance.',action:'Reintentar detención'},
};
export type StatusTone='neutral'|'info'|'warning'|'danger'|'success';
export interface StatusSummary {
  label:string;
  detail:string;
  action:string;
  tone:StatusTone;
  alert:boolean;
  environment:Environment;
  environmentLabel:string;
  symbol:string;
  lastCheckedAt:string;
  canRetry:boolean;
  canStop:boolean;
}
export function latestTimestamp(...values:(string|undefined)[]){
  let latest='',time=-Infinity;
  for(const value of values){
    if(!value)continue;
    const parsed=Date.parse(value);
    if(Number.isFinite(parsed)&&parsed>time){time=parsed;latest=value;}
  }
  return latest;
}
export function botLastCheckedAt(bot:Bot){
  return latestTimestamp(bot.priceUpdatedAt,bot.entryPriceUpdatedAt,bot.updatedAt,bot.finishedAt,bot.createdAt);
}
export function canOfferRetry(bot?:Bot,context:{pending?:boolean;loopEnabled?:boolean;activeRun?:boolean;canPlay?:boolean}={}){
  if(context.pending||context.loopEnabled||context.activeRun||context.canPlay===false)return false;
  if(!bot)return true;
  if(isActiveRun(bot))return false;
  if(['SCHEDULED','CREATING','ENTRY_PENDING','ENTRY_PARTIALLY_FILLED','ENTRY_FILLED','EXIT_CREATING','MONITORING_ONLY','WAITING_SIGNAL','WAITING_START','WAITING_DROP'].includes(bot.status))return false;
  if(bot.entrySubmitted||bot.exitSubmitted||bot.entryOrder||bot.exitOrder||bot.buyCost)return false;
  return true;
}
function fallbackLabel(bot:Bot){
  switch(bot.status){
    case 'SCHEDULED':return STATUS_LABELS.scheduled;
    case 'SCHEDULE_MISSED':return 'Inicio omitido';
    case 'CREATING':return STATUS_LABELS.validating;
    case 'ENTRY_PENDING':return STATUS_LABELS.unconfirmed;
    case 'ENTRY_PARTIALLY_FILLED':return STATUS_LABELS.partial;
    case 'ENTRY_FILLED':return 'Compra confirmada';
    case 'EXIT_CREATING':return STATUS_LABELS.pendingProtection;
    case 'MONITORING_ONLY':return STATUS_LABELS.observing;
    case 'COMPLETED':return 'Finalizado';
    case 'ERROR':return 'Requiere atención';
    case 'CANCELLED':return 'Cancelado';
    case 'ATTEMPT_RESTARTED':return 'Reinicio de intento';
    case 'WAITING_SIGNAL':return 'Observando rebotes';
    case 'WAITING_START':return 'Esperando envío';
    case 'WAITING_DROP':return 'Esperando caída';
  }
}
export function botStatusSummary(bot:Bot):StatusSummary{
  const base={environment:bot.environment,environmentLabel:ENVIRONMENT_LABELS[bot.environment],symbol:bot.config.symbol,lastCheckedAt:botLastCheckedAt(bot)};
  const summary=(label:string,detail:string,action:string,tone:StatusTone,alert=true,canStop=isActiveRun(bot),canRetry=false):StatusSummary=>(
    {label,detail:bot.error&&!detail.includes(bot.error)?`${detail} ${bot.error}`:detail,action,tone,alert,...base,canStop,canRetry}
  );
  if(bot.userStopRequested&&!bot.tradingDisabled){
    return summary(STATUS_LABELS.stopping,bot.error??'Detención solicitada; nuevas compras desactivadas mientras Binance confirma.','Reintentar detención','warning',true,true);
  }
  if(requiresPositionReview(bot)){
    return summary(STATUS_LABELS.reviewExit,bot.error??'La salida terminó. Revisa la cantidad pendiente y confirma cómo protegerla.','Revisar y volver a proteger','danger',true,false);
  }
  if(bot.status==='SCHEDULED'){
    if(bot.preparation?.status==='checking')return summary(STATUS_LABELS.validating,'Comprobando condiciones de mercado antes del inicio programado.','Esperar la validación o detener','info',true,true);
    return summary(STATUS_LABELS.scheduled,`Inicio programado${bot.scheduledAt?` para ${bot.scheduledAt}`:''}.`,'Esperar el inicio o detener la programación','info',false,true);
  }
  if(bot.status==='CREATING')return summary(STATUS_LABELS.validating,'Validando y enviando la entrada a Binance.','Esperar la validación o detener','info',false,true);
  if(bot.status==='ENTRY_PARTIALLY_FILLED'||(bot.entryOrder?.status==='PARTIALLY_FILLED'&&Number(bot.entryOrder.executedQty)>0)){
    return summary(STATUS_LABELS.partial,bot.error??'Compra parcial confirmada; esperando conciliación y protección.','Esperar conciliación o detener','warning',true,true);
  }
  if(bot.entrySubmitted&&!bot.entryOrder&&!bot.buyCost){
    return summary(STATUS_LABELS.unconfirmed,bot.error??'Orden de compra enviada a Binance; falta confirmar su estado.','Revisar Binance y no reenviar','danger',true,true);
  }
  if(bot.status==='EXIT_CREATING'||bot.stopProtection?.pending||bot.stopProtection?.recovering){
    return summary(STATUS_LABELS.pendingProtection,bot.priceError??bot.error??'Protección pendiente de confirmación en Binance.','Esperar confirmación de protección','warning',true,true);
  }
  if((bot.buyCost||bot.entryOrder?.status==='FILLED')&&!bot.exitOrder&&!bot.exitSubmitted&&!bot.tradingDisabled){
    return summary(STATUS_LABELS.pendingProtection,bot.error??'Compra confirmada; esperando confirmar la venta de protección.','Esperar confirmación de protección','warning',true,true);
  }
  if(bot.exitSubmitted&&!bot.exitOrder){
    return summary(STATUS_LABELS.unconfirmed,bot.error??'Orden de venta enviada a Binance; falta confirmar su estado.','Revisar Binance y no reenviar','warning',true,true);
  }
  if(bot.status==='MONITORING_ONLY'&&bot.tradingDisabled){
    return summary(STATUS_LABELS.observing,bot.externalExit?'Venta externa vigilada en Binance; el robot no enviará otra venta.':'Salida alojada en Binance; el robot no envía nuevas compras.','Revisar la salida en Binance','neutral',false,false);
  }
  if(bot.status==='ENTRY_PENDING'){
    return summary(STATUS_LABELS.unconfirmed,'Orden de compra aceptada por Binance; esperando ejecución.','Revisar Binance y no reenviar','warning',true,true);
  }
  if(bot.status==='ERROR'&&hasUnsentEntryIntentSafe(bot)){
    return summary(STATUS_LABELS.validating,bot.error??'Entrada pendiente de verificación; no se enviará otra compra.','Esperar verificación o detener','danger',true,true);
  }
  if(bot.status==='ERROR'&&(bot.entrySubmitted||bot.exitSubmitted||bot.entryOrder||bot.exitOrder||bot.buyCost)){
    return summary(STATUS_LABELS.unconfirmed,bot.error??'Orden enviada a Binance; revisa su estado antes de continuar.','Revisar Binance y no reenviar','danger',true,true);
  }
  const label=fallbackLabel(bot);
  const detail=bot.error??(label==='Finalizado'?'Operación finalizada.':label==='Cancelado'?'Ejecución cancelada.':`Estado actual: ${label}.`);
  const alert=!['Programado','Finalizado','Cancelado','Reinicio de intento'].includes(label)&&!!bot.error;
  return summary(label,detail,bot.error?'Revisar estado antes de reintentar':'Esperar o revisar el estado',alert?'warning':'neutral',alert,isActiveRun(bot),false);
}
function hasUnsentEntryIntentSafe(bot:Bot){
  return !bot.tradingDisabled&&!bot.entrySubmitted&&!!bot.entryParams;
}
export function activationStatusSummary(job:ActivationJob):StatusSummary{
  const base={
    environment:job.environment,environmentLabel:ENVIRONMENT_LABELS[job.environment],symbol:job.symbol,
    lastCheckedAt:latestTimestamp(job.finishedAt,job.createdAt),canRetry:false,canStop:false,
  };
  const summary=(label:string,detail:string,action:string,tone:StatusTone,alert:boolean):StatusSummary=>({label,detail,action,tone,alert,...base});
  if(job.status==='queued')return summary('En cola',job.error??'Esperando turno para validar la activación.','Cancelar cola o esperar turno','info',!!job.error);
  if(job.status==='running')return summary(STATUS_LABELS.validating,'Validando la activación en Binance.','Esperar la validación','info',false);
  if(job.status==='completed')return summary('Activación procesada','La activación fue aceptada por el servicio.','Consultar el robot','success',false);
  if(job.status==='failed')return summary('No se pudo activar',job.error??'La activación falló antes de iniciar.','Revisar el motivo antes de reintentar','danger',true);
  if(job.status==='expired')return summary('Cancelado por hora máxima',job.error??'La activación no inició antes de la hora máxima.','Iniciar una nueva activación si corresponde','warning',true);
  return summary('Retirado de la cola',job.error??'La activación fue retirada antes de iniciar.','Revisar el robot','neutral',false);
}
export function activationStatusIsPending(job:ActivationJob){return activationPending(job);}
export function alertContextLine(summary:Pick<StatusSummary,'environmentLabel'|'symbol'|'lastCheckedAt'|'action'>,dateLabel:(value:string)=>string){
  return `Entorno: ${summary.environmentLabel} · Par: ${summary.symbol} · Última comprobación: ${summary.lastCheckedAt?dateLabel(summary.lastCheckedAt):'sin registro'} · Acción válida: ${summary.action}`;
}
export function statusLabels(){return Object.values(STATUS_LABELS);}
