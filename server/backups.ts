import {Worker} from 'node:worker_threads';
import {mkdir,readdir,rename,stat,statfs,unlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {diagnostics} from './diagnostics';

const day=86_400_000;
const namePattern=/^spot-(auto|manual)-(\d{13})\.sqlite$/;
type Checkpoint={busy:number;log:number;checkpointed:number};
type Result={error?:string;checkpoint?:Checkpoint};

export class Backups {
  private source:string;
  private folder:string;
  private timer?:ReturnType<typeof setInterval>;
  private active?:Promise<void>;
  private cancel=new Int32Array(new SharedArrayBuffer(4));
  private stopped=false;
  private error?:string;
  private deferred=false;
  private checkpoint?:Checkpoint;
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
    const [files,db,wal,disk]=await Promise.all([this.files(),
      stat(this.source).then(value=>({size:value.size}),error=>(error as NodeJS.ErrnoException).code==='ENOENT'?{size:0}:Promise.reject(error)),
      stat(this.source+'-wal').catch(()=>undefined),statfs(dirname(this.source))]);
    return {running:!!this.active,deferred:this.deferred,error:this.error,checkpoint:this.checkpoint,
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
    this.deferred=this.stopped||!this.allowed();
    if(this.deferred)return;
    await mkdir(this.folder,{recursive:true});
    const info=await this.status();
    if(info.freeBytes<info.databaseBytes+info.walBytes+1024**3){
      this.error='Espacio insuficiente. Se reserva 1 GiB libre después del respaldo.';
      return;
    }
    if(this.stopped||!this.allowed()){this.deferred=true;return;}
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
        this.deferred=true;
        return;
      }
      if(!result.checkpoint)throw new Error('Backup verification failed');
      await rename(temp,target);
      this.checkpoint=result.checkpoint;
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
