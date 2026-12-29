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
interface Window {scope:string;}
type Source='memory'|'disk'|'download'|'shared';
interface Read {rows:Candle[];source:Source;}
interface Flight {promise:Promise<Read>;controller:AbortController;consumers:number;settled:boolean;}
// Version 2 envelopes carry no session scope: identity is the exact query itself, so candles
// downloaded under one start/end window are reusable under any other. Version 1 (legacy
// single-window files) is still accepted on read and migrated to version 2 keys at startup.
interface Envelope {version:1|2;scope?:string;query:Query;rows:Candle[];}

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
  private tail:Promise<unknown>=Promise.resolve();
  private memory=new Map<string,Candle[]>();
  private memorySamples=0;
  private flights=new Map<string,Flight>();
  private files=new Map<string,{bytes:number;used:number}>();
  constructor(directory?:string,private maxDiskBytes=256*1024*1024,private maxMemorySamples=120_000,private now:()=>number=Date.now){if(directory)this.directory=resolve(directory);}
  private exclusive<T>(fn:()=>Promise<T>):Promise<T>{const result=this.tail.then(fn,fn);this.tail=result.catch(()=>{});return result;}
  private report(event:string,error:unknown){diagnostics.log('warn',event,{source:'historical-cache'},error);}
  private async initialize(){
    if(this.loaded)return;this.loaded=true;if(!this.directory)return;
    try{
      await mkdir(this.directory,{recursive:true});
      let manifestVersion=0,legacyScope='';
      try{const manifest=JSON.parse(await readFile(join(this.directory,'window.json'),'utf8'));if(manifest.version===1&&typeof manifest.scope==='string'){manifestVersion=1;legacyScope=manifest.scope;}else if(manifest.version===2)manifestVersion=2;}catch{/* Missing or damaged metadata: no legacy window to migrate. */}
      for(const name of await readdir(this.directory))if(ownedFile.test(name)){const info=await stat(join(this.directory,name));this.files.set(name,{bytes:info.size,used:info.mtimeMs});}
      if(manifestVersion===1)await this.migrateLegacy(legacyScope);
      if(manifestVersion!==2)await this.writeManifest();
      await this.prune();
    }catch(error){this.report('HISTORY_CACHE_UNAVAILABLE',error);this.directory=undefined;this.files.clear();}
  }
  private async writeManifest(){
    if(!this.directory)return;
    const temporary=join(this.directory,`${randomUUID()}.tmp`);
    try{await writeFile(temporary,JSON.stringify({version:2}));await rename(temporary,join(this.directory,'window.json'));}
    catch(error){this.report('HISTORY_CACHE_METADATA_FAILED',error);await unlink(temporary).catch(()=>{});}
  }
  // Legacy single-window files are re-keyed by their exact query (rename only, envelope kept).
  // Invalid or foreign files are left untouched and simply count against the global budget.
  private async migrateLegacy(scope:string){
    if(!this.directory)return;
    for(const [name,entry] of [...this.files]){
      try{
        const raw=await decompress(await readFile(join(this.directory,name)),{maxOutputLength:16*1024*1024});
        const saved=JSON.parse(raw.toString('utf8')) as Envelope;
        if(saved.version!==1||saved.scope!==scope||!saved.query||!Array.isArray(saved.rows)||!completeHistory(saved.query,saved.rows,this.now()))continue;
        const migrated=`${this.key(saved.query)}.json.gz`;
        if(migrated===name)continue;
        const existing=this.files.get(migrated);
        if(existing&&existing.used>=entry.used){await unlink(join(this.directory,name)).catch(()=>{});this.files.delete(name);continue;}
        if(existing)await unlink(join(this.directory,migrated)).catch(()=>{});
        await rename(join(this.directory,name),join(this.directory,migrated));
        this.files.delete(name);this.files.set(migrated,{bytes:entry.bytes,used:entry.used});
      }catch(error){
        if((error as NodeJS.ErrnoException).code!=='ENOENT'&&!(error instanceof SyntaxError))this.report('HISTORY_CACHE_MIGRATION_FAILED',error);
      }
    }
  }
  async session(startTime:string,endTime:string):Promise<HistorySession>{
    const scope=`${startTime}|${endTime}`;
    await this.exclusive(async()=>{await this.initialize();});
    return new HistorySession(this,{scope});
  }
  private key(query:Query){return createHash('sha256').update(JSON.stringify([2,query.symbol,query.interval,query.start,query.end])).digest('hex');}
  private remember(key:string,rows:Candle[]){
    const previous=this.memory.get(key);
    if(previous){this.memorySamples-=previous.length;this.memory.delete(key);}
    this.memory.set(key,rows);this.memorySamples+=rows.length;
    while(this.memorySamples>this.maxMemorySamples&&this.memory.size){
      const oldest=this.memory.keys().next().value!;
      this.memorySamples-=this.memory.get(oldest)!.length;this.memory.delete(oldest);
    }
  }
  // Diagnostic snapshot only: counts metadata, never clones or serializes rows.
  snapshot(){
    return {
      memoryEntries:this.memory.size,
      memorySamples:this.memorySamples,
      maxMemorySamples:this.maxMemorySamples,
      inFlight:this.flights.size,
      diskFiles:this.files.size,
      diskBytes:[...this.files.values()].reduce((sum,entry)=>sum+entry.bytes,0),
      maxDiskBytes:this.maxDiskBytes,
    };
  }
  private async prune(){
    if(!this.directory)return;
    let bytes=[...this.files.values()].reduce((sum,entry)=>sum+entry.bytes,0);
    for(const [name,entry] of [...this.files].sort((a,b)=>a[1].used-b[1].used)){
      if(bytes<=this.maxDiskBytes)break;
      await unlink(join(this.directory,name)).catch(()=>{});this.files.delete(name);bytes-=entry.bytes;
    }
  }
  private async fromDisk(_window:Window,query:Query,key:string):Promise<Candle[]|undefined>{
    if(!this.directory)return;
    const name=`${key}.json.gz`,file=join(this.directory,name);
    try{
      const info=await stat(file);if(info.size>16*1024*1024)throw new Error('Archivo histórico demasiado grande');
      const raw=await decompress(await readFile(file),{maxOutputLength:16*1024*1024});
      const saved=JSON.parse(raw.toString('utf8')) as Envelope;
      if((saved.version!==1&&saved.version!==2)||JSON.stringify(saved.query)!==JSON.stringify(query)||!Array.isArray(saved.rows)||!completeHistory(query,saved.rows,this.now()))throw new Error('Historial local inválido o incompleto');
      this.files.set(name,{bytes:info.size,used:this.now()});this.remember(key,saved.rows);return saved.rows;
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=='ENOENT'){
        this.report('HISTORY_CACHE_READ_FAILED',error);
        // Serialize invalid-file removal with commits.
        await this.exclusive(async()=>{if(this.directory){await unlink(join(this.directory,name)).catch(()=>{});this.files.delete(name);}});
      }
    }
  }
  private async persist(_window:Window,query:Query,key:string,rows:Candle[],signal:AbortSignal){
    if(!this.directory)return;
    try{
      const contents=await compress(JSON.stringify({version:2,query,rows} satisfies Envelope));
      if(contents.length>this.maxDiskBytes)return;
      await this.exclusive(async()=>{
        if(!this.directory||signal.aborted)return;
        const name=`${key}.json.gz`,temporary=join(this.directory,`${randomUUID()}.tmp`);
        try{await writeFile(temporary,contents);signal.throwIfAborted();await rename(temporary,join(this.directory,name));this.files.set(name,{bytes:contents.length,used:this.now()});await this.prune();}
        finally{await unlink(temporary).catch(()=>{});}
      });
    }catch(error){if(!signal.aborted)this.report('HISTORY_CACHE_WRITE_FAILED',error);}
  }
  async read(window:Window,query:Query,loader:(signal:AbortSignal)=>Promise<Candle[]>,signal?:AbortSignal):Promise<Read>{
    signal?.throwIfAborted();const key=this.key(query);
    const saved=this.memory.get(key);
    if(saved){this.remember(key,saved);return {rows:saved,source:'memory'};}
    const pendingKey=key;let flight=this.flights.get(pendingKey);const shared=!!flight;
    if(!flight){
      const controller=new AbortController();
      flight={controller,consumers:0,settled:false,promise:Promise.resolve(undefined as unknown as Read)};
      const created=flight;
      created.promise=(async()=>{
        const local=await this.fromDisk(window,query,key);controller.signal.throwIfAborted();if(local)return {rows:local,source:'disk' as const};
        const rows=await loader(controller.signal);controller.signal.throwIfAborted();
        if(completeHistory(query,rows,this.now())){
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
