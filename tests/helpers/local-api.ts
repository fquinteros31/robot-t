import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Gateway } from '../../server/binance';
import { Demo } from '../../server/demo';
import { Runtime } from '../../server/runtime';
import type { Credentials, Vault } from '../../server/security';
import { startService } from '../../server/service';
import { Store } from '../../server/store';
import type { CredentialApprovalVerifier } from '../../server/credential-rotation';
import type { AccessMode } from '../../server/access-mode';
import type { AuthService } from '../../server/auth';
import type { WebAuthnAdapter } from '../../server/action-approval';

export const fakeCredentials:Credentials={
  environment:'real',apiKey:'LocalFakeKey00000001',apiSecret:'LocalFakeSecret00000001',
};

import type { ServiceLifecycle } from '../../server/service-drain';
import type { EngineSendClient } from '../../server/engine-read';
import type { EngineScope } from '../../server/worker-access';
import type { Environment } from '../../shared/types';

export async function localApi({real=false,lifecycle,onShutdown,telegramVault,externalResponse,wrapGateway,prepareStore,verifyCredentialChange,accessMode,createAuth,webauthn,approvalNow,startupGate,publicOrigin,separatedMode,privateEngineClient,resolveEngineScope}:{
  real?:boolean;lifecycle?:ServiceLifecycle;onShutdown?:()=>void;
  telegramVault?:Pick<Vault,'encryptText'|'decryptText'>;externalResponse?:typeof fetch;
  wrapGateway?:(gateway:Gateway,credentials:Credentials)=>Gateway;
  prepareStore?:(store:Store)=>void;
  verifyCredentialChange?:CredentialApprovalVerifier;
  accessMode?:AccessMode;
  createAuth?:(origin:string)=>AuthService;
  webauthn?:WebAuthnAdapter;
  approvalNow?:()=>number;
  startupGate?:{evaluate:()=>Promise<import('../../server/production-config').ProductionReadinessReport>|import('../../server/production-config').ProductionReadinessReport;lockReason?:string};
  publicOrigin?:string;
  separatedMode?:boolean;
  privateEngineClient?:EngineSendClient;
  resolveEngineScope?:(environment:Environment)=>EngineScope;
}={}){
  const directory=await mkdtemp(join(tmpdir(),'spot-api-test-'));
  const outbound:string[]=[];
  const requestExternal:typeof fetch=async (input,init)=>{
    outbound.push(String(input));
    if(externalResponse)return externalResponse(input,init);
    throw new Error('El acceso externo está deshabilitado en esta prueba');
  };
  let store!:Store;
  let realOrders=0;
  const credentialGateway=(credentials:Credentials):Gateway=>{
    const demo=new Demo(store);
    const gateway:Gateway={
      environment:credentials.environment,
      streamStatus:'Simulación',
      account:demo.account.bind(demo),symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),
      apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true,enableWithdrawals:false,ipRestrict:true,enableInternalTransfer:false,permitsUniversalTransfer:false,enableMargin:false,enableFutures:false,enableVanillaOptions:false,enablePortfolioMarginTrading:false,enableFixApiTrade:false}),
      order:demo.order.bind(demo),cancel:demo.cancel.bind(demo),fills:demo.fills.bind(demo),
      place:async params=>{realOrders++;return demo.place(params);},
      start:()=>{},stop:()=>{},
    };
    return wrapGateway?wrapGateway(gateway,credentials):gateway;
  };
  const vault={encrypt:(value:Credentials)=>JSON.stringify(value),decrypt:(value:string)=>JSON.parse(value) as Credentials};
  const service=await startService({
    port:0,backgroundTasks:false,backupDirectory:directory,request:requestExternal,credentialGateway,lifecycle,onCoordinatedShutdown:onShutdown,
    openTelegramVault:telegramVault?()=>telegramVault:undefined,verifyCredentialChange,accessMode,createAuth,webauthn,approvalNow,startupGate,publicOrigin,separatedMode,privateEngineClient,resolveEngineScope,
    openStore:()=>{store=new Store(':memory:');prepareStore?.(store);return store;},
    createRuntime:db=>{
      if(real)db.set('credentials-real',vault.encrypt(fakeCredentials));
      return new Runtime(db,vault,credentialGateway);
    },
  }).catch(async error=>{await rm(directory,{recursive:true,force:true});throw error;});

  const call=(path:string,method='GET',body?:unknown,headers:Record<string,string>={},signal?:AbortSignal)=>{
    const timeout=AbortSignal.timeout(5000);
    return new Promise<{status:number;body:any;cookie?:string;setCookie?:string;setCookies:string[];location?:string}>((resolve,reject)=>{
      const call=request({
        host:'127.0.0.1',port:service.port,path:path.startsWith('/auth/')?path:'/api'+path,method,
        headers:{...(body!==undefined?{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(JSON.stringify(body)))}:{}),...headers},
        signal:signal?AbortSignal.any([signal,timeout]):timeout,agent:false,
      },response=>{
        let text='';
        response.setEncoding('utf8');
        response.on('data',chunk=>{text+=chunk;});
        response.on('error',reject);
        response.on('end',()=>{
          let parsed:unknown=undefined;
          if(text){
            try{parsed=JSON.parse(text);}catch{parsed=text;}
          }
          resolve({status:response.statusCode!,body:parsed,setCookies:response.headers['set-cookie']??[],cookie:response.headers['set-cookie']?.[0]?.split(';')[0],setCookie:response.headers['set-cookie']?.[0],location:typeof response.headers.location==='string'?response.headers.location:undefined});
        });
      });
      call.on('error',reject);
      call.end(body===undefined?undefined:JSON.stringify(body));
    });
  };
  return {
    service,store,call,outbound,realOrders:()=>realOrders,directory,
    close:async()=>{await service.close();await rm(directory,{recursive:true,force:true});},
  };
}
