import type { Fill } from '../shared/types';

export function parseRetryAfterMs(header:string|null|undefined,now=Date.now()):number{
  const fallback=60_000;
  if(!header)return fallback;
  const trimmed=header.trim();
  if(!trimmed)return fallback;
  const seconds=Number(trimmed);
  if(Number.isFinite(seconds)&&seconds>0)return Math.ceil(seconds*1000);
  const dateMs=Date.parse(trimmed);
  if(Number.isFinite(dateMs)&&dateMs>now)return dateMs-now;
  return fallback;
}

export class BinanceRateLimitCoordinator {
  private pauses=new Map<string,number>();
  constructor(private now=Date.now){}

  recordThrottle(scope:string,retryAfter?:string|null):number{
    const now=this.now();
    const until=now+parseRetryAfterMs(retryAfter,now);
    const next=Math.max(this.pauses.get(scope)??0,until);
    this.pauses.set(scope,next);
    return next;
  }

  pausedUntil(scope:string):number{
    const until=this.pauses.get(scope)??0;
    if(until<=this.now()){
      if(until>0)this.pauses.delete(scope);
      return 0;
    }
    return until;
  }

  remainingMs(scope:string):number{
    const until=this.pausedUntil(scope);
    return until>0?until-this.now():0;
  }

  isPaused(scope:string):boolean{
    return this.pausedUntil(scope)>0;
  }

  reset(scope?:string){
    if(scope)this.pauses.delete(scope);
    else this.pauses.clear();
  }
}

export const defaultRateLimitCoordinator=new BinanceRateLimitCoordinator();

export interface EgressBudgetOptions {
  limit?: number;
  windowMs?: number;
}

export interface EgressBudgetConsumption {
  allowed: boolean;
  used: number;
  remaining: number;
  retryAfterMs: number;
}

/**
 * One shared request budget per outbound IP. Profile boundaries are intentionally
 * absent: every profile served through the same egress address consumes the same quota.
 */
export class SharedEgressBudget {
  private readonly windows=new Map<string,{start:number;used:number}>();
  private readonly limit:number;
  private readonly windowMs:number;

  constructor(private readonly now:()=>number=Date.now,options:EgressBudgetOptions={}){
    this.limit=Math.max(1,Math.trunc(options.limit??6000));
    this.windowMs=Math.max(1,Math.trunc(options.windowMs??60_000));
  }

  consume(egressKey:string,cost=1):EgressBudgetConsumption{
    if(!egressKey)throw new Error('Falta la clave de salida compartida');
    if(!Number.isFinite(cost)||cost<=0)throw new Error('Costo de solicitud inválido');
    const now=this.now();
    const current=this.windows.get(egressKey);
    const window=!current||now-current.start>=this.windowMs?{start:now,used:0}:current;
    if(window.used+cost>this.limit){
      this.windows.set(egressKey,window);
      return {allowed:false,used:window.used,remaining:Math.max(0,this.limit-window.used),retryAfterMs:Math.max(0,this.windowMs-(now-window.start))};
    }
    window.used+=cost;
    this.windows.set(egressKey,window);
    return {allowed:true,used:window.used,remaining:Math.max(0,this.limit-window.used),retryAfterMs:0};
  }

  remaining(egressKey:string):number{
    const current=this.windows.get(egressKey);
    if(!current)return this.limit;
    if(this.now()-current.start>=this.windowMs){this.windows.delete(egressKey);return this.limit;}
    return Math.max(0,this.limit-current.used);
  }

  reset(egressKey?:string){
    if(egressKey)this.windows.delete(egressKey);
    else this.windows.clear();
  }
}

export const defaultEgressBudget=new SharedEgressBudget();

export interface RateLimitedFetchOptions {
  /** Outbound IP identifier. All profiles sharing it share one budget. */
  egressKey?: string;
  budget?: SharedEgressBudget;
  cost?: number;
}

export async function publicRateLimitedFetch(
  request:typeof fetch,
  url:string,
  init:RequestInit,
  scope='public:data-api.binance.vision',
  limiter:BinanceRateLimitCoordinator=defaultRateLimitCoordinator,
  options:RateLimitedFetchOptions={},
):Promise<Response>{
  const waitMs=limiter.remainingMs(scope);
  if(waitMs>0){
    throw new Error(`Consultas públicas pausadas por límite de Binance (${Math.ceil(waitMs/1000)} s).`);
  }
  const budget=options.budget??defaultEgressBudget;
  const egressKey=options.egressKey??'default-egress';
  const reservation=budget.consume(egressKey,options.cost??1);
  if(!reservation.allowed){
    throw new Error(`Presupuesto compartido de salida a Binance agotado (${Math.ceil(reservation.retryAfterMs/1000)} s).`);
  }
  const response=await request(url,init);
  if(response.status===429||response.status===418){
    limiter.recordThrottle(scope,response.headers.get('retry-after'));
  }
  return response;
}

export async function collectVerifiedOrderFills(
  orderId:number,
  loadPage:(fromId?:string)=>Promise<Fill[]>,
  pageSize=1000,
):Promise<Fill[]>{
  if(!Number.isSafeInteger(orderId)||orderId<=0){
    throw new Error('Conciliación de ejecuciones incompleta: identificador de orden inválido');
  }
  const byId=new Map<number,Fill>();
  let fromId:number|undefined;
  for(;;){
    const batch=await loadPage(fromId!==undefined?String(fromId):undefined);
    let maxId=-1;
    let added=0;
    for(const fill of batch){
      if(fill.orderId!==orderId){
        throw new Error(`Conciliación de ejecuciones incompleta: se recibió una ejecución de otra orden (${fill.orderId})`);
      }
      if(!Number.isSafeInteger(fill.id)||fill.id<0){
        throw new Error('Conciliación de ejecuciones incompleta: identificador de fill fuera de rango seguro');
      }
      if(fill.id>maxId)maxId=fill.id;
      if(!byId.has(fill.id)){
        byId.set(fill.id,fill);
        added++;
      }
    }
    if(batch.length<pageSize)break;
    const nextFromId=maxId+1;
    if(!Number.isSafeInteger(nextFromId)||added===0||(fromId!==undefined&&nextFromId<=fromId)){
      throw new Error('Conciliación de ejecuciones incompleta: la paginación de fills no avanzó');
    }
    fromId=nextFromId;
  }
  return [...byId.values()].sort((a,b)=>a.id-b.id);
}
