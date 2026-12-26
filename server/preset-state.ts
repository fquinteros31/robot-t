import type { ActivationJob } from '../shared/activations';
import { activationPending } from '../shared/activations';
import { isActiveRun, presetExecuting } from '../shared/execution-state';
import { newestRunFirst } from '../shared/robot-kind';
import { presetIdentity } from '../shared/robot-kind';
import type { RobotPresetView } from '../shared/types';
import { Store } from './store';

export function presetStateViews(store:Store,jobs:ActivationJob[]=[],presets=store.presets()):RobotPresetView[]{
  const groups=new Map<string,ReturnType<Store['bots']>>();
  for(const bot of store.viewSnapshot().bots){
    if(!bot.presetId)continue;
    const group=groups.get(bot.presetId);
    if(group)group.push(bot);else groups.set(bot.presetId,[bot]);
  }
  return presets.map(preset=>{
    const runs=(groups.get(preset.id)??[]).sort(newestRunFirst),activeRun=runs.find(isActiveRun),lastRun=runs.find(b=>!isActiveRun(b));
    const pending=jobs.find(j=>j.presetId===preset.id&&activationPending(j));
    const recentResults=runs.filter(run=>run.environment===preset.environment&&run.status==='COMPLETED'&&run.realizedPercent!==undefined&&Number.isFinite(Number(run.realizedPercent)))
      .sort((a,b)=>Date.parse(b.finishedAt??b.updatedAt)-Date.parse(a.finishedAt??a.updatedAt)||newestRunFirst(a,b)).slice(0,3)
      .map(run=>({id:run.id,realizedPercent:run.realizedPercent!,realizedPnl:run.realizedPnl,finishedAt:run.finishedAt??run.updatedAt,feesComplete:run.feesComplete}));
    const lastExecutionAt=runs.flatMap(run=>run.startedAt?[run.startedAt]:run.entrySubmitted?[run.createdAt]:[]).sort((a,b)=>Date.parse(b)-Date.parse(a))[0];
    const view:RobotPresetView={...preset,latestRun:runs[0],lastExecutionAt,activeRun,lastRun,recentResults,activationPending:!!pending,canPlay:!preset.afterSale&&!preset.loopEnabled&&!activeRun&&!pending,changes:{}};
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
