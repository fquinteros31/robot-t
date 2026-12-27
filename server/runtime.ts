import { isActiveRun } from '../shared/execution-state';
import type { Credentials } from './security';
import { Vault } from './security';
import { Store } from './store';
import { Engine } from './engine';
import { Demo } from './demo';
import { Binance, type Gateway } from './binance';
import type { Environment } from '../shared/types';
import { checkSpotAccess } from './spot-access';
import { activationPending, type ActivationJob } from '../shared/activations';
import { tradingPriority } from './trading-priority';
import type { EnvironmentHealth } from './runtime-health';
import type { ServiceLifecycle } from './service-drain';
import { createHash } from 'node:crypto';

export class Runtime {
  private engines=new Map<Environment,Engine>();
  activationPreparing:(environment:Environment)=>boolean=()=>false;
  private tail:Promise<unknown>=Promise.resolve();
  private lifecycle?:ServiceLifecycle;
  constructor(readonly store:Store,private vault:Pick<Vault,'encrypt'|'decrypt'>,private factory:(c:Credentials)=>Gateway=c=>new Binance(c),lifecycle?:ServiceLifecycle){
    this.lifecycle=lifecycle;
    // Preserve existing installations' encrypted credentials in their own profile.
    const legacy=store.get<string>('credentials');
    if(legacy){const c=vault.decrypt(legacy);if(!store.get(`credentials-${c.environment}`))store.set(`credentials-${c.environment}`,legacy);store.remove('credentials');}
    this.engines.set('demo',new Engine(store,new Demo(store),Date.now,()=>!this.priority().paused,lifecycle));
    for(const env of ['testnet','real'] as const){const c=this.credentials(env);if(c)this.engines.set(env,new Engine(store,factory(c),Date.now,()=>!this.priority().paused,lifecycle));}
  }
  attachLifecycle(lifecycle:ServiceLifecycle){
    this.lifecycle=lifecycle;
    for(const engine of this.engines.values())engine.attachLifecycle(lifecycle);
  }
  resumeAdmissions(){
    for(const engine of this.engines.values())engine.resumeAdmissions();
  }
  exclusive<T>(fn:()=>Promise<T>){const result=this.tail.then(fn,fn);this.tail=result.catch(()=>{});return result;}
  get environment():Environment {const selected=this.store.get<Environment>('environment')??'demo';return this.engines.has(selected)?selected:'demo';}
  credentials(env:'testnet'|'real'){const value=this.store.get<string>(`credentials-${env}`);return value?this.vault.decrypt(value):undefined;}
  get(env:Environment=this.environment):Engine {const engine=this.engines.get(env);if(!engine)throw new Error(`Configura las credenciales de Binance ${env==='real'?'Real':'Testnet'} antes de elegir ese modo`);return engine;}
  botEngine(id:string){return this.get(this.store.bot(id).environment);}
  manualCapture(env:Environment){
    return this.engines.get(env)?.manualCapture();
  }
  profileFor(env:Environment):string|undefined{
    return this.engines.get(env)?.profileKey();
  }
  deniedEnvironments(){return [...this.engines].filter(([,engine])=>engine.gateway.accessRejected).map(([env])=>env);}
  start(){for(const engine of this.engines.values())engine.start();}
  priority(){return tradingPriority(this.store.liveBots(),Date.now(),[...this.engines.values()].some(engine=>engine.criticalWorkActive));}
  environmentsHealth(jobs:ActivationJob[]=[],now=Date.now()):EnvironmentHealth[]{
    return (['demo','testnet','real'] as const).map(environment=>{
      const engine=this.engines.get(environment);
      if(!engine)return {environment,configured:false,engineReady:false,stream:'Sin credenciales',readsPaused:false,pendingJobs:0,unconfirmedSales:0};
      const snapshot=engine.healthSnapshot(now);
      return {...snapshot,configured:true,pendingJobs:jobs.filter(job=>job.environment===environment&&activationPending(job)).length};
    });
  }
  stop(){for(const engine of this.engines.values())engine.stop();}
  private hasPendingWork(environment:Environment){
    return this.activationPreparing(environment)||this.store.presets().some(p=>p.environment===environment&&(p.loopEnabled||p.afterSale))
      ||this.store.liveBots().some(b=>b.environment===environment&&isActiveRun(b))
      ||(this.store.get<ActivationJob[]>('activation-queue')??[]).some(job=>job.environment===environment&&activationPending(job));
  }
  // The browser only learns whether credentials exist; no part of the key is returned.
  profiles(){return (['testnet','real'] as const).map(environment=>{const c=this.credentials(environment);return {environment,configured:!!c,apiKey:c?'••••••••':null,selectionVersion:c?createHash('sha256').update(`${c.environment}:${c.apiKey}:selection`).digest('hex').slice(0,12):null,activeBots:this.hasPendingWork(environment)};});}
  settings(){const profiles=this.profiles();return {environment:this.environment,configured:profiles.some(p=>p.configured),profiles,availableModes:{demo:true,testnet:profiles[0].configured,real:profiles[1].configured}};}
  async save(c:Credentials){return this.exclusive(async()=>{
    const old=this.engines.get(c.environment);
    const apply=async()=>{
      const ensureIdle=()=>{if(this.hasPendingWork(c.environment))throw new Error('Hay robots pendientes, programados o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales');};
      ensureIdle();
      const gateway=this.factory(c);await checkSpotAccess(gateway);
      // Fixed schedules and queue submissions can arrive during the network check.
      // Recheck immediately before replacing the account used by those executions.
      ensureIdle();
      this.store.transaction(()=>{
        this.store.set(`credentials-${c.environment}`,this.vault.encrypt(c));
        this.store.set('environment',c.environment);
        this.store.event(null,`CREDENTIALS_CONFIGURED_${c.environment.toUpperCase()}`);
      });
      if(old)old.stop();
      // Create a fresh Engine per gateway so cached balances and in-flight reads never cross profiles.
      const engine=new Engine(this.store,gateway,Date.now,()=>!this.priority().paused,this.lifecycle);
      this.engines.set(c.environment,engine);
      engine.start();
    };
    if(old)await old.exclusive(apply);else await apply();
  });}
  async remove(env:'testnet'|'real'){return this.exclusive(async()=>{
    const engine=this.engines.get(env);const apply=async()=>{
      if(this.hasPendingWork(env))throw new Error('Hay robots pendientes, programados o activaciones en cola en ese entorno: conserva las credenciales para reconciliarlos');
      const wasSelected=this.environment===env;
      this.store.transaction(()=>{
        this.store.remove(`credentials-${env}`);
        if(wasSelected)this.store.set('environment','demo');
        this.store.event(null,`CREDENTIALS_DELETED_${env.toUpperCase()}`);
      });
      engine?.stop();this.engines.delete(env);
    };if(engine)await engine.exclusive(apply);else await apply();
  });}
  select(env:Environment){this.get(env);this.store.set('environment',env);}
}
