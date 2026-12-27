import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app';
import { Backups } from './backups';
import { BacktestHistoryCache } from './backtest-history-cache';
import { OptimizationJobs } from './backtest-optimization';
import { BacktestWorkQueue } from './backtest-work';
import { OptimizationFiles } from './optimization-files';
import { BStocksReader } from './bstocks';
import type { Gateway } from './binance';
import { diagnostics } from './diagnostics';
import { ProbabilityReader } from './probability';
import type { Runtime } from './runtime';
import { RuntimeHealth } from './runtime-health';
import type { Credentials, Vault } from './security';
import type { Store } from './store';
import { BackgroundGate } from './trading-priority';
import { ServiceLifecycle } from './service-drain';
import { TelegramAlerts } from './telegram-alerts';
import { UnprotectedSpotReader } from './unprotected-spot';

export const DEFAULT_API_PORT=4002;

interface ServiceOptions {
  port:number;
  openStore:()=>Store;
  createRuntime:(store:Store)=>Runtime;
  credentialGateway:(credentials:Credentials)=>Gateway;
  backupDirectory:string;
  historyDirectory?:string;
  staticDirectory?:string;
  frontendOrigins?:readonly string[];
  request:typeof fetch;
  backgroundTasks?:boolean;
  openTelegramVault?:()=>Pick<Vault,'encryptText'|'decryptText'>;
  lifecycle?:ServiceLifecycle;
  onCoordinatedShutdown?:()=>void;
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

  let store:Store|undefined;
  let runtime:Runtime|undefined;
  let cleanup=async()=>{};
  let started=false;
  try{
    const db=store=options.openStore();
    const lifecycle=options.lifecycle??new ServiceLifecycle({controlToken:process.env.SPOT_CONTROL_TOKEN});
    const engine=runtime=options.createRuntime(db);
    runtime.attachLifecycle(lifecycle);
    const health=new RuntimeHealth();
    let stopping=false;
    const backgroundGate=new BackgroundGate(()=>engine.priority(),100,state=>diagnostics.log('info','TRADING_PRIORITY_CHANGED',{...state}));
    const unprotectedSpot=new UnprotectedSpotReader(()=>!stopping&&backgroundGate.allowed(),Date.now,()=>db.liveBots().filter(bot=>db.profileVisible(bot.id,engine.profileFor(bot.environment))));
    const telegram=options.openTelegramVault&&new TelegramAlerts(db,options.openTelegramVault(),
      ()=>db.get('credentials-real')?engine.get('real').gateway:undefined,()=>!stopping&&backgroundGate.allowed(),options.request,unprotectedSpot);
    const backups=new Backups(options.backupDirectory,backgroundGate.allowed);
    const bstocksReader=new BStocksReader(db,backgroundGate.allowed,options.request);
    const probabilityReader=new ProbabilityReader(db,options.request,backgroundGate.allowed);
    const historyCache=new BacktestHistoryCache(options.historyDirectory);
    const optimizationJobs=new OptimizationJobs(options.request,historyCache,backgroundGate.wait);
    const backtestQueue=new BacktestWorkQueue();
    await OptimizationFiles.cleanupOrphans().catch(()=>{});
    const allowedOrigins=[
      `http://127.0.0.1:${port}`,`http://localhost:${port}`,...(options.frontendOrigins??[]),
    ];
    let closing:Promise<void>|undefined;
    let shutdownNoticeSent=false;
    const shutdown=()=>closing??=(async()=>{
      options.onCoordinatedShutdown?.();
      try{
        await cleanup();
        await closeListener(server);
        db.close();
      }catch(error){
        diagnostics.log('error','SERVICE_SHUTDOWN_BLOCKED',{instanceId:lifecycle.instanceId,activeWork:lifecycle.activeWork},error);
        throw error;
      }
    })();
    const createdApp=createApp({
      store:db,runtime:engine,health,backups,backgroundGate,bstocksReader,probabilityReader,historyCache,
      optimizationJobs,backtestQueue,request:options.request,credentialGateway:options.credentialGateway,
      allowedOrigins,staticDirectory:options.staticDirectory,lifecycle,telegram,unprotectedSpot,
      onShutdown:async()=>{
        if(!shutdownNoticeSent){
          shutdownNoticeSent=true;
          if(typeof process.send==='function')process.send({type:'coordinated-shutdown',instanceId:lifecycle.instanceId});
        }
        await shutdown();
      },
    });
    const {app,activationQueue,afterSaleStarts}=createdApp;

    const timers:ReturnType<typeof setInterval>[]=[];
    const refreshes=new Set<Promise<void>>();
    const every=(interval:number,name:string,refresh:()=>Promise<void>)=>{
      let active=false;
      const tick=()=>{
        if(stopping||active)return;
        active=true;
        const job=Promise.resolve().then(refresh).catch(error=>diagnostics.log('error',name,{},error))
          .finally(()=>{active=false;refreshes.delete(job);});
        refreshes.add(job);
      };
      timers.push(setInterval(tick,interval));
      tick();
    };
    cleanup=async()=>{
      stopping=true;
      createdApp.dispose?.();
      const stoppingOptimizations=optimizationJobs.stop();
      for(const timer of timers)clearInterval(timer);
      health.stop();
      backgroundGate.stop();
      backtestQueue.stop();
      activationQueue.stop();
      engine.stop();
      const idle=await lifecycle.waitIdle(5000);
      await Promise.allSettled([...refreshes,stoppingOptimizations,backups.stop()]);
      if(!idle)throw new Error('El cierre coordinado agotó la espera con operaciones críticas en curso; no se cerró SQLite.');
    };

    if(options.backgroundTasks!==false){
      health.start();
      engine.start();
      backups.start();
      afterSaleStarts.tick();
      timers.push(setInterval(()=>afterSaleStarts.tick(),1000));
      every(60_000,'BSTOCKS_REFRESH_FAILED',async()=>{await bstocksReader.refresh();});
      every(15_000,'PROBABILITY_REFRESH_FAILED',()=>probabilityReader.refresh(db.presets().filter(preset=>!preset.config.loop).map(preset=>preset.config.symbol)));
      if(telegram)every(60_000,'TELEGRAM_ALERT_REFRESH_FAILED',()=>telegram.tick());
    }
    activationQueue.start();
    handler=app;
    started=true;

    return {
      port,server,activationQueue,lifecycle,
      environment:()=>engine.environment,
      health:()=>health.snapshot(),
      close:shutdown,
    };
  }finally{
    if(!started){
      try{await cleanup();runtime?.stop();}
      finally{
        try{store?.close();}
        finally{await closeListener(server);}
      }
    }
  }
}
