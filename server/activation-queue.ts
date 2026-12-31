import { diagnostics, withDiagnosticContext } from './diagnostics';
import { randomUUID } from 'node:crypto';
import type { Bot, RobotPreset } from '../shared/types';
import { activationPending, type ActivationJob } from '../shared/activations';
import { Store } from './store';
import { isTransientError, retryDelay } from './transient-error';
import { chileToUtc } from '../shared/schedule';
import { ActivationDeadlineError, assertActivationDeadline } from './activation-deadline';
import { isServiceDrainingError, type ServiceLifecycle } from './service-drain';
import { assertEntriesAllowed, entriesPaused, isEntryPauseError } from './entry-pause';

interface StoredJob extends ActivationJob {preset:RobotPreset;}
interface ReceiptCommit {
  ids:ReadonlyMap<string,string>;
  reservation:string;
  write:(accepted:ActivationJob[])=>void;
}
interface ActivationEventRef {
  presetId:string;
  activationId:string;
  kind:string;
}
export class ActivationQueue {
  private jobs:StoredJob[];
  private processing=false;
  private enabled=false;
  private storageFault=false;
  private reservations=new Map<string,number>();
  private wake?:ReturnType<typeof setTimeout>;
  get faulted(){return this.storageFault;}
  constructor(private store:Store,private run:(preset:RobotPreset,requestId:string,startDeadlineAt?:string)=>Promise<Bot>,private lifecycle?:ServiceLifecycle){
    this.jobs=store.get<StoredJob[]>('activation-queue')??[];
    // The deterministic request ID lets the callback recover a persisted bot, never replay its BUY.
    for(const job of this.jobs)if(job.status==='running')job.status='queued';
  }
  private get admitting(){return this.lifecycle?.acceptingAdmissions??true;}
  resume(){if(!this.enabled)return;this.kick();}
  list():ActivationJob[]{return this.jobs.map(({preset,...job})=>job);}
  pending(presetId:string){return this.jobs.find(job=>job.presetId===presetId&&activationPending(job));}
  /** Refresh the frozen preset snapshot of still-queued jobs after a configuration edit. */
  updatePresetSnapshot(preset:RobotPreset){
    if(preset.config.marketStrategy)return;
    if(!this.jobs.some(job=>job.presetId===preset.id&&activationPending(job)))return;
    this.commit(this.jobs.map(job=>job.presetId===preset.id&&activationPending(job)
      ?{...job,symbol:preset.config.symbol,environment:preset.environment,preset:structuredClone(preset)}:job));
  }
  start(){
    if(this.enabled||this.storageFault)return;
    this.commit(this.jobs);
    this.enabled=true;
    this.kick();
  }
  stop(){this.enabled=false;if(this.wake)clearTimeout(this.wake);}
  private get paused(){return entriesPaused(this.store);}
  reserve(id:string,slots:number){
    assertEntriesAllowed(this.store);
    if(this.storageFault)throw new Error('La cola está pausada por un error de almacenamiento.');
    this.checkCapacity(this.jobs,id,slots);
    this.reservations.set(id,slots);
  }
  release(id:string){this.reservations.delete(id);}
  private checkCapacity(jobs:StoredJob[],owner?:string,slots=0){
    const reserved=[...this.reservations].reduce((sum,[id,count])=>sum+(id===owner?0:count),slots);
    if(jobs.filter(activationPending).length+reserved>500)throw new Error('La cola admite hasta 500 activaciones pendientes');
  }
  enqueue(presets:RobotPreset[],startDeadlineAt?:string,requestId?:string,receipt?:ReceiptCommit){
    if(this.storageFault)throw new Error('La cola está pausada por un error de almacenamiento. Revisa el diagnóstico del servicio.');
    assertEntriesAllowed(this.store);
    if(requestId&&presets.length!==1)throw new Error('La activación identificada admite un solo robot');
    assertActivationDeadline(startDeadlineAt);
    const next=[...this.jobs];
    const events:ActivationEventRef[]=[];
    const added=presets.map(preset=>{
      const activationId=receipt?.ids.get(preset.id)??requestId;
      const identified=activationId?next.find(job=>job.id===activationId):undefined;
      if(identified)return identified;
      const existing=next.find(job=>job.presetId===preset.id&&activationPending(job));if(existing)return existing;
      const job:StoredJob={id:activationId??randomUUID(),presetId:preset.id,symbol:preset.config.symbol,environment:preset.environment,status:'queued',createdAt:new Date().toISOString(),startDeadlineAt,preset:structuredClone(preset)};
      next.push(job);events.push({presetId:preset.id,activationId:job.id,kind:'PRESET_ACTIVATION_QUEUED'});return job;
    });
    this.checkCapacity(next,receipt?.reservation);
    const accepted=added.map(({preset,...job})=>job);
    try{
      this.commit(next,events,receipt?()=>receipt.write(accepted):undefined);
    }finally{
      if(receipt)this.release(receipt.reservation);
    }
    this.armWake();
    queueMicrotask(()=>this.kick());
    return accepted;
  }
  cancel(id:string){
    const job=this.jobs.find(j=>j.id===id);if(!job)throw new Error('Activación no encontrada');
    if(job.status!=='queued')throw new Error('La activación ya comenzó; detén el robot cuando aparezca su ejecución');
    const updated:StoredJob={...job,status:'cancelled',finishedAt:new Date().toISOString()};
    this.update(updated,'PRESET_QUEUED_ACTIVATION_CANCELLED');
    this.armWake();
    const {preset,...result}=updated;
    return result;
  }
  private commit(jobs:StoredJob[],events:ActivationEventRef[]=[],write?:()=>void){
    const retained=new Set(jobs.filter(j=>!activationPending(j)).sort((a,b)=>Date.parse(a.finishedAt??a.createdAt)-Date.parse(b.finishedAt??b.createdAt)).slice(-50).map(j=>j.id));
    const next=jobs.filter(j=>activationPending(j)||retained.has(j.id));
    this.store.transaction(()=>{
      this.store.set('activation-queue',next);
      for(const event of events){
        this.store.event(event.presetId,event.kind,{activationId:event.activationId});
      }
      write?.();
    });
    this.jobs=next;
  }
  private update(job:StoredJob,kind?:string){
    this.commit(this.jobs.map(current=>current.id===job.id?job:current),kind?[{presetId:job.presetId,activationId:job.id,kind}]:[]);
  }
  private pauseAfterStorageFailure(error:unknown){
    this.storageFault=true;
    this.stop();
    diagnostics.log('error','ACTIVATION_QUEUE_STORAGE_ERROR',{},error);
  }
  private kick(){
    if(!this.enabled||!this.admitting||this.paused)return;
    try{
      this.processScheduled();
      void this.process();
      this.armWake();
    }catch(error){this.pauseAfterStorageFailure(error);}
  }
  private due(job:StoredJob){return job.preset.config.scheduledLocal?Date.parse(chileToUtc(job.preset.config.scheduledLocal)):undefined;}
  private processScheduled(){
    if(!this.enabled||!this.admitting||this.paused)return;
    this.expireQueued();
    for(const job of this.jobs.filter(j=>j.status==='queued'&&j.preset.config.scheduledLocal&&(!j.retryAt||Date.now()>=Date.parse(j.retryAt)))){
      if(!this.admitting)break;
      const running:StoredJob={...job,status:'running'};
      this.update(running);
      void this.runJob(running).catch(error=>this.pauseAfterStorageFailure(error));
    }
  }
  private armWake(){
    if(this.wake){clearTimeout(this.wake);this.wake=undefined;}
    if(!this.enabled||!this.admitting||this.paused)return;
    const next=this.jobs.filter(j=>j.status==='queued').flatMap(j=>[j.retryAt,j.startDeadlineAt].filter((time):time is string=>!!time).map(time=>Date.parse(time)));
    if(next.length)this.wake=setTimeout(()=>this.kick(),Math.max(100,Math.min(...next)-Date.now()));
  }
  private expired(job:StoredJob):StoredJob{
    return {...job,status:'expired',finishedAt:new Date().toISOString(),retryAt:undefined,error:new ActivationDeadlineError().message};
  }
  private expireQueued(){
    const events:ActivationEventRef[]=[];
    const next=this.jobs.map(job=>{
      if(job.status!=='queued'||!job.startDeadlineAt||Date.now()<Date.parse(job.startDeadlineAt)||this.store.hasBot(job.id))return job;
      events.push({presetId:job.presetId,activationId:job.id,kind:'PRESET_RETRY_DEADLINE_EXPIRED'});
      return this.expired(job);
    });
    if(events.length)this.commit(next,events);
  }
  private runJob(running:StoredJob):Promise<void>{
    const work=()=>this.runJobWork(running);
    return this.lifecycle?this.lifecycle.runTracked(work):work();
  }
  private async runJobWork(running:StoredJob){
    const job={...running},started=Date.now();
    let due:number|undefined;
    let event:string;
    try{
      const existing=this.store.hasBot(job.id);
      if(!existing)assertActivationDeadline(job.startDeadlineAt);
      due=this.due(job);
      if(!existing&&due!==undefined&&due<=Date.now())throw new Error('La hora programada de Chile ya pasó antes de activar el robot. No se envió ninguna orden.');
      const bot=await withDiagnosticContext({activationId:job.id,executionId:job.id,presetId:job.presetId,environment:job.environment,symbol:job.symbol,phase:'activation'},()=>this.run(job.preset,job.id,job.startDeadlineAt));
      if(bot.status==='CANCELLED'&&bot.startDeadlineAt&&!bot.startedAt&&!bot.entrySubmitted){
        Object.assign(job,this.expired(job));
        event='PRESET_RETRY_DEADLINE_EXPIRED';
      }else if(bot.status==='ERROR'||bot.status==='SCHEDULE_MISSED'||bot.status==='CANCELLED'&&bot.error){
        job.status='failed';job.error=bot.error??'La ejecución requiere atención';
        event='PRESET_QUEUED_ACTIVATION_FAILED';
      }else{
        job.status='completed';job.error=undefined;job.retryAt=undefined;
        event='PRESET_QUEUED_ACTIVATION_COMPLETED';
      }
    }catch(e){
      if(isServiceDrainingError(e)||isEntryPauseError(e)){
        const deferred:StoredJob={...job,status:'queued'};
        try{
          if(this.jobs.find(current=>current.id===job.id)?.status==='running')this.update(deferred);
        }catch(error){this.pauseAfterStorageFailure(error);return;}
        diagnostics.log('info',isEntryPauseError(e)?'ACTIVATION_PAUSED':'ACTIVATION_DEFERRED',{eventAt:new Date().toISOString(),activationId:job.id,executionId:job.id,presetId:job.presetId,environment:job.environment,symbol:job.symbol,phase:'activation',status:'queued'});
        return;
      }
      diagnostics.log('error','ACTIVATION_ERROR',{eventAt:new Date().toISOString(),activationId:job.id,executionId:job.id,operationId:undefined,phase:'activation',jobId:job.id,presetId:job.presetId,environment:job.environment,symbol:job.symbol,retryCount:job.retryCount,durationMs:Date.now()-started,nextCheckAt:job.retryAt},e);
      if(!this.store.hasBot(job.id)&&(e instanceof ActivationDeadlineError||job.startDeadlineAt&&Date.now()>=Date.parse(job.startDeadlineAt))){
        Object.assign(job,this.expired(job));
        event='PRESET_RETRY_DEADLINE_EXPIRED';
      }else if(isTransientError(e)&&!this.store.hasBot(job.id)&&(due===undefined||due>Date.now())){
        job.status='queued';job.retryCount=(job.retryCount??0)+1;job.retryAt=new Date(Math.min(Date.now()+retryDelay(job.retryCount),job.startDeadlineAt?Date.parse(job.startDeadlineAt):Infinity)).toISOString();
        job.error=`${e instanceof Error?e.message:'Conexión no disponible'}. Se reintentará automáticamente.`;
        event='PRESET_ACTIVATION_RETRY_SCHEDULED';
      }else{
        job.status='failed';job.error=e instanceof Error?e.message:'No se pudo activar el robot';
        event='PRESET_QUEUED_ACTIVATION_FAILED';
      }
    }
    if(job.status!=='queued')job.finishedAt??=new Date().toISOString();
    if(this.jobs.find(current=>current.id===job.id)?.status!=='running')return;
    try{this.update(job,event);}
    catch(error){this.pauseAfterStorageFailure(error);return;}
    diagnostics.log(job.status==='failed'?'warn':'info','ACTIVATION_OUTCOME',{eventAt:new Date().toISOString(),activationId:job.id,executionId:job.id,presetId:job.presetId,environment:job.environment,symbol:job.symbol,phase:'activation',status:job.status,retryCount:job.retryCount,retryAt:job.retryAt,durationMs:Date.now()-started,nextCheckAt:job.retryAt??job.finishedAt});
    this.armWake();
  }
  private async process(){
    if(!this.enabled||this.processing||!this.admitting)return;this.processing=true;
    try{
      while(this.enabled&&this.admitting&&!this.paused){
        this.expireQueued();
        const job=this.jobs.find(j=>j.status==='queued'&&!j.preset.config.scheduledLocal&&(!j.retryAt||Date.now()>=Date.parse(j.retryAt)));if(!job)break;
        const running:StoredJob={...job,status:'running'};
        this.update(running);
        await this.runJob(running);
      }
    }catch(error){
      this.pauseAfterStorageFailure(error);
    }finally{
      this.processing=false;
      this.armWake();
    }
  }
}
