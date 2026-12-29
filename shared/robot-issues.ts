import { activationPending, type ActivationJob, type ActivationReceipt } from './activations';
import { hasUnsentEntryIntent, isActiveRun, requiresPositionReview } from './execution-state';
import { STATUS_LABELS, canOfferRetry } from './status-summary';
import type { Bot, RobotPresetView } from './types';

export interface RobotIssue {key:string;preset:RobotPresetView;label:string;reason:string;at:string;retryAt?:string;canRetry:boolean;pending?:ActivationJob;unprotected?:boolean;position?:Bot;}

/**
 * Correlaciona recibos con trabajos por `activationId`. Un recibo cuyo trabajo
 * ya no está en la ventana breve se muestra como evento independiente; dos
 * ejecuciones del mismo par conservan filas separadas por preset/operación.
 */
export function correlateReceipts(jobs: readonly ActivationJob[], receipts: readonly ActivationReceipt[]) {
  const matched = new Set<string>();
  const recent = jobs.filter(job => !activationPending(job)).slice(-8).reverse().map(job => {
    const receipt = receipts.find(candidate => candidate.rows.some(row => row.activationId === job.id));
    if (receipt) matched.add(receipt.operationId);
    return { job, receipt };
  });
  const unmatchedReceipts = receipts.filter(receipt => !matched.has(receipt.operationId));
  return { recent, unmatchedReceipts };
}
export function robotIssues(presets:RobotPresetView[],jobs:ActivationJob[]):RobotIssue[]{
  return presets.flatMap((preset):RobotIssue[]=>{
    const related=jobs.filter(job=>job.presetId===preset.id).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
    const pending=related.find(activationPending),latestJob=related[0],run=preset.latestRun??preset.activeRun??preset.lastRun;
    const canRetry=canOfferRetry(run,{pending:!!pending,loopEnabled:!!preset.loopEnabled,activeRun:!!preset.activeRun,canPlay:preset.canPlay});
    const make=(label:string,reason:string,at:string,retryAt?:string,source=pending?.id??run?.id??preset.id):RobotIssue[]=>[{key:JSON.stringify([preset.id,source,label,reason]),preset,label,reason,at,retryAt,canRetry,pending}];
    const position=preset.activeRun??run;
    if(position&&isActiveRun(position)){
      if(position.userStopRequested&&!position.tradingDisabled){
        return make(STATUS_LABELS.stopping,position.error??'Detención solicitada; nuevas compras desactivadas mientras Binance confirma.',position.updatedAt,undefined,position.id);
      }
      if(position.status==='ERROR'&&hasUnsentEntryIntent(position)){
        return make(STATUS_LABELS.validating,position.error??'El servicio volverá a comprobar la entrada.',position.updatedAt,undefined,position.id);
      }
      if(position.entrySubmitted&&!position.entryOrder&&!position.buyCost){
        return make(STATUS_LABELS.unconfirmed,position.error??'Orden enviada a Binance; falta confirmar su estado. Revisa sin reenviar.',position.updatedAt,undefined,position.id).map(issue=>({...issue,canRetry:false}));
      }
      if(position.status==='ENTRY_PARTIALLY_FILLED'||(position.entryOrder?.status==='PARTIALLY_FILLED'&&Number(position.entryOrder.executedQty)>0)){
        return make(STATUS_LABELS.partial,position.error??'Compra parcial confirmada; falta conciliar el resto y confirmar la protección.',position.updatedAt,undefined,position.id).map(issue=>({...issue,canRetry:false}));
      }
      const recovery=!!position.stopProtection?.recovering;
      const review=requiresPositionReview(position);
      const initial=!position.tradingDisabled&&(position.entryOrder?.status==='FILLED'||!!position.buyCost)&&!position.exitOrder;
      const pendingProtection=!!position.stopProtection?.pending||position.status==='EXIT_CREATING'||(position.exitSubmitted&&!position.exitOrder);
      if(review||recovery||initial||pendingProtection){
        const label=review?STATUS_LABELS.reviewExit:STATUS_LABELS.pendingProtection;
        const reason=review?(position.error??'La salida terminó. Revisa la cantidad que queda y confirma cómo protegerla.'):
          recovery?(position.priceError??position.error??'El robot está intentando restaurar la venta de esta posición.'):position.error??'La compra está confirmada. Esperando que Binance confirme la venta de protección.';
        return make(label,reason,position.updatedAt,undefined,position.id).map(issue=>({...issue,canRetry:false,unprotected:true,position:review?position:undefined}));
      }
    }
    if(preset.activeRun?.error&&preset.activeRun.id!==run?.id)return make('Revisar ejecución',preset.activeRun.error,preset.activeRun.updatedAt,preset.activeRun.scheduledRetryAt,preset.activeRun.id);
    if(pending?.error)return make(pending.retryAt?'Reintento automático':'Activación pendiente',pending.error,pending.createdAt,pending.retryAt);
    if(latestJob&&(!run||Date.parse(latestJob.createdAt)>Date.parse(run.createdAt))&&['cancelled','expired'].includes(latestJob.status))return [];
    if(preset.loopError)return make(preset.loopRetryAt?'Reintento automático':'Repetición interrumpida',preset.loopError,preset.updatedAt,preset.loopRetryAt,'loop');
    if(pending){
      if(run&&['ERROR','SCHEDULE_MISSED'].includes(run.status))return make('Reintento en curso','La nueva activación está en cola o validando Binance.',pending.createdAt);
      return [];
    }
    if(latestJob&&(!run||Date.parse(latestJob.createdAt)>Date.parse(run.createdAt))){
      if(latestJob.status==='failed')return make('No se pudo activar',latestJob.error??'La activación falló antes de iniciar.',latestJob.finishedAt??latestJob.createdAt,undefined,latestJob.id);
      if(latestJob.status==='completed')return [];
    }
    if(!run)return [];
    if(run.orderReadRetry&&['ENTRY_PENDING','ENTRY_PARTIALLY_FILLED'].includes(run.status))return make('Reintentando lectura',run.orderReadRetry,run.updatedAt);
    if(run.status==='WAITING_DROP'&&run.nearLowState?.readRetry&&run.error)return make('Reintentando lectura',run.error,run.updatedAt);
    if(run.status==='SCHEDULED'&&run.error)return make('Reintento programado',run.error,run.updatedAt,run.scheduledRetryAt);
    if(run.status==='ERROR')return make('Requiere atención',run.error??'La ejecución falló; revisa su estado antes de repetir.',run.updatedAt);
    if(run.status==='SCHEDULE_MISSED')return make('Inicio omitido',run.error??'No se pudo iniciar dentro del horario permitido.',run.finishedAt??run.updatedAt);
    if(['CANCELLED','ATTEMPT_RESTARTED','COMPLETED'].includes(run.status))return [];
    if(run.error)return make('Revisar ejecución',run.error,run.updatedAt);
    if(run.entrySubmitted&&!run.tradingDisabled&&run.entryMarketError)return make('Reintentando lectura',run.entryMarketError,run.updatedAt);
    return [];
  }).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
}
