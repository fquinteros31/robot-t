import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { safeLogValue } from '../shared/log-redaction';

export const diagnosticContext=new AsyncLocalStorage<Record<string,unknown>>();
export class DiagnosticLogger {
  private tail=Promise.resolve();private queued=0;private dropped=0;private maintenanceDay='';
  constructor(readonly directory:string,private maxBytes=5*1024*1024,private now=()=>new Date(),private enabled=true){}
  private record(level:string,event:string,details:Record<string,unknown>,error?:unknown){
    try{return JSON.stringify(safeLogValue({time:this.now().toISOString(),level,event,pid:process.pid,...diagnosticContext.getStore(),...details,...(error!==undefined?{error}:{})}))+'\n';}
    catch{return JSON.stringify({time:this.now().toISOString(),level,event:'LOG_SERIALIZATION_ERROR'})+'\n';}
  }
  log(level:'info'|'warn'|'error',event:string,details:Record<string,unknown>={},error?:unknown){
    if(!this.enabled)return;
    if(this.queued>=500){this.dropped++;return;}
    const day=this.now().toISOString().slice(0,10),line=this.record(level,event,details,error);this.queued++;
    this.tail=this.tail.then(async()=>{
      await mkdir(this.directory,{recursive:true});
      const file=join(this.directory,`${day}.jsonl`);const size=await stat(file).then(value=>value.size,()=>0);
      if(size+Buffer.byteLength(line)>this.maxBytes){
        await unlink(`${file}.2`).catch(()=>{});await rename(`${file}.1`,`${file}.2`).catch(()=>{});await rename(file,`${file}.1`).catch(()=>{});
      }
      if(this.dropped){const dropped=this.dropped;this.dropped=0;await appendFile(file,this.record('warn','LOG_QUEUE_OVERFLOW',{dropped}),'utf8');}
      await appendFile(file,line,'utf8');
      if(this.maintenanceDay!==day){
        this.maintenanceDay=day;const cutoff=new Date(this.now().getTime()-14*86400_000).toISOString().slice(0,10);
        for(const name of await readdir(this.directory))if(/^\d{4}-\d{2}-\d{2}\.jsonl(?:\.[12])?$/.test(name)&&name.slice(0,10)<cutoff)await unlink(join(this.directory,name));
      }
    }).catch(()=>{console.error('No se pudo escribir el registro de diagnóstico.');}).finally(()=>{this.queued--;});
  }
  emergency(event:string,error:unknown){if(!this.enabled)return;try{mkdirSync(this.directory,{recursive:true});appendFileSync(join(this.directory,`${this.now().toISOString().slice(0,10)}.jsonl`),this.record('error',event,{},error),'utf8');}catch{console.error('No se pudo escribir el error fatal en el registro.');}}
  flush(){return this.tail;}
}
export const diagnostics=new DiagnosticLogger(resolve('.logs/diagnostics'),undefined,undefined,!process.env.NODE_TEST_CONTEXT);
