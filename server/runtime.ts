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
import {
  canonicalUid,
  canReplace,
  connectionSelectionVersion,
  connectionView,
  CredentialRotationError,
  personalAccountFor,
  personalProfileRecord,
  profileView,
} from './profile-identity';
import { textCipherFromVault, type TextCipher } from './secret-box';
import { AccountClaimError, type AccountClaimGuard, type AccountClaimInput } from './account-registry';

export type CredentialSaveIntent = 'initial' | 'replace' | 'recover';
export interface CredentialSaveOptions {
  intent?: CredentialSaveIntent;
  expectedVersion?: number;
  expectedUid?: string;
  expectedAccountId?: string;
}

export class Runtime {
  private engines=new Map<Environment,Engine>();
  activationPreparing:(environment:Environment)=>boolean=()=>false;
  private tail:Promise<unknown>=Promise.resolve();
  private lifecycle?:ServiceLifecycle;
  private accountGuard?:AccountClaimGuard;
  private accountGuardProfileId?:string;
  private readonly secretCipher:TextCipher;
  constructor(readonly store:Store,private vault:Pick<Vault,'encrypt'|'decrypt'>,private factory:(c:Credentials)=>Gateway=c=>new Binance(c),lifecycle?:ServiceLifecycle){
    this.lifecycle=lifecycle;
    this.secretCipher=textCipherFromVault(vault);
    // Preserve existing installations' encrypted credentials in their own profile.
    const legacy=store.get<string>('credentials');
    if(legacy){const c=vault.decrypt(legacy);if(!store.get(`credentials-${c.environment}`))store.set(`credentials-${c.environment}`,legacy);store.remove('credentials');}
    const demoGateway=this.bindGateway(new Demo(store),'demo');
    if(demoGateway)this.engines.set('demo',new Engine(store,demoGateway,Date.now,()=>!this.priority().paused,lifecycle));
    for(const env of ['testnet','real'] as const){
      const c=this.credentials(env);
      if(!c)continue;
      const gateway=this.bindGateway(factory(c),env);
      if(gateway)this.engines.set(env,new Engine(store,gateway,Date.now,()=>!this.priority().paused,lifecycle));
    }
  }
  private bindGateway(gateway:Gateway,environment:Environment):Gateway|undefined{
    if(!this.store.usesProfileIdentity())return gateway;
    const account=personalAccountFor(this.store.db,environment);
    if(!account)return undefined;
    gateway.manualPnlScope=account.ledgerScope;
    return gateway;
  }
  attachLifecycle(lifecycle:ServiceLifecycle){
    this.lifecycle=lifecycle;
    for(const engine of this.engines.values())engine.attachLifecycle(lifecycle);
  }
  setAccountGuard(guard:AccountClaimGuard|undefined,profileId:string){
    this.accountGuard=guard;
    this.accountGuardProfileId=profileId;
  }
  resumeAdmissions(){
    for(const engine of this.engines.values())engine.resumeAdmissions();
  }
  exclusive<T>(fn:()=>Promise<T>){const result=this.tail.then(fn,fn);this.tail=result.catch(()=>{});return result;}
  get environment():Environment {const selected=this.store.get<Environment>('environment')??'demo';return this.engines.has(selected)?selected:'demo';}
  credentials(env:'testnet'|'real'){const value=this.store.get<string>(`credentials-${env}`);return value?this.vault.decrypt(value):undefined;}
  get(env:Environment=this.environment):Engine {const engine=this.engines.get(env);if(!engine)throw new Error(`Configura las credenciales de Binance ${env==='real'?'Real':'Testnet'} antes de elegir ese modo`);return engine;}
  botEngine(id:string){
    const bot=this.store.bot(id);
    if(this.store.usesProfileIdentity()){
      const scope=personalAccountFor(this.store.db,bot.environment)?.ledgerScope;
      if(!this.store.profileVisible(bot.id,scope))throw new Error('Robot no encontrado');
    }
    return this.get(bot.environment);
  }
  manualCapture(env:Environment){
    const engine=this.engines.get(env);
    const capture=engine?.manualCapture();
    if(capture)return capture;
    if(this.store.usesProfileIdentity()){
      const account=personalAccountFor(this.store.db,env);
      if(!account)return undefined;
      return {scope:account.ledgerScope,capturing:false,segment:undefined,degraded:this.store.manualPnl.degraded(account.ledgerScope)};
    }
    return undefined;
  }
  manualDailyPnl(env:Environment,day:string){
    const engine=this.engines.get(env);
    if(engine)return engine.manualDailyPnl(day);
    if(this.store.usesProfileIdentity()){
      const account=personalAccountFor(this.store.db,env);
      if(!account)return undefined;
      const scope=account.ledgerScope;
      return {...this.store.manualPnl.summary(scope,env,day,{capturing:false}),capturing:false,degraded:this.store.manualPnl.degraded(scope)||undefined};
    }
    return this.get(env).manualDailyPnl(day);
  }
  profileFor(env:Environment):string|undefined{
    if(this.store.usesProfileIdentity())return personalAccountFor(this.store.db,env)?.ledgerScope;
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
  sealText(value:string){return this.secretCipher.encryptText(value);}
  unsealText(value:string){return this.secretCipher.decryptText(value);}
  hasPendingWork(environment:Environment){
    return this.activationPreparing(environment)||this.store.presets().some(p=>p.environment===environment&&(p.loopEnabled||p.afterSale))
      ||this.store.liveBots().some(b=>b.environment===environment&&isActiveRun(b))
      ||(this.store.get<ActivationJob[]>('activation-queue')??[]).some(job=>job.environment===environment&&activationPending(job));
  }
  // The browser only learns whether credentials exist; no part of the key is returned.
  profiles(){
    return (['testnet','real'] as const).map(environment=>{
      const c=this.credentials(environment);
      const account=this.store.usesProfileIdentity()?personalAccountFor(this.store.db,environment):undefined;
      return {
        environment,
        configured:!!c,
        apiKey:c?'••••••••':null,
        selectionVersion:account?connectionSelectionVersion(account):c?createHash('sha256').update(`${c.environment}:${c.apiKey}:selection`).digest('hex').slice(0,12):null,
        activeBots:this.hasPendingWork(environment),
      };
    });
  }
  settings(){
    const profiles=this.profiles();
    const base={environment:this.environment,configured:profiles.some(p=>p.configured),profiles,availableModes:{demo:true,testnet:profiles[0].configured,real:profiles[1].configured}};
    if(!this.store.usesProfileIdentity())return base;
    const record=personalProfileRecord(this.store.db);
    const connections=(['demo','testnet','real'] as const).flatMap(environment=>{
      const account=personalAccountFor(this.store.db,environment);
      if(!account)return [];
      const configured=environment==='demo'?this.engines.has('demo'):!!this.credentials(environment);
      return [connectionView(account,configured)];
    });
    return {...base,...(record?{profile:profileView(record)}:{}),connections};
  }
  async save(c:Credentials,options:CredentialSaveOptions={}){return this.exclusive(async()=>{
    const old=this.engines.get(c.environment);
    const apply=async()=>{
      if(!this.store.usesProfileIdentity()){
        const ensureIdle=()=>{if(this.hasPendingWork(c.environment))throw new Error('Hay robots pendientes, programados o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales');};
        ensureIdle();
        const gateway=this.factory(c);await checkSpotAccess(gateway);
        ensureIdle();
        this.store.transaction(()=>{
          this.store.set(`credentials-${c.environment}`,this.vault.encrypt(c));
          this.store.set('environment',c.environment);
          this.store.event(null,`CREDENTIALS_CONFIGURED_${c.environment.toUpperCase()}`);
        });
        if(old)old.stop();
        const engine=new Engine(this.store,gateway,Date.now,()=>!this.priority().paused,this.lifecycle);
        this.engines.set(c.environment,engine);
        engine.start();
        return;
      }
      const accountBefore=personalAccountFor(this.store.db,c.environment);
      if(!accountBefore)throw new CredentialRotationError('ACCOUNT_UNAVAILABLE','Cuenta no disponible');
      const intent:CredentialSaveIntent=options.intent??(accountBefore.verifiedUidCiphertext?'replace':'initial');
      if(intent==='initial'&&accountBefore.verifiedUidCiphertext){
        throw new CredentialRotationError('ACCOUNT_ALREADY_LINKED','La cuenta ya tiene un UID verificado. Usa Reemplazar clave.');
      }
      if(intent!=='initial'&&!accountBefore.verifiedUidCiphertext){
        throw new CredentialRotationError('UID_MISSING','No hay un UID verificado registrado para esta cuenta; no se puede acreditar la continuidad del historial.');
      }
      const expectedVersion=options.expectedVersion??accountBefore.credentialVersion;
      if(expectedVersion!==accountBefore.credentialVersion)throw new CredentialRotationError('STALE_VERSION','La cuenta cambió mientras se preparaba el cambio. Vuelve a intentarlo.');
      if(options.expectedAccountId&&options.expectedAccountId!==accountBefore.accountId)throw new CredentialRotationError('ACCOUNT_CHANGED','La cuenta cambió mientras se preparaba el cambio.');
      let previousUid:string|undefined;
      if(accountBefore.verifiedUidCiphertext){
        try{previousUid=canonicalUid(this.unsealText(accountBefore.verifiedUidCiphertext));}
        catch{throw new CredentialRotationError('ACCOUNT_CHANGED','El vínculo verificado de la cuenta no se pudo abrir.');}
      }
      const ensureIdle=()=>{
        if(intent!=='recover'&&this.hasPendingWork(c.environment))throw new CredentialRotationError('PENDING_WORK','Hay robots pendientes, programados o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales');
      };
      ensureIdle();
      const gateway=this.bindGateway(this.factory(c),c.environment);
      if(!gateway)throw new CredentialRotationError('ACCOUNT_UNAVAILABLE','Cuenta no disponible');
      const account=await checkSpotAccess(gateway);
      let candidateUid:string;
      try{candidateUid=canonicalUid(account.uid);}
      catch(error){throw new CredentialRotationError('UID_UNAVAILABLE',error instanceof Error?error.message:'UID ausente');}
      if(previousUid){
        if(!canReplace({environment:c.environment,uid:previousUid},{environment:c.environment,uid:candidateUid})){
          throw new CredentialRotationError('UID_MISMATCH','La nueva clave pertenece a otra cuenta de Binance. Se conserva la cuenta actual y su historial.');
        }
      }
      if(options.expectedUid!==undefined){
        let expected:string;
        try{expected=canonicalUid(options.expectedUid);}
        catch{throw new CredentialRotationError('UID_MISMATCH','La propuesta contiene una identidad de cuenta inválida.');}
        if(expected!==candidateUid)throw new CredentialRotationError('UID_MISMATCH','La cuenta verificada ya no coincide con la propuesta.');
      }
      // Fixed schedules and queue submissions can arrive during the network check.
      // Recheck immediately before replacing the account used by those executions.
      ensureIdle();
      let nextVersion=expectedVersion;
      let claimedAccount:AccountClaimInput|undefined;
      try {
      this.store.transaction(()=>{
        const accountNow=personalAccountFor(this.store.db,c.environment);
        if(!accountNow||accountNow.accountId!==accountBefore.accountId||accountNow.profileId!==accountBefore.profileId)throw new CredentialRotationError('ACCOUNT_CHANGED','La cuenta cambió mientras se preparaba el cambio.');
        if(accountNow.credentialVersion!==expectedVersion)throw new CredentialRotationError('STALE_VERSION','La cuenta cambió mientras se preparaba el cambio. Vuelve a intentarlo.');
        if(!options.expectedAccountId&&accountNow.accountId!==accountBefore.accountId)throw new CredentialRotationError('ACCOUNT_CHANGED','La cuenta cambió mientras se preparaba el cambio.');
        if(intent==='initial'&&accountNow.verifiedUidCiphertext)throw new CredentialRotationError('ACCOUNT_ALREADY_LINKED','La cuenta ya tiene un UID verificado.');
        if(intent!=='initial'&&!accountNow.verifiedUidCiphertext)throw new CredentialRotationError('UID_MISSING','No hay un UID verificado registrado para esta cuenta.');
        if(accountNow.verifiedUidCiphertext){
          let currentUid:string;
          try{currentUid=canonicalUid(this.unsealText(accountNow.verifiedUidCiphertext));}
          catch{throw new CredentialRotationError('ACCOUNT_CHANGED','El vínculo verificado de la cuenta no se pudo abrir.');}
          if(currentUid!==candidateUid)throw new CredentialRotationError('UID_MISMATCH','La nueva clave pertenece a otra cuenta de Binance. Se conserva la cuenta actual y su historial.');
        }
        // Recheck pending work inside the transaction for normal replacement.
        if(intent!=='recover'&&this.hasPendingWork(c.environment))throw new CredentialRotationError('PENDING_WORK','Hay robots pendientes, programados o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales');
        if(this.accountGuard&&this.accountGuardProfileId){
          const claim:AccountClaimInput={environment:c.environment,uid:candidateUid,profileId:this.accountGuardProfileId,accountId:accountNow.accountId};
          try{
            const result=this.accountGuard.claim(claim);
            if(result.created)claimedAccount=claim;
          }catch(error){
            if(error instanceof AccountClaimError)throw new CredentialRotationError('ACCOUNT_IN_USE','Esta cuenta de Binance ya est\u00e1 asignada a otro perfil.');
            throw error;
          }
        }
        if(intent==='initial'){
          this.store.db.prepare('UPDATE trading_accounts SET verified_uid_ciphertext=? WHERE account_id=?').run(this.sealText(candidateUid),accountNow.accountId);
        }
        this.store.set(`credentials-${c.environment}`,this.vault.encrypt(c));
        this.store.set('environment',c.environment);
        nextVersion=accountNow.credentialVersion+1;
        this.store.db.prepare('UPDATE trading_accounts SET credential_version=? WHERE account_id=?').run(nextVersion,accountNow.accountId);
        gateway.manualPnlScope=accountNow.ledgerScope;
        this.store.event(null,`CREDENTIALS_CONFIGURED_${c.environment.toUpperCase()}`);
      });
      } catch(error) {
        if(claimedAccount){try{this.accountGuard?.release?.(claimedAccount);}catch{/* Best effort release after local rollback. */}}
        throw error;
      }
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
