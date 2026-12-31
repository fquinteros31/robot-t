import { diagnostics } from './diagnostics';
import { readAttemptMs, remainingReadMs, ReadBudgetError, withReadBudget } from './read-budget';
import { BinanceRateLimitCoordinator, SharedEgressBudget, collectVerifiedOrderFills, defaultEgressBudget, defaultRateLimitCoordinator } from './binance-rate-limit';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import Decimal from 'decimal.js';
import { chileLocal, chileToUtc } from '../shared/schedule';
import type { Account, AccountTrade, Environment, Fill, MarketChanges, Order, SymbolInfo, HighPricePoint } from '../shared/types';
import type { Credentials } from './security';
import { parseExecutionReport, type ExecutionReport } from './execution-report';
import { canonicalUid } from './profile-identity';

import { DEFAULT_MARKET_OPENING_TIME, MARKET_SESSION_CLOSE } from '../shared/market-session';

export function sessionWindow(now=new Date(),openingTime=DEFAULT_MARKET_OPENING_TIME){
  const local=chileLocal(now);let day=local.slice(0,10);const time=local.slice(11);
  const live=time>=openingTime&&time<MARKET_SESSION_CLOSE;
  if(time<openingTime){const previous=new Date(`${day}T12:00:00Z`);previous.setUTCDate(previous.getUTCDate()-1);day=previous.toISOString().slice(0,10);}
  let start:string;
  try{start=chileToUtc(`${day}T${openingTime}`);}
  catch(error){
    // On the spring clock change, Chile skips the first hour of the day.
    if(openingTime>='01:00')throw error;
    start=chileToUtc(`${day}T01:00`);
  }
  return {start:Date.parse(start),end:Date.parse(chileToUtc(`${day}T${MARKET_SESSION_CLOSE}`)),live,day};
}
type SessionWindow=ReturnType<typeof sessionWindow>;

export interface ApiRestrictions {
  enableReading:boolean;
  enableSpotAndMarginTrading:boolean;
  enableWithdrawals?:boolean;
  ipRestrict?:boolean;
  enableInternalTransfer?:boolean;
  permitsUniversalTransfer?:boolean;
  enableMargin?:boolean;
  enableFutures?:boolean;
  enableVanillaOptions?:boolean;
  enablePortfolioMarginTrading?:boolean;
  enableFixApiTrade?:boolean;
}
export type GatewayKeyPolicy='standard'|'vps-real-strict';

export class AccountUidError extends Error {}

/**
 * Parses a Binance account response without losing a 64-bit UID integer. JSON.parse
 * alone rounds integers above Number.MAX_SAFE_INTEGER, so the top-level "uid" token is
 * normalized to canonical decimal text before constructing the internal Account type.
 */
export function parseAccountResponse(text: string): Account {
  let out = '';
  let i = 0;
  let depth = 0;
  let rootObject = false;
  const whitespace = (char: string | undefined) => char === ' ' || char === '\t' || char === '\r' || char === '\n';
  while (i < text.length) {
    const char = text[i];
    if (char === '"') {
      const start = i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '"') { i++; break; }
        i++;
      }
      const rawString = text.slice(start, i);
      if (depth === 1 && rootObject) {
        let colon = i;
        while (whitespace(text[colon])) colon++;
        if (text[colon] === ':') {
          let key: string;
          try { key = JSON.parse(rawString) as string; }
          catch { throw new AccountUidError('Respuesta de cuenta inválida'); }
          if (key === 'uid') {
            out += rawString + text.slice(i, colon + 1);
            let valueStart = colon + 1;
            while (whitespace(text[valueStart])) valueStart++;
            out += text.slice(colon + 1, valueStart);
            let valueEnd = valueStart;
            let parsedValue: unknown;
            if (text[valueStart] === '"') {
              valueEnd = valueStart + 1;
              while (valueEnd < text.length) {
                if (text[valueEnd] === '\\') { valueEnd += 2; continue; }
                if (text[valueEnd] === '"') { valueEnd++; break; }
                valueEnd++;
              }
              try { parsedValue = JSON.parse(text.slice(valueStart, valueEnd)); }
              catch { throw new AccountUidError('UID de Binance inválido'); }
            } else {
              while (valueEnd < text.length && !whitespace(text[valueEnd]) && text[valueEnd] !== ',' && text[valueEnd] !== '}') valueEnd++;
              const token = text.slice(valueStart, valueEnd);
              if (/^-?\d+$/.test(token)) parsedValue = BigInt(token);
              else if (token === 'null') parsedValue = undefined;
              else throw new AccountUidError('UID de Binance inválido');
            }
            let canonical: string;
            try { canonical = canonicalUid(parsedValue); }
            catch (error) { throw new AccountUidError(error instanceof Error ? error.message : 'UID de Binance inválido'); }
            out += JSON.stringify(canonical);
            i = valueEnd;
            continue;
          }
        }
      }
      out += rawString;
      continue;
    }
    if (char === '{' || char === '[') {
      depth++;
      if (depth === 1 && char === '{') rootObject = true;
      out += char;
      i++;
      continue;
    }
    if (char === '}' || char === ']') { depth--; out += char; i++; continue; }
    out += char;
    i++;
  }
  const parsed = JSON.parse(out) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new AccountUidError('Respuesta de cuenta inválida');
  return parsed as Account;
}
function localSocketPressure(error:unknown):boolean {
  if(!(error instanceof Error))return false;
  const code=(error as NodeJS.ErrnoException).code;
  return code==='EADDRINUSE'||code==='EADDRNOTAVAIL'||code==='ENOBUFS'||
    (error instanceof AggregateError&&error.errors.some(localSocketPressure))||
    (error.cause!==error&&localSocketPressure(error.cause));
}
export interface ExitReplacement {cancelResult:'SUCCESS'|'FAILURE'|'NOT_ATTEMPTED';newOrderResult:'SUCCESS'|'FAILURE'|'NOT_ATTEMPTED';cancelResponse?:Order;newOrderResponse?:Order;}
export interface Gateway {
  readonly lastThrottle?: {status:418|429; until:number};
  readonly lastOrderFailure?: {at:number; code:number; uncertain:boolean};
  environment:Environment;streamStatus:string;streamUpdatedAt?:number;readonly accessRejected?:boolean;readonly keyPolicy?:GatewayKeyPolicy;
  apiRestrictions?():Promise<ApiRestrictions>;
  prices?(symbols?:string[]):Promise<{symbol:string;price:string}[]>;
  marketNow?():number|undefined;
  highPrices?(symbol:string,start:number,end:number,interval:'1s'|'1m'|'1h'):Promise<HighPricePoint[]>;
  changes?(symbol:string):Promise<MarketChanges>;
  sessionChange?(symbol:string,window?:SessionWindow):Promise<string|undefined>;
  sessionStats?(symbol:string,window?:SessionWindow):Promise<{change?:string;distanceToLow?:string}>;
  tradeHistory?(symbol:string):Promise<{trades:AccountTrade[];complete:boolean}>;
  recentTrades?(symbol:string):Promise<AccountTrade[]>;
  tradeHistorySince?(symbol:string,fromId:number):Promise<{trades:AccountTrade[];complete:boolean}>;
  trackingReference?(symbol:string,time:number):Promise<string|undefined>;
  observedBuyLow?(order:Order):string|undefined;
  observedSellHigh?(order:Order):string|undefined;
  openingPrice?(symbol:string,time:number):Promise<string>;
  lowPrices?(symbol:string,start:number,end:number,interval?:'1s'|'1m'|'1h'):Promise<import('../shared/types').LowPricePoint[]>;
  account():Promise<Account>;symbols():Promise<SymbolInfo[]>;symbolInfo?(symbol:string):Promise<SymbolInfo|undefined>;ticker(symbol:string):Promise<string>;
  confirmEntryAbsent?(symbol:string,clientId:string,submittedAt:string):Promise<boolean>;
  openOrders?(symbol:string):Promise<Order[]>;
  orderById?(symbol:string,orderId:number):Promise<Order|undefined>;
  replaceExit?(previous:Order,cancelId:string,params:Record<string,string>):Promise<ExitReplacement>;
  order(symbol:string,clientId:string,orderId?:number,submittedAt?:string):Promise<Order|undefined>;place(params:Record<string,string>):Promise<Order>;cancel(symbol:string,clientId:string):Promise<Order>;fills(symbol:string,orderId:number):Promise<Fill[]>;
  manualPnlScope?:string;
  start(onEvent:(clientId?:string,report?:ExecutionReport)=>void,onStream?:(connected:boolean)=>void):void;stop():void;
}
export class BinanceError extends Error {
  httpStatus?:number;
  constructor(readonly code:number,readonly ambiguous:boolean=false,readonly replacement?:ExitReplacement) {
    const messages:Record<number,string>={[-2015]:'API Key, IP no autorizada o permisos incorrectos',[-2014]:'Formato de API Key incorrecto',[-1022]:'Firma incorrecta: revisa el API Secret',[-1021]:'Reloj desincronizado con Binance',[-2010]:'ORDEN RECHAZADA por Binance: revisa saldo, permisos y filtros',[-1013]:'Orden incompatible con los filtros de Binance',[-1003]:'Límite de consultas alcanzado; espera antes de reintentar',[-2013]:'Orden no encontrada en Binance',[-1007]:'Respuesta incierta de Binance; se reconciliará sin reenviar',[-1001]:'BINANCE DESCONECTADO'};
    super(messages[code]??`Binance rechazó la solicitud (código ${code})`);
  }
}
export const streamRetryMs=(failures:number)=>Math.min(60_000,5000*2**Math.min(4,failures));
export class Binance implements Gateway {
  lastThrottle?: {status:418|429; until:number};
  lastOrderFailure?: {at:number; code:number; uncertain:boolean};
  readonly environment:Exclude<Environment,'demo'>;
  readonly keyPolicy:GatewayKeyPolicy;
  manualPnlScope?:string;
  private deniedReads=new Set<string>();
  get accessRejected(){return this.deniedReads.size>0;}
  streamStatus='Desconectado';
  streamUpdatedAt=Date.now();
  private updateStreamStatus(status:string){this.streamStatus=status;this.streamUpdatedAt=Date.now();}
  private symbolCache?:{at:number;symbols:SymbolInfo[]};
  private symbolsPending?:Promise<SymbolInfo[]>;
  private accountPending?:Promise<Account>;
  private restrictionsPending?:Promise<ApiRestrictions>;
  private tickerPending=new Map<string,Promise<string>>();
  private symbolReads=new Map<string,Promise<SymbolInfo|undefined>>();
  private symbolDetails=new Map<string,{at:number;info:SymbolInfo|undefined}>();
  private ws?:WebSocket;private timer?:ReturnType<typeof setTimeout>;private rotate?:ReturnType<typeof setTimeout>;private heartbeat?:ReturnType<typeof setInterval>;private subscribeTimer?:ReturnType<typeof setTimeout>;private streamGeneration=0;private stopped=false;private syncedAt=-Infinity;private serverClock=0;private syncVersion=0;private syncPending?:Promise<void>;private throttleUntil=0;
  private weightSampleAt=-Infinity;
  private localSocketRetryAt=0;
  private readonly egressBudget:SharedEgressBudget;
  private readonly egressKey:string;
  constructor(private credentials:Credentials,private rateLimiter:BinanceRateLimitCoordinator=defaultRateLimitCoordinator,manualPnlScope?:string,options:{keyPolicy?:GatewayKeyPolicy;egressBudget?:SharedEgressBudget;egressKey?:string}={}) {
    this.environment=credentials.environment;
    this.keyPolicy=options.keyPolicy??'standard';
    this.egressBudget=options.egressBudget??defaultEgressBudget;
    this.egressKey=options.egressKey??'default-egress';
    // Legacy B04 fallback used only to locate pre-migration rows. New accounts inject
    // their persisted ledger scope at adapter creation time.
    this.manualPnlScope=manualPnlScope ?? createHash('sha256').update(credentials.environment+':'+credentials.apiKey).digest('hex');
  }
  private get base(){return this.environment==='real'?'https://api.binance.com':'https://testnet.binance.vision';}
  private async sync(force=false,rejectedVersion?:number){
    if(this.syncPending)return this.syncPending;
    if(performance.now()-this.syncedAt<60_000&&(!force||rejectedVersion!==undefined&&rejectedVersion!==this.syncVersion))return;
    this.syncPending=(async()=>{
      const start=performance.now();const result=await this.request<{serverTime:number}>('GET','/api/v3/time');const end=performance.now();
      if(!Number.isFinite(result.serverTime)||result.serverTime<=0)throw new BinanceError(-1001);
      // Anchor signed requests to Binance and a monotonic clock, unaffected by Windows clock corrections.
      this.serverClock=result.serverTime+Math.min((end-start)/2,500)-250;this.syncedAt=end;this.syncVersion++;
    })().finally(()=>{this.syncPending=undefined;});
    return this.syncPending;
  }
  private timestamp(){return String(Math.floor(this.serverClock+performance.now()-this.syncedAt));}
  marketNow(){return Number.isFinite(this.syncedAt)?Number(this.timestamp())+250:undefined;}
  private async request<T>(method:string,path:string,params:Record<string,string>={},signed=false,retried=false,readRetried=false):Promise<T> {
    if(method!=='GET'){
      try{return await this.requestAttempt<T>(method,path,params,signed,retried,readRetried);}
      catch(error){
        if(!retried&&signed&&path.startsWith('/api/v3/order')&&error instanceof BinanceError){
          this.lastOrderFailure={at:Date.now(),code:error.code,uncertain:error.ambiguous};
        }
        throw error;
      }
    }
    const started=performance.now();
    try{return await withReadBudget(25_000,()=>this.requestAttempt<T>(method,path,params,signed,retried,readRetried),12_000);}
    catch(error){if(error instanceof ReadBudgetError)diagnostics.log('warn','BINANCE_READ_BUDGET_EXHAUSTED',{environment:this.environment,method,path,symbol:params.symbol,durationMs:Math.round(performance.now()-started)},error);throw error;}
  }
  private async requestAttempt<T>(method:string,path:string,params:Record<string,string>={},signed=false,retried=false,readRetried=false):Promise<T> {
    if(path.startsWith('/sapi/')&&this.environment!=='real')throw new Error('La consulta SAPI solo está disponible en Binance Real; nunca se envían credenciales Testnet a producción');
    if(Date.now()<this.localSocketRetryAt)throw new BinanceError(-1001);
    const query=new URLSearchParams(params);
    if(signed){await this.sync();query.set('timestamp',this.timestamp());query.set('recvWindow',retried?'20000':'15000');query.set('signature',createHmac('sha256',this.credentials.apiSecret).update(query.toString()).digest('hex'));}
    const signedVersion=this.syncVersion;const started=performance.now();
    const publicMarket=method==='GET'&&!signed&&this.environment==='real'&&['/api/v3/klines','/api/v3/ticker/price'].includes(path);
    const backup=publicMarket&&readRetried;
    const base=backup?'https://data-api.binance.vision':this.base;
    const limitScope=`${this.environment}:${new URL(base).hostname}`;
    const pausedUntil=Math.max(this.throttleUntil,this.rateLimiter.pausedUntil(limitScope));
    if(Date.now()<pausedUntil){diagnostics.log('warn','BINANCE_THROTTLED',{environment:this.environment,scope:limitScope,method,path,retryAt:new Date(pausedUntil).toISOString()});throw new BinanceError(-1003);}
    const egressReservation=this.egressBudget.consume(this.egressKey,1);
    if(!egressReservation.allowed){
      diagnostics.log('warn','BINANCE_EGRESS_BUDGET_EXHAUSTED',{environment:this.environment,method,path,egressKey:this.egressKey,retryAfterMs:egressReservation.retryAfterMs});
      throw new BinanceError(-1003);
    }
    const timeout=()=>{
      if(method!=='GET')return 12_000;
      const attempt=readAttemptMs();
      // Reserve part of the read budget so a stalled public endpoint leaves room for the fallback.
      return Math.max(1,Math.floor(publicMarket&&!backup?Math.min(attempt,remainingReadMs()*0.55):attempt));
    };
    if(backup)diagnostics.log('info','BINANCE_PUBLIC_MARKET_FALLBACK',{path,symbol:params.symbol,environment:this.environment});
    const context={environment:this.environment,method,path,symbol:params.symbol,clientOrderId:params.newClientOrderId??params.origClientOrderId,orderId:params.orderId,signed,clockRetry:retried,readRetry:readRetried,recvWindow:signed?query.get('recvWindow'):undefined};
    let response:Response;
    try{response=await fetch(`${base}${path}?${query}`,{method,headers:signed?{'X-MBX-APIKEY':this.credentials.apiKey}:{},signal:AbortSignal.timeout(timeout())});}catch(error){
      if(localSocketPressure(error)){
        const now=Date.now();
        if(now>=this.localSocketRetryAt){
          this.localSocketRetryAt=now+5000;
          diagnostics.log('warn','BINANCE_LOCAL_SOCKET_PAUSED',{...context,retryAt:new Date(this.localSocketRetryAt).toISOString()},error);
        }
        throw new BinanceError(-1001,method!=='GET');
      }
      diagnostics.log('error','BINANCE_NETWORK_ERROR',{...context,durationMs:Math.round(performance.now()-started),retry:method==='GET'&&!readRetried,ambiguous:method!=='GET'},error);
      if(error instanceof ReadBudgetError||method==='GET'&&remainingReadMs()<=250)throw new ReadBudgetError();
      if(method==='GET'&&!readRetried){await new Promise(resolve=>setTimeout(resolve,250));return this.request<T>(method,path,params,signed,retried,true);}
      throw new BinanceError(-1001,method!=='GET');
    }
    const headersMs=Math.round(performance.now()-started);
    if(response.status===429||response.status===418){
      const nextUntil=this.rateLimiter.recordThrottle(limitScope,response.headers.get('retry-after'));
      this.throttleUntil=Math.max(this.throttleUntil,nextUntil);
      this.lastThrottle={status:response.status,until:this.throttleUntil};
    }
    const usedWeight=response.headers.get('x-mbx-used-weight-1m');
    if(this.environment==='real'&&usedWeight!==null&&/^\d+$/.test(usedWeight)&&Date.now()-this.weightSampleAt>=60_000){
      this.weightSampleAt=Date.now();
      diagnostics.log('info','BINANCE_REQUEST_WEIGHT',{environment:this.environment,host:new URL(base).hostname,usedWeight:Number(usedWeight)});
    }
    let data:unknown;try{
      if(path==='/api/v3/account'&&response.ok){
        // Lossless UID parsing requires the raw body. Minimal test doubles that
        // only implement json() keep using the standard response contract.
        data=typeof response.text==='function'?parseAccountResponse(await response.text()):await response.json();
      }else data=await response.json();
    }catch(error){
      if(error instanceof AccountUidError){
        diagnostics.log('warn','BINANCE_ACCOUNT_UID_REJECTED',{...context,status:response.status,reason:error.message});
        throw error;
      }
      if(method==='GET'&&[403,418,429,451].includes(response.status)){
        const failure=new BinanceError(response.status===418||response.status===429?-1003:-1001);
        failure.httpStatus=response.status;
        throw failure;
      }
      const timedOut=error instanceof Error&&error.name==='TimeoutError';diagnostics.log('error',timedOut?'BINANCE_NETWORK_ERROR':'BINANCE_INVALID_RESPONSE',{...context,status:response.status,phase:'body',durationMs:Math.round(performance.now()-started),retry:method==='GET'&&!readRetried,ambiguous:method!=='GET'},error);
      if(method==='GET'&&remainingReadMs()<=250)throw new ReadBudgetError();
      if(method==='GET'&&!readRetried){await new Promise(resolve=>setTimeout(resolve,250));return this.request<T>(method,path,params,signed,retried,true);}
      throw new BinanceError(-1001,method!=='GET');
    }
    if(!response.ok){
      const code=typeof data==='object'&&data&&'code' in data?Number(data.code):-1001;
      if(signed&&method==='GET'&&[-2014,-2015,-1022].includes(code))this.deniedReads.add(path);
      diagnostics.log('error','BINANCE_HTTP_ERROR',{...context,status:response.status,code,durationMs:Math.round(performance.now()-started),usedWeight:response.headers.get('x-mbx-used-weight-1m'),retryAfter:response.headers.get('retry-after'),ambiguous:response.status>=500||code===-1007||code===-1006},new BinanceError(code));
      // Retry only an explicit timestamp rejection, never an uncertain order result or a rate limit.
      if(signed&&code===-1021&&response.status>=400&&response.status<429){
        if(!retried){await this.sync(true,signedVersion);return this.request<T>(method,path,params,signed,true,readRetried);}
        if(this.syncVersion===signedVersion)this.syncedAt=-Infinity;
      }
      if(publicMarket&&!readRetried&&response.status>=500&&remainingReadMs()>250)return this.request<T>(method,path,params,false,false,true);
      const ambiguous=response.status>=500||code===-1007||code===-1006;
      const replacement=path==='/api/v3/order/cancelReplace'&&!ambiguous?(data as {data?:ExitReplacement})?.data:undefined;
      const failure=new BinanceError(code,ambiguous,replacement);
      failure.httpStatus=response.status;
      throw failure;
    }
    const durationMs=Math.round(performance.now()-started);
    if(signed&&method==='GET')this.deniedReads.delete(path);
    if(method==='GET'&&durationMs>=3_000)diagnostics.log('warn','BINANCE_SLOW_READ',{...context,status:response.status,headersMs,bodyMs:durationMs-headersMs,durationMs,usedWeight:response.headers.get('x-mbx-used-weight-1m')});
    return data as T;
  }
  account(){
    // Share only in-flight reads. Trading validations never reuse a cached balance.
    this.accountPending??=this.request<Account>('GET','/api/v3/account',{omitZeroBalances:'true'},true).finally(()=>{this.accountPending=undefined;});
    return this.accountPending;
  }
  async prices(symbols?:string[]){
    if(symbols&&!symbols.length)return [];
    return this.request<{symbol:string;price:string}[]>('GET','/api/v3/ticker/price',symbols?{symbols:JSON.stringify([...new Set(symbols)])}:{});
  }
  async changes(symbol:string){
    const rows=await this.request<Array<[number,string,string,string,string]>>('GET','/api/v3/klines',{symbol,interval:'1h',limit:'73'});
    if(rows.length<2)throw new Error('Historial de precio insuficiente');
    const current=new Decimal(rows.at(-1)![4]);const result:MarketChanges={};
    for(const [hours,key] of [[12,'h12'],[24,'h24'],[48,'h48'],[72,'h72']] as const){const row=rows[Math.max(0,rows.length-1-hours)];if(row&&new Decimal(row[1]).gt(0))result[key]=current.div(row[1]).sub(1).mul(100).toFixed(2);}
    return result;
  }
  async sessionStats(symbol:string,window=sessionWindow()){
    const end=Math.min(Date.now(),window.end-1);
    const rows:Array<[number,string,string,string,string]>=[];
    for(let start=window.start;start<=end;start+=1000*60_000){
      const chunkEnd=Math.min(end,start+1000*60_000-1);
      rows.push(...await this.request<typeof rows>('GET','/api/v3/klines',{symbol,interval:'1m',startTime:String(start),endTime:String(chunkEnd),limit:'1000'}));
    }
    const open=rows[0]?.[1],last=rows.at(-1)?.[4];
    if(!open||!last||!new Decimal(open).gt(0))return {};
    const low=Decimal.min(...rows.map(row=>row[3]).filter(Boolean));
    return {change:new Decimal(last).div(open).sub(1).mul(100).toFixed(2),distanceToLow:low.gt(0)?new Decimal(last).div(low).sub(1).mul(100).toFixed(2):undefined};
  }
  async sessionChange(symbol:string,window?:SessionWindow){return (await this.sessionStats(symbol,window)).change;}
  async trackingReference(symbol:string,time:number){
    const trades=await this.request<{p:string;T:number}[]>('GET','/api/v3/aggTrades',{symbol,startTime:String(time),endTime:String(time+1000),limit:'1'});
    return trades[0]?.T===time?trades[0].p:undefined;
  }
  async recentTrades(symbol:string){return this.request<AccountTrade[]>('GET','/api/v3/myTrades',{symbol,limit:'1000'},true);}
  async tradeHistory(symbol:string){return this.tradeHistorySince(symbol,0);}
  async tradeHistorySince(symbol:string,fromId:number){
    const trades:AccountTrade[]=[];
    // Bound read-only history work; a truncated history never produces a cost.
    for(let page=0;page<5;page++){
      const batch=await this.request<AccountTrade[]>('GET','/api/v3/myTrades',{symbol,fromId:String(fromId),limit:'1000'},true);
      trades.push(...batch);
      if(batch.length<1000)return {trades,complete:true};
      const next=batch.at(-1)!.id+1;
      if(next<=fromId)throw new Error('El historial de Binance no avanzó; costo no disponible');
      fromId=next;
    }
    const recent=await this.recentTrades(symbol);
    const merged=new Map(trades.map(t=>[t.id,t]));for(const trade of recent)merged.set(trade.id,trade);
    return {trades:[...merged.values()],complete:false};
  }
  async apiRestrictions(){
    if(this.environment!=='real')throw new Error('La consulta de permisos de la clave solo está disponible en Binance Real');
    this.restrictionsPending??=this.request<ApiRestrictions>('GET','/sapi/v1/account/apiRestrictions',{},true).finally(()=>{this.restrictionsPending=undefined;});
    return this.restrictionsPending;
  }
  async symbols(){
    if(this.symbolCache&&performance.now()-this.symbolCache.at<60_000)return this.symbolCache.symbols;
    if(this.symbolsPending)return this.symbolsPending;
    this.symbolsPending=this.request<{symbols:SymbolInfo[]}>('GET','/api/v3/exchangeInfo').then(data=>{
      const symbols=data.symbols.filter(s=>s.quoteAsset==='USDT'&&s.status==='TRADING'&&s.isSpotTradingAllowed);
      this.symbolDetails.clear();this.symbolCache={at:performance.now(),symbols};return symbols;
    }).finally(()=>{this.symbolsPending=undefined;});
    return this.symbolsPending;
  }
  async symbolInfo(symbol:string){
    const detail=this.symbolDetails.get(symbol);
    if(detail&&performance.now()-detail.at<60_000)return detail.info;
    const cached=this.symbolCache&&performance.now()-this.symbolCache.at<60_000?this.symbolCache.symbols.find(info=>info.symbol===symbol):undefined;
    if(cached)return cached;
    const pending=this.symbolReads.get(symbol);if(pending)return pending;
    const read=this.request<{symbols:SymbolInfo[]}>('GET','/api/v3/exchangeInfo',{symbol}).then(data=>{
      const info=data.symbols.find(info=>info.symbol===symbol&&info.quoteAsset==='USDT'&&info.status==='TRADING'&&info.isSpotTradingAllowed);
      // Keep the cache bounded; failures never replace metadata or become cached successes.
      if(this.symbolDetails.size>=500)this.symbolDetails.delete(this.symbolDetails.keys().next().value!);
      this.symbolDetails.set(symbol,{at:performance.now(),info});return info;
    }).finally(()=>{this.symbolReads.delete(symbol);});
    this.symbolReads.set(symbol,read);return read;
  }
  async openingPrice(symbol:string,time:number){
    const start=Math.floor(time/1000)*1000;
    const rows=await this.request<Array<[number,string]>>('GET','/api/v3/klines',{symbol,interval:'1s',startTime:String(start),endTime:String(start+999),limit:'1'});
    const row=rows.find(row=>Number(row[0])===start);
    if(!row||!Number.isFinite(Number(row[1]))||!new Decimal(row[1]).gt(0))throw new Error('No se pudo confirmar el open del segundo de inicio; no se enviará la compra sin referencia');
    return row[1];
  }
  ticker(symbol:string){
    let pending=this.tickerPending.get(symbol);
    if(!pending){pending=this.request<{price:string}>('GET','/api/v3/ticker/price',{symbol}).then(row=>row.price).finally(()=>this.tickerPending.delete(symbol));this.tickerPending.set(symbol,pending);}
    return pending;
  }
  async order(symbol:string,clientId:string,orderId?:number,submittedAt?:string){
    const query=async(params:Record<string,string>)=>{try{return await this.request<Order>('GET','/api/v3/order',params,true);}catch(e){if(e instanceof BinanceError&&e.code===-2013&&!e.ambiguous)return undefined;throw e;}};
    const exact=await query({symbol,origClientOrderId:clientId});if(exact){if(exact.clientOrderId!==clientId)throw new Error('La consulta de Binance devolvió otra orden; revisión manual requerida');return exact;}
    if(orderId!==undefined){const byId=await query({symbol,orderId:String(orderId)});if(byId){if(byId.clientOrderId!==clientId)throw new Error('El ID de Binance apunta a otra orden; revisión manual requerida');return byId;}}
    const submitted=Date.parse(submittedAt??'');
    if(Number.isFinite(submitted)&&Date.now()-submitted<3*24*60*60_000&&submitted<=Date.now()){
      const rows=await this.request<Order[]>('GET','/api/v3/allOrders',{symbol,startTime:String(Math.max(0,submitted-60*60_000)),endTime:String(Math.min(Date.now(),submitted+60*60_000)),limit:'1000'},true);
      const match=rows.find(order=>order.clientOrderId===clientId);
      if(match)return match;
    }
    return undefined;
  }
  async openOrders(symbol:string){return this.request<Order[]>('GET','/api/v3/openOrders',{symbol},true);}
  async orderById(symbol:string,orderId:number){
    try{return await this.request<Order>('GET','/api/v3/order',{symbol,orderId:String(orderId)},true);}
    catch(error){if(error instanceof BinanceError&&error.code===-2013&&!error.ambiguous)return undefined;throw error;}
  }
  async replaceExit(previous:Order,cancelId:string,params:Record<string,string>){
    try{return await this.request<ExitReplacement>('POST','/api/v3/order/cancelReplace',{
      ...params,newOrderRespType:'RESULT',cancelOrderId:String(previous.orderId),cancelOrigClientOrderId:previous.clientOrderId,
      cancelNewClientOrderId:cancelId,cancelReplaceMode:'STOP_ON_FAILURE',orderRateLimitExceededMode:'DO_NOTHING',cancelRestrictions:'ONLY_NEW',
    },true);}
    catch(error){if(error instanceof BinanceError&&error.replacement)return error.replacement;throw error;}
  }
  async confirmEntryAbsent(symbol:string,clientId:string,submittedAt:string){
    const submitted=Date.parse(submittedAt),now=Date.now();
    // Recent history only: Binance may prune older canceled, unfilled orders.
    if(!Number.isFinite(submitted)||now-submitted<60_000||now-submitted>=3*24*60*60_000||submitted>now)return false;
    const orders=await this.request<Order[]>('GET','/api/v3/allOrders',{symbol,startTime:String(submitted-60*60_000),endTime:String(Math.min(now,submitted+60*60_000)),limit:'1000'},true);
    // Truncated history is never proof. Include filled orders, not just open orders.
    return orders.length<1000&&!orders.some(order=>order.clientOrderId===clientId);
  }
  private async completedCandles(symbol:string,start:number,end:number,interval:'1s'|'1m'|'1h'){
    const rows=await this.request<Array<[number,string,string,string,string,string,number]>>('GET','/api/v3/klines',{symbol,interval,startTime:String(start),endTime:String(end-1),limit:'1000'});
    const step=interval==='1h'?3600_000:interval==='1m'?60_000:1000;
    return rows.filter(row=>row[0]>=start&&row[0]%step===0&&row[6]===row[0]+step-1&&row[6]<end);
  }
  async lowPrices(symbol:string,start:number,end:number,interval:'1s'|'1m'|'1h'='1s'){
    return (await this.completedCandles(symbol,start,end,interval)).map(row=>({time:row[0],low:row[3]}));
  }
  async highPrices(symbol:string,start:number,end:number,interval:'1s'|'1m'|'1h'){
    return (await this.completedCandles(symbol,start,end,interval)).map(row=>({time:row[0],high:row[2]}));
  }
  async place(params:Record<string,string>){return this.request<Order>('POST','/api/v3/order',{...params,newOrderRespType:'RESULT'},true);}
  async cancel(symbol:string,clientId:string){return this.request<Order>('DELETE','/api/v3/order',{symbol,origClientOrderId:clientId},true);}
  async fills(symbol:string,orderId:number){
    return collectVerifiedOrderFills(orderId,fromId=>this.request<Fill[]>('GET','/api/v3/myTrades',{symbol,orderId:String(orderId),limit:'1000',...(fromId?{fromId}:{})},true));
  }
  start(onEvent:(clientId?:string,report?:ExecutionReport)=>void,onStream?:(connected:boolean)=>void) {
    this.stopped=false;
    let failures=0;
    const clearStreamTimers=()=>{
      if(this.heartbeat){clearInterval(this.heartbeat);this.heartbeat=undefined;}
      if(this.subscribeTimer){clearTimeout(this.subscribeTimer);this.subscribeTimer=undefined;}
      if(this.rotate){clearTimeout(this.rotate);this.rotate=undefined;}
    };
    const connect=()=>{
      if(this.stopped)return;
      clearStreamTimers();
      if(this.timer){clearTimeout(this.timer);this.timer=undefined;}
      const generation=++this.streamGeneration;
      let lastActivity=Date.now();
      let subscribed=false;
      const isCurrent=()=>!this.stopped&&this.streamGeneration===generation&&this.ws===ws;
      this.updateStreamStatus('Conectando');
      const ws=new WebSocket(this.environment==='real'?'wss://ws-api.binance.com:443/ws-api/v3':'wss://ws-api.testnet.binance.vision/ws-api/v3');this.ws=ws;
      ws.on('ping',()=>{if(isCurrent())lastActivity=Date.now();});
      ws.on('pong',()=>{if(isCurrent())lastActivity=Date.now();});
      ws.on('open',()=>{
        if(!isCurrent())return;
        lastActivity=Date.now();
        this.subscribeTimer=setTimeout(()=>{if(isCurrent()&&!subscribed){this.updateStreamStatus('Suscripción sin respuesta');ws.close();}},15_000);
        this.heartbeat=setInterval(()=>{
          if(!isCurrent())return;
          if(Date.now()-lastActivity>=90_000){this.updateStreamStatus('Conexión estancada');ws.close();return;}
          try{ws.ping();}catch{ws.close();}
        },30_000);
        void (async()=>{await this.sync();if(!isCurrent())return;const params:Record<string,string>={apiKey:this.credentials.apiKey,timestamp:this.timestamp(),recvWindow:'5000'};const payload=new URLSearchParams(Object.entries(params).sort(([a],[b])=>a.localeCompare(b))).toString();params.signature=createHmac('sha256',this.credentials.apiSecret).update(payload).digest('hex');ws.send(JSON.stringify({id:randomUUID(),method:'userDataStream.subscribe.signature',params}));})().catch(()=>{if(isCurrent()){this.updateStreamStatus('Error de suscripción');ws.close();}});
      });
      ws.on('message',raw=>{
        if(!isCurrent())return;
        lastActivity=Date.now();
        try{
          const message=JSON.parse(raw.toString()) as {status?:number;error?:{code?:number};event?:{e:string;c?:string;C?:string}};
          if(message.status===200){subscribed=true;if(this.subscribeTimer){clearTimeout(this.subscribeTimer);this.subscribeTimer=undefined;}failures=0;this.updateStreamStatus('User Data Stream conectado');onStream?.(true);onEvent();}
          else if(message.status){if(message.error?.code===-1021)this.syncedAt=-Infinity;this.updateStreamStatus(`Error de suscripción (${message.status})`);ws.close();}
          if(message.event?.e==='executionReport')onEvent(message.event.C||message.event.c,parseExecutionReport(message.event));
          else if(message.event?.e==='outboundAccountPosition'||message.event?.e==='balanceUpdate')onEvent();
          else if(message.event?.e==='eventStreamTerminated')ws.close();
        }catch{this.updateStreamStatus('Evento inválido');}
      });
      ws.on('error',error=>{if(!isCurrent())return;diagnostics.log('error','BINANCE_STREAM_ERROR',{environment:this.environment},error);this.updateStreamStatus('BINANCE DESCONECTADO');});
      ws.on('close',(code,reason)=>{diagnostics.log('warn','BINANCE_STREAM_CLOSED',{environment:this.environment,code,reason:reason.toString(),stopped:this.stopped});if(this.streamGeneration!==generation||this.ws!==ws)return;onStream?.(false);clearStreamTimers();if(!this.stopped){const delay=streamRetryMs(failures++);this.updateStreamStatus('Reconectando en '+delay/1000+' s');if(this.timer)clearTimeout(this.timer);this.timer=setTimeout(connect,delay);}});
      this.rotate=setTimeout(()=>{if(isCurrent())ws.close();},23*60*60*1000);
    };connect();
  }
  stop(){this.stopped=true;this.streamGeneration++;if(this.timer){clearTimeout(this.timer);this.timer=undefined;}if(this.heartbeat){clearInterval(this.heartbeat);this.heartbeat=undefined;}if(this.subscribeTimer){clearTimeout(this.subscribeTimer);this.subscribeTimer=undefined;}if(this.rotate){clearTimeout(this.rotate);this.rotate=undefined;}this.ws?.close();this.updateStreamStatus('Desconectado');}
}
