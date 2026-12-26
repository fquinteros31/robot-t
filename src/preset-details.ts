import { botStatusSummary, ENVIRONMENT_LABELS, latestTimestamp } from '../shared/status-summary';
import type { Bot, RobotPresetView } from '../shared/types';

const localDate=(value:string)=>new Date(value).toLocaleString('es-CL',{dateStyle:'short',timeStyle:'medium',timeZone:'America/Santiago'});
export function lastExecution(preset:RobotPresetView){
  return preset.lastExecutionAt??[preset.activeRun,preset.lastRun].flatMap(run=>run?.startedAt?[run.startedAt]:run?.entrySubmitted?[run.createdAt]:[]).sort((a,b)=>Date.parse(b)-Date.parse(a))[0];
}
function outcome(run:Bot){
  if(run.status==='SCHEDULE_MISSED')return 'Inicio omitido; no se envió ninguna compra.';
  if(run.status==='COMPLETED')return `Venta finalizada.${run.realizedPnl!==undefined?` Resultado: ${run.realizedPnl} USDT (${run.realizedPercent??'—'}%).`:''}`;
  if(run.status==='ATTEMPT_RESTARTED')return 'Intento sin compra; se reinició la repetición.';
  if(run.status==='CANCELLED')return run.userStopRequested?'Detenido por el usuario.':run.generalCancelRequested?'Cancelado por plazo general agotado.':'Entrada cancelada.';
  if(run.status==='ERROR')return run.entrySubmitted?'Requiere revisar la entrada enviada en Binance.':'No se pudo iniciar la compra.';
  if(run.userStopRequested&&run.tradingDisabled)return 'Robot detenido; la salida conservada puede seguir en Binance.';
  return run.status==='SCHEDULED'?'Pendiente de iniciar.':'Ejecución en curso.';
}
export function presetStatusDetail(preset:RobotPresetView,status:string,reason?:string){
  if(preset.afterSale)return `Esperando la venta completa de la posición ${preset.afterSale.positionId}. Se conserva su stop y no se envían compras hasta confirmar la venta. La repetición usará la configuración guardada al programar esta espera.${preset.afterSale.error?' '+preset.afterSale.error:''}`;
  const latest=preset.latestRun??preset.activeRun??preset.lastRun,execution=lastExecution(preset),summary=latest?botStatusSummary(latest):undefined;
  const checked=latest?latestTimestamp(latest.priceUpdatedAt,latest.entryPriceUpdatedAt,latest.updatedAt,latest.createdAt):'';
  return [
    `Entorno: ${ENVIRONMENT_LABELS[preset.environment]}`,
    `Par: ${preset.config.symbol}`,
    `Estado: ${status}`,
    `Motivo: ${reason||latest?.error||'Sin incidencias registradas.'}`,
    `Última comprobación: ${checked?`${localDate(checked)} (Chile)`:'Sin registro.'}`,
    `Acción válida: ${summary?.action??'Revisar el estado antes de repetir.'}`,
    `Última ejecución: ${execution?`${localDate(execution)} (Chile)`:'Nunca inició.'}`,
    latest?`Última solicitud: ${localDate(latest.createdAt)} (Chile)`:undefined,
    latest?.scheduledAt?`Hora programada: ${localDate(latest.scheduledAt)} (Chile)`:undefined,
    `Cómo terminó: ${latest?outcome(latest):'Sin ejecuciones registradas.'}`,
    latest?.finishedAt?`Finalización: ${localDate(latest.finishedAt)} (Chile)`:undefined,
  ].filter(Boolean).join('\n');
}
