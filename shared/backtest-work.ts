import type { BacktestRequest, BotConfig } from './types';
import { chileToUtc } from './schedule';

export const MAX_BACKTEST_SAMPLES=25_000_000;
export const MAX_OPTIMIZATION_SAMPLES=MAX_BACKTEST_SAMPLES;
export class BacktestBudgetError extends Error {
  readonly code='BACKTEST_BUDGET_EXCEEDED';
  constructor(work:number,limit:number){
    super(`La prueba supera el presupuesto de trabajo: ${work.toLocaleString('es-CL')} muestras calculadas frente al límite de ${limit.toLocaleString('es-CL')}. Reduce los días, el tramo horario o el calentamiento.`);
  }
}

export function selectedBacktestDays(from:string,to:string,includeWeekends:boolean){
  const result:string[]=[];
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to))return result;
  const start=Date.parse(`${from}T12:00:00Z`),last=Date.parse(`${to}T12:00:00Z`);
  if(!Number.isFinite(start)||!Number.isFinite(last)||new Date(start).toISOString().slice(0,10)!==from||new Date(last).toISOString().slice(0,10)!==to||start>last)return result;
  const cursor=new Date(start);
  while(cursor.getTime()<=last){
    const weekday=cursor.getUTCDay();
    if(includeWeekends||(weekday!==0&&weekday!==6))result.push(cursor.toISOString().slice(0,10));
    cursor.setUTCDate(cursor.getUTCDate()+1);
  }
  return result;
}

export function backtestSampleCount(days:number,startTime:string,endTime:string){
  if(!Number.isFinite(days)||days<=0)return 0;
  if(!/^\d{2}:\d{2}:\d{2}$/.test(startTime)||!/^\d{2}:\d{2}:\d{2}$/.test(endTime))return 0;
  const start=Date.parse(`2000-01-01T${startTime}Z`),end=Date.parse(`2000-01-01T${endTime}Z`);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return 0;
  return Math.max(0,Math.ceil((end-start)/1000))*days;
}

export function backtestWarmupSamples(input:{config:BotConfig;days:string[];startTime:string}){
  const near=input.config.loop?input.config.nearLow:undefined;
  if(!near||near.mode==='manual'||!input.days.length)return 0;
  if(near.mode==='since'){
    let since:number;
    try{since=Date.parse(chileToUtc(near.sinceLocal??''));}catch{return 0;}
    if(!Number.isFinite(since))return 0;
    let total=0;
    for(const day of input.days){
      let start:number;
      try{start=Date.parse(chileToUtc(`${day}T${input.startTime}`));}catch{continue;}
      if(Number.isFinite(start)&&start>since)total+=Math.ceil((start-since)/1000);
    }
    return total;
  }
  return near.lookbackMinutes*60*input.days.length;
}

export interface BacktestWorkEstimate {
  days:number;
  samples:number;
  warmupSamples:number;
  combinations:number;
  symbols:number;
  work:number;
  limit:number;
  withinLimit:boolean;
  exportOnly:boolean;
}

export function estimateBacktestWork(input:Pick<BacktestRequest,'dateFrom'|'dateTo'|'startTime'|'endTime'|'includeWeekends'> & {config:BotConfig}):BacktestWorkEstimate {
  const days=selectedBacktestDays(input.dateFrom,input.dateTo,input.includeWeekends);
  const samples=backtestSampleCount(days.length,input.startTime,input.endTime);
  const warmupSamples=backtestWarmupSamples({config:input.config,days,startTime:input.startTime});
  const work=samples+warmupSamples;
  return {days:days.length,samples,warmupSamples,combinations:1,symbols:1,work,limit:MAX_BACKTEST_SAMPLES,withinLimit:work<=MAX_BACKTEST_SAMPLES,exportOnly:false};
}

export function estimateOptimizationWork(input:{
  config:BotConfig;
  dateFrom:string;
  dateTo:string;
  startTime:string;
  endTime:string;
  includeWeekends:boolean;
  variations?:Partial<Record<string,readonly unknown[]>>;
  exitModes?:readonly string[];
  symbols?:readonly string[];
  exportOnly?:boolean;
}):BacktestWorkEstimate {
  const days=selectedBacktestDays(input.dateFrom,input.dateTo,input.includeWeekends);
  const samples=backtestSampleCount(days.length,input.startTime,input.endTime);
  const variations=input.variations??{};
  let combinations=Math.max(1,new Set(input.exitModes??[]).size);
  for(const values of Object.values(variations))if(Array.isArray(values))combinations*=Math.max(1,values.length);
  // The estimate is an upper bound: each variation adds its own combinations,
  // even when a value is not usable for the current strategy.
  const near=input.config.loop?input.config.nearLow:undefined;
  let warmupSamples=0;
  if(near&&near.mode!=='manual'){
    if(near.mode==='since'){
      warmupSamples=backtestWarmupSamples({config:input.config,days,startTime:input.startTime});
    }else{
      const hours=Array.isArray(variations.nearLowLookbackHours)?variations.nearLowLookbackHours as number[]:[];
      const maxMinutes=Math.max(near.lookbackMinutes,...hours.map(value=>value*60));
      warmupSamples=maxMinutes*60*days.length;
    }
  }
  const symbols=Math.max(1,new Set(input.symbols??[]).size);
  const work=(samples+warmupSamples)*combinations*symbols;
  const exportOnly=!!input.exportOnly;
  return {days:days.length,samples,warmupSamples,combinations,symbols,work,limit:MAX_OPTIMIZATION_SAMPLES,withinLimit:exportOnly||work<=MAX_OPTIMIZATION_SAMPLES,exportOnly};
}
