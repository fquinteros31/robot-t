import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Binance } from '../server/binance';
import { checkSpotAccess } from '../server/spot-access';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { Engine } from '../server/engine';
import { Runtime } from '../server/runtime';
import type { Credentials } from '../server/security';
import type { BotConfig } from '../shared/types';

test('real Spot access validates signed key restrictions and account without submitting orders',async()=>{
  const original=globalThis.fetch;const paths:string[]=[];const apiKey='A'.repeat(64),apiSecret='B'.repeat(64);
  globalThis.fetch=async(input,options)=>{
    const url=new URL(String(input));paths.push(url.pathname);
    assert.equal(url.origin,'https://api.binance.com');assert.equal(options?.method,'GET');
    if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    assert.equal(new Headers(options?.headers).get('X-MBX-APIKEY'),apiKey);
    const signature=url.searchParams.get('signature');url.searchParams.delete('signature');
    assert.equal(signature,createHmac('sha256',apiSecret).update(url.searchParams.toString()).digest('hex'));
    if(url.pathname==='/sapi/v1/account/apiRestrictions')return Response.json({enableReading:true,enableSpotAndMarginTrading:true});
    if(url.pathname==='/api/v3/account'){assert.equal(url.searchParams.get('omitZeroBalances'),'true');return Response.json({canTrade:true,permissions:['SPOT'],balances:[]});}
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  try{await checkSpotAccess(new Binance({environment:'real',apiKey,apiSecret}));assert.deepEqual(paths,['/api/v3/time','/sapi/v1/account/apiRestrictions','/api/v3/account']);}
  finally{globalThis.fetch=original;}
});

test('key restrictions and account validation begin independently',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);Object.defineProperty(gateway,'environment',{value:'real'});
  let release!:()=>void,accountRead=false;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const real=Object.assign(gateway,{apiRestrictions:async()=>{await pending;return {enableReading:true,enableSpotAndMarginTrading:true};}});
  real.account=async()=>{accountRead=true;return {canTrade:true,permissions:['SPOT'],balances:[]};};
  const check=checkSpotAccess(real);
  try{await new Promise(resolve=>setImmediate(resolve));assert.equal(accountRead,true);}
  finally{release();await check;store.close();}
});

test('Testnet validates its account without querying SAPI or sending credentials to production',async()=>{
  const original=globalThis.fetch;const paths:string[]=[];
  globalThis.fetch=async(input,options)=>{
    const url=new URL(String(input));paths.push(url.pathname);assert.equal(url.origin,'https://testnet.binance.vision');assert.equal(options?.method,'GET');
    if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    assert.equal(url.pathname,'/api/v3/account');return Response.json({canTrade:true,permissions:['SPOT'],balances:[]});
  };
  try{await checkSpotAccess(new Binance({environment:'testnet',apiKey:'A'.repeat(64),apiSecret:'B'.repeat(64)}));assert.deepEqual(paths,['/api/v3/time','/api/v3/account']);}
  finally{globalThis.fetch=original;}
});

test('key and account permission failures have distinct errors and fail closed',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);
  Object.defineProperty(gateway,'environment',{value:'real'});
  const real=Object.assign(gateway,{apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true})});
  try{
    for(const value of [false,undefined,'true']){
      real.apiRestrictions=async()=>({enableReading:value,enableSpotAndMarginTrading:true} as never);
      await assert.rejects(()=>checkSpotAccess(real),/permiso de lectura/);
      real.apiRestrictions=async()=>({enableReading:true,enableSpotAndMarginTrading:value} as never);
      await assert.rejects(()=>checkSpotAccess(real),/API Key no tiene permiso de trading Spot/);
    }
    real.apiRestrictions=async()=>({enableReading:true,enableSpotAndMarginTrading:true});
    real.account=async()=>({canTrade:true,permissions:['MARGIN'],balances:[]});await assert.rejects(()=>checkSpotAccess(real),/cuenta.*no está habilitada para Spot/);
    real.account=async()=>({canTrade:false,permissions:['SPOT'],balances:[]});await assert.rejects(()=>checkSpotAccess(real),/cuenta.*trading deshabilitado/);
    real.apiRestrictions=async()=>{throw new Error('fixture network failure');};await assert.rejects(()=>checkSpotAccess(real),/fixture network failure/);
  }finally{store.close();}
});

test('Spot accountType supports missing or empty permissions while trading checks remain required',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);
  Object.defineProperty(gateway,'environment',{value:'real'});
  const real=Object.assign(gateway,{apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true})});
  try{
    for(const permissions of [undefined,[]]){
      const account={accountType:'SPOT',canTrade:true,permissions,balances:[]};
      real.account=async()=>account;
      assert.equal(await checkSpotAccess(real),account);
      real.account=async()=>({...account,canTrade:false});
      await assert.rejects(()=>checkSpotAccess(real),/trading deshabilitado/);
      real.account=async()=>account;
      real.apiRestrictions=async()=>({enableReading:true,enableSpotAndMarginTrading:false});
      await assert.rejects(()=>checkSpotAccess(real),/API Key no tiene permiso de trading Spot/);
      real.apiRestrictions=async()=>({enableReading:true,enableSpotAndMarginTrading:true});
    }
    for(const permissions of [undefined,[]]){
      real.account=async()=>({canTrade:true,permissions,balances:[]});
      await assert.rejects(()=>checkSpotAccess(real),/No se pudo confirmar.*accountType=no informado/);
    }
    real.account=async()=>({accountType:'MARGIN',canTrade:true,permissions:['MARGIN'],balances:[]});
    await assert.rejects(()=>checkSpotAccess(real),/no está habilitada para Spot.*accountType=MARGIN, permissions=MARGIN/);
  }finally{store.close();}
});

test('disabled key trading cannot save credentials or submit a new or scheduled entry',async()=>{
  const store=new Store(':memory:');const gateway=new Demo(store);Object.defineProperty(gateway,'environment',{value:'real'});
  let enabled=false;let sent=0;
  const real=Object.assign(gateway,{apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:enabled})});
  real.place=async()=>{sent++;throw new Error('No order should be sent');};
  const vault={encrypt:(c:Credentials)=>JSON.stringify(c),decrypt:(v:string)=>JSON.parse(v) as Credentials};
  const runtime=new Runtime(store,vault,()=>real);
  let now=Date.parse('2030-01-15T12:00:00Z');const engine=new Engine(store,real,()=>now);
  const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:10,entryTrailingPercent:.5,activationMode:'none',activationValue:.2,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  try{
    await assert.rejects(()=>runtime.save({environment:'real',apiKey:'FixtureKey',apiSecret:'FixtureSecret'}),/API Key no tiene permiso de trading Spot/);
    assert.equal(runtime.credentials('real'),undefined);
    await assert.rejects(()=>engine.create(config,randomUUID()),/API Key no tiene permiso de trading Spot/);assert.equal(store.bots().length,0);
    enabled=true;const scheduled=await engine.create({...config,scheduledLocal:'2030-01-15T10:00'},randomUUID());
    enabled=false;now=Date.parse(scheduled.scheduledAt!);await engine.runScheduled();
    assert.equal(store.bot(scheduled.id).status,'ERROR');assert.equal(store.bot(scheduled.id).entrySubmitted,false);assert.match(store.bot(scheduled.id).error!,/API Key no tiene permiso de trading Spot/);assert.equal(sent,0);
  }finally{runtime.stop();engine.stop();store.close();}
});
