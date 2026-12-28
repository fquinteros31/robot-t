import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { safeLogValue } from '../shared/log-redaction';

export const diagnosticContext=new AsyncLocalStorage<Record<string,unknown>>();
const loggedErrors=new WeakSet<object>();
export function wasDiagnosticErrorLogged(error:unknown){return !!error&&typeof error==='object'&&loggedErrors.has(error);}
export function diagnosticFields(fields:Record<string,unknown>){const store=diagnosticContext.getStore();if(store)Object.assign(store,fields);}
export function withDiagnosticContext<T>(fields:Record<string,unknown>,work:()=>T):T{
  return diagnosticContext.run({...diagnosticContext.getStore(),...fields},work);
}
export class DiagnosticLogger {
  private tail=Promise.resolve();private queued=0;private dropped=0;private maintenanceDay='';
  private recent=new Map<string,{at:number;count:number}>();
  constructor(readonly directory:string,private maxBytes=5*1024*1024,private now=()=>new Date(),private enabled=true){}
  private fingerprint(level:string,event:string,details:Record<string,unknown>,error?:unknown){
    try{
      let stable=details;
      if(level==='error'||error!==undefined){
        const volatile=new Set(['eventAt','receivedAt','durationMs','nextCheckAt']);
        stable=Object.fromEntries(Object.entries(details).filter(([key])=>!volatile.has(key)));
      }
      return JSON.stringify([level,event,safeLogValue(stable),error===undefined?null:safeLogValue(error)]);
    }catch{return `${level}:${event}`;}
  }
  private record(level:string,event:string,details:Record<string,unknown>,error:unknown,receivedAt:string){
    const eventAt=typeof details.eventAt==='string'&&details.eventAt?details.eventAt:receivedAt;
    const {eventAt:_eventAt,...rest}=details;
    const row={time:eventAt,eventAt,receivedAt,level,event,pid:process.pid,...diagnosticContext.getStore(),...rest,...(error!==undefined?{error}:{})};
    return JSON.stringify(safeLogValue(row))+'\n';
  }
  log(level:'info'|'warn'|'error',event:string,details:Record<string,unknown>={},error?:unknown){
    if(error&&typeof error==='object')loggedErrors.add(error);
    if(!this.enabled)return;
    if(this.queued>=500){this.dropped++;return;}
    const nowMs=this.now().getTime(),key=this.fingerprint(level,event,details,error),previous=this.recent.get(key);
    if(previous&&nowMs-previous.at<30_000){previous.count++;return;}
    this.recent.set(key,{at:nowMs,count:0});
    if(this.recent.size>400){
      for(const [candidate,entry] of this.recent)if(nowMs-entry.at>=30_000||this.recent.size>400)this.recent.delete(candidate);
    }
    const receivedAt=this.now().toISOString(),line=this.record(level,event,details,error,receivedAt);this.queued++;
    this.tail=this.tail.then(async()=>{
      await mkdir(this.directory,{recursive:true});
      const file=join(this.directory,`${receivedAt.slice(0,10)}.jsonl`);const size=await stat(file).then(value=>value.size,()=>0);
      if(size+Buffer.byteLength(line)>this.maxBytes){
        await unlink(`${file}.2`).catch(()=>{});await rename(`${file}.1`,`${file}.2`).catch(()=>{});await rename(file,`${file}.1`).catch(()=>{});
      }
      if(this.dropped){const dropped=this.dropped;this.dropped=0;await appendFile(file,this.record('warn','LOG_QUEUE_OVERFLOW',{dropped},undefined,this.now().toISOString()),'utf8');}
      await appendFile(file,line,'utf8');
      const day=receivedAt.slice(0,10);
      if(this.maintenanceDay!==day){
        this.maintenanceDay=day;const cutoff=new Date(this.now().getTime()-14*86400_000).toISOString().slice(0,10);
        for(const name of await readdir(this.directory))if(/^\d{4}-\d{2}-\d{2}\.jsonl(?:\.[12])?$/.test(name)&&name.slice(0,10)<cutoff)await unlink(join(this.directory,name));
      }
    }).catch(()=>{console.error('No se pudo escribir el registro de diagnóstico.');}).finally(()=>{this.queued--;});
  }
  emergency(event:string,error:unknown){
    if(error&&typeof error==='object')loggedErrors.add(error);
    if(!this.enabled)return;
    try{mkdirSync(this.directory,{recursive:true});const receivedAt=this.now().toISOString();appendFileSync(join(this.directory,`${receivedAt.slice(0,10)}.jsonl`),this.record('error',event,{},error,receivedAt),'utf8');}
    catch{console.error('No se pudo escribir el error fatal en el registro.');}
  }
  flush(){return this.tail;}
}
export const diagnostics=new DiagnosticLogger(process.env.SPOT_INSTALLATION==='vps'?'/var/log/robot-t/diagnostics':resolve('.logs/diagnostics'),undefined,undefined,!process.env.NODE_TEST_CONTEXT);
