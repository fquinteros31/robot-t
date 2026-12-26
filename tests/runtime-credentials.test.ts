import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Runtime } from '../server/runtime';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import type { Gateway } from '../server/binance';
import type { Credentials } from '../server/security';
import type { BotConfig } from '../shared/types';
import { chileLocal } from '../shared/schedule';

const original:Credentials={environment:'testnet',apiKey:'original-key',apiSecret:'original-secret'};
const replacement:Credentials={...original,apiKey:'replacement-key'};
const vault={encrypt:(value:Credentials)=>JSON.stringify(value),decrypt:(value:string)=>JSON.parse(value) as Credentials};
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};

function fixture(check?:()=>Promise<void>){
  const store=new Store(':memory:');store.set('credentials-testnet',vault.encrypt(original));
  let validations=0;
  const runtime=new Runtime(store,vault,credentials=>{
    const demo=new Demo(store);
    return {environment:credentials.environment,streamStatus:'fixture',start:()=>{},stop:()=>{},
      account:async()=>{validations++;if(credentials.apiKey===replacement.apiKey)await check?.();return demo.account();},
      symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),
      place:async()=>{assert.fail('Credential checks must never submit orders');},cancel:demo.cancel.bind(demo),fills:demo.fills.bind(demo)} satisfies Gateway;
  });
  return {store,runtime,validations:()=>validations};
}

test('queued and running activations keep their original credential profile',async()=>{
  const {store,runtime,validations}=fixture();
  try{
    for(const status of ['queued','running']){
      store.set('activation-queue',[{id:randomUUID(),presetId:randomUUID(),environment:'testnet',status}]);
      assert.equal(runtime.profiles()[0].activeBots,true);
      assert.equal(runtime.profiles()[1].activeBots,false);
      await assert.rejects(runtime.save(replacement),/activaciones en cola/);
      await assert.rejects(runtime.remove('testnet'),/activaciones en cola/);
      assert.equal(runtime.credentials('testnet')?.apiKey,original.apiKey);
    }
    assert.equal(validations(),0,'Reject before checking different credentials');
    store.set('activation-queue',[{environment:'testnet',status:'cancelled'}]);
    assert.equal(runtime.profiles()[0].activeBots,false);
    await runtime.remove('testnet');assert.equal(runtime.credentials('testnet'),undefined);
  }finally{runtime.stop();store.close();}
});

test('a fixed schedule arriving during credential validation prevents replacing its account',async()=>{
  let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;}),checking=new Promise<void>(resolve=>{entered=resolve;});
  const {store,runtime}=fixture(async()=>{entered();await gate;});
  const engine=runtime.get('testnet'),gateway=engine.gateway;
  try{
    const saving=runtime.save(replacement);const rejected=assert.rejects(saving,/pendientes/);
    await checking;
    const scheduled=await engine.create({...config,scheduledLocal:chileLocal(new Date(Date.now()+86400_000),true)},randomUUID());
    assert.equal(scheduled.status,'SCHEDULED');
    release();await rejected;
    assert.equal(runtime.credentials('testnet')?.apiKey,original.apiKey);
    assert.equal(engine.gateway,gateway);assert.equal(store.bot(scheduled.id).entrySubmitted,false);
  }finally{release();runtime.stop();await runtime.exclusive(async()=>{});store.close();}
});

test('an activation enqueued during credential validation also blocks replacement',async()=>{
  let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;}),checking=new Promise<void>(resolve=>{entered=resolve;});
  const {store,runtime}=fixture(async()=>{entered();await gate;});
  try{
    const saving=runtime.save(replacement);const rejected=assert.rejects(saving,/activaciones en cola/);
    await checking;store.set('activation-queue',[{environment:'testnet',status:'queued'}]);release();await rejected;
    assert.equal(runtime.credentials('testnet')?.apiKey,original.apiKey);
  }finally{release();runtime.stop();await runtime.exclusive(async()=>{});store.close();}
});

test('replacing credentials creates a fresh Engine so balance cache never leaks from account A to B',async()=>{
  const store=new Store(':memory:');
  store.set('credentials-testnet',vault.encrypt(original));
  const balances=new Map([[original.apiKey,'1000'],[replacement.apiKey,'42']]);
  const runtime=new Runtime(store,vault,credentials=>{
    const demo=new Demo(store);
    return {environment:credentials.environment,streamStatus:'fixture',start:()=>{},stop:()=>{},
      account:async()=>({canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:balances.get(credentials.apiKey)??'0',locked:'0'}]}),
      symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),
      place:async()=>{assert.fail('no orders');},cancel:demo.cancel.bind(demo),fills:demo.fills.bind(demo)} satisfies Gateway;
  });
  try{
    const engineA=runtime.get('testnet');
    engineA.dashboardSnapshot();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(engineA.dashboardSnapshot().usdtTotal,'1000');

    await runtime.save(replacement);
    const engineB=runtime.get('testnet');
    assert.notEqual(engineB,engineA);
    const first=engineB.dashboardSnapshot();
    assert.equal(first.usdtTotal,undefined);
    assert.equal(first.balancePending,true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(engineB.dashboardSnapshot().usdtTotal,'42');
  }finally{runtime.stop();store.close();}
});

test('an unresolved balance read from account A never overwrites account B after rotation',async()=>{
  const store=new Store(':memory:');
  store.set('credentials-testnet',vault.encrypt(original));
  let releaseA!:()=>void;
  const gateA=new Promise<void>(resolve=>{releaseA=resolve;});
  const runtime=new Runtime(store,vault,credentials=>{
    const demo=new Demo(store);
    return {environment:credentials.environment,streamStatus:'fixture',start:()=>{},stop:()=>{},
      account:async()=>{
        if(credentials.apiKey===original.apiKey){await gateA;return {canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'1000',locked:'0'}]};}
        return {canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'42',locked:'0'}]};
      },
      symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),
      place:async()=>{assert.fail('no orders');},cancel:demo.cancel.bind(demo),fills:demo.fills.bind(demo)} satisfies Gateway;
  });
  try{
    const engineA=runtime.get('testnet');
    engineA.dashboardSnapshot();
    await runtime.save(replacement);
    const engineB=runtime.get('testnet');
    assert.equal(engineB.dashboardSnapshot().usdtTotal,undefined);
    releaseA();
    await new Promise(resolve=>setImmediate(resolve));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(engineB.dashboardSnapshot().usdtTotal,'42');
  }finally{releaseA();runtime.stop();store.close();}
});
