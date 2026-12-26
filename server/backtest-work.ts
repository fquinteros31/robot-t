export class BacktestQueueFullError extends Error {
  readonly code='BACKTEST_QUEUE_FULL';
  constructor(){super('Ya hay demasiadas pruebas en cola; espera a que termine alguna o cancela la tuya.');}
}

function abortReason(signal?:AbortSignal):unknown{
  if(signal?.reason!==undefined)return signal.reason;
  return new DOMException('The operation was aborted','AbortError');
}

interface Waiter {
  signal:AbortSignal;
  resolve:(release:()=>void)=>void;
  reject:(reason:unknown)=>void;
  cleanup:()=>void;
}

// Coordinates heavy historical simulations so a single service does not run an
// unbounded number of them at once. Only the optimizer's bounded job queue and
// this queue decide admission; cancellation never grants new work by itself.
export class BacktestWorkQueue {
  private active=false;
  private waiters:Waiter[]=[];
  private stopped=false;
  private shutdown=new AbortController();
  constructor(private maxQueued=2){}
  get activeCount(){return this.active?1:0;}
  get queuedCount(){return this.waiters.length;}
  private combine(signal?:AbortSignal){
    return signal?AbortSignal.any([signal,this.shutdown.signal]):this.shutdown.signal;
  }
  private releaseOnce(){
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      this.grantNext();
    };
  }
  private grantNext(){
    while(this.waiters.length){
      const waiter=this.waiters.shift()!;
      waiter.cleanup();
      if(waiter.signal.aborted){waiter.reject(abortReason(waiter.signal));continue;}
      waiter.resolve(this.releaseOnce());
      return;
    }
    this.active=false;
  }
  private acquireCombined(signal:AbortSignal,options:{bounded?:boolean}={}):Promise<()=>void>{
    if(this.stopped||signal.aborted)return Promise.reject(abortReason(signal));
    if(!this.active){this.active=true;return Promise.resolve(this.releaseOnce());}
    if(options.bounded!==false&&this.waiters.length>=this.maxQueued)return Promise.reject(new BacktestQueueFullError());
    return new Promise((resolve,reject)=>{
      const onAbort=()=>{
        const index=this.waiters.indexOf(waiter);
        if(index>=0)this.waiters.splice(index,1);
        waiter.cleanup();
        reject(abortReason(signal));
      };
      const waiter:Waiter={
        signal,
        resolve,
        reject,
        cleanup:()=>signal.removeEventListener('abort',onAbort),
      };
      signal.addEventListener('abort',onAbort,{once:true});
      this.waiters.push(waiter);
    });
  }
  acquire(signal?:AbortSignal,options:{bounded?:boolean}={}):Promise<()=>void>{
    return this.acquireCombined(this.combine(signal),options);
  }
  async run<T>(signal:AbortSignal|undefined,work:(signal:AbortSignal)=>Promise<T>,options:{bounded?:boolean}={}):Promise<T>{
    const combined=this.combine(signal);
    const release=await this.acquireCombined(combined,options);
    try{
      combined.throwIfAborted();
      return await work(combined);
    }finally{release();}
  }
  stop(){
    if(this.stopped)return;
    this.stopped=true;
    const reason=new DOMException('La prueba fue cancelada porque el servicio se está cerrando.','AbortError');
    this.shutdown.abort(reason);
    for(const waiter of this.waiters.splice(0)){
      waiter.cleanup();
      waiter.reject(reason);
    }
  }
}
