import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Gateway } from './binance';
import { diagnostics } from './diagnostics';
import { Runtime } from './runtime';
import { Store } from './store';
import { BacktestWorkQueue } from './backtest-work';
import { loginThrottle } from './vps';
import { publicIpReader } from './public-ip';
import { Vault, type Credentials } from './security';
import type { ServiceLifecycle } from './service-drain';
import type { EngineInstanceLock } from './engine-instance-lock';
import type { CredentialApprovalVerifier } from './credential-rotation';
import type { AccessMode } from './access-mode';
import type { AuthService } from './auth';
import type { WebAuthnAdapter } from './action-approval';
import { createProfileContext, type ProfileContext } from './profile-context';
import type { ProductionReadinessReport } from './production-config';
import { ProfileDirectoryRegistry } from './profile-directories';
import { ProfileHost } from './profile-host';
import { hasEncryptedSecrets } from './backup-restore';
import { migrateProfileIdentity } from './profile-identity';
import type { EngineSendClient } from './engine-read';
import type { EngineScope } from './worker-access';
import type { Environment } from '../shared/types';

export const DEFAULT_API_PORT=4002;

export interface ProfileResourceInput {
  profileId:string;
  name:string;
  directory:string;
}

interface ServiceOptions {
  profileKeysRoot?:string;
  configureStore?:(store:Store)=>void;
  port:number;
  openStore:()=>Store;
  createRuntime:(store:Store)=>Runtime;
  credentialGateway:(credentials:Credentials)=>Gateway;
  backupDirectory:string;
  historyDirectory?:string;
  optimizationDirectory?:string;
  staticDirectory?:string;
  frontendOrigins?:readonly string[];
  request:typeof fetch;
  backgroundTasks?:boolean;
  openTelegramVault?:()=>Pick<Vault,'encryptText'|'decryptText'>;
  verifyCredentialChange?:CredentialApprovalVerifier;
  accessMode?:AccessMode;
  auth?:AuthService;
  createAuth?:(origin:string)=>AuthService;
  webauthn?:WebAuthnAdapter;
  approvalNow?:()=>number;
  startupGate?:{evaluate:()=>Promise<ProductionReadinessReport>|ProductionReadinessReport;lockReason?:string};
  publicOrigin?:string;
  lifecycle?:ServiceLifecycle;
  onCoordinatedShutdown?:()=>void;
  /**
   * M46 unique ownership, acquired by the caller (server/index.ts) before
   * startService opens any runtime. Verified before the primary profile
   * starts and released only after the coordinated shutdown completes.
   */
  instanceLock?:EngineInstanceLock;
  /** New profiles receive their own directory below this root; defaults to backupDirectory. */
  profileDirectoryRoot?:string;
  profileDirectoryRegistry?:ProfileDirectoryRegistry;
  openProfileStore?:(input:ProfileResourceInput)=>Store;
  createProfileRuntime?:(input:ProfileResourceInput&{store:Store})=>Runtime;
  openProfileTelegramVault?:(input:ProfileResourceInput)=>Pick<Vault,'encryptText'|'decryptText'>;
  separatedMode?:boolean;
  privateEngineClient?:EngineSendClient;
  resolveEngineScope?:(environment:Environment)=>EngineScope;
}

function closeListener(server:Server){
  return new Promise<void>((resolve,reject)=>{
    server.close(error=>error?reject(error):resolve());
  });
}

export async function startService(options:ServiceOptions){
  let handler:RequestListener|undefined;
  const server=createServer((req,res)=>{
    if(handler){handler(req,res);return;}
    res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({error:'El servicio se está iniciando.'}));
  });

  // A second process on the same port must fail before opening SQLite or the vault.
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    server.listen(options.port,'127.0.0.1',()=>{
      server.removeListener('error',reject);
      resolve();
    });
  });
  const {port}=server.address() as AddressInfo;

  let host:ProfileHost|undefined;
  let started=false;
  try{
    const accessMode=options.accessMode??'local';
    const allowedOrigins=accessMode==='vps'&&options.publicOrigin
      ? [options.publicOrigin]
      : [`http://127.0.0.1:${port}`,`http://localhost:${port}`,...(options.frontendOrigins??[]),...(options.publicOrigin?[options.publicOrigin]:[])];
    const auth=options.auth??options.createAuth?.(`http://127.0.0.1:${port}`);
    const sharedQueue=accessMode==='vps'?new BacktestWorkQueue(6):undefined;
    const readPublicIp=publicIpReader(options.request);
    const sharedPriority=sharedQueue?()=>host!.priority():undefined;
    const registry=options.profileDirectoryRegistry??new ProfileDirectoryRegistry(options.profileDirectoryRoot??options.backupDirectory);
    let closing:Promise<void>|undefined;
    const shutdown=()=>closing??=(async()=>{
      options.onCoordinatedShutdown?.();
      sharedQueue?.stop();
      try{
        await host?.stop();
        await closeListener(server);
        host?.close();
        // M46: ownership ends only after contexts and stores are closed.
        options.instanceLock?.release();
      }catch(error){
        let primary:ProfileContext|undefined;
        try{primary=host?.context('personal');}catch{/* Best effort diagnostics. */}
        diagnostics.log('error','SERVICE_SHUTDOWN_BLOCKED',{instanceId:primary?.lifecycle.instanceId,activeWork:primary?.lifecycle.activeWork},error);
        throw error;
      }
    })();
    const createProfile=async(profile:{profileId:string;name:string})=>{
      const directory=registry.registerNew(profile.profileId);
      const input:ProfileResourceInput={profileId:profile.profileId,name:profile.name,directory};
      let profileVault:Vault;
      return createProfileContext({
        profileId:profile.profileId,
        sharedQueue,sharedPriority,configureStore:options.configureStore,
        allowedOrigins,
        openStore:()=>{
          const store=options.openProfileStore?.(input)??new Store(join(directory,'spot.sqlite'));
          try{
            if(!options.openProfileStore){
              const {profile:identity}=migrateProfileIdentity(store,{profileName:profile.name,profileId:profile.profileId});
              if(identity.profileId!==profile.profileId)throw new Error('La base de datos no corresponde al perfil.');
            }
            profileVault=new Vault(options.profileKeysRoot?join(options.profileKeysRoot,'profiles',profile.profileId):join(directory,'keys'),{
              profileId:profile.profileId,allowCreate:!hasEncryptedSecrets(store),
              now:options.approvalNow?()=>new Date(options.approvalNow!()):undefined,
            });
            return store;
          }catch(error){store.close();throw error;}
        },
        createRuntime:store=>options.createProfileRuntime
          ?options.createProfileRuntime({...input,store})
          :new Runtime(store,profileVault,options.credentialGateway),
        credentialGateway:options.credentialGateway,
        backupDirectory:directory,
        historyDirectory:registry.historyDirectoryFor(profile.profileId),
        optimizationDirectory:registry.optimizationDirectoryFor(profile.profileId),
        staticDirectory:options.staticDirectory,
        request:options.request,
        readPublicIp,
        backgroundTasks:options.backgroundTasks,
        openTelegramVault:options.openProfileTelegramVault
          ?()=>options.openProfileTelegramVault!(input)
          :()=>profileVault,
        verifyCredentialChange:options.verifyCredentialChange,
        accountGuard:auth?.accountRegistry,
        accessMode,
        auth,
        webauthn:options.webauthn,
        approvalNow:options.approvalNow,
        startupGate:options.startupGate,
        separatedMode:options.separatedMode,
        privateEngineClient:options.privateEngineClient,
        resolveEngineScope:options.resolveEngineScope,
      });
    };
    host=new ProfileHost({
      primaryProfileId:'personal',
      accessMode,
      auth,
      createPrimary:()=>createProfileContext({
        profileId:'personal',
        sharedQueue,sharedPriority,configureStore:options.configureStore,
        allowedOrigins,
        openStore:options.openStore,
        createRuntime:options.createRuntime,
        credentialGateway:options.credentialGateway,
        backupDirectory:options.backupDirectory,
        historyDirectory:options.historyDirectory,
        optimizationDirectory:options.optimizationDirectory??join(options.backupDirectory,'optimization-files'),
        staticDirectory:options.staticDirectory,
        request:options.request,
        readPublicIp,
        backgroundTasks:options.backgroundTasks,
        openTelegramVault:options.openTelegramVault,
        verifyCredentialChange:options.verifyCredentialChange,
        accountGuard:auth?.accountRegistry,
        accessMode,
        auth,
        webauthn:options.webauthn,
        approvalNow:options.approvalNow,
        startupGate:options.startupGate,
        lifecycle:options.lifecycle,
        separatedMode:options.separatedMode,
        privateEngineClient:options.privateEngineClient,
        resolveEngineScope:options.resolveEngineScope,
        onShutdown:async()=>{
          if(typeof process.send==='function'){
            process.send({type:'coordinated-shutdown',instanceId:host?.context('personal')?.lifecycle.instanceId});
          }
          await shutdown();
        },
        onCoordinatedShutdown:options.onCoordinatedShutdown,
      }),
      createProfile,
    });
    // M46: a second process fails here, before any profile timer starts.
    options.instanceLock?.assertOwned();
    const context=await host.start();
    const {app,activationQueue,lifecycle}=context;
    const permitLogin=loginThrottle();
    handler=(req,res)=>{
      if(accessMode==='vps'&&/^\/auth\//i.test(req.url??'')){
        const address=req.headers['x-robot-client'];
        if(!permitLogin(typeof address==='string'?address:req.socket.remoteAddress??'unknown')){
          res.writeHead(429,{'Cache-Control':'no-store','Retry-After':'60'});
          res.end();
          return;
        }
      }
      if(accessMode==='vps'&&req.method==='GET'&&req.url==='/healthz'){
        res.writeHead(host!.ready&&!closing?204:503,{'Cache-Control':'no-store'});
        res.end();
        return;
      }
      void host!.handle(req,res);
    };
    started=true;
    return {
      port,server,activationQueue,lifecycle,instanceLockId:options.instanceLock?.instanceId,
      startupGate:context.startupGate,startupReport:context.startupReport,
      environment:()=>host!.primary.runtime.environment,
      health:()=>host!.primary.health.snapshot(),
      context:(profileId:string)=>host!.context(profileId),
      ensureProfile:(profileId:string)=>host!.contextFor(profileId),
      close:shutdown,
    };
  }finally{
    if(!started){
      try{await host?.stop();}
      catch{/* Best effort on startup failure. */}
      finally{
        try{host?.close();}
        finally{
          await closeListener(server).catch(()=>{});
          // Startup failed after contexts closed: free the instance for the
          // next explicit start instead of leaving a stale holder behind.
          try{options.instanceLock?.release();}catch{/* Best effort. */}
        }
      }
    }
  }
}
