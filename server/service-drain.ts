import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TradingPriority } from './trading-priority';

export type ServiceState='running'|'draining'|'readyToStop';

export type DrainSafety=TradingPriority&{waitable?:boolean;};

export interface DrainResult {
  accepted:boolean;
  state:ServiceState;
  instanceId:string;
  reason?:string;
  activeWork:number;
  duplicate?:boolean;
}

export class ServiceDrainingError extends Error {
  readonly code='SERVICE_DRAINING';
  constructor(message='El servicio está en mantenimiento. Inténtalo de nuevo al terminar.'){
    super(message);
  }
}

export function isServiceDrainingError(error:unknown):error is ServiceDrainingError {
  return error instanceof ServiceDrainingError||error instanceof Error&&(error as {code?:unknown}).code==='SERVICE_DRAINING';
}

export class ServiceLifecycle {
  readonly instanceId:string;
  readonly controlToken:string;
  private current:ServiceState='running';
  private committed=false;
  private generation=0;
  private tracked=new Set<Promise<unknown>>();
  private waiters=new Set<()=>void>();
  private drainRun?:Promise<DrainResult>;
  private listeners=new Set<(state:ServiceState)=>void>();
  private trackingContext=new AsyncLocalStorage<boolean>();

  constructor(options:{instanceId?:string;controlToken?:string}={}){
    this.instanceId=options.instanceId??randomUUID();
    this.controlToken=options.controlToken??randomBytes(24).toString('hex');
  }

  get state():ServiceState{return this.current;}
  get acceptingAdmissions():boolean{return !this.committed&&this.current==='running';}
  get activeWork():number{return this.tracked.size;}
  get shutdownCommitted():boolean{return this.committed;}

  verifyToken(token:string|undefined):boolean{
    if(!token)return false;
    const expected=Buffer.from(this.controlToken,'utf8');
    const received=Buffer.from(token,'utf8');
    return expected.length===received.length&&timingSafeEqual(expected,received);
  }

  subscribe(listener:(state:ServiceState)=>void):()=>void {
    this.listeners.add(listener);
    return ()=>{this.listeners.delete(listener);};
  }

  private setState(next:ServiceState){
    if(this.current===next)return;
    this.current=next;
    for(const listener of [...this.listeners]){
      try{listener(next);}catch{/* State listeners must never break the lifecycle transition. */}
    }
  }

  private register<T>(work:Promise<T>):Promise<T>{
    this.tracked.add(work);
    const done=()=>{
      if(!this.tracked.delete(work))return;
      if(this.tracked.size===0)this.wakeIdle();
    };
    void work.then(done,done);
    return work;
  }

  track<T>(work:Promise<T>):Promise<T>{
    if(this.trackingContext.getStore())return work;
    return this.register(work);
  }

  runTracked<T>(fn:()=>Promise<T>):Promise<T>{
    if(this.trackingContext.getStore())return fn();
    const work=this.trackingContext.run(true,()=>{
      try{return Promise.resolve(fn());}
      catch(error){return Promise.reject(error);}
    });
    return this.register(work);
  }

  private wakeIdle(){
    for(const wake of [...this.waiters])wake();
    this.waiters.clear();
  }

  async waitIdle(timeoutMs:number):Promise<boolean>{
    if(this.tracked.size===0)return true;
    return await new Promise<boolean>(resolve=>{
      const onIdle=()=>{clearTimeout(timer);this.waiters.delete(onIdle);resolve(this.tracked.size===0);};
      const timer=setTimeout(()=>{this.waiters.delete(onIdle);resolve(false);},Math.max(1,timeoutMs));
      this.waiters.add(onIdle);
    });
  }

  beginDrain(checkSafety:()=>DrainSafety):DrainResult{
    if(this.committed)return {accepted:true,state:this.current,instanceId:this.instanceId,activeWork:this.tracked.size};
    if(this.current==='readyToStop')return {accepted:true,state:this.current,instanceId:this.instanceId,activeWork:this.tracked.size};
    if(this.current==='draining')return {accepted:true,state:this.current,instanceId:this.instanceId,activeWork:this.tracked.size};
    const safety=checkSafety();
    if(safety.paused&&!safety.waitable){
      this.stateMustBeRunning();
      return {accepted:false,state:'running',instanceId:this.instanceId,reason:safety.reason,activeWork:this.tracked.size};
    }
    this.generation++;
    this.setState('draining');
    return {accepted:true,state:'draining',instanceId:this.instanceId,activeWork:this.tracked.size};
  }

  private stateMustBeRunning(){if(this.current==='draining')this.setState('running');}

  private readyResult(duplicate?:boolean):DrainResult{
    return {accepted:true,state:'readyToStop',instanceId:this.instanceId,activeWork:0,...(duplicate?{duplicate:true}:{})};
  }

  async drain(checkSafety:()=>DrainSafety,timeoutMs=5000):Promise<DrainResult>{
    if(this.committed)return this.readyResult(true);
    if(this.current==='readyToStop')return this.readyResult();
    if(this.drainRun)return this.drainRun;
    const started=this.beginDrain(checkSafety);
    if(!started.accepted)return started;
    const generation=this.generation;
    const run=this.finishDrain(checkSafety,timeoutMs,generation);
    this.drainRun=run;
    try{return await run;}
    finally{if(this.drainRun===run)this.drainRun=undefined;}
  }

  private cancelledResult():DrainResult{
    return {accepted:false,state:this.current,instanceId:this.instanceId,reason:this.committed?'El apagado ya está comprometido':'Drenaje cancelado al reanudar el servicio',activeWork:this.tracked.size};
  }

  private rollbackFromDrain(reason:string):DrainResult{
    if(this.current==='draining'||this.current==='readyToStop'){
      this.generation++;
      this.setState('running');
    }
    return {accepted:false,state:this.current,instanceId:this.instanceId,reason,activeWork:this.tracked.size};
  }

  private async finishDrain(checkSafety:()=>DrainSafety,timeoutMs:number,generation:number):Promise<DrainResult>{
    const deadline=performance.now()+Math.max(0,timeoutMs);
    const stale=()=>this.generation!==generation||this.current!=='draining';
    while(true){
      if(stale())return this.cancelledResult();
      if(this.tracked.size>0){
        const remaining=deadline-performance.now();
        if(remaining<=0)break;
        await this.waitIdle(remaining);
        continue;
      }
      const safety=checkSafety();
      if(stale())return this.cancelledResult();
      if(safety.paused&&!safety.waitable)return this.rollbackFromDrain(safety.reason??'El estado actual no permite mantenimiento');
      if(safety.paused&&safety.waitable){
        const remaining=deadline-performance.now();
        if(remaining<=0)break;
        await new Promise<void>(resolve=>{setTimeout(resolve,Math.min(10,remaining));});
        continue;
      }
      if(this.tracked.size>0)continue;
      if(stale())return this.cancelledResult();
      this.generation++;
      this.setState('readyToStop');
      return this.readyResult();
    }
    if(stale())return this.cancelledResult();
    return this.rollbackFromDrain('Tiempo de espera agotado con operaciones en curso');
  }

  commitShutdown(checkSafety?:()=>DrainSafety):DrainResult{
    if(this.committed)return this.readyResult(true);
    if(this.current!=='readyToStop')return {accepted:false,state:this.current,instanceId:this.instanceId,reason:'El servicio no está listo para cerrarse',activeWork:this.tracked.size};
    const safety=checkSafety?.();
    if(this.tracked.size>0||safety?.paused)return this.rollbackFromDrain(safety?.reason??'Hay operaciones del motor en curso');
    this.committed=true;
    return this.readyResult();
  }

  resume():DrainResult{
    if(this.committed)return {accepted:false,state:this.current,instanceId:this.instanceId,reason:'El apagado ya está comprometido',activeWork:this.tracked.size};
    if(this.current==='running')return {accepted:true,state:'running',instanceId:this.instanceId,activeWork:this.tracked.size};
    this.generation++;
    this.drainRun=undefined;
    this.setState('running');
    this.wakeIdle();
    return {accepted:true,state:'running',instanceId:this.instanceId,activeWork:this.tracked.size};
  }
}
