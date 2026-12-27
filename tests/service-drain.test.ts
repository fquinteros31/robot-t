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
import { Store } from '../server/store';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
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
  // Running jobs / active work block maintenance but can be awaited.
  assert.equal(maintenanceSafety([],now,{runningJobs:1}).paused,true);
  assert.equal(maintenanceSafety([],now,{activeWork:1}).paused,true);
  assert.equal(maintenanceSafety([],now,{pendingCancellations:1}).paused,true);
  assert.equal(maintenanceSafety([],now,{activeWork:1}).waitable,true);
  assert.equal(maintenanceSafety([oldPending],now,{activeWork:1}).waitable,false);
  assert.equal(maintenanceSafety([uncertain],now,{activeWork:1}).waitable,true);
  // Completely idle is safe.
  assert.equal(maintenanceSafety([],now).paused,false);
});

test('ServiceLifecycle unifies concurrent drains, cancels waits on resume and ignores stale completions',async()=>{
  const lifecycle=new ServiceLifecycle();
  let release!:()=>void;
  const work=lifecycle.track(new Promise<void>(resolve=>{release=resolve;}));
  const states:string[]=[];
  lifecycle.subscribe(state=>states.push(state));
  const first=lifecycle.drain(()=>({paused:false}),1000);
  const second=lifecycle.drain(()=>({paused:false}),1000);
  await delay(10);
  assert.equal(lifecycle.state,'draining');
  assert.equal(lifecycle.acceptingAdmissions,false);
  assert.equal(lifecycle.activeWork,1);
  const resumed=lifecycle.resume();
  assert.equal(resumed.accepted,true);
  assert.equal(resumed.state,'running');
  release();
  await work;
  const results=await Promise.all([first,second]);
  assert.deepEqual(results.map(result=>[result.accepted,result.state]),[[false,'running'],[false,'running']]);
  await delay(10);
  assert.equal(lifecycle.state,'running','a late drain completion must not return to readyToStop');
  assert.deepEqual(states,['draining','running']);

  const ready=await lifecycle.drain(()=>({paused:false}),500);
  assert.deepEqual([ready.accepted,ready.state], [true,'readyToStop']);
  assert.equal(lifecycle.acceptingAdmissions,false);
  const transitions:string[]=[];
  const unsubscribe=lifecycle.subscribe(state=>transitions.push(state));
  const resumeA=lifecycle.resume(),resumeB=lifecycle.resume();
  assert.equal(resumeA.accepted,true);
  assert.equal(resumeB.accepted,true);
  assert.equal(lifecycle.state,'running');
  assert.deepEqual(transitions,['running'],'two resumes must not duplicate transitions or timers');
  unsubscribe();

  const readyForShutdown=await lifecycle.drain(()=>({paused:false}),500);
  assert.equal(readyForShutdown.state,'readyToStop');
  const unsafeCommit=lifecycle.commitShutdown(()=>({paused:true,reason:'trabajo pendiente',waitable:false}));
  assert.equal(unsafeCommit.accepted,false);
  assert.equal(unsafeCommit.state,'running');
  assert.equal(lifecycle.shutdownCommitted,false);
  assert.equal(lifecycle.acceptingAdmissions,true);
  const readyForCommit=await lifecycle.drain(()=>({paused:false}),500);
  assert.equal(readyForCommit.state,'readyToStop');
  const committed=lifecycle.commitShutdown(()=>({paused:false}));
  assert.equal(committed.accepted,true);
  assert.equal(lifecycle.shutdownCommitted,true);
  const rejectedResume=lifecycle.resume();
  assert.equal(rejectedResume.accepted,false);
  assert.equal(rejectedResume.state,'readyToStop');
  assert.equal(lifecycle.acceptingAdmissions,false);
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
    // Maintenance always requires the control token, even with a valid local session.
    const withoutToken=await api.call('/service/drain','POST',{},auth);
    assert.equal(withoutToken.status,401);
    assert.equal(withoutToken.body.code,'INVALID_CONTROL_TOKEN');
    const wrongToken=await api.call('/service/drain','POST',{},{...auth,'x-spot-control-token':'bad'});
    assert.equal(wrongToken.status,401);
    assert.equal(wrongToken.body.code,'INVALID_CONTROL_TOKEN');
    assert.equal((await api.call('/service/drain','POST',{},{'x-spot-control-token':lifecycle.controlToken,origin:'http://invalid.local'})).status,403);
    assert.equal((await api.call('/service/drain','POST',{},{'x-spot-control-token':lifecycle.controlToken,host:'invalid.local'})).status,403);
    assert.equal(lifecycle.state,'running');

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

test('HTTP drain waits for the real adapter response, blocks admissions, keeps stop/read available and defers queued work',async()=>{
  const lifecycle=new ServiceLifecycle();
  let hold=true,releaseBuy!:()=>void,reachedBuy!:()=>void,buys=0;
  const gate=new Promise<void>(resolve=>{releaseBuy=resolve;});
  const placing=new Promise<void>(resolve=>{reachedBuy=resolve;});
  const api=await localApi({real:true,lifecycle,wrapGateway:gateway=>{
    const place=gateway.place.bind(gateway);
    gateway.place=async params=>{
      if(params.side==='BUY'){
        buys++;
        if(hold){hold=false;reachedBuy();await gate;}
      }
      return place(params);
    };
    return gateway;
  }});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const now=new Date().toISOString();
    const makePreset=(sortOrder:number):RobotPreset=>({id:randomUUID(),sortOrder,environment:'real',config:{...config,capital:50},createdAt:now,updatedAt:now});
    const first=makePreset(1),second=makePreset(2);
    api.store.savePreset(first);api.store.savePreset(second);
    const prepare=async(preset:RobotPreset)=>{
      const response=await api.call('/activations/prepare','POST',{ids:[preset.id],confirmedReal:{[preset.id]:preset.updatedAt}},auth);
      assert.equal(response.status,200,JSON.stringify(response.body));
      return response.body.id as string;
    };
    const proposal1=await prepare(first);
    const firstActivation=await api.call('/activations','POST',{ids:[first.id],confirmedReal:{[first.id]:first.updatedAt},proposalId:proposal1},auth);
    assert.equal(firstActivation.status,202,JSON.stringify(firstActivation.body));
    await placing;
    const proposal2=await prepare(second);
    const secondActivation=await api.call('/activations','POST',{ids:[second.id],confirmedReal:{[second.id]:second.updatedAt},proposalId:proposal2},auth);
    assert.equal(secondActivation.status,202,JSON.stringify(secondActivation.body));
    assert.equal(api.service.activationQueue.list().filter(job=>job.status==='queued').length,1);

    const states:string[]=[];
    lifecycle.subscribe(state=>states.push(state));
    const draining=api.call('/service/drain','POST',{timeoutMs:5000},{'x-spot-control-token':lifecycle.controlToken});
    await delay(40);
    assert.equal(lifecycle.state,'draining');
    assert.equal(lifecycle.acceptingAdmissions,false);

    const health=await api.call('/health','GET',undefined,auth);
    assert.equal(health.status,200);
    assert.equal(health.body.state,'draining');
    assert.equal((await api.call('/presets/state','GET',undefined,auth)).status,200);

    const rejected=await api.call('/activations','POST',{ids:[second.id]},auth);
    assert.equal(rejected.status,503);
    assert.equal(rejected.body.code,'SERVICE_DRAINING');
    const rejectedPrepare=await api.call('/activations/prepare','POST',{ids:[second.id]},auth);
    assert.equal(rejectedPrepare.status,503);

    const stop=await api.call('/presets/'+first.id+'/stop','POST',{},auth);
    assert.equal(stop.status,202,JSON.stringify(stop.body));
    assert.equal(api.store.liveBots().find(bot=>bot.presetId===first.id)?.userStopRequested,true);

    releaseBuy();
    const drained=await draining;
    assert.equal(drained.status,200,JSON.stringify(drained.body));
    assert.equal(drained.body.accepted,true);
    assert.equal(drained.body.state,'readyToStop');
    assert.deepEqual(states,['draining','readyToStop']);
    assert.equal(buys,1);
    const afterDrain=api.service.activationQueue.list();
    assert.equal(afterDrain.filter(job=>job.status==='queued').length,1);
    assert.equal(api.store.liveBots().length,0);

    const resumed=await api.call('/service/resume','POST',{},{'x-spot-control-token':lifecycle.controlToken});
    assert.equal(resumed.status,200);
    assert.equal(resumed.body.state,'running');
    for(let i=0;i<100&&buys<2;i++)await delay(10);
    for(let i=0;i<100&&api.service.activationQueue.list().some(job=>job.status==='queued'||job.status==='running');i++)await delay(10);
    assert.equal(buys,2);
    assert.equal(api.store.liveBots().filter(bot=>bot.presetId===second.id).length,1);
  }finally{
    releaseBuy();
    await api.close();
  }
});

test('HTTP drain timeout keeps the service running and allows a later clean drain',async()=>{
  const lifecycle=new ServiceLifecycle();
  let releaseBuy!:()=>void,reachedBuy!:()=>void;
  const gate=new Promise<void>(resolve=>{releaseBuy=resolve;});
  const placing=new Promise<void>(resolve=>{reachedBuy=resolve;});
  let hold=true;
  const api=await localApi({real:true,lifecycle,wrapGateway:gateway=>{
    const place=gateway.place.bind(gateway);
    gateway.place=async params=>{
      if(params.side==='BUY'&&hold){hold=false;reachedBuy();await gate;}
      return place(params);
    };
    return gateway;
  }});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'real',config:{...config,capital:50},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
    api.store.savePreset(preset);
    const prepared=await api.call('/activations/prepare','POST',{ids:[preset.id],confirmedReal:{[preset.id]:preset.updatedAt}},auth);
    assert.equal(prepared.status,200);
    const activated=await api.call('/activations','POST',{ids:[preset.id],confirmedReal:{[preset.id]:preset.updatedAt},proposalId:prepared.body.id},auth);
    assert.equal(activated.status,202);
    await placing;
    const timedOut=await api.call('/service/drain','POST',{timeoutMs:100},{'x-spot-control-token':lifecycle.controlToken});
    assert.equal(timedOut.status,409,JSON.stringify(timedOut.body));
    assert.equal(timedOut.body.accepted,false);
    assert.equal(timedOut.body.state,'running');
    assert.match(timedOut.body.reason,/Tiempo de espera agotado/);
    assert.equal(lifecycle.state,'running');
    assert.equal(lifecycle.acceptingAdmissions,true);
    assert.equal((await api.call('/health','GET',undefined,auth)).body.state,'running');
    const stillPreparing=await api.call('/activations/prepare','POST',{ids:[preset.id],confirmedReal:{[preset.id]:preset.updatedAt}},auth);
    assert.equal(stillPreparing.status,200);

    releaseBuy();
    for(let i=0;i<100&&api.service.activationQueue.list().some(job=>job.status==='running'||job.status==='queued');i++)await delay(10);
    const drained=await api.call('/service/drain','POST',{timeoutMs:1000},{'x-spot-control-token':lifecycle.controlToken});
    assert.equal(drained.status,200,JSON.stringify(drained.body));
    assert.equal(drained.body.state,'readyToStop');
  }finally{
    releaseBuy();
    await api.close();
  }
});

test('HTTP drain rejects unsafe pending protection even after 60 seconds',async()=>{
  const lifecycle=new ServiceLifecycle();
  const api=await localApi({lifecycle});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const now=Date.now();
    api.store.save(makeBot({
      status:'MONITORING_ONLY',tradingDisabled:true,
      stopProtection:{reached:0,applied:-1,fallback:false,pending:{sentAt:new Date(now-120_000).toISOString(),tier:0,action:{mode:'stop',level:'99'},fallback:false,initialHigh:'100',params:{}}},
    }));
    const drained=await api.call('/service/drain','POST',{timeoutMs:1000},{'x-spot-control-token':lifecycle.controlToken});
    assert.equal(drained.status,409,JSON.stringify(drained.body));
    assert.equal(drained.body.accepted,false);
    assert.equal(drained.body.state,'running');
    assert.match(drained.body.reason,/protección/i);
    assert.equal(lifecycle.state,'running');
    assert.equal((await api.call('/health','GET',undefined,auth)).body.state,'running');
  }finally{await api.close();}
});

test('drain waits for a confirmed sale to persist and defers the loop restart until resumed',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),lifecycle=new ServiceLifecycle();
  const engine=new Engine(store,gateway,Date.now,undefined,lifecycle);
  const loopConfig={...config,loop:true};
  const presetId=randomUUID(),now=new Date().toISOString();
  store.savePreset({id:presetId,sortOrder:1,environment:'demo',config:loopConfig,loopEnabled:true,createdAt:now,updatedAt:now});
  try{
    const bot=await engine.create(loopConfig,randomUUID(),presetId);
    await gateway.inject(bot.entryClientId,'filled');
    await engine.reconcile();
    const holding=store.bot(bot.id);
    assert.equal(holding.status,'MONITORING_ONLY');
    assert.ok(holding.exitOrder);
    await gateway.inject(holding.exitClientId,'sell');
    const originalOrderById=gateway.orderById!.bind(gateway);
    let release!:()=>void,reached!:()=>void,hold=true;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const held=new Promise<void>(resolve=>{reached=resolve;});
    gateway.orderById=async(symbol,orderId)=>{
      if(hold&&orderId===holding.exitOrder!.orderId){hold=false;reached();await gate;}
      return originalOrderById(symbol,orderId);
    };
    const reconciling=engine.reconcile();
    await held;
    const draining=lifecycle.drain(()=>maintenanceSafety(store.liveBots(),Date.now(),{activeWork:lifecycle.activeWork}),1000);
    await delay(20);
    assert.equal(lifecycle.state,'draining');
    release();
    await reconciling;
    const result=await draining;
    assert.equal(result.accepted,true);
    assert.equal(result.state,'readyToStop');
    assert.equal(store.bot(bot.id).status,'COMPLETED');
    await delay(20);
    assert.equal(store.bots().length,1,'the loop restart must stay deferred while draining');
    lifecycle.resume();
    await engine.runLoopRestarts();
    await delay(20);
    assert.equal(store.bots().length,2,'the deferred loop restart continues after resume');
  }finally{store.close();}
});

test('duplicate coordinated shutdown notifies once and performs no SQLite access after closing',async()=>{
  const lifecycle=new ServiceLifecycle();
  let shutdowns=0;
  const api=await localApi({lifecycle,onShutdown:()=>{shutdowns++;}});
  let closed=false,accessAfterClose=0;
  const closeStore=api.store.close.bind(api.store);
  api.store.close=()=>{closed=true;closeStore();};
  for(const method of ['get','set','save','preset','bot','liveBots','bots','transaction'] as const){
    const original=(api.store as unknown as Record<string,unknown>)[method] as (...args:unknown[])=>unknown;
    (api.store as unknown as Record<string,unknown>)[method]=(...args:unknown[])=>{if(closed)accessAfterClose++;return original.apply(api.store,args);};
  }
  try{
    const [first,second]=await Promise.all([
      api.call('/service/shutdown','POST',{timeoutMs:1000},{'x-spot-control-token':lifecycle.controlToken}),
      api.call('/service/shutdown','POST',{timeoutMs:1000},{'x-spot-control-token':lifecycle.controlToken}),
    ]);
    assert.equal(first.status,202,JSON.stringify(first.body));
    assert.equal(second.status,202,JSON.stringify(second.body));
    assert.equal([first.body,second.body].filter(result=>result.duplicate).length,1);
    await api.service.close();
    await delay(30);
    assert.equal(shutdowns,1);
    assert.equal(closed,true);
    assert.equal(accessAfterClose,0);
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
