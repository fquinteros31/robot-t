import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Runtime } from '../server/runtime';
import { Demo } from '../server/demo';
import type { Credentials } from '../server/security';
import type { Gateway } from '../server/binance';
import type { BotConfig } from '../shared/types';

const vault={encrypt:(c:Credentials)=>JSON.stringify(c),decrypt:(v:string)=>JSON.parse(v) as Credentials};
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:10,entryTrailingPercent:.5,activationMode:'none',activationValue:.2,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
test('independent credential profiles, balances and engine routing for concurrent demo/Testnet/Real robots',async()=>{
  const store=new Store(':memory:');const sent:{env:string;side:string}[]=[];
  const runtime=new Runtime(store,vault,c=>{const demo=new Demo(store);const gateway:Gateway={environment:c.environment,streamStatus:'fixture',apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),account:demo.account.bind(demo),symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),fills:demo.fills.bind(demo),cancel:demo.cancel.bind(demo),place:async p=>{sent.push({env:c.environment,side:p.side});return demo.place(p);},start:()=>{},stop:()=>{}};return gateway;});
  try{assert.throws(()=>runtime.get('real'),/credenciales/);await runtime.save({environment:'testnet',apiKey:'TestnetKey',apiSecret:'TestnetSecret'});await runtime.save({environment:'real',apiKey:'RealKey',apiSecret:'RealSecret'});assert.equal(runtime.settings().profiles.filter(p=>p.configured).length,2);
    const local=await runtime.get('demo').create(config,randomUUID());const testnet=await runtime.get('testnet').create(config,randomUUID());const real=await runtime.get('real').create(config,randomUUID());
    assert.equal(local.environment,'demo');assert.equal(testnet.environment,'testnet');assert.equal(real.environment,'real');assert.deepEqual(sent,[{env:'testnet',side:'BUY'},{env:'real',side:'BUY'}]);
    for(const env of ['demo','testnet','real'] as const)assert.equal((await runtime.get(env).dashboard()).reserved,'200');
    runtime.select('demo');assert.equal(runtime.botEngine(real.id).gateway.environment,'real');assert.equal(runtime.botEngine(testnet.id).gateway.environment,'testnet');
    await assert.rejects(()=>runtime.remove('real'),/pendientes/);await assert.rejects(()=>runtime.save({environment:'real',apiKey:'OtherKey',apiSecret:'OtherSecret'}),/pendientes/);
    await runtime.get('testnet').cancel(testnet.id);await runtime.remove('testnet');assert.equal(runtime.settings().availableModes.testnet,false);assert.equal(runtime.settings().availableModes.real,true);assert.equal(runtime.credentials('real')?.apiSecret,'RealSecret');
    assert.equal(JSON.stringify(runtime.settings()).includes('RealSecret'),false);
  }finally{runtime.stop();await runtime.exclusive(async()=>{});await Promise.all((['demo','real'] as const).map(env=>runtime.get(env).exclusive(async()=>{})));store.close();}
});
test('legacy encrypted credentials migrate without losing their environment',()=>{
  const store=new Store(':memory:');const old:Credentials={environment:'testnet',apiKey:'OldKey',apiSecret:'OldSecret'};store.set('credentials',vault.encrypt(old));const runtime=new Runtime(store,vault,()=>new Proxy(new Demo(store),{get:(target,key)=>key==='environment'?'testnet':Reflect.get(target,key)}));
  try{assert.equal(store.get('credentials'),undefined);assert.equal(runtime.credentials('testnet')?.apiSecret,'OldSecret');assert.equal(runtime.settings().availableModes.testnet,true);assert.equal(runtime.settings().availableModes.real,false);}finally{store.close();}
});
