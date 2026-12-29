import type { Store } from './store';
import type { BStock, BStockStats, BStocksSnapshot, BStockComparison, BStockMetric, BStockHistory } from '../shared/bstocks';
import {loadBStockHistory} from './bstocks-history';
import { chileLocal, chileToUtc } from '../shared/schedule';
import { MARKET_SESSION_CLOSE } from '../shared/market-session';
import { shiftDay, calculateProbability } from './probability';
import { publicRateLimitedFetch } from './binance-rate-limit';
import { BackgroundPausedError } from './trading-priority';

type Candle=[number,string,string,string,string,string,number,...unknown[]];
type BStockLow={at:string;low?:number;warning?:string};
const MINUTE=60_000,HOUR=60*MINUTE,DAY=24*HOUR;
const COMPARISON_VERSION=2;
type Extremes={low:number;high:number};
function candleExtremes(candles:Candle[],start:number,end:number,step:number):Extremes|undefined{
  if(candles.length!==Math.ceil((end-start)/step))return;
  let low=Infinity,high=-Infinity;
  for(const [index,candle] of candles.entries()){
    const bottom=Number(candle[3]),top=Number(candle[2]);
    if(candle[0]!==start+index*step||!Number.isFinite(top)||!(bottom>0)||top<bottom)return;
    low=Math.min(low,bottom);high=Math.max(high,top);
  }
  return {low,high};
}
function rangeMetrics(open:number,close:number,extremes:Extremes){
  const low=Math.min(open,close,extremes.low),high=Math.max(open,close,extremes.high);
  return {lowDistance:(close/low-1)*100,peakRise:(high-open)*100/open,
    retracement:high>open?(high-close)*100/(high-open):undefined};
}
class ReadQueue {
  private tasks=new Map<string,{symbol:string;work:()=>Promise<void>}>();
  private active=0;
  constructor(private concurrency:number,private allowed:()=>boolean,private preferred:()=>Set<string>){}
  add(key:string,symbol:string,work:()=>Promise<void>){this.tasks.set(key,{symbol,work});this.drain();}
  drain(){
    while(this.active<this.concurrency&&this.tasks.size&&this.allowed()){
      const [key,task]=[...this.tasks.entries()].find(([,task])=>this.preferred().has(task.symbol))??this.tasks.entries().next().value!;
      this.tasks.delete(key);this.active++;
      void task.work().finally(()=>{this.active--;this.drain();});
    }
  }
}
export function bstockProducts(data:{s:string;an?:string;st:string;tags?:string[];q:string}[]):BStock[]{
  return data.filter(p=>p.q==='USDT'&&p.tags?.some(t=>t.toLowerCase()==='bstocks')).map(p=>({symbol:p.s,name:p.an??p.s,status:p.st})).sort((a,b)=>a.symbol.localeCompare(b.symbol));
}
export class BStocksReader {
  private catalogPending?:Promise<void>;
  private retryAt=0;
  private warning?:string;
  private preferred=new Set<string>();
  private queue=new ReadQueue(1,()=>this.allowed(),()=>this.preferred);
  private lows=new ReadQueue(1,()=>this.allowed(),()=>this.preferred);
  private comparisons=new ReadQueue(2,()=>this.allowed(),()=>this.preferred);
  private historyQueue=new ReadQueue(1,()=>this.allowed(),()=>this.preferred);
  private pending=new Set<string>();
  private errors=new Map<string,{message:string;at:number}>();
  private sessionWindow?:{day:string;opening:string;from:string;to:string};
  constructor(private store:Store,private allowed=()=>true,private request:typeof fetch=fetch){}
  prioritize(symbols:string[]){this.preferred=new Set(symbols);this.queue.drain();this.lows.drain();this.comparisons.drain();this.historyQueue.drain();}
  history(symbol:string,currentPrice?:number):Pick<BStockMetric,'historical'|'historyPending'|'historyError'>{
    const key='bstocks-history:'+symbol,error=this.errors.get(key);
    let saved=this.store.get<BStockHistory>(key);
    if(saved&&currentPrice!==undefined&&Number.isFinite(currentPrice)&&currentPrice>0&&(currentPrice>saved.high||currentPrice<saved.low)){
      saved={...saved,high:Math.max(saved.high,currentPrice),low:Math.min(saved.low,currentPrice)};this.store.set(key,saved);
    }
    if((!saved||Date.now()-Date.parse(saved.at)>=3600000)&&!this.pending.has(key)&&(!error||Date.now()-error.at>=60000)&&this.allowed()){
      this.pending.add(key);
      this.historyQueue.add(key,symbol,async()=>{
        try{await loadBStockHistory(this.store,symbol,url=>this.json(url));this.errors.delete(key);}
        catch(error){this.errors.set(key,{message:(error as Error).message,at:Date.now()});}
        finally{this.pending.delete(key);}
      });
    }
    return {historical:saved,historyPending:this.pending.has(key),historyError:error?.message};
  }
  private async json(path:string){
    if(!this.allowed())throw new BackgroundPausedError();
    const response=await publicRateLimitedFetch(this.request,path,{signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw new Error(`Binance HTTP ${response.status}`);
    return response.json();
  }
  snapshot():BStocksSnapshot{return {...(this.store.get<BStocksSnapshot>('bstocks-catalog')??{rows:[]}),warning:this.warning};}
  async refresh(){
    if(this.catalogPending)return this.catalogPending;
    const saved=this.snapshot();if(saved.at&&Date.now()-saved.at<DAY||Date.now()<this.retryAt)return;
    this.catalogPending=(async()=>{
      try{
        const data=await this.json('https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products?includeEtf=true');
        if(data.code!=='000000'||!Array.isArray(data.data))throw new Error('Catálogo bStocks inválido');
        const rows=bstockProducts(data.data);if(!rows.length)throw new Error('Binance devolvió un catálogo bStocks vacío');
        this.store.set('bstocks-catalog',{at:Date.now(),rows});this.warning=undefined;
      }catch(error){this.warning=(error as Error).message;this.retryAt=Date.now()+60000;}
    })().finally(()=>{this.catalogPending=undefined;});return this.catalogPending;
  }
  stats(symbol:string,days:number,opening:string,from?:string,to?:string):BStockMetric{
    const now=Date.now(),key=`bstocks-base:${symbol}:${opening}`,lowKey=`bstocks-low:${symbol}:${days}`;
    let base=this.store.get<BStockStats>(key);
    let low=this.store.get<BStockLow>(lowKey);
    const legacy=(!base||!low)?this.store.get<BStockStats>(`bstocks-stats:${symbol}:${days}:${opening}::`):undefined;
    if(!base){
      const previous=legacy??this.store.get<BStockStats>(`bstocks-stats:${symbol}:7:${opening}::`);
      if(previous){
        const {low,distance,warning,...rest}=previous;
        base=rest;
        this.store.set(key,base);
      }
    }
    if(!low&&legacy){
      low={at:legacy.at,low:legacy.low,warning:legacy.warning};
      this.store.set(lowKey,low);
    }
    if(!base||base.version!==2||now-Date.parse(base.at)>60000)this.enqueue(this.queue,key,symbol,()=>this.calculate(symbol,opening));
    if(!low||now-Date.parse(low.at)>60000)this.enqueue(this.lows,lowKey,symbol,()=>this.calculateLow(symbol,days));
    const local=chileLocal(new Date(now)),day=local.slice(0,10);
    const weekday=new Date(day+'T12:00:00Z').getUTCDay();
    let session:BStockComparison|undefined;
    let live=false;
    let sessionState:BStockMetric['sessionState']='out-of-session';
    let sessionPending=false,sessionError:string|undefined;
    if(weekday>0&&weekday<6&&local.slice(11)>=opening){
      if(this.sessionWindow?.day!==day||this.sessionWindow.opening!==opening){
        this.sessionWindow={day,opening,from:chileToUtc(`${day}T${opening}`),to:chileToUtc(`${day}T${MARKET_SESSION_CLOSE}`)};
      }
      live=now<Date.parse(this.sessionWindow.to);
      const sessionRead=this.readComparison(symbol,this.sessionWindow.from,live?undefined:this.sessionWindow.to,now,!live);
      session=sessionRead.comparison;sessionPending=sessionRead.comparisonPending;sessionError=sessionRead.comparisonError;
      sessionState=session?live?'live':'closed':sessionError?'error':sessionPending?'pending':this.allowed()?'pending':'paused';
    }
    const price=live?session?.toPrice??base?.price:base?.price;
    const metric:BStockMetric={
      stats:base&&{...base,price:price??base.price,...(low?.low===undefined?{}:{low:low.low,distance:((price??base.price)/low.low-1)*100}),...(low?.warning?{warning:low.warning}:{})},
      session,sessionState,sessionPending,...(sessionError?{sessionError}:{}),price,priceAt:live?session?.toAt??base?.at:base?.at,
      error:this.errors.get(key)?.message,pending:this.pending.has(key),
      lowPending:this.pending.has(lowKey),lowError:this.errors.get(lowKey)?.message,comparisonPending:false,
    };
    if(from&&Date.parse(from)<=now&&(!to||Date.parse(to)<=now)){
      const start=new Date(from).toISOString(),end=to?new Date(to).toISOString():undefined;
      const window=this.sessionWindow;
      const sameClose=end!==undefined&&window?.day===day&&start===window.from&&end===window.to;
      Object.assign(metric,this.readComparison(symbol,start,end,now,sameClose));
    }
    return metric;
  }
  private readComparison(symbol:string,from:string,to:string|undefined,now:number,closingSession=false){
    const key=`bstocks-comparison:${symbol}:${from}:${to??''}${closingSession?':session-close':''}`;
    const comparison=this.store.get<BStockComparison>(key);
    if(!comparison||comparison.version!==COMPARISON_VERSION||!to&&now-Date.parse(comparison.at)>60000)
      this.enqueue(this.comparisons,key,symbol,()=>this.compare(symbol,from,to,closingSession));
    return {comparison,comparisonError:this.errors.get(key)?.message,comparisonPending:this.pending.has(key)};
  }
  private enqueue(queue:ReadQueue,key:string,symbol:string,calculate:()=>Promise<unknown>){
    const error=this.errors.get(key);
    if(this.pending.has(key)||error&&Date.now()-error.at<=60000||!this.allowed())return;
    this.pending.add(key);
    queue.add(key,symbol,async()=>{
      try{this.store.set(key,await calculate());this.errors.delete(key);}
      catch(error){this.errors.set(key,{message:(error as Error).message,at:Date.now()});}
      finally{this.pending.delete(key);}
    });
  }
  private async candles(symbol:string,interval:string,start:number,end:number):Promise<Candle[]>{
    const rows:Candle[]=[];let cursor=start;
    while(cursor<end){
      const query=new URLSearchParams({symbol,interval,startTime:String(cursor),endTime:String(end-1),limit:'1000'});
      const data=await this.json(`https://data-api.binance.vision/api/v3/klines?${query}`);
      if(!Array.isArray(data))throw new Error('Historial de Binance inválido');
      if(!data.length)break;rows.push(...data);
      const next=Number(data.at(-1)[6])+1;if(next<=cursor)throw new Error('Historial sin avance');cursor=next;
    }
    return rows;
  }
  private async point(symbol:string,time:number,close=false){
    const minute=Math.floor(time/60000)*60000;
    const key=`bstocks-point:${symbol}:${minute}:${close}`;
    const saved=this.store.get<{price:number;at:string}>(key);if(saved)return saved;
    const rows=await this.candles(symbol,'1m',minute,minute+60000);
    if(!rows.length||rows[0][0]!==minute)throw new Error('Sin precio para la hora seleccionada');
    const price=Number(rows[0][close?4:1]);if(!(price>0))throw new Error('Precio histórico inválido');
    const result={price,at:new Date(minute).toISOString()};
    if(!close||rows[0][6]<Date.now())this.store.set(key,result);
    return result;
  }
  private async compare(symbol:string,from:string,to?:string,closingSession=false):Promise<BStockComparison>{
    const start=Date.parse(from);
    const a=await this.point(symbol,start);
    const fixedEnd=to?Date.parse(to):undefined;
    const b=fixedEnd===undefined
      ?{price:Number((await this.json(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${symbol}`)).price),at:new Date(Date.now()).toISOString()}
      :await this.point(symbol,fixedEnd-(closingSession?MINUTE:0),closingSession);
    if(!(b.price>0))throw new Error('Precio final no disponible');
    const end=fixedEnd??Date.parse(b.at);
    const extremes=await this.intervalExtremes(symbol,start,end);
    return {version:COMPARISON_VERSION,at:new Date(Date.now()).toISOString(),fromPrice:a.price,toPrice:b.price,fromAt:a.at,toAt:closingSession&&to?to:b.at,returnPercent:(b.price/a.price-1)*100,
      ...(extremes?rangeMetrics(a.price,b.price,extremes):{})};
  }
  private async intervalExtremes(symbol:string,start:number,end:number):Promise<Extremes|undefined>{
    // Use only whole coarse candles; keep both edges at minute precision.
    if(end-start<=DAY)return candleExtremes(await this.candles(symbol,'1m',start,end),start,end,MINUTE);
    const firstHour=Math.ceil(start/HOUR)*HOUR,lastHour=Math.floor(end/HOUR)*HOUR;
    const firstDay=Math.min(Math.ceil(firstHour/DAY)*DAY,lastHour),lastDay=Math.max(firstDay,Math.floor(lastHour/DAY)*DAY);
    const parts:[number,number,string,number][]=[
      [start,firstHour,'1m',MINUTE],[firstHour,firstDay,'1h',HOUR],[firstDay,lastDay,'1d',DAY],
      [lastDay,lastHour,'1h',HOUR],[lastHour,end,'1m',MINUTE],
    ];
    let low=Infinity,high=-Infinity;
    for(const [from,to,interval,step] of parts){
      if(from===to)continue;
      const extremes=candleExtremes(await this.candles(symbol,interval,from,to),from,to,step);
      if(!extremes)return;
      low=Math.min(low,extremes.low);high=Math.max(high,extremes.high);
    }
    return {low,high};
  }
  private async calculateLow(symbol:string,days:number):Promise<BStockLow>{
    const now=Date.now();
    // Minute boundaries make the rolling low independent of the UTC daily candle.
    const start=Math.ceil((now-days*DAY)/60000)*60000;
    const hourEnd=Math.ceil(start/3600000)*3600000;
    const history=[...await this.candles(symbol,'1m',start,Math.min(now,hourEnd)),...await this.candles(symbol,'1h',hourEnd,now)];
    const complete=history.length>0&&history[0][0]===start&&history.every((c,i)=>i===0||history[i-1][6]+1===c[0]);
    const low=complete?Math.min(...history.map(c=>Number(c[3]))):undefined;
    return {at:new Date(now).toISOString(),low,warning:complete?undefined:`Historial insuficiente para el mínimo de ${days} días`};
  }
  private async calculate(symbol:string,opening:string):Promise<BStockStats>{
    const now=Date.now(),today=chileLocal(new Date(now)).slice(0,10);
    const ticker=await this.json(`https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${symbol}`);
    const price=Number(ticker.lastPrice);if(!(price>0))throw new Error('Precio no disponible');
    const returns:number[]=[];
    let day=today,redStreak=0,greenStreak=0,streakComplete=false;
    for(let i=0;i<90;i++,day=shiftDay(day,-1)){
      const weekday=new Date(day+'T12:00:00Z').getUTCDay();if(weekday===0||weekday===6)continue;
      const end=Date.parse(chileToUtc(`${day}T${MARKET_SESSION_CLOSE}`));if(end>now)continue;
      const begin=Date.parse(chileToUtc(`${day}T${opening}`)),key=`bstocks-session:${symbol}:${day}:${opening}`;
      let change=this.store.get<number>(key);
      if(change===undefined){
        const candles=await this.candles(symbol,'1m',begin,end);
        if(candles.length!==(end-begin)/60000||candles.some((c,i)=>c[0]!==begin+i*60000))break;
        change=(Number(candles.at(-1)![4])/Number(candles[0][1])-1)*100;this.store.set(key,change);
      }
      returns.unshift(change);
      if(!streakComplete){if(change<0&&!greenStreak)redStreak++;else if(change>0&&!redStreak)greenStreak++;else streakComplete=true;}
      if(returns.length>=5&&streakComplete)break;
    }
    const probability=returns.length>=5&&streakComplete?calculateProbability(symbol,today,returns):undefined;
    const retorno_3d=returns.length>=3?(returns.slice(-3).reduce((total,value)=>total*(1+value/100),1)-1)*100:undefined;
    return {version:2,at:new Date(now).toISOString(),price,redStreak,greenStreak,streakComplete,
      retorno_1d:returns.at(-1),retorno_3d,movimiento_fuerte_5d:returns.length>=5?returns.slice(-5).some(value=>Math.abs(value)>=4):undefined,
      probability:probability?.probabilidad,probabilityReason:probability?undefined:returns.length<5?'Historial insuficiente: se requieren 5 sesiones completas':'No se pudo determinar la racha completa',volume:Number(ticker.quoteVolume)};
  }
}
