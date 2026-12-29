import { existsSync, readFileSync } from 'node:fs';
import { acquireEngineInstanceLock } from './engine-instance-lock';
import { VPS_DATA, VPS_KEYS, vpsSettings } from './vps';
import { migrateProfileIdentity } from './profile-identity';
import { join, resolve } from 'node:path';
import { Binance } from './binance';
import { diagnostics } from './diagnostics';
import { Runtime } from './runtime';
import { Vault, type Credentials } from './security';
import { DEFAULT_API_PORT, startService } from './service';
import { Store } from './store';
import { openVaultGuardedForStore } from './backup-restore';
import { resolveAccessConfig } from './access-mode';
import { evaluateProductionReadiness, REQUIRED_PRODUCTION_ENV, type ProductionInstallationEvidence } from './production-config';
import { AuthService, GoogleOidcProvider } from './auth';

const port=DEFAULT_API_PORT;

process.on('uncaughtExceptionMonitor',(error,origin)=>diagnostics.emergency(`PROCESS_FATAL_${origin}`,error));

async function main(){
  if(process.env.SPOT_INSTALLATION==='vps'&&process.env.CREDENTIALS_DIRECTORY){
    process.env.SPOT_GOOGLE_CLIENT_SECRET=readFileSync(join(process.env.CREDENTIALS_DIRECTORY,'google-secret'),'utf8').trim();
  }
  const access=resolveAccessConfig(process.env);
  // M48: solo presencia de los secretos obligatorios (sin valores). Se
  // captura antes de retirar SPOT_GOOGLE_CLIENT_SECRET del entorno.
  const injectedEnvironment=Object.fromEntries(REQUIRED_PRODUCTION_ENV.map(name=>[name,process.env[name]?.trim()?'present':undefined]));
  const vps=access.mode==='vps'?vpsSettings(access.remote!):undefined;
  // SPOT_DATA_DIR/SPOT_KEYS_DIR enable synthetic rehearsal installs with
  // per-role directories; production VPS defaults are unchanged.
  const directory=process.env.SPOT_DATA_DIR?resolve(process.env.SPOT_DATA_DIR):vps?VPS_DATA:resolve('data');
  const keysDirectory=process.env.SPOT_KEYS_DIR?resolve(process.env.SPOT_KEYS_DIR):vps?VPS_KEYS:directory;
  let vault:Vault|undefined;
  let primaryStore:Store|undefined;
  // M47: the primary vault is opened guarded by the primary store. When that
  // store already holds encrypted secrets (credentials, Telegram-only
  // destinations, verified UIDs, proposals) a missing key fails closed instead
  // of inventing an empty key that could never open them. The vault keeps the
  // historical default scope (no profileId), so existing envelopes stay valid.
  const openVaultForStore=(store:Store)=>vault??=openVaultGuardedForStore(store,keysDirectory);
  const openVault=()=>{
    if(primaryStore)return openVaultForStore(primaryStore);
    throw new Error('El vault primario necesita el almacén abierto para comprobar si existen secretos cifrados antes de crear una clave');
  };
  const auth=access.mode==='local'?undefined:new AuthService({
    mode:access.mode,
    path:join(directory,'access.sqlite'),
    origin:access.remote!.publicOrigin,
    redirectUri:access.remote!.redirectUri,
    issuer:access.remote!.issuer,
    provider:new GoogleOidcProvider({
      issuer:access.remote!.issuer,
      clientId:access.remote!.clientId,
      clientSecret:access.remote!.clientSecret,
    }),
    primaryProfile:{profileId:'personal',name:'Personal'},
    ownerEmail:vps?.ownerEmail,
  });
  if(vps)delete process.env.SPOT_GOOGLE_CLIENT_SECRET;
  // M46 unique ownership: acquired before startService opens the operational
  // store/runtime or any timer; held until the coordinated shutdown ends.
  // Combined with account-registry claims for the primary profile.
  const instanceLock=acquireEngineInstanceLock({
    lockPath:process.env.SPOT_ENGINE_INSTANCE_LOCK_PATH??join(directory,'engine-instance.sqlite'),
    installationId:process.env.SPOT_ENGINE_INSTALLATION_ID??directory,
    operationalDatabasePath:resolve(directory,'spot.sqlite'),
    profileId:'personal',
    accountIds:auth?.accountRegistry.accountIdsForProfile('personal')??[],
  });
  const enrollment=access.mode!=='local'&&process.env.SPOT_PRIVATE_ENROLLMENT==='1'?auth?.createEnrollment():undefined;
  // M48: en el flujo VPS habitual la instalación debe quedar acreditada por
  // el verificador autorizado (configuración y evidencia en archivos del
  // instalador, fuera del alcance de la web). Sin evidencia válida las
  // entradas quedan bloqueadas, pero el servicio arranca y las tareas que
  // protegen y concilian posiciones continúan. En local/ensayo no hay
  // compuerta de instalación.
  const readJsonFile=(path:string)=>{try{return JSON.parse(readFileSync(path,'utf8')) as unknown;}catch{return undefined;}};
  const startupGate=access.mode==='vps'?{evaluate:()=>{
    const evidenceFile=readJsonFile(process.env.SPOT_INSTALLATION_EVIDENCE_PATH??'/etc/robot-t/installation-evidence.json') as ProductionInstallationEvidence|undefined;
    const fileEnvironment=evidenceFile?.env??{};
    const env:Record<string,string|undefined>=Object.fromEntries([...new Set([...REQUIRED_PRODUCTION_ENV,...Object.keys(fileEnvironment)])].map(name=>[name,fileEnvironment[name]?.trim()||injectedEnvironment[name]]));
    const evidence:ProductionInstallationEvidence={...(evidenceFile??{env:{}}),env};
    return evaluateProductionReadiness({config:readJsonFile(process.env.SPOT_PRODUCTION_CONFIG_PATH??'/etc/robot-t/production.json'),evidence});
  }}:undefined;
  const credentialGateway=(credentials:Credentials)=>{
    vps?.allowCredentials(credentials.environment);
    return new Binance(credentials,undefined,undefined,{keyPolicy:access.mode==='vps'?'vps-real-strict':'standard'});
  };
  const service=await startService({
    port,
    configureStore:vps?.configureStore,
    profileKeysRoot:process.env.SPOT_KEYS_DIR?keysDirectory:vps?VPS_KEYS:undefined,
    instanceLock,
    openStore:()=>{
      const path=resolve(directory,'spot.sqlite');
      const fresh=!existsSync(path);
      const store=new Store(path);
      try{
        if(fresh)migrateProfileIdentity(store,{profileId:'personal'});
        if(access.mode==='vps'&&!store.usesProfileIdentity())throw new Error('Migra la identidad del perfil principal antes de iniciar en modo VPS.');
        primaryStore=store;
        return store;
      }catch(error){store.close();throw error;}
    },
    createRuntime:store=>{
      return new Runtime(store,openVaultForStore(store),credentialGateway);
    },
    // Telegram-only installations reach the same guarded opening: their sealed
    // destination counts as encrypted secrets, so no empty key is created when
    // the custodied keyring is missing.
    openTelegramVault:()=>openVault(),
    credentialGateway,
    backupDirectory:directory,
    historyDirectory:resolve(directory,'backtest-history'),
    staticDirectory:resolve('dist'),
    frontendOrigins:access.mode==='vps'?[]:['http://127.0.0.1:3002','http://localhost:3002'],
    request:fetch,
    accessMode:access.mode,
    auth,
    publicOrigin:access.remote?.publicOrigin,
    startupGate,
  });
  diagnostics.log('info','SERVICE_STARTED',{environment:service.environment(),port:service.port,...service.health(),accessMode:access.mode});
  console.log(`Spot API · http://127.0.0.1:${service.port} · ${service.environment()} · acceso ${access.mode}`);
  if(enrollment&&auth){
    const url=new URL('/auth/google/start',access.remote!.publicOrigin);
    url.searchParams.set('enrollment',enrollment.code);
    console.log(`Alta privada del propietario (un uso, vence ${new Date(enrollment.expiresAt).toISOString()}): ${url.toString()}`);
  }

  let stopping=false;
  async function shutdown(){
    if(stopping)return;
    stopping=true;
    try{
      await service.close();
      // Idempotent: startService already released it after closing contexts.
      try{instanceLock.release();}catch{/* Already released. */}
      auth?.close();
      diagnostics.log('info','SERVICE_STOPPED');
      await diagnostics.flush();
      process.exit(0);
    }catch(error){
      diagnostics.emergency('SERVICE_STOP_ERROR',error);
      process.exit(1);
    }
  }
  process.on('SIGINT',()=>void shutdown());
  process.on('SIGTERM',()=>void shutdown());
}
void main().catch(error=>{
  diagnostics.emergency('SERVICE_START_ERROR',error);
  console.error(`No se pudo iniciar el backend en el puerto ${port}. ${error instanceof Error?error.message:'Revisa el registro de diagnóstico.'}`);
  process.exit(1);
});
