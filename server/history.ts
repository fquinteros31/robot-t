import { cancelledHistory, isHistoryRun, type CancelledHistoryFilter, type HistoryFilter } from '../shared/history';
import { canRemovePositionTracking, isActiveRun } from '../shared/execution-state';
import { activationPending, type ActivationJob } from '../shared/activations';
import { chileLocal, chileToUtc } from '../shared/schedule';
import { dailyRobotPnl, groupHistory, realizedSummary, type HistoryOverview, type HistoryRead } from '../shared/history-stats';
import type { Bot, Environment } from '../shared/types';
import type { Store } from './store';

type ProfileResolver=(environment:Environment)=>string|undefined;
function protectedHistory(store:Store,resolveProfile?:ProfileResolver){
  const protectedIds=new Set<string>();
  for(const preset of store.presets()){
    if(preset.afterSale)protectedIds.add(preset.afterSale.positionId);
    if(preset.afterSalePositionId)protectedIds.add(preset.afterSalePositionId);
    const latest=preset.loopEnabled?store.latestPresetRun(preset.id,undefined,resolveProfile?.(preset.environment)):undefined;
    if(latest)protectedIds.add(latest.id);
  }
  return protectedIds;
}
export function deleteCancelledHistory(store:Store,filter:CancelledHistoryFilter,resolveProfile?:ProfileResolver){
  const protectedIds=protectedHistory(store,resolveProfile);
  const candidates=store.historyCandidates().filter(bot=>{
    if(store.usesProfileIdentity()){
      const scope=resolveProfile?.(bot.environment);
      return store.profileVisible(bot.id,scope);
    }
    return resolveProfile?store.profileVisible(bot.id,resolveProfile(bot.environment)):true;
  });
  const matches=cancelledHistory(candidates,filter);
  const ids=matches.filter(b=>!protectedIds.has(b.id)).map(b=>b.id);
  if(ids.length)store.deleteHistories(ids);
  return {deleted:ids.length,retained:matches.length-ids.length};
}
export function deleteFinishedHistory(store:Store,id:string,resolveProfile?:ProfileResolver){
  const protectedIds=protectedHistory(store,resolveProfile),bot=store.bot(id);
  if(store.usesProfileIdentity()&&!store.profileVisible(id,resolveProfile?.(bot.environment)))throw new Error('Robot no encontrado');
  const reference=store.presets().find(preset=>preset.afterSalePositionId===id||preset.afterSale?.positionId===id);
  if(reference)throw new Error(`La compra está vinculada al robot #${reference.sortOrder}. Desvincúlala antes de eliminar su historial.`);
  if(isActiveRun(bot)||protectedIds.has(id))throw new Error('Solo puedes eliminar ejecuciones finalizadas que no estén sosteniendo una repetición activa');
  store.deleteHistory(id);
}

type HistoryCacheEntry={overview:HistoryOverview;rows:{id:string;day:string}[];offsets:Map<string,number>;groups:Map<string,{count:number;total:ReturnType<typeof realizedSummary>}>};
const HISTORY_CACHE_MAX_ENTRIES=4;
export function createHistoryReader(store:Store,resolveProfile?:(environment:Environment)=>string|undefined){
  const cache=new Map<string,HistoryCacheEntry>();
  const read=(filter:HistoryFilter,size:number,cursor:string|undefined,overviewRevision:number|undefined,attempt=0):HistoryRead=>{
    const revision=store.historyRevision();
    const profiles={demo:resolveProfile?.('demo'),testnet:resolveProfile?.('testnet'),real:resolveProfile?.('real')};
    const identityStamp=store.identityStamp();
    const key=JSON.stringify([revision,filter,profiles,store.attributionRevision(),identityStamp]);
    let entry=cache.get(key);
    let computed=false;
    if(entry){cache.delete(key);cache.set(key,entry);}
    else{
      const dayRange=filter.day?chileDayRange(filter.day,filter.day):undefined;
      const visibleBots=store.historyFilteredRows({environment:filter.environment,symbol:filter.symbol,result:filter.result,dayRange},profiles).filter(isHistoryRun);
      const {byDay,overview:grouped}=groupHistory(visibleBots,{environment:'all',result:'all',symbol:''});
      const counts=store.historyCounts({environment:filter.environment,symbol:filter.symbol},profiles);
      const days=[...new Set(store.historyDayTimestamps({environment:filter.environment,symbol:filter.symbol,result:filter.result},profiles).map(closed=>chileLocal(new Date(closed)).slice(0,10)))];
      const overview:HistoryOverview={...grouped,accounts:counts.accounts,results:counts.results,days};
      const rows=[...byDay].flatMap(([day,bots])=>bots.map(bot=>({id:bot.id,day})));
      const groups=new Map([...byDay].map(([day,bots])=>[day,{count:bots.length,total:realizedSummary(overview.mixed?[]:bots)}]));
      entry={overview,rows,groups,offsets:new Map(rows.map((row,index)=>[row.id,index]))};
      // The identity/account version must not change while this read is being assembled.
      if(store.identityStamp()!==identityStamp){
        if(attempt<1)return read(filter,size,cursor,overviewRevision,attempt+1);
        throw new Error('La identidad de la cuenta cambió durante la lectura');
      }
      cache.set(key,entry);
      computed=true;
      while(cache.size>HISTORY_CACHE_MAX_ENTRIES){const oldest=cache.keys().next().value;if(oldest===undefined)break;cache.delete(oldest);}
    }
    const {rows,groups,overview}=entry;
    const cursorReset=cursor!==undefined&&!entry.offsets.has(cursor);
    const start=cursorReset?0:cursor?entry.offsets.get(cursor)!:0;
    const end=Math.min(start+size,rows.length),page=new Map<string,Bot[]>();
    for(const row of rows.slice(start,end)){
      const bots=page.get(row.day),bot=store.bot(row.id);
      if(bots)bots.push(bot);else page.set(row.day,[bot]);
    }
    if(computed&&store.identityStamp()!==identityStamp){
      cache.delete(key);
      if(attempt<1)return read(filter,size,cursor,overviewRevision,attempt+1);
    }
    const presetRevision=filter.result==='cancelled'?store.presetRevision():undefined;
    const protectedIds=presetRevision===undefined?undefined:protectedHistory(store,resolveProfile);
    return {revision,presetRevision,count:rows.length,start,end,cursorReset:cursorReset||undefined,previous:start>0?rows[Math.max(0,start-size)].id:undefined,next:rows[end]?.id,
      overview:overviewRevision===revision&&!protectedIds?undefined:{...overview,protectedCount:protectedIds?rows.reduce((count,row)=>count+Number(protectedIds.has(row.id)),0):0},
      groups:[...page].map(([day,bots])=>({day,bots,...groups.get(day)!}))};
  };
  return (filter:HistoryFilter,size:number,cursor?:string,overviewRevision?:number):HistoryRead=>read(filter,size,cursor,overviewRevision);
}

function startOfChileDay(day:string){
  try{return chileToUtc(`${day}T00:00`);}
  catch{return chileToUtc(`${day}T01:00`);}
}

export function chileDayRange(from:string,to:string){
  const next=new Date(`${to}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate()+1);
  return [startOfChileDay(from),startOfChileDay(next.toISOString().slice(0,10))] as const;
}

export function readDailyRobotPnl(store:Store,environment:Environment,day:string,profileId?:string){
  return dailyRobotPnl(store.dailyCompleted(environment,...chileDayRange(day,day),profileId));
}
export function removeStoppedTracking(store:Store,id:string,jobs:ActivationJob[]=[]){
  if(store.trackingRemoved(id))return;
  const bot=store.bot(id);
  if(store.presets().some(p=>p.afterSale?.positionId===id))throw new Error('Cancela la repetición que espera esta venta antes de quitar su seguimiento');
  if(!canRemovePositionTracking(bot))throw new Error('Solo puedes quitar una posición pausada o una ejecución detenida cuya salida esté cancelada, rechazada o vencida');
  if(store.presets().some(p=>p.id===bot.presetId&&p.loopEnabled)||jobs.some(job=>activationPending(job)&&(job.id===id||!!bot.presetId&&job.presetId===bot.presetId)))throw new Error('Detén la repetición o cancela sus activaciones pendientes antes de quitar el seguimiento');
  store.removeTracking(bot);
}
