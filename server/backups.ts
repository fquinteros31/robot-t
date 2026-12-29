import {Worker} from 'node:worker_threads';
import {mkdir,readdir,readFile,rename,stat,statfs,unlink,writeFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {diagnostics} from './diagnostics';

const day=86_400_000;
const namePattern=/^spot-(auto|manual)-(\d{13})\.sqlite$/;
type Checkpoint={busy:number;log:number;checkpointed:number};
interface VerificationSummary{quickCheck:string;counts:Record<string,number>;logicalOk:boolean;problems:Array<{code:string;message:string;table?:string;id?:string}>}
type Result={error?:string;checkpoint?:Checkpoint;verification?:VerificationSummary};
export interface StoredVerification{file:string;at:string;integrityOk:boolean;logicalOk:boolean;problems:Array<{code:string;message:string}>}
export interface StoredRehearsal{at?:string;ok?:boolean;code?:string;keyStatus?:string;accessKind?:string;version?:number;profileCount?:number;configVersion?:number;typeVersion?:number;durationMs?:number;counts?:Record<string,number>;dataLossObserved?:{presets:number;bots:number;trades:number;operations:number}|null}

/** A rehearsal only proves restorability for this long (monthly rehearsal policy). */
export const REHEARSAL_MAX_AGE_MS=31*86_400_000;

export interface BackupMarks{
  localVerifiedAt?:string;
  localVerifiedOk:boolean;
  externalUploadAt?:string;
  externalUploadOk:boolean;
  rehearsedAt?:string;
  rehearsalProven:boolean;
  rehearsalStatus:'proven'|'pending-or-failed';
  rehearsalLabel:string;
  lastAlertDeliveredAt?:string;
}

/**
 * M49 point 1: four distinct facts that must never be conflated — last local
 * verified copy, last external upload (the `last-ok` marker only proves the
 * upload), last proven restore rehearsal, and last delivered alert. A good
 * upload with a missing, failed, key-pending or stale rehearsal reports
 * "Restauración pendiente o fallida".
 */
export function summarizeBackupMarks(input:{
  verification?:StoredVerification;
  rehearsal?:StoredRehearsal;
  externalUpload?:{at:string;ok:boolean};
  lastAlert?:{at:string;ok:boolean};
  now:number;
}):BackupMarks{
  const verification=input.verification;
  const localVerifiedOk=!!verification?.integrityOk&&!!verification?.logicalOk;
  const rehearsal=input.rehearsal;
  const rehearsedAt=rehearsal?.at;
  const rehearsedMs=rehearsedAt?Date.parse(rehearsedAt):Number.NaN;
  const rehearsalAge=input.now-rehearsedMs;
  const rehearsalProven=rehearsal?.ok===true&&rehearsal.code==='ok'&&rehearsal.keyStatus==='verified'
    &&Number.isFinite(rehearsedMs)&&rehearsalAge>=-300_000&&rehearsalAge<=REHEARSAL_MAX_AGE_MS;
  return {
    ...(verification?.at?{localVerifiedAt:verification.at}:{}),
    localVerifiedOk,
    ...(input.externalUpload?.at?{externalUploadAt:input.externalUpload.at}:{}),
    externalUploadOk:input.externalUpload?.ok===true,
    ...(rehearsedAt?{rehearsedAt}:{}),
    rehearsalProven,
    rehearsalStatus:rehearsalProven?'proven':'pending-or-failed',
    rehearsalLabel:rehearsalProven?'Restauración probada':'Restauración pendiente o fallida',
    ...(input.lastAlert?.ok===true&&input.lastAlert.at?{lastAlertDeliveredAt:input.lastAlert.at}:{}),
  };
}
export interface BackupsOptions{statusTtlMs?:number;onDiskRead?:()=>void}
export const BACKUP_STATUS_CACHE_TTL_MS=5_000;
interface DiskStats{verification?:StoredVerification;rehearsal?:StoredRehearsal;externalUpload?:{at:string;ok:boolean};lastAlert?:{at:string;ok:boolean};count:number;last?:{name:string;auto:boolean;time:number};databaseBytes:number;walBytes:number;freeBytes:number;measuredAt:number}

export class Backups {
  private source:string;
  private folder:string;
  private timer?:ReturnType<typeof setInterval>;
  private active?:Promise<void>;
  private cancel=new Int32Array(new SharedArrayBuffer(4));
  private stopped=false;
  private error?:string;
  private deferred=false;
  private deferredAt?:string;
  private deferredReason?:string;
  private checkpoint?:Checkpoint;
  private verification?:StoredVerification;
  private readonly statusTtlMs:number;
  private readonly onDiskRead?:()=>void;
  private diskStatsPromise?:Promise<DiskStats>;
  private diskStatsCache?:DiskStats;
  private diskStatsGeneration=0;
  private setDeferred(reason:string){
    this.deferred=true;
    this.deferredAt=new Date(this.now()).toISOString();
    this.deferredReason=reason;
  }
  get running(){return !!this.active;}
  constructor(directory:string,private allowed:()=>boolean,private now=Date.now,options:BackupsOptions={}){
    this.source=join(directory,'spot.sqlite');
    this.folder=join(directory,'backups');
    this.statusTtlMs=options.statusTtlMs??BACKUP_STATUS_CACHE_TTL_MS;
    this.onDiskRead=options.onDiskRead;
  }
  // M36a: drop the informative disk snapshot (and detach any in-flight read) so the next
  // panel query re-measures this instance's folder. Callers wiring an external change
  // (copy start/finish, rotation or a restore rehearsal) invoke this.
  invalidateStatusCache(){
    this.diskStatsGeneration++;
    this.diskStatsCache=undefined;
    this.diskStatsPromise=undefined;
  }
  private async files(){
    const names=await readdir(this.folder).catch((err:NodeJS.ErrnoException)=>{
      if(err.code==='ENOENT')return [];
      throw err;
    });
    return names.flatMap(name=>{
      const match=namePattern.exec(name);
      return match?[{name,auto:match[1]==='auto',time:Number(match[2])}]:[];
    }).sort((a,b)=>b.time-a.time);
  }
  private async readDiskStats():Promise<DiskStats>{
    this.onDiskRead?.();
    const readReport=async(name:string)=>{
      let text:string;
      try{text=await readFile(join(this.folder,name),'utf8');}
      catch{return {}; }
      try{return {value:JSON.parse(text) as unknown};}
      catch{return {corrupt:true}; }
    };
    const readExternalReceipt=async(name:string)=>{
      let text:string;
      try{text=await readFile(join(this.folder,name),'utf8');}
      catch{
        const stateDir=process.env.ROBOT_T_BACKUP_STATE_DIR;
        if(!stateDir)return {};
        try{text=await readFile(join(stateDir,name),'utf8');}
        catch{
          if(name==='external-upload.json'){
            // Legacy fallback: the `last-ok` marker mtime proves the upload only.
            try{return {value:{at:new Date((await stat(join(stateDir,'last-ok'))).mtimeMs).toISOString(),ok:true,code:'uploaded'}};}
            catch{return {};}
          }
          return {};
        }
      }
      try{return {value:JSON.parse(text) as unknown};}
      catch{return {corrupt:true}; }
    };
    const readAlertReceipt=async()=>{
      const folderReport=await readReport('last-alert.json');
      if(folderReport.value||folderReport.corrupt)return folderReport;
      const path=process.env.ROBOT_T_ALERT_RECEIPT_PATH;
      if(!path)return {};
      let text:string;
      try{text=await readFile(path,'utf8');}
      catch{return {};}
      try{return {value:JSON.parse(text) as unknown};}
      catch{return {corrupt:true}; }
    };
    const [files,db,wal,disk,verificationReport,rehearsalReport,uploadReport,alertReport]=await Promise.all([this.files(),
      stat(this.source).then(value=>({size:value.size}),error=>(error as NodeJS.ErrnoException).code==='ENOENT'?{size:0}:Promise.reject(error)),
      stat(this.source+'-wal').catch(()=>undefined),statfs(dirname(this.source)),
      readReport('last-verification.json'),readReport('restore-rehearsal.json'),
      readExternalReceipt('external-upload.json'),readAlertReceipt()]);
    const latest=files[0];
    let verification:StoredVerification|undefined;
    if(verificationReport.corrupt){
      // A corrupt report is never a success and never falls back to the in-memory record.
      verification=undefined;
    }else if(verificationReport.value&&typeof verificationReport.value==='object'){
      const record=verificationReport.value as Partial<StoredVerification>;
      if(record.file===latest?.name&&typeof record.at==='string'&&typeof record.integrityOk==='boolean'&&typeof record.logicalOk==='boolean'&&Array.isArray(record.problems)
        &&record.problems.every(problem=>!!problem&&typeof problem==='object'&&typeof (problem as {code?:unknown}).code==='string'&&typeof (problem as {message?:unknown}).message==='string')){
        verification={file:record.file,at:record.at,integrityOk:record.integrityOk,logicalOk:record.logicalOk,
          problems:record.problems.map(problem=>({code:String((problem as {code:string}).code),message:String((problem as {message:string}).message)}))};
      }else if(record.file===latest?.name){
        verification=undefined;
      }else{
        verification=this.verification?.file===latest?.name?this.verification:undefined;
      }
    }else{
      verification=this.verification?.file===latest?.name?this.verification:undefined;
    }
    let rehearsal:StoredRehearsal|undefined;
    if(!rehearsalReport.corrupt&&rehearsalReport.value&&typeof rehearsalReport.value==='object'){
      const record=rehearsalReport.value as Record<string,unknown>;
      const nonNegativeInt=(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=0?value:undefined;
      const counts=record.counts&&typeof record.counts==='object'&&!Array.isArray(record.counts)
        ?Object.fromEntries(Object.entries(record.counts as Record<string,unknown>).flatMap(([key,value])=>{
          const parsed=typeof value==='number'&&Number.isFinite(value)?value:undefined;
          return parsed!==undefined?[ [key,parsed] ]:[];
        })):{};
      const loss=record.dataLossObserved;
      rehearsal={
        ...(typeof record.at==='string'?{at:record.at}:{}),
        ...(typeof record.ok==='boolean'?{ok:record.ok}:{}),
        ...(typeof record.code==='string'?{code:record.code}:{}),
        ...(typeof record.keyStatus==='string'?{keyStatus:record.keyStatus}:{}),
        ...(typeof record.accessKind==='string'?{accessKind:record.accessKind}:{}),
        ...(nonNegativeInt(record.version)!==undefined?{version:record.version as number}:{}),
        ...(nonNegativeInt(record.profileCount)!==undefined?{profileCount:record.profileCount as number}:{}),
        ...(nonNegativeInt(record.configVersion)!==undefined?{configVersion:record.configVersion as number}:{}),
        ...(nonNegativeInt(record.typeVersion)!==undefined?{typeVersion:record.typeVersion as number}:{}),
        ...(nonNegativeInt(record.durationMs)!==undefined?{durationMs:record.durationMs as number}:{}),
        ...(Object.keys(counts).length?{counts}:{}),
        ...(loss===null?{dataLossObserved:null}
          :loss&&typeof loss==='object'&&['presets','bots','trades','operations'].every(key=>nonNegativeInt((loss as Record<string,unknown>)[key])!==undefined)
            ?{dataLossObserved:{presets:(loss as Record<string,unknown>).presets as number,bots:(loss as Record<string,unknown>).bots as number,trades:(loss as Record<string,unknown>).trades as number,operations:(loss as Record<string,unknown>).operations as number}}:{}),
      };
    }
    const parseReceipt=(report:{value?:unknown;corrupt?:boolean})=>{
      if(report.corrupt||!report.value||typeof report.value!=='object')return undefined;
      const record=report.value as Record<string,unknown>;
      return typeof record.at==='string'&&typeof record.ok==='boolean'?{at:record.at,ok:record.ok}:undefined;
    };
    const externalUpload=parseReceipt(uploadReport);
    const lastAlert=parseReceipt(alertReport);
    return {verification,rehearsal,externalUpload,lastAlert,count:files.length,last:latest,databaseBytes:db.size,walBytes:wal?.size??0,
      freeBytes:disk.bavail*disk.bsize,measuredAt:this.now()};
  }
  // M36a: one shared in-flight read per instance for informative panel queries; the result
  // is reused for statusTtlMs (measuredAt). Invalidation detaches by generation so a late
  // completion cannot repopulate the cache, and a failure always drops the promise.
  private sharedDiskStats():Promise<DiskStats>{
    const cached=this.diskStatsCache;
    if(cached&&this.now()-cached.measuredAt<this.statusTtlMs)return Promise.resolve(cached);
    if(this.diskStatsPromise)return this.diskStatsPromise;
    const generation=this.diskStatsGeneration;
    const promise=(async()=>{
      const stats=await this.readDiskStats();
      if(generation===this.diskStatsGeneration)this.diskStatsCache=stats;
      return stats;
    })();
    this.diskStatsPromise=promise;
    const clear=()=>{if(this.diskStatsPromise===promise)this.diskStatsPromise=undefined;};
    promise.then(clear,clear);
    return promise;
  }
  private async freshDiskStats():Promise<DiskStats>{
    const generation=this.diskStatsGeneration;
    const stats=await this.readDiskStats();
    if(generation===this.diskStatsGeneration)this.diskStatsCache=stats;
    return stats;
  }
  async status(options?:{fresh?:boolean}){
    const stats=options?.fresh?await this.freshDiskStats():await this.sharedDiskStats();
    // Live execution state is read after the disk wait, separately from disk statistics.
    return {running:!!this.active,deferred:this.deferred,deferredAt:this.deferredAt,deferredReason:this.deferredReason,error:this.error,checkpoint:this.checkpoint,
      verification:stats.verification,rehearsal:stats.rehearsal,count:stats.count,last:stats.last,
      backupMarks:summarizeBackupMarks({verification:stats.verification,rehearsal:stats.rehearsal,externalUpload:stats.externalUpload,lastAlert:stats.lastAlert,now:this.now()}),
      databaseBytes:stats.databaseBytes,walBytes:stats.walBytes,freeBytes:stats.freeBytes,
      measuredAt:new Date(stats.measuredAt).toISOString()};
  }
  start(){
    if(!this.timer)this.timer=setInterval(()=>void this.run(false),60_000);
  }
  stop(){
    this.stopped=true;
    this.invalidateStatusCache();
    clearInterval(this.timer);
    Atomics.store(this.cancel,0,1);
    return this.active??Promise.resolve();
  }
  run(manual:boolean){
    if(this.active)return this.active;
    if(this.stopped)return Promise.resolve();
    this.invalidateStatusCache();
    this.active=this.create(manual).catch(()=>{
      this.error='No se pudo crear o verificar el respaldo. Revisa el espacio y los permisos de data/backups.';
      diagnostics.log('warn','BACKUP_FAILED');
    }).finally(()=>{
      this.active=undefined;
      this.invalidateStatusCache();
    });
    return this.active;
  }
  private async create(manual:boolean){
    const files=await this.files(),now=this.now();
    const automatic=files.filter(f=>f.auto);
    if(!manual&&automatic.length&&now-automatic[0].time<day)return;
    if(this.stopped||!this.allowed()){
      this.setDeferred(this.stopped?'El servicio se está cerrando':'Actividad prioritaria del motor');
      return;
    }
    await mkdir(this.folder,{recursive:true});
    // Fresh read for the space decision: never the informative panel cache.
    const info=await this.status({fresh:true});
    if(info.freeBytes<info.databaseBytes+info.walBytes+1024**3){
      this.error='Espacio insuficiente. Se reserva 1 GiB libre después del respaldo.';
      return;
    }
    if(this.stopped||!this.allowed()){this.setDeferred(this.stopped?'El servicio se está cerrando':'Actividad prioritaria del motor');return;}
    const name='spot-'+(manual?'manual':'auto')+'-'+now+'.sqlite';
    if(files.some(file=>file.name===name))return;
    const target=join(this.folder,name),temp=target+'.part';
    this.error=undefined;
    Atomics.store(this.cancel,0,0);
    const guard=setInterval(()=>{
      try{if(!this.allowed())Atomics.store(this.cancel,0,1);}
      catch{Atomics.store(this.cancel,0,1);}
    },500);
    try{
      const result=await new Promise<Result>((resolve,reject)=>{
        const worker=new Worker(new URL('./backup-worker.mjs',import.meta.url),{
          workerData:{source:this.source,temp,cancel:this.cancel},execArgv:[]
        });
        worker.once('message',resolve);
        worker.once('error',reject);
        worker.once('exit',()=>reject(new Error('Backup worker exited')));
      });
      if(result.error==='paused'||Atomics.load(this.cancel,0)||!this.allowed()){
        this.setDeferred('Actividad prioritaria del motor');
        return;
      }
      if(!result.checkpoint||!result.verification)throw new Error('Backup verification failed');
      if(!result.verification.logicalOk){
        this.error='La copia no superó la verificación lógica. No se conservó ni se rotaron copias anteriores.';
        return;
      }
      await rename(temp,target);
      this.checkpoint=result.checkpoint;
      this.deferred=false;this.deferredAt=undefined;this.deferredReason=undefined;
      this.verification={file:name,at:new Date(now).toISOString(),integrityOk:result.verification.quickCheck==='ok',logicalOk:true,problems:result.verification.problems.map(problem=>({code:problem.code,message:problem.message}))};
      await writeFile(join(this.folder,'last-verification.json'),JSON.stringify(this.verification,null,2),'utf8').catch(()=>{this.error='Respaldo verificado. No se pudo guardar su registro de verificación.';});
      diagnostics.log('info','BACKUP_VERIFIED',{manual});
      if(!manual)for(const old of automatic.slice(2)){
        await unlink(join(this.folder,old.name)).catch(()=>{
          this.error='Respaldo verificado. No se pudo retirar una copia automática antigua.';
        });
      }
      // Copy and rotation changed the folder: the next panel query re-measures it.
      this.invalidateStatusCache();
    }finally{
      clearInterval(guard);
      for(const suffix of ['','-wal','-shm','-journal'])await unlink(temp+suffix).catch(()=>{});
    }
  }
}
