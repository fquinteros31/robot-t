import { maxBacktestEnd } from '../shared/backtest-range';
import { selectedBacktestDays } from '../shared/backtest-work';
import { chileLocal, chileStartTime, chileToUtc, isValidChileTime } from '../shared/schedule';
import { normalizeSymbol } from '../shared/symbol';
import type { StopProtectionProfile } from '../shared/stop-protection';
import type { BacktestRequest, BotConfig } from '../shared/types';

export type Period = Omit<BacktestRequest,'config'>;

const defaultStrategy: BotConfig = {
  symbol:'BTCUSDT', capitalMode:'amount', capital:100, reservePercent:0,
  entryTrailingPercent:0.5, activationMode:'none', activationValue:0,
  cancelDropPercent:3, cancelAfterMinutes:120, exitMode:'trailing',
  exitPercent:1, sellPercent:100, partialConfirmed:false,
};

export function initialStrategy(profiles:StopProtectionProfile[],config:BotConfig=defaultStrategy):BotConfig{
  const stopProtection=profiles.find(item=>item.id===config.stopProtection?.id)??config.stopProtection;
  return structuredClone({
    ...config,stopProtection,
    cancelDropPercent:config.loop?undefined:config.cancelDropPercent,
  });
}

export function previousPeriod(count:number, today=chileLocal(new Date()).slice(0,10)){
  const date=new Date(today+'T12:00:00Z');
  const subtract=()=>date.setUTCDate(date.getUTCDate()-1);
  subtract();
  if(count===1)while(date.getUTCDay()===0||date.getUTCDay()===6)subtract();
  const dateTo=date.toISOString().slice(0,10);
  date.setUTCDate(date.getUTCDate()-count+1);
  return {dateFrom:date.toISOString().slice(0,10),dateTo};
}

export function shiftTime(start:string,minutes:number){
  if(!isValidChileTime(start))return '';
  const time=Date.parse('2000-01-01T'+chileStartTime(start)+'Z')+minutes*60_000;
  return time>Date.parse('2000-01-01T23:59:59Z')?'':new Date(time).toISOString().slice(11,19);
}

export function initialPeriod(config:BotConfig):Period{
  const startTime=config.scheduledLocal?chileStartTime(config.scheduledLocal):'10:30:00';
  return {...previousPeriod(1),includeWeekends:false,startTime,endTime:shiftTime(startTime,10)||'23:59:59'};
}

export function lastAllowedDate(from:string,today:string){
  try{
    const limit=maxBacktestEnd(from);
    return limit<today?limit:today;
  }catch{return today;}
}

export function buildRequest(config:BotConfig,period:Period):BacktestRequest{
  const time=(value:string)=>isValidChileTime(value)?chileStartTime(value):value;
  return {...period,config:{...config,symbol:normalizeSymbol(config.symbol)},
    startTime:time(period.startTime),endTime:time(period.endTime)};
}

export function periodProblem({dateFrom,dateTo,startTime,endTime,includeWeekends}:Period,now=Date.now()){
  if(!dateFrom||!dateTo)return 'Completa las fechas de inicio y fin.';
  if(dateFrom>dateTo)return 'La fecha final debe ser igual o posterior a la inicial.';
  if(!isValidChileTime(startTime)||!isValidChileTime(endTime))return 'Completa las dos horas de Chile.';
  startTime=chileStartTime(startTime);
  endTime=chileStartTime(endTime);
  if(endTime<=startTime)return 'Elige una hora final posterior al inicio, dentro del mismo día.';
  if(Date.parse('2000-01-01T'+endTime+'Z')-Date.parse('2000-01-01T'+startTime+'Z')>43_200_000)
    return 'El tramo diario no puede durar más de 12 horas.';
  try{
    if(dateTo>maxBacktestEnd(dateFrom))return 'El rango máximo es de 95 meses.';
    if(!selectedBacktestDays(dateFrom,dateTo,includeWeekends).length)
      return 'No hay días hábiles. Incluye sábados y domingos o cambia las fechas.';
    chileToUtc(dateFrom+'T'+startTime);
    if(Date.parse(chileToUtc(dateTo+'T'+endTime))>now)return 'La hora final todavía no ha ocurrido en Chile.';
  }catch(error){return (error as Error).message;}
  return '';
}

export function switchRepeat(config:BotConfig,enabled:boolean):BotConfig{
  if(enabled)return {...config,loop:true,loopEntryTimeoutSeconds:120,loopMaxBuys:2,loopBuyWaitMinutes:0,
    startDelaySeconds:undefined,cancelRisePercent:undefined,cancelOpenDropPercent:undefined,
    cancelRiseMode:undefined,cancelOpenDropMode:undefined,cancelDropPercent:undefined,
    pursuitOnly:undefined,pursuit:undefined,pullback:undefined,secondOpportunity:undefined};
  return {...config,loop:false,nearLow:undefined,loopMaxLossPercent:undefined,
    loopEntryTimeoutSeconds:undefined,loopMaxBuys:undefined,loopBuyWaitMinutes:undefined,loopReentry:undefined,
    loopActivationDropPercent:undefined,loopStopRisePercent:undefined,
    loopDropReference:undefined,loopDropWindowMinutes:undefined,cancelDropPercent:3};
}

// A restored search may have been created from another robot for the same pair.
export function applyCandidate(base:BotConfig,chosen:BotConfig):BotConfig{
  if(chosen.symbol!==normalizeSymbol(base.symbol)||!!chosen.loop!==!!base.loop)
    throw new Error('Esta combinación pertenece a otra moneda o modalidad. Vuelve a buscar con el robot cargado.');
  return {...structuredClone(chosen),capital:base.capital,capitalMode:base.capitalMode,
    capitalFallbackPercent:base.capitalFallbackPercent,reservePercent:base.reservePercent,
    sellPercent:base.sellPercent,partialConfirmed:base.partialConfirmed,scheduledLocal:base.scheduledLocal};
}
