import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TradingPriority } from './trading-priority';

export type ServiceState='running'|'draining'|'readyToStop';

export interface DrainResult {
  accepted:boolean;
  state:ServiceState;
  instanceId:string;
  reason?:string;
  activeWork:number;
}

export class ServiceLifecycle {
  readonly instanceId:string;
  readonly controlToken:string;
  private current:ServiceState='running';
  private tracked=new Set<Promise<unknown>>();
  private waiters=new Set<()=>void>();

  constructor(options:{instanceId?:string;controlToken?:string}={}){
    this.instanceId=options.instanceId??randomUUID();
    this.controlToken=options.controlToken??randomBytes(24).toString('hex');
  }

  get state():ServiceState{return this.current;}
  get acceptingAdmissions():boolean{return this.current==='running';}
  get activeWork():number{return this.tracked.size;}

  verifyToken(token:string|undefined):boolean{
    if(!token)return false;
    const expected=Buffer.from(this.controlToken,'utf8');
    const received=Buffer.from(token,'utf8');
    return expected.length===received.length&&timingSafeEqual(expected,received);
  }

  track<T>(work:Promise<T>):Promise<T>{
    this.tracked.add(work);
    const done=()=>{
      this.tracked.delete(work);
      if(this.tracked.size===0){
        for(const wake of this.waiters)wake();
        this.waiters.clear();
      }
    };
    void work.then(done,done);
    return work;
  }

  async waitIdle(timeoutMs:number):Promise<boolean>{
    if(this.tracked.size===0)return true;
    return await new Promise<boolean>(resolve=>{
      const onIdle=()=>{clearTimeout(timer);this.waiters.delete(onIdle);resolve(true);};
      const timer=setTimeout(()=>{this.waiters.delete(onIdle);resolve(false);},Math.max(1,timeoutMs));
      this.waiters.add(onIdle);
    });
  }

  beginDrain(checkSafety:()=>TradingPriority):DrainResult{
    if(this.current==='readyToStop')return {accepted:true,state:this.current,instanceId:this.instanceId,activeWork:this.tracked.size};
    const safety=checkSafety();
    if(safety.paused){
      this.current='running';
      return {accepted:false,state:this.current,instanceId:this.instanceId,reason:safety.reason,activeWork:this.tracked.size};
    }
    this.current='draining';
    return {accepted:true,state:this.current,instanceId:this.instanceId,activeWork:this.tracked.size};
  }

  async drain(checkSafety:()=>TradingPriority,timeoutMs=5000):Promise<DrainResult>{
    const started=this.beginDrain(checkSafety);
    if(!started.accepted)return started;
    const idle=await this.waitIdle(timeoutMs);
    if(!idle){
      this.current='running';
      return {accepted:false,state:this.current,instanceId:this.instanceId,reason:'Tiempo de espera agotado con operaciones en curso',activeWork:this.tracked.size};
    }
    const recheck=checkSafety();
    if(recheck.paused){
      this.current='running';
      return {accepted:false,state:this.current,instanceId:this.instanceId,reason:recheck.reason,activeWork:this.tracked.size};
    }
    this.current='readyToStop';
    return {accepted:true,state:this.current,instanceId:this.instanceId,activeWork:0};
  }

  resume():DrainResult{
    if(this.current==='draining')this.current='running';
    return {accepted:this.current==='running',state:this.current,instanceId:this.instanceId,activeWork:this.tracked.size};
  }
}
