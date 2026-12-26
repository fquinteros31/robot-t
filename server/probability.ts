import Decimal from 'decimal.js';
import { chileLocal, chileToUtc } from '../shared/schedule';
import type { ProbabilityClassification, SessionProbability } from '../shared/types';
import type { Store } from './store';
import { publicRateLimitedFetch } from './binance-rate-limit';
import { BackgroundPausedError } from './trading-priority';

export function shiftDay(day:string,offset:number){const date=new Date(`${day}T12:00:00Z`);date.setUTCDate(date.getUTCDate()+offset);return date.toISOString().slice(0,10);}
export const sessionStart=(day:string)=>Date.parse(chileToUtc(`${day}T10:30:00`));
export function probabilitySession(now=new Date()){const local=chileLocal(now,true);const day=local.slice(0,10);return local.slice(11)>='17:00:00'?shiftDay(day,1):day;}
export function classification(value:number):ProbabilityClassification {return value>=80?'MUY FAVORABLE':value>=72?'FAVORABLE':value>=60?'NORMAL':'DÉBIL';}
// Returns are chronological and must contain the entire immediately preceding red streak.
export function calculateProbability(symbol:string,day:string,returns:number[],now=new Date()):SessionProbability {
  if(returns.length<5||returns.some(value=>!Number.isFinite(value)))throw new Error('Se requieren al menos 5 sesiones completas de Binance');
  const retorno_1d=returns.at(-1)!;
  const retorno_3d=new Decimal(returns.slice(-3).reduce((value,r)=>value.mul(new Decimal(r).div(100).add(1)),new Decimal(1))).sub(1).mul(100).toNumber();
  let racha_roja=0;for(let i=returns.length-1;i>=0&&returns[i]<0;i--)racha_roja++;
  const movimiento_fuerte_5d=returns.slice(-5).some(value=>Math.abs(value)>=4);
  const probabilidad=Math.round(Math.max(40,Math.min(90,68+(retorno_1d<=-3?12:0)+(retorno_3d<=-5?7:0)+(racha_roja>=3?3:0)-(movimiento_fuerte_5d?0:7))));
  return {moneda:symbol,fecha_sesion:day,probabilidad,clasificacion:classification(probabilidad),retorno_1d,retorno_3d,racha_roja,movimiento_fuerte_5d,calculatedAt:now.toISOString()};
}
type Kline=[number,string,string,string,string,string,number,...unknown[]];
export class ProbabilityReader {
  private pending=new Map<string,Promise<SessionProbability>>();
  private candles=new Map<string,Map<number,Kline>>();
  private failed=new Map<string,{at:number;error:Error}>();
  constructor(private store:Store,private request:typeof fetch=fetch,private canRead=()=>true){}
  async get(symbol:string,now=new Date()):Promise<SessionProbability>{
    const day=probabilitySession(now),provisional=now.getTime()<sessionStart(day);
    const minute=Math.floor(now.getTime()/60_000)*60_000;
    const key=`${symbol}:${day}:${provisional?'preview':'final'}`;
    const saved=this.store.probability(symbol,day);
    if(saved&&(!saved.provisional||provisional&&Date.parse(saved.calculatedAt)>=minute))return saved;
    const failed=this.failed.get(key);if(failed&&now.getTime()-failed.at<60_000)throw failed.error;
    if(!this.canRead())throw new BackgroundPausedError();
    let work=this.pending.get(key);if(!work){work=this.calculate(symbol,day,now).catch(error=>{if(!(error instanceof BackgroundPausedError))this.failed.set(key,{at:now.getTime(),error});throw error;}).finally(()=>this.pending.delete(key));this.pending.set(key,work);}return work;
  }
  private async load(symbol:string,start:number,end:number,now:number){
    let cache=this.candles.get(symbol);if(!cache){cache=new Map();this.candles.set(symbol,cache);}
    // Retain completed candles only; the final half-hour is re-read after session close.
    let cursor=start;while(cursor<end){
      if(cache.has(cursor)){cursor+=1_800_000;continue;}
      if(!this.canRead())throw new BackgroundPausedError();
      const query=new URLSearchParams({symbol,interval:'30m',startTime:String(cursor),endTime:String(end-1),limit:'1000'});
      const response=await publicRateLimitedFetch(this.request,`https://data-api.binance.vision/api/v3/klines?${query}`,{signal:AbortSignal.timeout(12_000)});
      const data=await response.json() as Kline[]|{msg?:string};
      if(!response.ok||!Array.isArray(data))throw new Error(`Historial Binance no disponible${!Array.isArray(data)&&data.msg?`: ${data.msg}`:''}`);
      if(!data.length)break;
      for(const row of data){if(row[0]>=start&&row[0]<end&&row[6]<now)cache.set(row[0],row);}
      const next=data.at(-1)![0]+1_800_000;if(next<=cursor)throw new Error('Historial Binance no avanzó');cursor=next;
    }
    return cache;
  }
  private async calculate(symbol:string,day:string,now:Date){
    const end=sessionStart(day),provisional=now.getTime()<end;
    const cutoff=provisional?Math.floor(now.getTime()/60_000)*60_000:end;
    const halfHourCutoff=Math.floor(cutoff/1_800_000)*1_800_000;
    let partialClose:string|undefined;
    if(halfHourCutoff<cutoff){
      if(!this.canRead())throw new BackgroundPausedError();
      const query=new URLSearchParams({symbol,interval:'1m',startTime:String(halfHourCutoff),endTime:String(cutoff-1),limit:'30'});
      const response=await publicRateLimitedFetch(this.request,`https://data-api.binance.vision/api/v3/klines?${query}`,{signal:AbortSignal.timeout(12_000)});
      const data=await response.json() as Kline[];
      if(!response.ok||!Array.isArray(data)||data.length!==(cutoff-halfHourCutoff)/60_000||data.some((row,i)=>row[0]!==halfHourCutoff+i*60_000||row[6]>=cutoff))throw new Error('Historial Binance incompleto para la estimación por minuto');
      partialClose=data.at(-1)![4];
    }
    let oldest=shiftDay(day,-5);const returns:number[]=[];
    for(;;){
      const start=sessionStart(oldest);const cache=await this.load(symbol,start,halfHourCutoff,cutoff);
      returns.length=0;
      for(let date=oldest;date<day;date=shiftDay(date,1)){
        const a=sessionStart(date),b=Math.min(sessionStart(shiftDay(date,1)),halfHourCutoff);
        for(let t=a;t<b;t+=1_800_000){if(!cache.has(t))throw new Error('Historial insuficiente: faltan velas de una sesión completa');}
        const open=new Decimal(cache.get(a)![1]),close=new Decimal(date===shiftDay(day,-1)&&partialClose!==undefined?partialClose:cache.get(b-1_800_000)![4]);
        if(!open.gt(0)||!close.gt(0))throw new Error('Precio histórico de Binance inválido');
        returns.push(close.div(open).sub(1).mul(100).toNumber());
      }
      if(returns.some(value=>value>=0))break;
      // Extend backwards until the negative streak ends; never silently truncate it.
      if(returns.length>=3650)throw new Error('No se pudo determinar la racha negativa completa');
      oldest=shiftDay(oldest,-5);
    }
    const result={...calculateProbability(symbol,day,returns,now),provisional,dataThrough:new Date(cutoff).toISOString()};this.store.saveProbability(result);
    const cache=this.candles.get(symbol)!;const keepFrom=sessionStart(shiftDay(day,-5));for(const time of cache.keys())if(time<keepFrom)cache.delete(time);
    return result;
  }
  async refresh(symbols:string[],now=new Date()){
    const watched=new Set(symbols);
    const inFlight=new Set([...this.pending.keys()].map(key=>key.split(':')[0]));
    for(const symbol of this.candles.keys())if(!watched.has(symbol)&&!inFlight.has(symbol))this.candles.delete(symbol);
    for(const [key,failure] of this.failed)if(now.getTime()-failure.at>=60_000)this.failed.delete(key);
    for(const symbol of watched){if(!this.canRead())return;try{await this.get(symbol,now);}catch{/* Per-symbol errors are exposed by the robot table; retry next minute. */}}
  }
}
