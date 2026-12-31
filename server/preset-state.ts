import { createHash } from 'node:crypto';
import type { ActivationJob } from '../shared/activations';
import { activationPending } from '../shared/activations';
import { isActiveRun, presetExecuting } from '../shared/execution-state';
import { newestRunFirst } from '../shared/robot-kind';
import { presetIdentity } from '../shared/robot-kind';
import { LIVE_PROPAGATED_FIELDS } from '../shared/config-dependencies';
import type { Bot, Environment, MarketChanges, RobotPreset, RobotPresetView, SessionProbability } from '../shared/types';
import { Store } from './store';

// M35: protected positions visible to the current profiles (legacy full rows).
export function protectedPositions(store:Store,resolveProfile?:(environment:Environment)=>string|undefined):Bot[]{
  return store.liveBots().filter(bot=>(!!bot.config.stopProtection||bot.manualSaleWatch)&&!!bot.buyCost&&store.profileVisible(bot.id,resolveProfile?.(bot.environment)));
}

// M35 measurement: with live price ticks the engine saves each protected bot
// about once per second (seenAt gate), so botRevision() changes between
// consecutive 1s polls in essentially every live round; it only stays stable
// when no tick/step saves bots. The version below follows that revision (plus
// attribution and the operational profile identity), so the short-circuit
// mainly saves the payload in quiet periods. In live periods the saving comes
// from the trimmed DTO in stopProtectionPositionView instead.
export function protectionPositionsVersion(store:Store,epoch:string,resolveProfile?:(environment:Environment)=>string|undefined):string{
  const scopes=(['demo','testnet','real'] as const).map(environment=>[environment,resolveProfile?.(environment)??null]);
  return createHash('sha256').update(JSON.stringify([epoch,store.botRevision(),store.attributionRevision(),scopes])).digest('hex');
}

// Fields read by the positions page and its shared helpers (edition,
// calculations and sale resolution). Everything else (entry internals,
// realised/fees, unused loop state, lifecycle duplicates) is dropped from the
// versioned DTO; the legacy array response keeps full Bot rows.
const POSITION_DTO_FIELDS=['id','presetId','environment','config','status','createdAt','updatedAt','tradingDisabled','userStopRequested','externalExit','manualPosition','manualSaleWatch','buyCost','sellableQty','averageBuyPrice','price','priceUpdatedAt','priceError','error','entryOrder','exitOrder','exitOrderHistory','stopProtection','loopBuyCount','loopCumulativePnlPercent','loopCumulativePnlUsdt'] as const;
export function stopProtectionPositionView(bot:Bot):Bot{
  const view:Record<string,unknown>={};
  for(const field of POSITION_DTO_FIELDS){
    const value=(bot as unknown as Record<string,unknown>)[field];
    if(value!==undefined)view[field]=value;
  }
  if(bot.exitParams?.trailingDelta!==undefined)view.exitParams={trailingDelta:bot.exitParams.trailingDelta};
  return view as unknown as Bot;
}

// M04 market complement of a preset row: the only fields the client merges
// over the operational state view, plus the identity they are guarded by.
export interface PresetMarketRow{
  id:string;environment:Environment;revision?:number;updatedAt:string;
  config:{symbol:string;loop?:boolean};
  changes:MarketChanges;marketOpeningTime?:string;probability?:SessionProbability;probabilityError?:string;marketError?:string;
}

// Market data version, kept separate from the bots revision: it hashes only
// the projection rows (identity + market snapshot values) and the instance.
export function presetMarketVersion(epoch:string,rows:readonly PresetMarketRow[]):string{
  return createHash('sha256').update(JSON.stringify([epoch,rows])).digest('hex');
}

export type PresetMarketIdentitySource=Pick<RobotPreset,'id'|'environment'|'revision'|'updatedAt'|'config'>;

export function presetStateViews(store:Store,jobs:ActivationJob[]=[],presets=store.presets(),resolveProfile?:(environment:Environment)=>string|undefined):RobotPresetView[]{
  const active=new Map<string,ReturnType<Store['activeBots']>[number]>();
  for(const bot of store.activeBots().filter(isActiveRun).sort(newestRunFirst)){
    if(!bot.presetId||active.has(bot.presetId))continue;
    if(!store.profileVisible(bot.id,resolveProfile?.(bot.environment)))continue;
    active.set(bot.presetId,bot);
  }
  const pending=new Set(jobs.filter(activationPending).map(job=>job.presetId));
  const summaries=store.presetRunSummaries(presets.map(preset=>({presetId:preset.id,environment:preset.environment,profileId:resolveProfile?.(preset.environment)})));
  return presets.map((preset,index)=>{
    const activeRun=active.get(preset.id),activationPending=pending.has(preset.id);
    const summary=summaries[index];
    const view:RobotPresetView={...preset,latestRun:summary.latestRun,lastRun:summary.lastRun,lastExecutionAt:summary.lastExecutionAt,recentResults:summary.recentResults,activeRun,activationPending,canPlay:!preset.afterSale&&!preset.loopEnabled&&!activeRun&&!activationPending,changes:{}};
    view.executing=presetExecuting(view);return view;
  });
}

// Fields the engine re-evaluates on every check while a run is alive. Saving a
// preset propagates these to the live run's frozen config snapshot; order sizing
// and entry/exit parameters (capital, trailing, activation, exit, sell percent)
// stay frozen because they are already baked into entryParams/exitParams.
function propagateLiveConfiguration(store:Store,fresh:ReturnType<Store['preset']>,result:ReturnType<Store['preset']>){
  if(fresh.config.marketStrategy)return result;
  const live=store.liveBots().filter(bot=>bot.presetId===fresh.id);
  const latest=store.latestPresetRun(fresh.id,fresh.environment);
  const candidates=[...live];
  if(latest&&!live.some(bot=>bot.id===latest.id)&&(latest.loopLimitReached||latest.loopLossStopped||latest.status==='COMPLETED'))candidates.push(latest);
  for(const bot of candidates){
    const before=JSON.stringify(bot);
    const next=structuredClone(bot);
    const config=result.config,previousWait=next.config.loopBuyWaitMinutes;
    for(const field of LIVE_PROPAGATED_FIELDS){
      const fieldValue=config[field];
      (next.config as unknown as Record<string,unknown>)[field]=fieldValue&&typeof fieldValue==='object'?structuredClone(fieldValue):fieldValue;
    }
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
      if(next.status==='COMPLETED'&&next.finishedAt&&(previousWait!==config.loopBuyWaitMinutes||fresh.config.loopReentry!==config.loopReentry)&&!next.loopLimitReached&&!next.loopLossStopped&&!next.loopRiseStopped){
        next.loopRestartAt=!config.loopReentry&&config.loopBuyWaitMinutes?new Date(Date.parse(next.finishedAt)+config.loopBuyWaitMinutes*60_000).toISOString():undefined;
      }
    }
    if(JSON.stringify(next)!==before)store.save(next,'ROBOT_CONFIGURATION_PROPAGATED');
  }
  if(fresh.config.loopReentry!==result.config.loopReentry&&result.loopError?.startsWith('Repetición en espera')){
    result.loopError=undefined;result.loopRetryAt=undefined;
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
