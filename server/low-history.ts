import type { LowPricePoint } from '../shared/types';
import { RollingLow } from '../shared/near-low';

export interface LowCache {
 load(symbol:string,start:number,end:number):LowPricePoint[];
 save(symbol:string,points:LowPricePoint[],through:number):void;
}
export interface FixedLowCheckpoint {
 load(symbol:string,start:number):{end:number;low:string}|undefined;
 save(symbol:string,start:number,end:number,low:string):void;
}

/** Cache completed candles. Overlapping robots share the same reads per symbol. */
export class LowHistory {
 private cache=new Map<string,Map<number,LowPricePoint>>();private tails=new Map<string,Promise<unknown>>();
 private windows=new Map<string,Map<number,{end:number;low:RollingLow}>>();
 private lastPrune=new Map<string,number>();
 constructor(private load:(symbol:string,start:number,end:number)=>Promise<LowPricePoint[]>,private step=1000,private saved?:LowCache){ }
 read(symbol:string,start:number,end:number):Promise<LowPricePoint[]>{
  return this.serialize(symbol,()=>this.readRun(symbol,start,end));
 }
 minimum(symbol:string,start:number,end:number):Promise<LowPricePoint>{
  return this.serialize(symbol,async()=>{
   const width=end-start;
   this.validate(start,end);
   let windows=this.windows.get(symbol);
   if(!windows){windows=new Map();this.windows.set(symbol,windows);}
   let window=windows.get(width);
   if(!window||window.end<start||window.end>end){window={end:start,low:new RollingLow()};windows.set(width,window);}
   if(window.end<end){
    const rows=await this.readRun(symbol,window.end,end);
    for(const row of rows)window.low.add(row.time,Number(row.low));
    window.end=end;
   }
   const point=window.low.minimumPoint(start)!;
   return this.cache.get(symbol)!.get(point.time)!;
  });
 }
 private serialize<T>(symbol:string,work:()=>Promise<T>):Promise<T>{
  const pending=(this.tails.get(symbol)??Promise.resolve()).catch(()=>{}).then(work);
  this.tails.set(symbol,pending);void pending.finally(()=>{if(this.tails.get(symbol)===pending)this.tails.delete(symbol);}).catch(()=>{});return pending;
 }
 private validate(start:number,end:number){
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%this.step||end%this.step||end<=start||
    end-start>Math.max(86400_000,this.step*1000))throw new Error('Ventana de mínimos inválida');
 }
 private async readRun(symbol:string,start:number,end:number){
  this.validate(start,end);
  let cache=this.cache.get(symbol);if(!cache){cache=new Map();this.cache.set(symbol,cache);}
  if(end-(this.lastPrune.get(symbol)??-Infinity)>=60_000){
   this.lastPrune.set(symbol,end);
   for(const time of cache.keys())if(time<end-Math.max(86400_000,this.step*1000)-60_000)cache.delete(time);
  }
  const step=this.step;
  for(let cursor=start;cursor<end;){
   if(cache.has(cursor)){cursor+=step;continue;}
   let until=cursor+step;while(until<end&&until-cursor<1000*step&&!cache.has(until))until+=step;
   for(const point of this.saved?.load(symbol,cursor,until)??[]){
    if(point.time>=cursor&&point.time<until&&point.time%step===0&&validLow(point.low))cache.set(point.time,point);
   }
   while(cursor<until){
    if(cache.has(cursor)){cursor+=step;continue;}
    let gap=cursor+step;while(gap<until&&!cache.has(gap))gap+=step;
    const batch=await this.load(symbol,cursor,gap),byTime=new Map(batch.map(point=>[point.time,point]));
    const completed:LowPricePoint[]=[];
    for(let t=cursor;t<gap;t+=step){
     const point=byTime.get(t);
     if(!point||!validLow(point.low))throw new Error('Historial incompleto para validar cercanía al mínimo; no se enviará la compra de repetición');
     completed.push(point);
    }
    this.saved?.save(symbol,completed,end);
    for(const point of completed)cache.set(point.time,point);
    cursor=gap;
   }
  }
  const rows:LowPricePoint[]=[];for(let t=start;t<end;t+=step)rows.push(cache.get(t)!);return rows;
 }
}
const validLow=(low:string)=>Number.isFinite(Number(low))&&Number(low)>0;

/** Complete minutes contain the exact low. Only the window's partial minutes need second data. */
export class RollingMarketLow {
 constructor(private seconds:LowHistory,private minutes:LowHistory){}
 async minimum(symbol:string,start:number,end:number):Promise<LowPricePoint>{
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%1000||end%1000||end<=start||end-start>86400_000)throw new Error('Ventana de mínimos inválida');
  const from=Math.ceil(start/60_000)*60_000;
  const to=Math.floor(end/60_000)*60_000;
  if(from>=to)return this.seconds.minimum(symbol,start,end);
  const ranges=[this.minutes.minimum(symbol,from,to)];
  if(start<from)ranges.push(this.seconds.read(symbol,start,from).then(minimumPoint));
  if(to<end)ranges.push(this.seconds.read(symbol,to,end).then(minimumPoint));
  return minimumPoint(await Promise.all(ranges));
 }
}
function minimumPoint(points:LowPricePoint[]){
 return points.reduce((best,point)=>Number(point.low)<Number(best.low)||Number(point.low)===Number(best.low)&&point.time>best.time?point:best);
}

/** A fixed start can span days: aggregate complete hours/minutes and exact second edges. */
export class FixedLowHistory {
 private states=new Map<string,{end:number;low?:string}>();private tails=new Map<string,Promise<unknown>>();
 constructor(private load:(symbol:string,start:number,end:number,interval:'1s'|'1m'|'1h')=>Promise<LowPricePoint[]>,private saved?:FixedLowCheckpoint){ }
 read(symbol:string,start:number,end:number):Promise<string>{
  const key=symbol+'|'+start,pending=(this.tails.get(key)??Promise.resolve()).catch(()=>{}).then(async()=>{
   if(!Number.isSafeInteger(start)||start%1000||end%1000||start>=end)throw new Error('La fecha inicial del mínimo debe ser anterior al precio actual');
   let state=this.states.get(key);
   if(!state||state.end>end){
    const saved=this.saved?.load(symbol,start);
    state=saved&&saved.end>start&&saved.end<=end&&saved.end%1000===0&&validLow(saved.low)?saved:{end:start};
    this.states.set(key,state);
   }
   while(state.end<end){const from=state.end,remaining=end-from,step=from%3600000===0&&remaining>=3600000?3600000:from%60000===0&&remaining>=60000?60000:1000;
    const edge=step===3600000?end:step===60000?Math.min(end,Math.floor(from/3600000)*3600000+3600000):Math.min(end,Math.floor(from/60000)*60000+60000);
    const count=Math.min(1000,Math.floor((edge-from)/step)),until=from+count*step,rows=await this.load(symbol,from,until,step===3600000?'1h':step===60000?'1m':'1s'),map=new Map(rows.map(r=>[r.time,r]));
    let low=state.low;for(let t=from;t<until;t+=step){const row=map.get(t);if(!row||!Number.isFinite(Number(row.low))||Number(row.low)<=0)throw new Error('Historial incompleto desde la fecha elegida');if(low===undefined||Number(row.low)<Number(low))low=row.low;}
    state.low=low;state.end=until;
    if(low!==undefined)this.saved?.save(symbol,start,until,low);
   }
   return state.low!;
  });this.tails.set(key,pending);void pending.finally(()=>{if(this.tails.get(key)===pending)this.tails.delete(key);}).catch(()=>{});return pending;
 }
}
