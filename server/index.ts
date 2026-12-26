import { resolve } from 'node:path';
import { Binance } from './binance';
import { diagnostics } from './diagnostics';
import { Runtime } from './runtime';
import { Vault } from './security';
import { DEFAULT_API_PORT, startService } from './service';
import { Store } from './store';

const directory=resolve('data');
const port=DEFAULT_API_PORT;

process.on('uncaughtExceptionMonitor',(error,origin)=>diagnostics.emergency(`PROCESS_FATAL_${origin}`,error));

async function main(){
  let vault:Vault|undefined;
  const openVault=(allowCreate=true)=>vault??=new Vault(directory,{allowCreate});
  const service=await startService({
    port,
    openStore:()=>new Store(resolve(directory,'spot.sqlite')),
    createRuntime:store=>{
      const hasEncryptedProfiles=Boolean(store.get('credentials')||store.get('credentials-real')||store.get('credentials-testnet'));
      return new Runtime(store,openVault(!hasEncryptedProfiles));
    },
    openTelegramVault:()=>openVault(true),
    credentialGateway:credentials=>new Binance(credentials),
    backupDirectory:directory,
    historyDirectory:resolve(directory,'backtest-history'),
    staticDirectory:resolve('dist'),
    frontendOrigins:['http://127.0.0.1:3002','http://localhost:3002'],
    request:fetch,
  });
  diagnostics.log('info','SERVICE_STARTED',{environment:service.environment(),port:service.port,...service.health()});
  console.log(`Spot API · http://127.0.0.1:${service.port} · ${service.environment()}`);

  let stopping=false;
  async function shutdown(){
    if(stopping)return;
    stopping=true;
    try{
      await service.close();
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
  console.error(`No se pudo iniciar el backend en el puerto ${port}. Revisa el registro de diagnóstico.`);
  process.exit(1);
});
