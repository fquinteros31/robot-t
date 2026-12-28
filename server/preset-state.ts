import type { ActivationJob } from '../shared/activations';
import { activationPending } from '../shared/activations';
import { isActiveRun, presetExecuting } from '../shared/execution-state';
import { newestRunFirst } from '../shared/robot-kind';
import { presetIdentity } from '../shared/robot-kind';
import type { Environment, RobotPresetView } from '../shared/types';
import { Store } from './store';

export function presetStateViews(store:Store,jobs:ActivationJob[]=[],presets=store.presets(),resolveProfile?:(environment:Environment)=>string|undefined):RobotPresetView[]{
  const active=new Map<string,ReturnType<Store['activeBots']>[number]>();
  for(const bot of store.activeBots().filter(isActiveRun).sort(newestRunFirst)){
    if(!bot.presetId||active.has(bot.presetId))continue;
    if(!store.profileVisible(bot.id,resolveProfile?.(bot.environment)))continue;
    active.set(bot.presetId,bot);
  }
  const pending=new Set(jobs.filter(activationPending).map(job=>job.presetId));
  return presets.map(preset=>{
    const profile=resolveProfile?.(preset.environment);
    const activeRun=active.get(preset.id),activationPending=pending.has(preset.id);
    const view:RobotPresetView={...preset,latestRun:store.latestPresetRun(preset.id,preset.environment,profile),...store.presetRunHistory(preset.id,preset.environment,profile),activeRun,activationPending,canPlay:!preset.afterSale&&!preset.loopEnabled&&!activeRun&&!activationPending,changes:{}};
    view.executing=presetExecuting(view);return view;
  });
}

// Fields the engine re-evaluates on every check while a run is alive. Saving a
// preset propagates these to the live run's frozen config snapshot; order sizing
// and entry/exit parameters (capital, trailing, activation, exit, sell percent)
// stay frozen because they are already baked into entryParams/exitParams.
function propagateLiveConfiguration(store:Store,fresh:ReturnType<Store['preset']>,result:ReturnType<Store['preset']>){
  const live=store.liveBots().filter(bot=>bot.presetId===fresh.id);
  const latest=store.latestPresetRun(fresh.id,fresh.environment);
  const candidates=[...live];
  if(latest&&!live.some(bot=>bot.id===latest.id)&&(latest.loopLimitReached||latest.loopLossStopped||latest.status==='COMPLETED'))candidates.push(latest);
  for(const bot of candidates){
    const before=JSON.stringify(bot);
    const next=structuredClone(bot);
    const config=result.config,previousWait=next.config.loopBuyWaitMinutes;
    next.config.loopMaxBuys=config.loopMaxBuys;
    next.config.loopMaxLossPercent=config.loopMaxLossPercent;
    next.config.loopStopRisePercent=config.loopStopRisePercent;
    next.config.loopBuyWaitMinutes=config.loopBuyWaitMinutes;
    next.config.loopEntryTimeoutSeconds=config.loopEntryTimeoutSeconds;
    next.config.loopActivationDropPercent=config.loopActivationDropPercent;
    next.config.loopDropReference=config.loopDropReference;
    next.config.loopDropWindowMinutes=config.loopDropWindowMinutes;
    next.config.nearLow=config.nearLow?structuredClone(config.nearLow):undefined;
    next.config.cancelDropPercent=config.cancelDropPercent;
    next.config.cancelRisePercent=config.cancelRisePercent;
    next.config.cancelRiseMode=config.cancelRiseMode;
    next.config.cancelOpenDropPercent=config.cancelOpenDropPercent;
    next.config.cancelOpenDropMode=config.cancelOpenDropMode;
    next.config.weaknessPercent=config.weaknessPercent;
    next.config.activationTimeoutSeconds=config.activationTimeoutSeconds;
    next.config.cancelAfterMinutes=config.cancelAfterMinutes;
    next.config.pullback=config.pullback?structuredClone(config.pullback):undefined;
    next.config.pursuit=config.pursuit?structuredClone(config.pursuit):undefined;
    if(config.loop){
      const count=next.loopBuyCount??0;
      const blockedElsewhere=!!next.loopRiseStopped||!!next.userStopRequested||!!next.generalCancelRequested;
      const newMax=config.loopMaxBuys;
      if(next.loopLimitReached&&!blockedElsewhere&&!next.loopLossStopped&&(newMax===undefined||count<newMax)){
        next.loopLimitReached=false;result.loopEnabled=true;result.loopError=undefined;result.loopRetryAt=undefined;result.loopRetryCount=undefined;
      }else if(next.loopPurchaseCounted&&newMax!==undefined&&count>=newMax){
        next.loopLimitReached=true;result.loopEnabled=false;
      }
      const newLoss=config.loopMaxLossPercent,cumulative=next.loopCumulativePnlPercent===undefined?undefined:Number(next.loopCumulativePnlPercent);
      if(next.loopLossStopped&&!next.loopLimitReached&&!blockedElsewhere&&next.feesComplete!==false&&newLoss!==undefined&&cumulative!==undefined&&cumulative>-newLoss){
        next.loopLossStopped=false;
        if(next.error?.startsWith('Repetición detenida: resultado neto'))next.error=undefined;
        result.loopEnabled=true;result.loopError=undefined;result.loopRetryAt=undefined;result.loopRetryCount=undefined;
      }
      if(next.status==='COMPLETED'&&next.finishedAt&&previousWait!==config.loopBuyWaitMinutes&&!next.loopLimitReached&&!next.loopLossStopped&&!next.loopRiseStopped){
        next.loopRestartAt=config.loopBuyWaitMinutes?new Date(Date.parse(next.finishedAt)+config.loopBuyWaitMinutes*60_000).toISOString():undefined;
      }
    }
    if(JSON.stringify(next)!==before)store.save(next,'ROBOT_CONFIGURATION_PROPAGATED');
  }
  return result;
}

export interface SavePresetConfigOptions {
  expectedRevision?:number;
  hasAfterSalePositionId?:boolean;
  hasAfterSaleExternal?:boolean;
}

// Configuration writes must never restore old loop flags read before network validation.
export function savePresetConfiguration(store:Store,preset:ReturnType<Store['preset']>,kind='ROBOT_CONFIGURATION_UPDATED',waitingActivationId?:string,options:SavePresetConfigOptions={}){
  return store.updatePreset(preset.id,fresh=>{
    const waiting=fresh.afterSale;
    if(waitingActivationId&&(!waiting||waiting.activationId!==waitingActivationId||store.bot(waiting.positionId).status==='COMPLETED'))
      throw new Error('La espera de venta ya terminó o cambió. Revisa el estado del robot antes de editarlo.');
    if(fresh.afterSale&&fresh.environment!==preset.environment)throw new Error('Cancela la espera de venta antes de cambiar la cuenta');
    const afterSalePositionId=options.hasAfterSalePositionId===false?fresh.afterSalePositionId:preset.afterSalePositionId;
    const afterSaleExternal=options.hasAfterSaleExternal===false?fresh.afterSaleExternal:preset.afterSaleExternal;
    if(fresh.afterSale&&fresh.afterSalePositionId!==afterSalePositionId)throw new Error('Cancela la espera activa antes de cambiar su compra manual');
    if(fresh.afterSale&&JSON.stringify(fresh.afterSaleExternal)!==JSON.stringify(afterSaleExternal))throw new Error('Cancela la espera activa antes de cambiar la venta observada');
    const result={...fresh,sortOrder:preset.sortOrder,environment:preset.environment,config:preset.config,identity:preset.identity,afterSalePositionId,afterSaleExternal};
    if(fresh.environment!==preset.environment&&(fresh.loopEnabled||store.liveBots().some(b=>b.presetId===preset.id&&isActiveRun(b))))throw new Error('Detén el robot antes de cambiar su entorno');
    if(waiting)result.afterSale={...waiting,config:{...structuredClone(result.config),scheduledLocal:undefined}};
    return propagateLiveConfiguration(store,fresh,result);
  },{expectedRevision:options.expectedRevision,bumpRevision:true,kind});
}
