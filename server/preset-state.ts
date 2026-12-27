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
    if(waitingActivationId&&waiting)result.afterSale={...waiting,config:{...structuredClone(result.config),scheduledLocal:undefined}};
    return result;
  },{expectedRevision:options.expectedRevision,bumpRevision:true,kind});
}
