import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { maintenanceSafety } from '../server/trading-priority';
import { ServiceLifecycle } from '../server/service-drain';
import { configSchema } from '../server/rules';
import type { Bot, RobotPreset } from '../shared/types';
import { localApi } from './helpers/local-api';

const config=configSchema.parse({
  symbol:'BTCUSDT',capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
});

function makeBot(overrides:Partial<Bot>={}):Bot{
  const now=new Date().toISOString();
  return {
    id:randomUUID(),environment:'demo',config,status:'ENTRY_PENDING',capitalReserved:'50',
    entryClientId:'buy-'+randomUUID().slice(0,8),exitClientId:'sell-'+randomUUID().slice(0,8),
    entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now,...overrides,
  };
}

test('maintenanceSafety never expires pending protection after 60s and blocks unsafe states',()=>{
  const now=Date.parse('2026-12-19T15:00:00Z');
  // Over 60s pending protection is still unsafe for maintenance.
  const oldPending=makeBot({
    status:'MONITORING_ONLY',tradingDisabled:true,
    stopProtection:{
      reached:0,applied:-1,fallback:false,
      pending:{sentAt:new Date(now-120_000).toISOString(),tier:0,action:{mode:'stop',level:'99'},fallback:false,initialHigh:'100',params:{}},
    },
  });
  assert.equal(maintenanceSafety([oldPending],now).paused,true);
  // Recovering protection blocks maintenance.
  const recovering=makeBot({status:'MONITORING_ONLY',tradingDisabled:true,stopProtection:{reached:0,applied:0,fallback:false,recovering:true}});
  assert.equal(maintenanceSafety([recovering],now).paused,true);
  // Pending user stop blocks maintenance.
  const stopping=makeBot({status:'ENTRY_PENDING',userStopRequested:true,tradingDisabled:false});
  assert.equal(maintenanceSafety([stopping],now).paused,true);
  // Uncertain send in any non-terminal status blocks maintenance.
  const uncertain=makeBot({status:'ENTRY_PENDING',entrySubmitted:true,entryOrder:undefined,buyCost:undefined});
  assert.equal(maintenanceSafety([uncertain],now).paused,true);
  // Running jobs / active work block maintenance.
  assert.equal(maintenanceSafety([],now,{runningJobs:1}).paused,true);
  assert.equal(maintenanceSafety([],now,{activeWork:1}).paused,true);
  assert.equal(maintenanceSafety([],now,{pendingCancellations:1}).paused,true);
  // Completely idle is safe.
  assert.equal(maintenanceSafety([],now).paused,false);
});

test('ServiceLifecycle handles drain, active-work timeout rollback, and resume',async()=>{
  const lifecycle=new ServiceLifecycle();
  assert.equal(lifecycle.state,'running');
  assert.equal(lifecycle.verifyToken('wrong'),false);
  assert.equal(lifecycle.verifyToken(lifecycle.controlToken),true);

  // Refused drain keeps running.
  const refused=await lifecycle.drain(()=>({paused:true,reason:'busy'}));
  assert.equal(refused.accepted,false);
  assert.equal(refused.state,'running');

  // Tracked work that does not finish before timeout rolls back to running.
  let finish!:()=>void;
  const pending=lifecycle.track(new Promise<void>(r=>{finish=r;}));
  const timedOut=await lifecycle.drain(()=>({paused:false}),30);
  assert.equal(timedOut.accepted,false);
  assert.equal(timedOut.state,'running');
  finish();
  await pending;

  // Idle drain transitions cleanly to readyToStop.
  const ready=await lifecycle.drain(()=>({paused:false}),500);
  assert.equal(ready.accepted,true);
  assert.equal(ready.state,'readyToStop');
});

test('HTTP drain rejects new admissions while keeping stop/reads available and validates control token',async()=>{
  const lifecycle=new ServiceLifecycle();
  let shutdownCalled=0;
  const api=await localApi({lifecycle,onShutdown:async()=>{shutdownCalled++;}});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const now=new Date().toISOString();
    const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',config,createdAt:now,updatedAt:now};
    api.store.createPreset(preset);

    // Invalid control token without session is rejected.
    assert.equal((await api.call('/service/drain','POST',{},{'x-spot-control-token':'bad'})).status,401);

    // Valid control token drains cleanly.
    const drained=await api.call('/service/drain','POST',{},{'x-spot-control-token':lifecycle.controlToken});
    assert.equal(drained.status,200);
    assert.equal(drained.body.state,'readyToStop');
    assert.equal(drained.body.instanceId,lifecycle.instanceId);

    // Health reports readyToStop.
    const health=await api.call('/health','GET',undefined,auth);
    assert.equal(health.body.readyToStop,true);
    assert.equal(health.body.instanceId,lifecycle.instanceId);

    // New admissions are blocked while not running.
    const blocked=await api.call('/activations','POST',{ids:[preset.id]},auth);
    assert.equal(blocked.status,503);
    assert.equal(blocked.body.code,'SERVICE_DRAINING');

    // Shutdown triggers callback after authenticated response.
    const stopRes=await api.call('/service/shutdown','POST',{},{'x-spot-control-token':lifecycle.controlToken});
    assert.equal(stopRes.status,202);
    await delay(20);
    assert.equal(shutdownCalled,1);
  }finally{await api.close();}
});

test('stable supervisor does not relaunch child after coordinated-shutdown IPC message',async()=>{
  // @ts-expect-error Plain Node ESM supervisor.
  const {startStable}=await import('../scripts/stable-launcher.mjs');
  const apiPortServer=createServer(),webPortServer=createServer();
  for(const reserved of [apiPortServer,webPortServer])await new Promise<void>((ok,fail)=>{
    reserved.once('error',fail);reserved.listen(0,'127.0.0.1',ok);
  });
  const apiPort=(apiPortServer.address() as {port:number}).port,port=(webPortServer.address() as {port:number}).port;
  await Promise.all([apiPortServer,webPortServer].map(server=>new Promise<void>(ok=>server.close(()=>ok()))));
  const directory=await mkdtemp(resolve('.logs','stable-drain-'));
  const entry=resolve(directory,'fixture.mjs');
  await writeFile(entry,`import {writeFileSync,readFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';const file=fileURLToPath(new URL('./starts',import.meta.url));let n=0;try{n=Number(readFileSync(file,'utf8'));}catch{}writeFileSync(file,String(n+1));setTimeout(()=>{process.send?.({type:'coordinated-shutdown',instanceId:'test-1'});process.exit(0);},100);`);
  let service:any;
  try{
    service=await startStable({project:directory,entry,port,apiPort,retryMs:20,record:false});
    const deadline=performance.now()+20_000;
    while(performance.now()<deadline){
      try{await readFile(resolve(directory,'starts'),'utf8');break;}catch{}
      await delay(60);
    }
    await delay(400);
    assert.equal((await readFile(resolve(directory,'starts'),'utf8')).trim(),'1');
  }finally{
    await service?.close();
    await rm(directory,{recursive:true,force:true});
  }
});
