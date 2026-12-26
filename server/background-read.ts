import { BackgroundPausedError } from './trading-priority';
interface Reading<T>{value?:T;error?:string;pending:boolean;readAt:number;}
// Only read-only market data. Snapshots never wait for Binance or modify execution state.
export class BackgroundRead<T>{
  private values=new Map<string,Reading<T>>();
  private active=0;
  private waiting:Array<()=>void>=[];
  constructor(private now=Date.now,private maxConcurrent=4,private canRead=()=>true){}
  private runNext(){
    while(this.canRead()&&this.active<this.maxConcurrent&&this.waiting.length){this.active++;this.waiting.shift()!();}
  }
  read(key:string,load:()=>Promise<T>,ttl:number,seed?:T){
    let entry=this.values.get(key);
    if(!entry){entry={value:seed,pending:false,readAt:-Infinity};this.values.set(key,entry);}
    if(seed!==undefined)entry.value=seed;
    if(this.canRead()&&!entry.pending&&this.now()-entry.readAt>=ttl){
      entry.pending=true;const current=entry;
      this.waiting.push(()=>{
        let deferred=false;
        void Promise.resolve().then(()=>{if(!this.canRead())throw new BackgroundPausedError();return load();}).then(value=>{current.value=value;current.error=undefined;},error=>{if(error instanceof BackgroundPausedError)deferred=true;else current.error=requestErrorMessage(error);}).finally(()=>{current.pending=false;if(!deferred)current.readAt=this.now();this.active--;this.runNext();});
      });
    }
    this.runNext();
    return {value:entry.value,error:entry.error,pending:entry.pending};
  }
  peek(key:string):{value?:T;error?:string;pending:boolean;readAt:number}|undefined{
    const entry=this.values.get(key);return entry?{...entry}:undefined;
  }
  retain(keys:ReadonlySet<string>){
    for(const [key,entry] of this.values)if(!entry.pending&&!keys.has(key))this.values.delete(key);
  }
  expire(key:string){
    const entry=this.values.get(key);
    if(entry&&!entry.pending)entry.readAt=-Infinity;
  }
  lastReadAt(key:string){return this.values.get(key)?.readAt??-Infinity;}
}
import { requestErrorMessage } from '../shared/request-errors';
