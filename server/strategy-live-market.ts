import Decimal from 'decimal.js';
import { aggregate15s, decodeBar, type Bar, type Scale, type SourceInterval } from '../shared/market-bars';
import { costFloorPct } from '../shared/market-features';
import type { LiveObservation } from '../shared/strategies/live-observation';
import type { StrategyRequest } from '../shared/strategies/parameters';
import { evaluateStrategy } from '../shared/strategies/registry';
import type { RangeRule, ReadContext } from '../shared/strategies/types';
import type { SymbolInfo } from '../shared/types';
import type { BacktestWorkQueue } from './backtest-work';
import { diagnostics } from './diagnostics';
import type { OpportunityMarket } from './opportunity-market';
import { ProtectionPrices } from './protection-prices';
import { downloadKlinePages } from './snapshot-source';

const WINDOWS={
  micro:{step:15_000,count:960,interval:'1s'},
  short:{step:60_000,count:720,interval:'1m'},
  day:{step:300_000,count:288,interval:'5m'},
} as const satisfies Record<string,{step:number;count:number;interval:SourceInterval}>;
type LiveScale=keyof typeof WINDOWS;
const SCALES=Object.keys(WINDOWS) as LiveScale[];
const LEASE_MS=15_000;
const RECHECK_MS=4000;
const MAX_SYMBOLS=4;

type Trade={price:string;at:number};
interface FeedState {
  symbol:string;
  expiresAt:number;
  nextCheckAt:number;
  offset?:number;
  clockAt?:number;
  info?:SymbolInfo;
  trade?:Trade;
  history:Record<LiveScale,Map<number,Bar>>;
  seconds:Map<number,Bar>;
  reset:boolean;
  primed:boolean;
  controller:AbortController;
  pending?:Promise<void>;
  recoveryFailed?:boolean;
  loading?:{phase:'queue'|'clock'|'filters'|LiveScale;pages:number};
  clockMessage?:string;
}

export interface LiveMarketReader {
  allowed?():boolean;
  time(signal:AbortSignal):ReturnType<OpportunityMarket['time']>;
  filters(symbol:string,signal:AbortSignal):Promise<SymbolInfo>;
  warmup(symbol:string,at:number,signal:AbortSignal,onPages?:(count:number)=>void,onScale?:(scale:LiveScale)=>void):Promise<Record<Scale,Bar[]>>;
  bars(symbol:string,interval:SourceInterval,from:number,to:number,signal:AbortSignal):Promise<Bar[]>;
}
type StreamEvents={trade:(symbol:string,price:string,at:number)=>void; closed:(event:unknown)=>void; connection:(connected:boolean)=>void};
type MarketStream={watch:(symbols:Set<string>)=>void;close:()=>void};

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object';
function decimal(value:unknown) {
  if(typeof value!=='string'||value.length>80||!/^\d+(?:\.\d+)?$/.test(value))return undefined;
  return new Decimal(value).toFixed();
}
export function decodeLiveKline(event:unknown){
  if(!record(event)||event.e!=='kline'||typeof event.s!=='string'||!record(event.k)||!Number.isSafeInteger(event.E))return;
  const k=event.k;
  const step=k.i==='1s'?1000:k.i==='1m'?60_000:k.i==='5m'?300_000:0;
  if(!step||k.x!==true||k.s!==event.s||typeof k.t!=='number'||k.t%step!==0||
    k.T!==k.t+step-1||Number(event.E)<Number(k.T))return;
  const bar=decodeBar({t:k.t,o:decimal(k.o),h:decimal(k.h),l:decimal(k.l),c:decimal(k.c),baseVolume:decimal(k.v),
    quoteVolume:decimal(k.q),takerBuyBase:decimal(k.V),takerBuyQuote:decimal(k.Q),trades:k.n});
  if(bar)return {symbol:event.s,interval:k.i,bar};
}

export function liveMarketReader(market:OpportunityMarket):LiveMarketReader{
  return {
    allowed:market.gate.allowed,
    time:signal=>market.liveTime(signal),
    filters:(symbol,signal)=>market.filters(symbol,signal),
    warmup:(symbol,at,signal,onPages,onScale)=>market.warmup(symbol,at,signal,onPages,onScale),
    async bars(symbol,interval,from,toExclusive,signal){
      const rows:Bar[]=[];
      for await(const page of downloadKlinePages({symbol,interval,from,toExclusive,signal,
        request:market.request,now:market.now,waitForBackground:market.gate.wait})){
        if(page.failed||page.gaps.length)throw new Error('Hay velas pendientes de recuperar.');
        rows.push(...page.bars);
      }
      return rows;
    },
  };
}

/** Public market observation. This feed carries no strategy activation grants. */
export class StrategyLiveMarket {
  readonly families=[] as const;
  private readonly feeds=new Map<string,FeedState>();
  private readonly work=new Set<Promise<void>>();
  private readonly stream:MarketStream;
  private connected=false;
  private timer?:ReturnType<typeof setInterval>;
  private closed=false;

  constructor(private readonly reader:LiveMarketReader,private readonly queue:BacktestWorkQueue,
    private readonly now=Date.now,makeStream:(events:StreamEvents)=>MarketStream=events=>
      new ProtectionPrices('real',events.trade,undefined,2000,events)){
    this.stream=makeStream({trade:(symbol,value,at)=>this.onTrade(symbol,value,at),closed:event=>this.onCandle(event),
      connection:connected=>this.onConnection(connected)});
  }

  private expire(){
    let changed=false;
    for(const [symbol,feed] of this.feeds)if(feed.expiresAt<=this.now()){
      feed.controller.abort();
      this.feeds.delete(symbol);
      changed=true;
    }
    if(changed)this.stream.watch(new Set(this.feeds.keys()));
    if(!this.feeds.size){clearInterval(this.timer);this.timer=undefined;}
  }

  private onConnection(connected:boolean){
    this.connected=connected;
    for(const feed of this.feeds.values()){
      feed.trade=undefined;
      feed.seconds.clear();
      feed.nextCheckAt=0;
    }
  }

  private onTrade(symbol:string,value:string,at:number){
    const feed=this.feeds.get(symbol);
    if(!feed||!this.connected||!Number.isSafeInteger(at)||at<0||at<(feed.trade?.at??0))return;
    const marketAt=this.marketNow(feed);
    if(marketAt!==undefined&&at>marketAt+2000)return;
    const price=decimal(value);
    if(price&&Number(price)>0&&Number.isFinite(Number(price)))feed.trade={price,at};
  }

  private insert(feed:FeedState,scale:LiveScale,bar:Bar,authoritative=false){
    const rows=feed.history[scale],prior=rows.get(bar.t);
    if(prior&&Object.keys(prior).some(key=>prior[key as keyof Bar]!==bar[key as keyof Bar])&&!authoritative){
      feed.reset=true;
      feed.nextCheckAt=0;
      return;
    }
    rows.set(bar.t,bar);
    if(rows.size>WINDOWS[scale].count+32)rows.delete(Math.min(...rows.keys()));
  }

  private onCandle(event:unknown){
    const update=decodeLiveKline(event);
    if(!update||!this.connected)return;
    const feed=this.feeds.get(update.symbol);
    if(!feed)return;
    const {bar,interval}=update;
    const marketAt=this.marketNow(feed);
    if(marketAt!==undefined&&bar.t>marketAt+2000)return;
    if(interval!=='1s'){
      this.insert(feed,interval==='1m'?'short':'day',bar);
      return;
    }
    const old=feed.seconds.get(bar.t);
    if(old&&JSON.stringify(old)!==JSON.stringify(bar)){
      feed.reset=true;feed.nextCheckAt=0;return;
    }
    feed.seconds.set(bar.t,bar);
    for(const at of feed.seconds.keys())if(at<bar.t-30_000)feed.seconds.delete(at);
    const start=Math.floor(bar.t/15_000)*15_000;
    const seconds=Array.from({length:15},(_,index)=>feed.seconds.get(start+index*1000));
    if(seconds.every((row):row is Bar=>!!row)){
      const aggregate=aggregate15s(start,seconds);
      if(aggregate)this.insert(feed,'micro',aggregate);
    }
  }

  observe(symbol:string,request:StrategyRequest,costPerSidePct:number,frozenRange?:RangeRule):LiveObservation{
    this.expire();
    if(this.closed)throw new Error('La observación en vivo está detenida.');
    let feed=this.feeds.get(symbol);
    if(!feed){
      if(this.feeds.size>=MAX_SYMBOLS)throw new Error('Hay demasiados pares en observación. Cierra una observación o espera a que caduque.');
      feed={symbol,expiresAt:this.now()+LEASE_MS,nextCheckAt:0,history:{micro:new Map(),short:new Map(),day:new Map()},
        seconds:new Map(),reset:false,primed:false,controller:new AbortController()};
      this.feeds.set(symbol,feed);
      this.stream.watch(new Set(this.feeds.keys()));
      this.timer??=setInterval(()=>this.expire(),1000).unref();
    }
    feed.expiresAt=this.now()+LEASE_MS;
    this.refresh(feed);
    if(!this.connected)return {symbol,status:'disconnected',message:'Esperando conexión del mercado público.'};
    const context=this.context(symbol);
    if(!context&&this.reader.allowed?.()===false)return {symbol,status:'paused',
      message:'Carga en pausa mientras el motor atiende una entrada o protección. Se reanudará automáticamente.'};
    if(!context&&feed.clockMessage)return {symbol,status:'stale',message:feed.clockMessage};
    if(!feed.primed)return feed.recoveryFailed
      ? {symbol,status:'gap',message:'El proveedor aún no entrega el histórico completo del par. Se volverá a consultar.'}
      : {symbol,status:'warming',message:this.loadingMessage(feed)};
    if(!context){
      const at=this.marketNow(feed),age=feed.trade&&at!==undefined?at-feed.trade.at:Infinity;
      return age<0||age>2000
        ? {symbol,status:'stale',message:'Esperando una operación reciente con hora verificada.'}
        : {symbol,status:'gap',message:'Recuperando velas cerradas faltantes. La señal queda en espera.'};
    }
    const decision=evaluateStrategy({...context,costFloorPct:costFloorPct(costPerSidePct,costPerSidePct)},request,{frozenRange});
    return {symbol,status:'ready',asOf:context.at,tradeAt:feed.trade!.at,price:feed.trade!.price,decision};
  }

  private loadingMessage(feed:FeedState){
    const {phase,pages}=feed.loading??{phase:'queue',pages:0};
    const messages={queue:'Esperando un turno en la cola de análisis.',clock:'Verificando la hora de Binance.',
      filters:'Consultando los filtros del par.',day:'Cargando velas de 5 minutos.',
      short:'Cargando velas de 1 minuto.',micro:'Cargando historial de 4 horas para formar velas de 15 segundos.'};
    return messages[phase]+(pages>0?` Páginas recibidas: ${pages}.`:'');
  }

  private marketNow(feed:FeedState){
    const now=this.now();
    return feed.offset!==undefined&&feed.clockAt!==undefined&&now-feed.clockAt<=90_000?now+feed.offset:undefined;
  }

  context(symbol:string):ReadContext|undefined{
    const feed=this.feeds.get(symbol);
    if(!feed||!this.connected||!feed.primed||feed.reset||!feed.info||feed.expiresAt<=this.now())return;
    const at=this.marketNow(feed),trade=feed.trade;
    if(at===undefined||!trade||trade.at>at||at-trade.at>2000)return;
    const closed:ReadContext['closed']={micro:[],short:[],day:[],week:[],macro:[]};
    for(const scale of SCALES){
      const {step,count}=WINDOWS[scale],edge=Math.floor(at/step)*step;
      const window:Bar[]=[];
      for(let t=edge-count*step;t<edge;t+=step){
        const bar=feed.history[scale].get(t);
        if(!bar)return;
        window.push(bar);
      }
      closed[scale]=window;
    }
    return {symbol,at,closed,costFloorPct:0,marketInfo:feed.info};
  }

  private refresh(feed:FeedState){
    if(feed.pending||this.now()<feed.nextCheckAt||feed.controller.signal.aborted||this.reader.allowed?.()===false)return;
    const loading:NonNullable<FeedState['loading']>={phase:'queue',pages:0};
    feed.loading=loading;
    const task:Promise<void>=this.queue.run(feed.controller.signal,async signal=>{
      loading.phase='clock';
      const clock=await this.reader.time(signal);
      if(clock.clockSource!=='exchange'||clock.latencyMs>1500){
        feed.offset=undefined;
        feed.clockMessage=clock.issue?.kind==='rate-limit'?
          'Binance limitó las consultas públicas. La observación se reanudará cuando termine la pausa.':
          clock.latencyMs>1500?`Binance tardó ${clock.latencyMs} ms en responder la consulta de hora. Se intentará una nueva lectura.`:
          clock.issue?.httpStatus?`Binance respondió HTTP ${clock.issue.httpStatus} al consultar su hora. La señal queda en espera.`:
          'El servicio público de hora de Binance no respondió. Se volverá a intentar.';
        return;
      }
      feed.clockMessage=undefined;
      feed.offset=clock.offsetMs;feed.clockAt=this.now();
      const at=this.now()+clock.offsetMs;
      loading.phase='filters';
      feed.info=await this.reader.filters(feed.symbol,signal);
      if(!feed.primed||feed.reset){
        feed.reset=false;
        const initial=await this.reader.warmup(feed.symbol,at,signal,count=>{loading.pages+=count;},scale=>{loading.phase=scale;});
        signal.throwIfAborted();
        for(const scale of SCALES)for(const bar of initial[scale])this.insert(feed,scale,bar,true);
        feed.primed=true;
        feed.recoveryFailed=false;
        return;
      }
      for(const scale of SCALES){
        const {step,count,interval}=WINDOWS[scale];
        const edge=Math.floor((at-2500)/step)*step;
        const first=Math.floor(at/step)*step-count*step;
        let missing=first;
        while(missing<edge&&feed.history[scale].has(missing))missing+=step;
        if(missing===edge)continue;
        if(edge-missing>6*60_000){feed.reset=true;return;}
        const rows=await this.reader.bars(feed.symbol,interval,missing,edge,signal);
        signal.throwIfAborted();
        if(scale==='micro'){
          for(let index=0;index<rows.length;index+=15){
            const bar=aggregate15s(missing+index*1000,rows.slice(index,index+15));
            if(!bar)throw new Error('Faltan segundos consecutivos para recuperar la vela.');
            this.insert(feed,scale,bar,true);
          }
        }else for(const bar of rows)this.insert(feed,scale,bar,true);
      }
      feed.recoveryFailed=false;
    }).catch(error=>{
      if(!feed.controller.signal.aborted){
        if(!feed.recoveryFailed)diagnostics.log('warn','STRATEGY_LIVE_RECOVERY_PENDING',{symbol:feed.symbol},error);
        feed.recoveryFailed=true;
      }
    }).finally(()=>{this.work.delete(task);feed.pending=undefined;feed.nextCheckAt=this.now()+RECHECK_MS;});
    feed.pending=task;
    this.work.add(task);
  }

  async stop(){
    this.closed=true;
    clearInterval(this.timer);
    this.stream.close();
    for(const feed of this.feeds.values())feed.controller.abort();
    this.feeds.clear();
    await Promise.allSettled(this.work);
  }
}
