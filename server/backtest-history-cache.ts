import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import type { BacktestPrecision } from '../shared/types';
import type { Candle } from './backtest';
import { diagnostics } from './diagnostics';

const compress=promisify(gzip),decompress=promisify(gunzip);
const ownedFile=/^[a-f0-9]{64}\.json\.gz$/;
interface Query {symbol:string;interval:BacktestPrecision;start:number;end:number;}
interface Window {scope:string;generation:number;}
type Source='memory'|'disk'|'download'|'shared';
interface Read {rows:Candle[];source:Source;}
interface Flight {promise:Promise<Read>;controller:AbortController;consumers:number;settled:boolean;}
interface Envelope {version:1;scope:string;query:Query;rows:Candle[];}

export function completeHistory(query:Query,rows:Candle[],now=Date.now()){
  const step=query.interval==='1s'?1000:query.interval==='1h'?3600_000:60_000;
  return Number.isSafeInteger(query.start)&&Number.isSafeInteger(query.end)&&query.start%step===0&&query.end%step===0
    &&query.end>query.start&&query.end<=now&&rows.length===(query.end-query.start)/step
    &&rows.length<=43_200&&rows.every((row,index)=>row.time===query.start+index*step&&row.closeTime===row.time+step-1
      &&[row.open,row.high,row.low,row.close].every(price=>Number.isFinite(price)&&price>0)
      &&row.low<=Math.min(row.open,row.close)&&row.high>=Math.max(row.open,row.close)&&row.low<=row.high);
}

export class HistorySession {
  private counts={memory:0,disk:0,download:0,shared:0};
  constructor(private cache:BacktestHistoryCache,private window:Window){}
  async read(query:Query,loader:(signal:AbortSignal)=>Promise<Candle[]>,signal?:AbortSignal){
    const result=await this.cache.read(this.window,query,loader,signal);this.counts[result.source]++;return result.rows;
  }
  description(){return `Historial: ${this.counts.memory+this.counts.disk} días desde caché local, ${this.counts.download} descargados y ${this.counts.shared} consultas compartidas.`;}
}

// Public historical prices only. This cache never opens the trading database.
export class BacktestHistoryCache {
  private directory?:string;
  private loaded=false;
  private window:Window={scope:'',generation:0};
  private tail:Promise<unknown>=Promise.resolve();
  private memory=new Map<string,Candle[]>();
  private flights=new Map<string,Flight>();
  private files=new Map<string,{bytes:number;used:number}>();
  constructor(directory?:string,private maxDiskBytes=256*1024*1024,private maxMemorySamples=120_000,private now:()=>number=Date.now){if(directory)this.directory=resolve(directory);}
  private exclusive<T>(fn:()=>Promise<T>):Promise<T>{const result=this.tail.then(fn,fn);this.tail=result.catch(()=>{});return result;}
  private report(event:string,error:unknown){diagnostics.log('warn',event,{source:'historical-cache'},error);}
  private async initialize(){
    if(this.loaded)return;this.loaded=true;if(!this.directory)return;
    try{
      await mkdir(this.directory,{recursive:true});
      let scope='';try{const manifest=JSON.parse(await readFile(join(this.directory,'window.json'),'utf8'));if(manifest.version===1&&typeof manifest.scope==='string')scope=manifest.scope;}catch{/* Missing or damaged metadata causes a clean cache rebuild. */}
      this.window={scope,generation:0};
      for(const name of await readdir(this.directory))if(ownedFile.test(name)){const info=await stat(join(this.directory,name));this.files.set(name,{bytes:info.size,used:info.mtimeMs});}
      await this.prune();
    }catch(error){this.report('HISTORY_CACHE_UNAVAILABLE',error);this.directory=undefined;this.files.clear();}
  }
  async session(startTime:string,endTime:string):Promise<HistorySession>{
    const scope=`${startTime}|${endTime}`;
    const window=await this.exclusive(async()=>{
      await this.initialize();if(this.window.scope===scope)return {...this.window};
      this.window={scope,generation:this.window.generation+1};this.memory.clear();
      if(this.directory){
        // Purge only files owned by this cache; no recursive deletion.
        for(const name of this.files.keys())try{await unlink(join(this.directory,name));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')this.report('HISTORY_CACHE_CLEANUP_FAILED',error);}
        this.files.clear();
        const temporary=join(this.directory,`${randomUUID()}.tmp`);
        try{await writeFile(temporary,JSON.stringify({version:1,scope}));await rename(temporary,join(this.directory,'window.json'));}
        catch(error){this.report('HISTORY_CACHE_METADATA_FAILED',error);await unlink(temporary).catch(()=>{});}
      }
      return {...this.window};
    });
    return new HistorySession(this,window);
  }
  private current(window:Window){return window.scope===this.window.scope&&window.generation===this.window.generation;}
  private key(window:Window,query:Query){return createHash('sha256').update(JSON.stringify([1,window.scope,query.symbol,query.interval,query.start,query.end])).digest('hex');}
  private remember(key:string,rows:Candle[]){
    this.memory.delete(key);this.memory.set(key,rows);
    let count=[...this.memory.values()].reduce((sum,items)=>sum+items.length,0);
    while(count>this.maxMemorySamples){const oldest=this.memory.keys().next().value!;count-=this.memory.get(oldest)!.length;this.memory.delete(oldest);}
  }
  private async prune(){
    if(!this.directory)return;
    let bytes=[...this.files.values()].reduce((sum,entry)=>sum+entry.bytes,0);
    for(const [name,entry] of [...this.files].sort((a,b)=>a[1].used-b[1].used)){
      if(bytes<=this.maxDiskBytes)break;
      await unlink(join(this.directory,name)).catch(()=>{});this.files.delete(name);bytes-=entry.bytes;
    }
  }
  private async fromDisk(window:Window,query:Query,key:string):Promise<Candle[]|undefined>{
    if(!this.directory||!this.current(window))return;
    const name=`${key}.json.gz`,file=join(this.directory,name);
    try{
      const info=await stat(file);if(info.size>16*1024*1024)throw new Error('Archivo histórico demasiado grande');
      const raw=await decompress(await readFile(file),{maxOutputLength:16*1024*1024});
      const saved=JSON.parse(raw.toString('utf8')) as Envelope;
      if(saved.version!==1||saved.scope!==window.scope||JSON.stringify(saved.query)!==JSON.stringify(query)||!Array.isArray(saved.rows)||!completeHistory(query,saved.rows,this.now()))throw new Error('Historial local inválido o incompleto');
      if(this.current(window)){this.files.set(name,{bytes:info.size,used:this.now()});this.remember(key,saved.rows);}return saved.rows;
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT'){
        this.report('HISTORY_CACHE_READ_FAILED',error);
        // Serialize invalid-file removal with commits for a new window.
        await this.exclusive(async()=>{if(this.directory&&this.current(window)){await unlink(join(this.directory,name)).catch(()=>{});this.files.delete(name);}});
      }
    }
  }
  private async persist(window:Window,query:Query,key:string,rows:Candle[],signal:AbortSignal){
    if(!this.directory||!this.current(window))return;
    try{
      const contents=await compress(JSON.stringify({version:1,scope:window.scope,query,rows} satisfies Envelope));
      if(contents.length>this.maxDiskBytes)return;
      await this.exclusive(async()=>{
        if(!this.directory||!this.current(window)||signal.aborted)return;
        const name=`${key}.json.gz`,temporary=join(this.directory,`${randomUUID()}.tmp`);
        try{await writeFile(temporary,contents);signal.throwIfAborted();await rename(temporary,join(this.directory,name));this.files.set(name,{bytes:contents.length,used:this.now()});await this.prune();}
        finally{await unlink(temporary).catch(()=>{});}
      });
    }catch(error){if(!signal.aborted)this.report('HISTORY_CACHE_WRITE_FAILED',error);}
  }
  async read(window:Window,query:Query,loader:(signal:AbortSignal)=>Promise<Candle[]>,signal?:AbortSignal):Promise<Read>{
    signal?.throwIfAborted();const key=this.key(window,query);
    const saved=this.current(window)?this.memory.get(key):undefined;
    if(saved){this.remember(key,saved);return {rows:saved,source:'memory'};}
    const pendingKey=`${window.generation}:${key}`;let flight=this.flights.get(pendingKey);const shared=!!flight;
    if(!flight){
      const controller=new AbortController();
      flight={controller,consumers:0,settled:false,promise:Promise.resolve(undefined as unknown as Read)};
      const created=flight;
      created.promise=(async()=>{
        const local=await this.fromDisk(window,query,key);controller.signal.throwIfAborted();if(local)return {rows:local,source:'disk' as const};
        const rows=await loader(controller.signal);controller.signal.throwIfAborted();
        if(completeHistory(query,rows,this.now())&&this.current(window)){
          this.remember(key,rows);await this.persist(window,query,key,rows,controller.signal);
        }
        controller.signal.throwIfAborted();return {rows,source:'download' as const};
      })().finally(()=>{created.settled=true;if(this.flights.get(pendingKey)===created)this.flights.delete(pendingKey);});
      // A canceled sole consumer may no longer await the shared download.
      void created.promise.catch(()=>{});this.flights.set(pendingKey,created);
    }
    flight.consumers++;
    try{
      const result=await new Promise<Read>((resolveRead,reject)=>{
        const abort=()=>reject(signal?.reason??new DOMException('aborted','AbortError'));
        signal?.addEventListener('abort',abort,{once:true});
        if(signal?.aborted)abort();
        flight!.promise.then(resolveRead,reject).finally(()=>signal?.removeEventListener('abort',abort));
      });
      return shared?{...result,source:'shared'}:result;
    }finally{
      if(--flight.consumers===0&&!flight.settled){flight.controller.abort();if(this.flights.get(pendingKey)===flight)this.flights.delete(pendingKey);}
    }
  }
}

const memoryCaches=new WeakMap<typeof fetch,BacktestHistoryCache>();
export function historyCacheFor(fetcher:typeof fetch){let cache=memoryCaches.get(fetcher);if(!cache){cache=new BacktestHistoryCache();memoryCaches.set(fetcher,cache);}return cache;}
