import { activationPending, type ActivationJob } from './activations';
import { hasUnsentEntryIntent, isActiveRun, requiresPositionReview } from './execution-state';
import type { Bot, RobotPresetView } from './types';

export interface RobotIssue {key:string;preset:RobotPresetView;label:string;reason:string;at:string;retryAt?:string;canRetry:boolean;pending?:ActivationJob;unprotected?:boolean;position?:Bot;}
export function robotIssues(presets:RobotPresetView[],jobs:ActivationJob[]):RobotIssue[]{
  return presets.flatMap((preset):RobotIssue[]=>{
    const related=jobs.filter(job=>job.presetId===preset.id).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
    const pending=related.find(activationPending),latestJob=related[0],run=preset.latestRun??preset.activeRun??preset.lastRun;
    const canRetry=!pending&&!preset.loopEnabled&&!preset.activeRun&&preset.canPlay!==false&&!(run&&isActiveRun(run));
    const make=(label:string,reason:string,at:string,retryAt?:string,source=pending?.id??run?.id??preset.id):RobotIssue[]=>[{key:JSON.stringify([preset.id,source,label,reason]),preset,label,reason,at,retryAt,canRetry,pending}];
    const position=preset.activeRun??run;
    if(position&&isActiveRun(position)){
      if(position.status==='ERROR'&&hasUnsentEntryIntent(position)){
        return make('Entrada pendiente de verificación',position.error??'El servicio volverá a comprobar la entrada.',position.updatedAt,undefined,position.id);
      }
      const recovery=!!position.stopProtection?.recovering;
      const review=requiresPositionReview(position);
      const initial=!position.tradingDisabled&&(position.entryOrder?.status==='FILLED'||!!position.buyCost)&&!position.exitOrder;
      if(review||recovery||initial){
        const label=review?'Posición sin protección':recovery?'Recuperando protección':'Protección pendiente';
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
