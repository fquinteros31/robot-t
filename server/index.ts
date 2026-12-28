import { existsSync, readFileSync } from 'node:fs';
import { VPS_DATA, VPS_KEYS, vpsSettings } from './vps';
import { migrateProfileIdentity } from './profile-identity';
import { join, resolve } from 'node:path';
import { Binance } from './binance';
import { diagnostics } from './diagnostics';
import { Runtime } from './runtime';
import { Vault, type Credentials } from './security';
import { DEFAULT_API_PORT, startService } from './service';
import { Store } from './store';
import { hasEncryptedSecrets } from './backup-restore';
import { resolveAccessConfig } from './access-mode';
import { AuthService, GoogleOidcProvider } from './auth';

const port=DEFAULT_API_PORT;

process.on('uncaughtExceptionMonitor',(error,origin)=>diagnostics.emergency(`PROCESS_FATAL_${origin}`,error));

async function main(){
  if(process.env.SPOT_INSTALLATION==='vps'&&process.env.CREDENTIALS_DIRECTORY){
    process.env.SPOT_GOOGLE_CLIENT_SECRET=readFileSync(join(process.env.CREDENTIALS_DIRECTORY,'google-secret'),'utf8').trim();
  }
  const access=resolveAccessConfig(process.env);
  const vps=access.mode==='vps'?vpsSettings(access.remote!):undefined;
  const directory=vps?VPS_DATA:resolve('data');
  let vault:Vault|undefined;
  const openVault=(allowCreate=true)=>vault??=new Vault(vps?VPS_KEYS:directory,{allowCreate});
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
  const enrollment=access.mode!=='local'&&process.env.SPOT_PRIVATE_ENROLLMENT==='1'?auth?.createEnrollment():undefined;
  const credentialGateway=(credentials:Credentials)=>{
    vps?.allowCredentials(credentials.environment);
    return new Binance(credentials,undefined,undefined,{keyPolicy:access.mode==='vps'?'vps-real-strict':'standard'});
  };
  const service=await startService({
    port,
    configureStore:vps?.configureStore,
    profileKeysRoot:vps?VPS_KEYS:undefined,
    openStore:()=>{
      const path=resolve(directory,'spot.sqlite');
      const fresh=!existsSync(path);
      const store=new Store(path);
      try{
        if(fresh)migrateProfileIdentity(store,{profileId:'personal'});
        if(access.mode==='vps'&&!store.usesProfileIdentity())throw new Error('Migra la identidad del perfil principal antes de iniciar en modo VPS.');
        return store;
      }catch(error){store.close();throw error;}
    },
    createRuntime:store=>{
      return new Runtime(store,openVault(!hasEncryptedSecrets(store)),credentialGateway);
    },
    openTelegramVault:()=>openVault(true),
    credentialGateway,
    backupDirectory:directory,
    historyDirectory:resolve(directory,'backtest-history'),
    staticDirectory:resolve('dist'),
    frontendOrigins:access.mode==='vps'?[]:['http://127.0.0.1:3002','http://localhost:3002'],
    request:fetch,
    accessMode:access.mode,
    auth,
    publicOrigin:access.remote?.publicOrigin,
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
