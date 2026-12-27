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
export interface StoredRehearsal{at?:string;ok?:boolean;code?:string;keyStatus?:string}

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
  private setDeferred(reason:string){
    this.deferred=true;
    this.deferredAt=new Date(this.now()).toISOString();
    this.deferredReason=reason;
  }
  get running(){return !!this.active;}
  constructor(directory:string,private allowed:()=>boolean,private now=Date.now){
    this.source=join(directory,'spot.sqlite');
    this.folder=join(directory,'backups');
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
  async status(){
    const readJson=async(name:string)=>{
      try{return JSON.parse(await readFile(join(this.folder,name),'utf8')) as StoredVerification&StoredRehearsal;}catch{return undefined;}
    };
    const [files,db,wal,disk,verificationRecord,rehearsal]=await Promise.all([this.files(),
      stat(this.source).then(value=>({size:value.size}),error=>(error as NodeJS.ErrnoException).code==='ENOENT'?{size:0}:Promise.reject(error)),
      stat(this.source+'-wal').catch(()=>undefined),statfs(dirname(this.source)),
      readJson('last-verification.json'),readJson('restore-rehearsal.json')]);
    const verification=verificationRecord?.file===files[0]?.name?(verificationRecord as StoredVerification):this.verification?.file===files[0]?.name?this.verification:undefined;
    return {running:!!this.active,deferred:this.deferred,deferredAt:this.deferredAt,deferredReason:this.deferredReason,error:this.error,checkpoint:this.checkpoint,verification,rehearsal,
      count:files.length,last:files[0],databaseBytes:db.size,walBytes:wal?.size??0,freeBytes:disk.bavail*disk.bsize};
  }
  start(){
    if(!this.timer)this.timer=setInterval(()=>void this.run(false),60_000);
  }
  stop(){
    this.stopped=true;
    clearInterval(this.timer);
    Atomics.store(this.cancel,0,1);
    return this.active??Promise.resolve();
  }
  run(manual:boolean){
    if(this.active)return this.active;
    if(this.stopped)return Promise.resolve();
    this.active=this.create(manual).catch(()=>{
      this.error='No se pudo crear o verificar el respaldo. Revisa el espacio y los permisos de data/backups.';
      diagnostics.log('warn','BACKUP_FAILED');
    }).finally(()=>{this.active=undefined;});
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
    const info=await this.status();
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
    }finally{
      clearInterval(guard);
      for(const suffix of ['','-wal','-shm','-journal'])await unlink(temp+suffix).catch(()=>{});
    }
  }
}
