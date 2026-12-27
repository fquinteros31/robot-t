import { setTimeout as delay } from 'node:timers/promises';
import type { Bot } from '../shared/types';
import { START_GRACE_MS } from '../shared/schedule';

export const PRIORITY_LEAD_MS=30_000;
export interface TradingPriority {paused:boolean;reason?:string;}
export interface MaintenanceSafety extends TradingPriority {waitable?:boolean;}
export class BackgroundPausedError extends Error {
  constructor(){super('Consulta secundaria pausada para priorizar el inicio y la protección de los robots. Se reanudará automáticamente.');}
}
export function tradingPriority(bots:Bot[],now:number,busy=false):TradingPriority{
  if(busy)return {paused:true,reason:'Validando o enviando una entrada de robot'};
  for(const bot of bots){
    if(bot.stopProtection?.pending&&now-Date.parse(bot.stopProtection.pending.sentAt)<60_000)return {paused:true,reason:'Confirmando un cambio de protección en '+bot.config.symbol};
    const due=Date.parse(bot.scheduledAt??'');
    if(bot.status==='SCHEDULED'&&!bot.userStopRequested&&now>=due-PRIORITY_LEAD_MS&&now<=due+START_GRACE_MS)return {paused:true,reason:`Inicio programado de ${bot.config.symbol}`};
    if(bot.status==='WAITING_START'&&!bot.config.nearLow&&!bot.userStopRequested&&now>=Date.parse(bot.entrySendAfter??'')-PRIORITY_LEAD_MS)return {paused:true,reason:`Envío diferido de ${bot.config.symbol}`};
    if(['CREATING','ENTRY_FILLED','EXIT_CREATING'].includes(bot.status))return {paused:true,reason:`Confirmando la entrada o la protección de ${bot.config.symbol}`};
    if(!['COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED'].includes(bot.status)&&!bot.tradingDisabled&&(!!bot.buyCost||bot.entryOrder?.status==='FILLED'))return {paused:true,reason:`Protegiendo la compra confirmada de ${bot.config.symbol}`};
    if(bot.status==='ERROR'&&bot.entrySubmitted&&!bot.entryOrder&&!bot.buyCost)return {paused:true,reason:`Verificando una entrada sin confirmación de ${bot.config.symbol}`};
  }
  return {paused:false};
}
export interface MaintenanceContext {
  busy?:boolean;
  runningJobs?:number;
  pendingCancellations?:number;
  activeWork?:number;
}
export function maintenanceSafety(bots:Bot[],now:number,context:MaintenanceContext={}):MaintenanceSafety{
  const active=(context.activeWork??0)>0||(context.runningJobs??0)>0||(context.pendingCancellations??0)>0;
  const terminalStatus=['COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED'];
  let waitableReason:string|undefined;
  for(const bot of bots){
    if(bot.stopProtection?.pending){
      const sentAt=Date.parse(bot.stopProtection.pending.sentAt);
      const stale=!Number.isFinite(sentAt)||now-sentAt>60_000;
      if(stale||!active)return {paused:true,reason:'Confirmando un cambio de protección en '+bot.config.symbol,waitable:false};
      waitableReason??='Confirmando un cambio de protección en '+bot.config.symbol;
    }
    if(bot.stopProtection?.recovering)return {paused:true,reason:'Recuperando la protección de '+bot.config.symbol,waitable:false};
    const terminal=terminalStatus.includes(bot.status);
    if(!terminal&&bot.userStopRequested&&!bot.tradingDisabled){
      if(!active)return {paused:true,reason:'Detención pendiente de confirmar en '+bot.config.symbol,waitable:false};
      waitableReason??='Detención pendiente de confirmar en '+bot.config.symbol;
    }
    if(!terminal&&bot.entrySubmitted&&!bot.entryOrder&&!bot.buyCost){
      if(!active)return {paused:true,reason:'Verificando una entrada sin confirmación de '+bot.config.symbol,waitable:false};
      waitableReason??='Verificando una entrada sin confirmación de '+bot.config.symbol;
    }
    if(!terminal&&['CREATING','ENTRY_FILLED','EXIT_CREATING'].includes(bot.status)){
      if(!active)return {paused:true,reason:`Confirmando la entrada o la protección de ${bot.config.symbol}`,waitable:false};
      waitableReason??=`Confirmando la entrada o la protección de ${bot.config.symbol}`;
    }
    if(!terminal&&!bot.tradingDisabled&&(!!bot.buyCost||bot.entryOrder?.status==='FILLED')){
      if(!active)return {paused:true,reason:`Protegiendo la compra confirmada de ${bot.config.symbol}`,waitable:false};
      waitableReason??=`Protegiendo la compra confirmada de ${bot.config.symbol}`;
    }
  }
  if((context.activeWork??0)>0)return {paused:true,reason:waitableReason??'Hay operaciones del motor en curso',waitable:true};
  if((context.runningJobs??0)>0)return {paused:true,reason:waitableReason??'Hay activaciones de la cola en ejecución',waitable:true};
  if((context.pendingCancellations??0)>0)return {paused:true,reason:waitableReason??'Hay cancelaciones pendientes de confirmar',waitable:true};
  if(context.busy)return {paused:true,reason:'Validando o enviando una entrada de robot',waitable:false};
  return {paused:false};
}
export class BackgroundGate {
  private shutdown=new AbortController();
  private previous?:boolean;
  constructor(private state:()=>TradingPriority,private pollMs=100,private onChange:(state:TradingPriority)=>void=()=>{}){}
  allowed=()=>{const state=this.state();if(state.paused!==this.previous){this.previous=state.paused;this.onChange(state);}return !state.paused;};
  wait=async(signal?:AbortSignal)=>{
    const cancellation=signal?AbortSignal.any([signal,this.shutdown.signal]):this.shutdown.signal;
    cancellation.throwIfAborted();
    while(!this.allowed()){await delay(this.pollMs,undefined,{signal:cancellation});cancellation.throwIfAborted();}
  };
  stop(){this.shutdown.abort();}
}
