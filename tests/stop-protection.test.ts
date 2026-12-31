import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BinanceError } from '../server/binance';
import { Demo, demoSymbols } from '../server/demo';
import { Engine } from '../server/engine';
import { ProtectionOrders, protectionState } from '../server/protection-orders';
import { readProtectionPeak } from '../server/protection-peaks';
import { Store } from '../server/store';
import { coinProtectionKey, nextProtectionTier, reachedTier, STOP_PROFILES_KEY, STOP_PROTECTION_TIER_COUNT, stopProtectionProfileSchema, type ProtectionTier } from '../shared/stop-protection';
import type { Bot, BotConfig, RobotPreset } from '../shared/types';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import { simulateBacktestDay } from '../server/backtest';
import { parseExecutionReport } from '../server/execution-report';
import { robotIssues } from '../shared/robot-issues';
import { removeStoppedTracking } from '../server/history';
import { applyVersionedPositions, versionedPositionsPath } from '../src/StopProtection';

const symbol='SOLUSDT';
const info=demoSymbols.find(item=>item.symbol===symbol)!;
const config:BotConfig={symbol,capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:2,sellPercent:100,partialConfirmed:false};
const tier1:ProtectionTier={rise:1,mode:'stop',gain:.4,fallback:{mode:'trailing',percent:.5}};
const tier2:ProtectionTier={rise:2,mode:'stop',gain:1};
const profile=(...tiers:ProtectionTier[])=>stopProtectionProfileSchema.parse({id:randomUUID(),name:'Normal',tiers:[...tiers,...Array(STOP_PROTECTION_TIER_COUNT-tiers.length).fill(null)]});

async function archivedFixture(){
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),selectedProfile=profile(tier1);
  store.set('demo-price-'+symbol,'100');
  const run=await engine.create({...config,stopProtection:selectedProfile},randomUUID());
  await gateway.inject(run.entryClientId,'filled');await engine.reconcile();
  const protectedRun=store.bot(run.id);
  await engine.pauseProtection(run.id);
  await gateway.inject(protectedRun.exitClientId,'sell-partial');
  await gateway.cancel(symbol,protectedRun.exitClientId);await engine.reconcile();
  const archived=store.bot(run.id);
  removeStoppedTracking(store,run.id);
  return {store,gateway,engine,archived,input:{symbol,buyOrderId:archived.entryOrder!.orderId,initialStop:'97',profile:selectedProfile}};
}

for(const soldWhileArchived of [false,true])test(`a paused purchase can be removed with an open stop and ${soldWhileArchived?'cannot be re-added after the sale':'can link the same stop again'}`,async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  try{
    store.set('demo-price-'+symbol,'100');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'archived-manual-buy'});
    await gateway.inject(buy.clientOrderId,'filled');
    const input={symbol,buyOrderId:buy.orderId,initialStop:'97',profile:profile(tier1)};
    const position=await engine.addManualProtection(input);
    const stopId=position.exitOrder!.orderId;
    assert.throws(()=>removeStoppedTracking(store,position.id),/Solo puedes/);
    await engine.pauseProtection(position.id);
    removeStoppedTracking(store,position.id);
    assert.deepEqual(store.liveBots(),[]);
    assert.equal(store.trackingRemoved(position.id),true);
    assert.deepEqual((await gateway.openOrders(symbol)).map(order=>order.orderId),[stopId]);
    const choices=await engine.protectionChoices(symbol);
    assert.equal(choices.buys[0].tracking,'archived');
    assert.equal(choices.buys[0].archivedExitId,stopId);
    await assert.rejects(engine.addManualProtection(input),/Selecciona la venta que sigue abierta/);
    const link={symbol,buyOrderId:buy.orderId,existingExitId:stopId,profile:profile(tier2)};
    if(soldWhileArchived){
      await gateway.inject(position.exitClientId,'sell');
      await assert.rejects(engine.addManualProtection(link),/cantidad pendiente/);
      assert.deepEqual(await gateway.openOrders(symbol),[]);
      return;
    }
    const restored=await engine.addManualProtection(link);
    assert.notEqual(restored.id,position.id);
    assert.equal(restored.restoredTrackingFrom,position.id);
    assert.equal(restored.exitOrder?.orderId,stopId);
    assert.equal(restored.stopProtection?.reached,-1);
    assert.ok(restored.stopProtection?.peakHistoryThrough);
    assert.deepEqual((await gateway.openOrders(symbol)).map(order=>order.orderId),[stopId]);
  }finally{store.close();}
});

test('reincorporating an archived robot buy keeps its partial sale and protects the remainder once',async()=>{
  const {store,gateway,engine,archived,input}=await archivedFixture();
  try{
    assert.equal((await engine.protectionChoices(symbol)).buys[0].tracking,'archived');
    assert.equal((await gateway.openOrders(symbol)).length,0);
    const [first,repeat]=await Promise.allSettled([engine.addManualProtection(input),engine.addManualProtection(input)]);
    assert.equal(first.status,'fulfilled');
    assert.equal(repeat.status,'rejected');
    if(first.status!=='fulfilled'||repeat.status!=='rejected')assert.fail('Expected exactly one new protection');
    assert.match(String(repeat.reason),/ya está en seguimiento/);
    const restored=first.value;
    assert.equal(restored.restoredTrackingFrom,archived.id);
    assert.notEqual(restored.id,archived.id);
    assert.equal(restored.manualPosition,true);
    assert.equal(restored.exitOrder?.origQty,'0.48');
    assert.deepEqual(restored.exitOrderHistory,[archived.exitOrder]);
    assert.equal(store.trackingRemoved(archived.id),true);
    assert.deepEqual(store.liveBots().map(bot=>bot.id),[restored.id]);
    assert.equal((await gateway.openOrders(symbol)).length,1);
    await gateway.inject(restored.exitClientId,'sell');await engine.reconcile();
    assert.equal(store.bot(restored.id).status,'COMPLETED');
    assert.equal((await engine.protectionChoices(symbol)).buys[0].tracking,'finished');
    await assert.rejects(engine.addManualProtection(input),/ejecución finalizada/);
  }finally{store.close();}
});

test('reincorporation cannot create a stop for an archived buy sold separately',async()=>{
  const {store,gateway,engine,archived,input}=await archivedFixture();
  try{
    await gateway.place({symbol,side:'SELL',type:'MARKET',quantity:'0.48',newClientOrderId:'external-after-archive'});
    await assert.rejects(engine.addManualProtection(input),/ventas posteriores.*no se pueden atribuir/);
    assert.deepEqual(store.liveBots(),[]);
    assert.equal(store.trackingRemoved(archived.id),true);
    assert.equal((await gateway.openOrders(symbol)).length,0);
  }finally{store.close();}
});

test('an existing manual stop can adopt explicitly accepted rounding dust without sending another sell',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  const lotInfo={...info,filters:info.filters.map(f=>f.filterType==='LOT_SIZE'?{...f,minQty:'0.01',stepSize:'0.01'}:f)};
  gateway.symbolInfo=async()=>lotInfo;
  try{
    store.set('demo-price-'+symbol,'42.67');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'10.43',newClientOrderId:'rounding-buy'});
    await gateway.inject(buy.clientOrderId,'filled');
    const stop=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'10.42',stopPrice:'42.39',newClientOrderId:'existing-manual-stop'});
    store.set('demo-price-'+symbol,'43.26');
    const account=gateway.account.bind(gateway);
    gateway.account=async()=>{const result=await account();const base=result.balances.find(b=>b.asset===info.baseAsset)!;base.free=String(Number(base.free)+.00043);return result;};
    let sales=0,cancels=0;
    const place=gateway.place.bind(gateway),cancel=gateway.cancel.bind(gateway);
    gateway.place=async params=>{if(params.side==='SELL')sales++;return place(params);};
    gateway.cancel=async(...args)=>{cancels++;return cancel(...args);};
    const input={symbol,buyOrderId:buy.orderId,existingExitId:stop.orderId,profile:profile(tier1)};
    const choices=await engine.protectionChoices(symbol);assert.equal(choices.buys[0].netQuantity,'10.41957');
    await assert.rejects(engine.addManualProtection(input),/Aceptar la cantidad/);
    assert.equal(sales,0);assert.equal(cancels,0);assert.equal(store.claimedBuy('demo',symbol,buy.orderId),false);
    const bot=await engine.addManualProtection({...input,acceptExistingQuantity:true});
    assert.equal(bot.exitOrder?.orderId,stop.orderId);assert.equal(bot.exitOrder?.origQty,'10.42');assert.equal(bot.sellableQty,'10.42');
    assert.equal(bot.manualProtectionAllocation?.extraQty,'0.00043');assert.equal(bot.averageBuyPrice,'42.67');
    assert.equal(Number(bot.buyCost),445.0481+.00043*42.67);
    assert.equal(sales,0);assert.equal(cancels,0);
    const orders=new ProtectionOrders(store,()=>gateway,Date.now);
    store.set('demo-price-'+symbol,'44');
    await orders.step(bot,'44','44',Date.now()+5000,async()=>lotInfo,async()=>'44');
    const raised=store.bot(bot.id);
    assert.equal(raised.exitOrder?.origQty,'10.42');assert.equal(raised.exitOrder?.stopPrice,'42.85');
    assert.equal(sales,1);assert.equal(cancels,1);
  }finally{store.close();}
});

test('accepting an existing quantity does not permit a larger position or an unconfirmed locked balance',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  const lotInfo={...info,filters:info.filters.map(f=>f.filterType==='LOT_SIZE'?{...f,minQty:'0.01',stepSize:'0.01'}:f)};
  gateway.symbolInfo=async()=>lotInfo;
  try{
    store.set('demo-price-'+symbol,'42.67');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'10.43',newClientOrderId:'mismatch-buy'});
    await gateway.inject(buy.clientOrderId,'filled');
    const stop=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'10.44',stopPrice:'40',newClientOrderId:'oversized-stop'});
    const input={symbol,buyOrderId:buy.orderId,existingExitId:stop.orderId,profile:profile(tier1),acceptExistingQuantity:true};
    await assert.rejects(engine.addManualProtection(input),/cantidad bruta pendiente/);
    await gateway.cancel(symbol,stop.clientOrderId);
    const compatible=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'10.42',stopPrice:'40',newClientOrderId:'unlocked-stop'});
    const account=gateway.account.bind(gateway);
    gateway.account=async()=>{const result=await account();result.balances.find(b=>b.asset===info.baseAsset)!.locked='0';return result;};
    await assert.rejects(engine.addManualProtection({...input,existingExitId:compatible.orderId}),/saldo bloqueado/);
    assert.equal(store.claimedBuy('demo',symbol,buy.orderId),false);
  }finally{store.close();}
});

for(const rejected of [false,true])test(`explicit fixed replacement ${rejected?'keeps the original when cancellation fails':'uses the compatible net quantity'}`,async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  gateway.symbolInfo=async()=>({...info,filters:info.filters.map(f=>f.filterType==='LOT_SIZE'?{...f,minQty:'0.01',stepSize:'0.01'}:f)});
  try{
    store.set('demo-price-'+symbol,'42.67');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'10.43',newClientOrderId:'replace-manual-buy'});
    await gateway.inject(buy.clientOrderId,'filled');
    const stop=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'10.43',stopPrice:'40',newClientOrderId:'replace-old-stop'});
    const account=gateway.account.bind(gateway);
    gateway.account=async()=>{
      const result=await account(),base=result.balances.find(b=>b.asset===info.baseAsset)!;
      base.free=String(Number(base.free)+0.02);
      return result;
    };
    const replace=gateway.replaceExit.bind(gateway);
    let attempts=0;
    gateway.replaceExit=async(...args)=>{
      attempts++;
      return rejected?{cancelResult:'FAILURE',newOrderResult:'NOT_ATTEMPTED'}:replace(...args);
    };
    const input={symbol,buyOrderId:buy.orderId,existingExitId:stop.orderId,initialStop:'41',profile:profile(tier1)};
    await assert.rejects(engine.addManualProtection(input),/Aceptar la cantidad/);
    await assert.rejects(engine.addManualProtection({...input,replaceExistingExit:true,initialStop:'43'}),/por debajo del precio actual/);
    assert.equal(attempts,0);
    const result=await engine.addManualProtection({...input,replaceExistingExit:true});
    assert.equal(attempts,1);
    assert.equal(result.sellableQty,'10.41957');
    assert.equal(result.manualProtectionAllocation,undefined);
    if(rejected){
      assert.equal(result.exitOrder?.orderId,stop.orderId);
      assert.equal(result.exitOrder?.status,'NEW');
      assert.match(result.error??'',/conservó el stop anterior/);
    }else{
      assert.equal(result.exitOrder?.origQty,'10.41');
      assert.equal(result.exitOrder?.stopPrice,'41');
      assert.equal(result.exitOrderHistory?.[0].status,'CANCELED');
    }
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('manual percentage stop uses the confirmed purchase and rejects levels at or above the latest market',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
  try{
    store.set('demo-price-'+symbol,'100');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'manual-percent-buy'});
    await gateway.inject(buy.clientOrderId,'filled');
    store.set('demo-price-'+symbol,'98');
    const input={symbol,buyOrderId:buy.orderId,profile:profile(tier1)};
    let sales=0;const place=gateway.place.bind(gateway);
    gateway.place=async params=>{if(params.side==='SELL')sales++;return place(params);};
    for(const initialStopPercent of [-1,-2])await assert.rejects(engine.addManualProtection({...input,initialStopPercent}),/por debajo del precio actual/);
    await assert.rejects(engine.addManualProtection({...input,initialStopPercent:-100}),/mayor/);
    await assert.rejects(engine.addManualProtection({...input,initialStopPercent:-3,initialStop:'97'}),/precio o porcentaje/);
    assert.equal(sales,0);assert.equal(store.claimedBuy('demo',symbol,buy.orderId),false);
    const bot=await engine.addManualProtection({...input,initialStopPercent:-3});
    assert.equal(bot.averageBuyPrice,'100');assert.equal(bot.exitOrder?.stopPrice,'97');assert.equal(sales,1);
    await gateway.cancel(symbol,bot.exitClientId);
    store.set('demo-price-'+symbol,'96');
    await assert.rejects(engine.resumeProtection(bot.id,{initialStopPercent:-3}),/por debajo del precio actual/);
    assert.equal(sales,1);
    const resumed=await engine.resumeProtection(bot.id,{initialStopPercent:-5});
    assert.equal(resumed.exitOrder?.stopPrice,'95');assert.equal(sales,2);
  }finally{store.close();}
});

async function fixture(tiers=[tier1,tier2]){
  const store=new Store(':memory:');
  const gateway=new Demo(store);
  let now=Date.now();
  store.set('demo-price-'+symbol,'100');
  const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'buy'});
  await gateway.inject(buy.clientOrderId,'filled');
  const engine=new Engine(store,gateway,()=>now);
  const bot=await engine.addManualProtection({symbol,buyOrderId:buy.orderId,initialStop:'98',profile:profile(...tiers)});
  const orders=new ProtectionOrders(store,()=>gateway,()=>now);
  async function tick(current:string,high=current){
    now+=5000;
    store.set('demo-price-'+symbol,current);
    const currentBot=store.bot(bot.id);
    await orders.step(currentBot,current,high,now,async()=>info,async()=>current);
    return store.bot(bot.id);
  }
  return {store,gateway,engine,bot,orders,tick,buy,clock:()=>now,advance:(ms:number)=>{now+=ms;}};
}

test('tranche activity records confirmed stops, percentage levels in both directions and realized P/L',async()=>{
  const {store,gateway,engine,tick}=await fixture();
  try{
    const activity=store.protectionActivity;
    assert.equal(activity.snapshot().stepPercent,5);
    await tick('100');
    await tick('105');
    await tick('110');
    await tick('109.99');
    const open=await tick('105');
    assert.deepEqual(activity.snapshot().entries.filter(entry=>entry.kind==='price').map(entry=>[entry.level,entry.direction]),
      [['5','down'],['10','up'],['5','up']]);
    const tiers=activity.snapshot().entries.filter(entry=>entry.kind==='tier');
    assert.equal(tiers.length,1);
    assert.equal(tiers[0].tier,2);
    assert.equal(tiers[0].stopPrice,'101');
    await gateway.inject(open.exitClientId,'sell');
    await engine.reconcile();
    const completed=store.bot(open.id);
    const [sale]=activity.snapshot().entries;
    assert.equal(sale.kind,'sale');
    if(sale.kind==='sale'){
      assert.equal(sale.pnl,completed.realizedPnl);
      assert.equal(sale.percent,completed.realizedPercent);
      assert.equal(sale.at,Date.parse(completed.finishedAt!));
    }
  }finally{store.close();}
});

test('editing the alert step resets the baseline and retains only the last 20 alerts',async()=>{
  const {store,tick}=await fixture();
  try{
    const activity=store.protectionActivity;
    await tick('100');
    activity.setStep(1);
    await tick('110');
    assert.equal(activity.snapshot().entries.some(entry=>entry.kind==='price'),false);
    await tick('140');
    const snapshot=activity.snapshot();
    assert.equal(snapshot.stepPercent,1);
    assert.equal(snapshot.entries.length,20);
    assert.deepEqual(snapshot.entries.map(entry=>entry.kind==='price'&&entry.level),Array.from({length:20},(_,index)=>String(40-index)));
    await tick('139.99');
    assert.equal(activity.snapshot().entries[0].id,snapshot.entries[0].id);
  }finally{store.close();}
});

test('editing the next tier saves an independent coin profile without replacing the live order',async()=>{
  const {store,engine,gateway,bot,tick}=await fixture();
  try{
    const first=await tick('101.2'),original=first.config.stopProtection!;
    store.set(STOP_PROFILES_KEY,[original]);
    const invalid=structuredClone(original);
    invalid.tiers[0]={rise:1,mode:'stop',gain:0.5};
    await assert.rejects(engine.setPositionProtectionProfile(bot.id,invalid),/tramo 1 ya fue alcanzado/);
    const draft=structuredClone(original);
    draft.tiers[1]={rise:3,mode:'stop',gain:1.2};
    const saved=await engine.setPositionProtectionProfile(bot.id,draft);
    assert.equal(saved.exitOrder?.orderId,first.exitOrder?.orderId);
    assert.equal(nextProtectionTier(saved)?.tier.rise,3);
    assert.equal((await gateway.openOrders(symbol)).length,1);
    assert.notEqual(saved.config.stopProtection?.id,original.id);
    assert.deepEqual(store.get(STOP_PROFILES_KEY),[original]);
    assert.deepEqual(store.get(coinProtectionKey('demo',symbol)),saved.config.stopProtection);
    await assert.rejects(engine.setPositionProtectionProfile(bot.id,draft),/Los tramos cambiaron/);
    assert.equal((await tick('102.9')).exitOrder?.orderId,first.exitOrder?.orderId);
    assert.equal((await tick('103.2')).exitOrder?.stopPrice,'101.2');
    const future=await engine.create({...config,stopProtection:original},randomUUID());
    assert.deepEqual(future.config.stopProtection,saved.config.stopProtection);
    const different=await engine.create({...config,symbol:'ETHUSDT',stopProtection:original},randomUUID());
    assert.deepEqual(different.config.stopProtection,original);
  }finally{store.close();}
});

test('selecting a saved profile maps the historical peak and waits for the next tier',async()=>{
  const {store,engine,gateway,bot,tick,orders,clock}=await fixture();
  try{
    await tick('102.2');
    const before=await tick('101.5');
    const savedProfile=profile(
      {rise:.5,mode:'stop',gain:.3},{rise:1.5,mode:'stop',gain:.8},
      {rise:2,mode:'stop',gain:1.5},{rise:3,mode:'stop',gain:2.4},
    );
    store.set(STOP_PROFILES_KEY,[savedProfile]);
    const selection={profileId:savedProfile.id,expectedProfileId:before.config.stopProtection!.id};
    const changed=await engine.selectPositionProtectionProfile(bot.id,selection);
    assert.deepEqual(changed.exitOrder,before.exitOrder);
    assert.deepEqual(changed.exitParams,before.exitParams);
    assert.equal(changed.stopProtection?.reached,2);
    assert.equal(changed.stopProtection?.applied,-1);
    assert.equal(nextProtectionTier(changed)?.tier.rise,3);
    assert.deepEqual(changed.config.stopProtection?.tiers,savedProfile.tiers);
    assert.deepEqual(store.get(STOP_PROFILES_KEY),[savedProfile]);
    assert.equal(store.get(coinProtectionKey('demo',symbol)),undefined);
    assert.equal(orders.recordPeak(changed,'104',clock()-1,'history'),false);
    assert.equal(changed.stopProtection?.reached,2);
    await assert.rejects(engine.selectPositionProtectionProfile(bot.id,selection),/Los tramos cambiaron/);
    assert.equal((await tick('102.9')).exitOrder?.orderId,before.exitOrder?.orderId);
    const next=await tick('103.2');
    assert.notEqual(next.exitOrder?.orderId,before.exitOrder?.orderId);
    assert.equal(next.exitOrder?.stopPrice,'102.4');
    assert.equal(next.stopProtection?.applied,3);
    assert.equal(next.stopProtection?.profileSwitchTier,undefined);
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('selecting a profile preserves the live trailing order and skips a weaker tier',async()=>{
  const {store,engine,gateway,bot,tick}=await fixture([{rise:5,mode:'trailing',percent:1}]);
  try{
    const trailing=await tick('105.5');
    assert.equal(trailing.exitOrder?.trailingDelta,100);
    assert.equal(trailing.stopProtection?.trailingPeak?.orderId,trailing.exitOrder?.orderId);
    assert.equal(trailing.stopProtection?.trailingPeak?.high,'105.5');
    const savedProfile=profile(
      {rise:4,mode:'stop',gain:3.5},{rise:6,mode:'stop',gain:4},{rise:8,mode:'stop',gain:7.5},
    );
    store.set(STOP_PROFILES_KEY,[savedProfile]);
    const changed=await engine.selectPositionProtectionProfile(bot.id,{profileId:savedProfile.id,expectedProfileId:trailing.config.stopProtection!.id});
    assert.deepEqual(changed.exitOrder,trailing.exitOrder);
    assert.equal(changed.stopProtection?.high,trailing.stopProtection?.high);
    assert.deepEqual(changed.stopProtection?.trailingPeak,trailing.stopProtection?.trailingPeak);
    assert.equal(changed.stopProtection?.reached,0);
    assert.equal(nextProtectionTier(changed)?.tier.rise,6);
    assert.equal((await tick('106.1')).exitOrder?.orderId,trailing.exitOrder?.orderId);
    const upgraded=await tick('108.1');
    assert.equal(upgraded.exitOrder?.stopPrice,'107.5');
    assert.equal(upgraded.stopProtection?.applied,2);
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('profile selection requires a configured profile and settled protection',async()=>{
  const {store,engine,bot}=await fixture();
  try{
    const savedProfile=profile(tier2);
    const selection={profileId:savedProfile.id,expectedProfileId:bot.config.stopProtection!.id};
    await assert.rejects(engine.selectPositionProtectionProfile(bot.id,selection),/perfil de tramos ya no está disponible/);
    store.set(STOP_PROFILES_KEY,[savedProfile]);
    const pending=store.bot(bot.id);
    pending.stopProtection!.recovering=true;
    store.save(pending);
    await assert.rejects(engine.selectPositionProtectionProfile(bot.id,selection),/Espera a que se confirme/);
    assert.deepEqual(store.bot(bot.id).exitOrder,bot.exitOrder);
  }finally{store.close();}
});

test('a manual stop can be edited and only a higher configured stop replaces it',async()=>{
  const {store,gateway,engine,bot,tick}=await fixture([
    {rise:5,mode:'stop',gain:2.5},{rise:6,mode:'stop',gain:2.8},{rise:7,mode:'stop',gain:3},{rise:8,mode:'stop',gain:3.5},
  ]);
  try{
    const first=await tick('105.5');
    assert.equal(first.exitOrder?.stopPrice,'102.5');
    await assert.rejects(engine.setManualProtectionStop(bot.id,{exitOrderId:first.exitOrder!.orderId,stopPercent:5.5}),/por debajo del precio actual/);
    const lowered=await engine.setManualProtectionStop(bot.id,{exitOrderId:first.exitOrder!.orderId,stopPercent:1.5});
    assert.equal(lowered.exitOrder?.stopPrice,'101.5');
    assert.equal(lowered.stopProtection?.manualStopTier,0);
    await assert.rejects(engine.setManualProtectionStop(bot.id,{exitOrderId:first.exitOrder!.orderId,stopPercent:3}),/La protección cambió/);
    const raised=await engine.setManualProtectionStop(bot.id,{exitOrderId:lowered.exitOrder!.orderId,stopPercent:3});
    assert.equal(raised.exitOrder?.origQty,first.exitOrder?.origQty);
    assert.equal(raised.exitOrder?.stopPrice,'103');
    assert.equal((await tick('105.9')).exitOrder?.orderId,raised.exitOrder?.orderId);
    const weaker=await tick('106.1');
    assert.equal(weaker.stopProtection?.reached,1);
    assert.equal(weaker.stopProtection?.manualStopTier,0);
    assert.equal(weaker.exitOrder?.orderId,raised.exitOrder?.orderId);
    const equal=await tick('107.1');
    assert.equal(equal.stopProtection?.reached,2);
    assert.equal(equal.stopProtection?.manualStopTier,0);
    assert.equal(equal.exitOrder?.orderId,raised.exitOrder?.orderId);
    const next=await tick('108.1');
    assert.equal(next.stopProtection?.manualStopTier,undefined);
    assert.equal(next.stopProtection?.applied,3);
    assert.equal(next.exitOrder?.stopPrice,'103.5');
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('an uncertain manual replacement becomes personalized only after exchange confirmation',async()=>{
  const {store,gateway,engine,bot,tick}=await fixture();
  try{
    store.set('demo-price-'+symbol,'100.9');
    const replace=gateway.replaceExit.bind(gateway);
    gateway.replaceExit=async(...args)=>{await replace(...args);throw new Error('Respuesta perdida');};
    const pending=await engine.setManualProtectionStop(bot.id,{exitOrderId:bot.exitOrder!.orderId,stopPercent:-1});
    assert.equal(pending.exitOrder?.stopPrice,'98');
    assert.equal(pending.stopProtection?.manualStopTier,undefined);
    assert.equal(pending.stopProtection?.pending?.manualStopTier,-1);
    const confirmed=await tick('100.9');
    assert.equal(confirmed.stopProtection?.pending,undefined);
    assert.equal(confirmed.stopProtection?.manualStopTier,-1);
    assert.equal(confirmed.exitOrder?.stopPrice,'99');
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('custom trailing survives an equivalent tier and accepts a higher projected floor',async()=>{
  const {store,gateway,engine,bot,tick}=await fixture([
    {rise:5,mode:'stop',gain:2.5},{rise:6,mode:'trailing',percent:1.5},{rise:7,mode:'trailing',percent:1},
  ]);
  try{
    const first=await tick('105.5'),exitOrderId=first.exitOrder!.orderId;
    await assert.rejects(engine.setManualProtectionStop(bot.id,{exitOrderId,mode:'trailing',trailingPercent:0.01}),/Trailing SELL debe estar entre/);
    assert.equal((await gateway.openOrders(symbol))[0].orderId,exitOrderId);
    const trail=await engine.setManualProtectionStop(bot.id,{exitOrderId,mode:'trailing',trailingPercent:1});
    assert.equal(trail.exitOrder?.trailingDelta,100);
    assert.equal(trail.exitOrder?.stopPrice,undefined);
    const wider=await engine.setManualProtectionStop(bot.id,{exitOrderId:trail.exitOrder!.orderId,mode:'trailing',trailingPercent:1.5});
    assert.equal(wider.exitOrder?.trailingDelta,150);
    const fixed=await engine.setManualProtectionStop(bot.id,{exitOrderId:wider.exitOrder!.orderId,mode:'stop',stopPercent:3});
    assert.equal(fixed.exitOrder?.stopPrice,'103');
    assert.equal(fixed.exitOrder?.trailingDelta,undefined);
    const last=await engine.setManualProtectionStop(bot.id,{exitOrderId:fixed.exitOrder!.orderId,mode:'trailing',trailingPercent:1.5});
    assert.equal((await tick('105.9')).exitOrder?.orderId,last.exitOrder?.orderId);
    const next=await tick('106.1');
    assert.equal(next.exitOrder?.orderId,last.exitOrder?.orderId);
    assert.equal(next.stopProtection?.manualStopTier,0);
    assert.equal(next.stopProtection?.applied,0);
    const stronger=await tick('107.1');
    assert.equal(stronger.stopProtection?.manualStopTier,undefined);
    assert.equal(stronger.stopProtection?.applied,2);
    assert.equal(stronger.exitOrder?.trailingDelta,100);
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('recovery keeps a valid manual stop above the reached target',async()=>{
  const {store,gateway,engine,bot,tick}=await fixture([
    {rise:2,mode:'stop',gain:0.5},{rise:3,mode:'stop',gain:1.5},
  ]);
  try{
    await tick('101.5');
    const manual=await engine.setManualProtectionStop(bot.id,{exitOrderId:bot.exitOrder!.orderId,stopPercent:1});
    await gateway.cancel(symbol,manual.exitClientId);
    await engine.reconcile();
    const recovered=await tick('102.1');
    assert.equal(recovered.stopProtection?.reached,0);
    assert.equal(recovered.stopProtection?.manualStopTier,-1);
    assert.equal(recovered.exitOrder?.stopPrice,'101');
    assert.equal((await gateway.openOrders(symbol)).length,1);
    const raised=await tick('103.1');
    assert.equal(raised.exitOrder?.stopPrice,'101.5');
  }finally{store.close();}
});

test('a weaker tier cannot use a market fallback to override a manual stop',async()=>{
  const {store,engine,bot,tick}=await fixture([{rise:2,mode:'stop',gain:0.5,fallback:{mode:'market'}}]);
  try{
    await tick('101.5');
    const manual=await engine.setManualProtectionStop(bot.id,{exitOrderId:bot.exitOrder!.orderId,stopPercent:1});
    const reached=await tick('100.4','102.1');
    assert.equal(reached.stopProtection?.reached,0);
    assert.equal(reached.exitOrder?.orderId,manual.exitOrder?.orderId);
    assert.equal(reached.exitOrder?.stopPrice,'101');
  }finally{store.close();}
});

test('an archived buy linked to a higher fixed stop skips a weaker tier and its trailing fallback',async()=>{
  const tiers:ProtectionTier[]=[
    {rise:6,mode:'stop',gain:3,fallback:{mode:'trailing',percent:0.5}},
    {rise:8,mode:'stop',gain:4.5},
  ];
  const {store,gateway,engine,bot,orders,buy,clock,advance}=await fixture(tiers);
  try{
    await engine.pauseProtection(bot.id);
    await gateway.cancel(symbol,bot.exitClientId);
    removeStoppedTracking(store,bot.id);
    store.set('demo-price-'+symbol,'105');
    const existing=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:bot.exitOrder!.origQty,stopPrice:'104',newClientOrderId:'existing-higher-stop'});
    const restored=await engine.addManualProtection({symbol,buyOrderId:buy.orderId,existingExitId:existing.orderId,profile:profile(...tiers)});
    const replace=gateway.replaceExit.bind(gateway);
    let replacements=0;
    gateway.replaceExit=async(...args)=>{replacements++;return replace(...args);};
    advance(5000);
    store.set('demo-price-'+symbol,'106.3');
    await orders.step(restored,'106.3','106.3',clock(),async()=>info,async()=>'106.3');
    const kept=store.bot(restored.id);
    assert.equal(kept.stopProtection?.reached,0);
    assert.equal(kept.stopProtection?.fallback,false);
    assert.equal(kept.exitOrder?.orderId,existing.orderId);
    assert.equal(replacements,0);
    advance(5000);
    store.set('demo-price-'+symbol,'108.1');
    await orders.step(kept,'108.1','108.1',clock(),async()=>info,async()=>'108.1');
    assert.equal(store.bot(restored.id).exitOrder?.stopPrice,'104.5');
    assert.equal(replacements,1);
  }finally{store.close();}
});

for(const canceled of [false,true])test(`a lower fixed tier ignores its trailing fallback while the manual stop is ${canceled?'being restored':'active'}`,async()=>{
  const {store,gateway,engine,bot,tick}=await fixture([
    {rise:2,mode:'stop',gain:0.4,fallback:{mode:'trailing',percent:0.5}},
    {rise:3,mode:'stop',gain:1.5},
  ]);
  try{
    await tick('101');
    const manual=await engine.setManualProtectionStop(bot.id,{exitOrderId:bot.exitOrder!.orderId,stopPercent:0.6});
    if(canceled){await gateway.cancel(symbol,manual.exitClientId);await engine.reconcile();}
    const reached=await tick('102.1');
    assert.equal(reached.stopProtection?.reached,0);
    assert.equal(reached.stopProtection?.manualStopTier,-1);
    assert.equal(reached.stopProtection?.fallback,false);
    assert.equal(reached.exitOrder?.stopPrice,'100.6');
    assert.equal(reached.exitOrder?.trailingDelta,undefined);
    if(!canceled)assert.equal(reached.exitOrder?.orderId,manual.exitOrder?.orderId);
    const stronger=await tick('103.1');
    assert.equal(stronger.exitOrder?.stopPrice,'101.5');
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('the exchange clock keeps a short out-of-order peak without trading at that stale price',async()=>{
  const {store,gateway,engine,bot,advance,clock}=await fixture();
  try{
    Object.assign(gateway,{marketNow:()=>clock()+18_000,prices:async()=>[]});
    advance(30_000);
    store.set('demo-price-'+symbol,'101.2');
    engine.pollStopProtection();
    engine.observeMarketTrade(symbol,'101.2',clock()+18_000);
    engine.observeMarketTrade(symbol,'102.3',clock()+17_950);
    await new Promise<void>(resolve=>setImmediate(resolve));
    advance(300);
    engine.pollStopProtection();
    await new Promise<void>(resolve=>setImmediate(resolve));
    const result=store.bot(bot.id);
    assert.equal(result.price,'101.2');
    assert.equal(result.stopProtection?.peakPrice,'102.3');
    assert.equal(result.stopProtection?.reached,1);
    assert.equal(result.stopProtection?.applied,1);
    assert.equal(result.exitOrder?.stopPrice,'101');
  }finally{store.close();}
});

test('completed Binance candles recover a missed peak once and apply its stop on a current quote',async()=>{
  const {store,gateway,engine,bot,advance,tick}=await fixture();
  let calls=0;
  const boughtAt=bot.entryOrder!.updateTime!;
  try{
    Object.assign(gateway,{prices:async()=>[],highPrices:async (_symbol:string,from:number,to:number,interval:string)=>{
      calls++;
      assert.ok(from>=boughtAt);
      const step=interval==='1h'?3600000:interval==='1m'?60000:1000;
      return Array.from({length:(to-from)/step},(_,i)=>({time:from+i*step,high:'102.3'}));
    }});
    advance(90_000);
    engine.pollStopProtection();
    await new Promise<void>(resolve=>setImmediate(resolve));
    const recovered=store.bot(bot.id);
    assert.equal(recovered.stopProtection?.reached,1);
    assert.equal(recovered.stopProtection?.reachedViaHistory,true);
    assert.ok(recovered.stopProtection?.peakHistoryThrough);
    assert.equal(recovered.exitOrder?.stopPrice,'98');
    const requested=calls;
    advance(60_000);
    engine.pollStopProtection();
    assert.equal(calls,requested);
    const protectedBot=await tick('101.2');
    assert.equal(protectedBot.stopProtection?.applied,1);
    assert.equal(protectedBot.exitOrder?.stopPrice,'101');
  }finally{store.close();}
});

test('a historical peak cannot trigger a market fallback after the stop was crossed',async()=>{
  const {store,orders,bot,tick,advance,clock}=await fixture([{...tier1,fallback:{mode:'market'}}]);
  try{
    assert.equal(orders.recordPeak(bot,'102',bot.entryOrder!.updateTime!-1,'live'),false);
    advance(2000);
    assert.ok(orders.recordPeak(bot,'102',clock(),'history'));
    store.save(bot);
    const result=await tick('100.3');
    assert.equal(result.stopProtection?.reached,0);
    assert.equal(result.stopProtection?.applied,-1);
    assert.equal(result.exitOrder?.stopPrice,'98');
  }finally{store.close();}
});

test('peak history uses seconds around complete minutes and rejects a missing candle',async()=>{
  const ranges:unknown[]=[];
  const peak=await readProtectionPeak(58_000,121_000,async(from,to,interval)=>{
    ranges.push([from,to,interval]);
    const step=interval==='1s'?1000:60000;
    return Array.from({length:(to-from)/step},(_,i)=>({time:from+i*step,high:interval==='1m'?'103':'100'}));
  });
  assert.deepEqual(ranges,[[58_000,60_000,'1s'],[60_000,120_000,'1m'],[120_000,121_000,'1s']]);
  assert.deepEqual(peak,{time:60_000,high:'103'});
  await assert.rejects(readProtectionPeak(58_000,60_000,async()=>[{time:59_000,high:'103'}]),/Historial incompleto/);
});

test('complete Binance fill reports survive a restart and remove the order and fill waits before the first stop',async()=>{
  const store=new Store(':memory:');
  const gateway=new Demo(store);
  try{
    store.set('demo-price-'+symbol,'100');
    const engine=new Engine(store,gateway);
    const run=await engine.create(config,randomUUID());
    await gateway.inject(run.entryClientId,'filled');
    const buy=(await gateway.order(symbol,run.entryClientId))!;
    const [fill]=await gateway.fills(symbol,buy.orderId);
    const raw={e:'executionReport',s:symbol,c:buy.clientOrderId,S:'BUY',o:buy.type,X:'FILLED',i:buy.orderId,q:buy.origQty,
      z:buy.executedQty,Z:buy.cummulativeQuoteQty,T:fill.time,O:buy.time,x:'TRADE',t:fill.id,l:fill.qty,L:fill.price,
      Y:fill.quoteQty,n:fill.commission,N:fill.commissionAsset};
    const report=parseExecutionReport(raw)!;
    assert.equal(report.fill.commission,fill.commission);
    engine.recordExecutionReport(report);
    engine.recordExecutionReport(report);
    const lookup=gateway.order.bind(gateway);
    gateway.order=async (pair,clientId,id)=>{
      if(clientId===run.entryClientId)throw new Error('BUY lookup offline');
      return lookup(pair,clientId,id);
    };
    gateway.fills=async()=>{throw new Error('Fills endpoint offline');};
    await new Engine(store,gateway).reconcile();
    const protectedRun=store.bot(run.id);
    assert.equal(protectedRun.exitOrder?.status,'NEW');
    assert.equal(protectedRun.averageBuyPrice,'100');
    assert.ok(Number(protectedRun.exitOrder?.origQty)<Number(buy.executedQty));
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('manual position uses confirmed buy fills, skips intermediate tiers and never claims the buy twice',async()=>{
  const {bot,engine,tick,buy}=await fixture();
  assert.equal(bot.manualPosition,true);
  assert.equal(bot.sellableQty,'0.999');
  await assert.rejects(engine.addManualProtection({symbol,buyOrderId:buy.orderId,initialStop:'98',profile:profile(tier1)}),/ya está en seguimiento/);
  const raised=await tick('102.5');
  assert.equal(raised.stopProtection?.applied,1);
  assert.equal(raised.exitOrder?.stopPrice,'101');
  assert.equal(raised.exitOrderHistory?.length,1);
  const dipped=await tick('101.5');
  assert.equal(dipped.exitOrder?.orderId,raised.exitOrder?.orderId);
});

test('a crossed stop uses the configured trailing fallback and can retry the fixed stop after recovery',async()=>{
  const {tick}=await fixture();
  const guarded=await tick('100.3','101.2');
  assert.equal(guarded.stopProtection?.fallback,true);
  assert.equal(guarded.exitOrder?.trailingDelta,50);
  const restored=await tick('101.1');
  assert.equal(restored.stopProtection?.fallback,false);
  assert.equal(restored.exitOrder?.stopPrice,'100.4');
});

test('a fixed tier whose order cannot be built does not use its trailing fallback above the stop',async()=>{
  const {store,gateway,orders,bot,clock,advance,tick}=await fixture();
  try{
    const restrictedInfo={...info,filters:info.filters.map(f=>f.filterType==='MIN_NOTIONAL'?{...f,minNotional:'101'}:f)};
    advance(5000);
    await orders.step(bot,'101.3','101.3',clock(),async()=>restrictedInfo,async()=>'101.3');
    const kept=store.bot(bot.id);
    assert.equal(kept.stopProtection?.reached,0);
    assert.equal(kept.stopProtection?.fallback,false);
    assert.deepEqual((await gateway.openOrders(symbol)).map(order=>order.orderId),[bot.exitOrder?.orderId]);
    const applied=await tick('100.5');
    assert.equal(applied.exitOrder?.stopPrice,'100.4');
    assert.equal(applied.exitOrder?.trailingDelta,undefined);
  }finally{store.close();}
});

test('a direct trailing tier waits until its projected trigger improves the live stop',async()=>{
  const {tick}=await fixture([{rise:19,mode:'stop',gain:18},{rise:20,mode:'trailing',percent:3}]);
  const fixed=await tick('119.5');
  assert.equal(fixed.exitOrder?.stopPrice,'118');
  const weaker=await tick('120');
  assert.equal(weaker.exitOrder?.orderId,fixed.exitOrder?.orderId);
  const trailing=await tick('122');
  assert.equal(trailing.exitOrder?.trailingDelta,300);
  assert.equal(trailing.stopProtection?.applied,1);
});

test('a lost replace response is reconciled via the new order ID without a duplicate',async()=>{
  const {gateway,tick}=await fixture();
  const native=gateway.replaceExit.bind(gateway);
  let writes=0;
  gateway.replaceExit=async (...args)=>{
    writes++;
    await native(...args);
    throw new BinanceError(-1007,true);
  };
  const uncertain=await tick('101.3');
  assert.ok(uncertain.stopProtection?.pending);
  const recovered=await tick('101.3');
  assert.equal(recovered.stopProtection?.pending,undefined);
  assert.equal(recovered.exitOrder?.stopPrice,'100.4');
  assert.equal(writes,1);
  assert.equal((await gateway.openOrders(symbol)).length,1);
});

test('a cancel-only replacement recovers with the trailing fallback after a rapid drop',async()=>{
  const {gateway,store,tick}=await fixture();
  const native=gateway.replaceExit.bind(gateway);
  gateway.replaceExit=async(...args)=>{
    store.set('demo-price-'+symbol,'100.3');
    return native(...args);
  };
  const unprotected=await tick('101.4');
  assert.ok(unprotected.stopProtection?.recovering);
  assert.equal(unprotected.exitOrder?.status,'CANCELED');
  const restored=await tick('100.3');
  assert.equal(restored.exitOrder?.trailingDelta,50);
  assert.equal(restored.stopProtection?.recovering,false);
});

test('an internally canceled stop is still restored after an outage longer than 45 seconds',async()=>{
  const {gateway,store,tick,advance}=await fixture([{rise:1,mode:'stop',gain:.4}]);
  const native=gateway.replaceExit.bind(gateway);
  gateway.replaceExit=async(...args)=>{
    store.set('demo-price-'+symbol,'97');
    return native(...args);
  };
  const canceled=await tick('101.4');
  assert.ok(canceled.stopProtection?.recovering);
  const read=gateway.tradeHistory.bind(gateway);
  gateway.tradeHistory=async()=>{throw new BinanceError(-1001);};
  await assert.rejects(tick('97'),BinanceError);
  assert.ok(store.bot(canceled.id).stopProtection?.recovering);
  advance(120_000);
  gateway.tradeHistory=read;
  const restored=await tick('99');
  assert.equal(restored.exitOrder?.status,'NEW');
  assert.equal(restored.exitOrder?.stopPrice,'98');
  assert.equal(restored.stopProtection?.recovering,false);
});

test('an explicitly paused protection is not rearmed after an external cancellation',async()=>{
  const {gateway,engine,bot,tick}=await fixture();
  await engine.pauseProtection(bot.id);
  await gateway.cancel(symbol,bot.exitClientId);
  await engine.reconcile();
  const review=await tick('101.5');
  assert.equal(review.exitOrder?.status,'CANCELED');
  assert.equal((await gateway.openOrders(symbol)).length,0);
  const [issue]=robotIssues([{id:randomUUID(),sortOrder:1,environment:'demo',createdAt:bot.createdAt,updatedAt:bot.updatedAt,
    config:bot.config,activeRun:review,latestRun:review,changes:{}}],[]);
  assert.equal(issue.unprotected,true);
  assert.equal(issue.position?.id,bot.id);
  assert.equal(issue.canRetry,false);
});

test('an externally canceled protection restores the applicable tier for the unsold quantity',async()=>{
  const {gateway,engine,tick}=await fixture();
  const raised=await tick('101.2'), previously=raised.exitOrder!;
  await gateway.inject(previously.clientOrderId,'sell-partial');
  await gateway.cancel(symbol,previously.clientOrderId);
  await engine.reconcile();
  const restored=await tick('101.25');
  assert.equal(restored.stopProtection?.applied,0);
  assert.equal(restored.exitOrder?.stopPrice,'100.4');
  assert.equal(restored.exitOrder?.origQty,'0.4995');
  assert.equal(restored.stopProtection?.recovering,false);
});

test('automatic recovery attaches a compatible new stop without sending another sell',async()=>{
  const {gateway,engine,bot,tick}=await fixture();
  await gateway.cancel(symbol,bot.exitClientId);
  const replacement=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:bot.exitOrder!.origQty,stopPrice:'99',newClientOrderId:'external-stop'});
  await engine.reconcile();
  const restored=await tick('100.5');
  assert.equal(restored.exitOrder?.orderId,replacement.orderId);
  assert.equal(restored.externalExit,true);
  assert.equal((await gateway.openOrders(symbol)).length,1);
});

test('an ordinary robot without tranches restores its canceled stop on restart, with a trailing backup if it was crossed',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  try{
    store.set('demo-price-'+symbol,'100');
    const engine=new Engine(store,gateway);
    const bot=await engine.create(config,randomUUID());
    await gateway.inject(bot.entryClientId,'filled');
    await engine.reconcile();
    const protectedRun=store.bot(bot.id);
    await gateway.cancel(symbol,protectedRun.exitClientId);
    const restarted=new Engine(store,gateway);
    await restarted.reconcile();
    assert.equal(store.bot(bot.id).stopProtection?.recovering,true);
    store.set('demo-price-'+symbol,'97');
    restarted.pollStopProtection();
    for(let tick=0;tick<25&&store.bot(bot.id).stopProtection?.recovering;tick++){
      await new Promise(resolve=>setTimeout(resolve,10));
      restarted.pollStopProtection();
    }
    const restored=store.bot(bot.id);
    assert.equal(restored.exitOrder?.status,'NEW');
    assert.equal(restored.exitOrder?.trailingDelta,200);
    assert.equal(restored.stopProtection?.recovering,false);
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('a rejected initial fixed stop gets a native trailing backup after the market crosses the stop',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);
  try{
    store.set('demo-price-'+symbol,'100');
    const engine=new Engine(store,gateway);
    const bot=await engine.create(config,randomUUID());
    await gateway.inject(bot.entryClientId,'filled');
    store.set('demo-price-'+symbol,'97');
    const place=gateway.place.bind(gateway);
    gateway.place=async params=>{if(params.side==='SELL'&&params.stopPrice)throw new BinanceError(-2010);return place(params);};
    await engine.reconcile();
    assert.equal(store.bot(bot.id).initialStopRejected,true);
    await engine.reconcile();
    assert.equal(store.bot(bot.id).exitOrder?.trailingDelta,200);
    assert.equal((await gateway.openOrders(symbol)).length,1);
  }finally{store.close();}
});

test('a subsequent manual rearm retains applied tier and protects only unsold quantity',async()=>{
  const {gateway,engine,tick}=await fixture();
  const raised=await tick('101.2');
  const previous=raised.exitOrder!;
  await gateway.inject(previous.clientOrderId,'sell-partial');
  await gateway.cancel(symbol,previous.clientOrderId);
  await engine.reconcile();
  const resumed=await engine.resumeProtection(raised.id,{initialStop:'100.5'});
  assert.equal(resumed.stopProtection?.applied,0);
  assert.equal(resumed.stopProtection?.paused,undefined);
  assert.equal(resumed.exitOrder?.origQty,'0.4995');
  assert.equal(resumed.exitOrderHistory?.at(-1)?.executedQty,'0.4995');
  const next=await tick('102');
  assert.equal(next.exitOrder?.stopPrice,'101');
});

test('a sell fill racing a replacement is settled as the existing exit, with no duplicate order',async()=>{
  const {gateway,tick,engine,store}=await fixture();
  const native=gateway.replaceExit.bind(gateway);
  gateway.replaceExit=async(...args)=>{
    await gateway.inject(args[0].clientOrderId,'sell');
    return native(...args);
  };
  const done=await tick('101.3');
  await engine.reconcile();
  assert.equal(store.bot(done.id).status,'COMPLETED');
  assert.equal((await gateway.openOrders(symbol)).length,0);
});

test('CSV carries a complete profile and old rows with no new column remain readable',()=>{
  const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',createdAt:'',updatedAt:'',config:{...config,stopProtection:profile(tier1,tier2)}};
  assert.deepEqual(importPresetsCsv(exportPresetsCsv([preset]))[0].config.stopProtection,preset.config.stopProtection);
  const legacy=exportPresetsCsv([{...preset,config}]).split('\r\n').map(row=>row.slice(0,row.lastIndexOf(','))).join('\r\n');
  assert.equal(importPresetsCsv(legacy)[0].config.stopProtection,undefined);
});

test('a legacy ten-row profile imports with unchanged thresholds and fifteen empty rows',()=>{
  const expanded=profile(tier1,tier2);
  const previous={...expanded,tiers:expanded.tiers.slice(0,10)};
  const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',createdAt:'',updatedAt:'',config:{...config,stopProtection:expanded}};
  const encode=(value:unknown)=>JSON.stringify(value).replaceAll('"','""');
  const legacy=exportPresetsCsv([preset]).replace(encode(expanded),encode(previous));
  assert.deepEqual(importPresetsCsv(legacy)[0].config.stopProtection,expanded);
});

test('the twenty-fifth tranche can activate and a twenty-sixth row is rejected',()=>{
  const full=profile(...Array.from({length:25},(_,index):ProtectionTier=>({rise:index+1,mode:'stop',gain:index})));
  assert.equal(reachedTier(full,'100','125'),24);
  assert.equal(stopProtectionProfileSchema.safeParse({...full,tiers:[...full.tiers,null]}).success,false);
});

test('M35 botRevision changes on a live-price save and stays stable without saves',()=>{
  const store=new Store(':memory:');
  try{
    const now='2026-10-09T13:00:00Z';
    const bot={id:randomUUID(),environment:'demo',config,status:'MONITORING_ONLY',capitalReserved:'50',entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,buyCost:'100',createdAt:now,updatedAt:now} as Bot;
    store.save(bot);
    const afterCreate=store.botRevision();
    assert.equal(store.botRevision(),afterCreate,'no save, no revision change');
    store.save({...bot,price:'101',priceUpdatedAt:now});
    assert.notEqual(store.botRevision(),afterCreate,'a save with only live price fields bumps the revision');
  }finally{store.close();}
});

test('M35 versioned positions read: keep same profile+version, replace with rows (including empty), reload unknown without rows',()=>{
  const held={profile:'profile-a',version:'v1'};
  assert.deepEqual(applyVersionedPositions(held,'profile-a',{version:'v1'}),{action:'keep',held});
  assert.deepEqual(applyVersionedPositions(held,'profile-a',{version:'v2'}),{action:'reload',held:undefined});
  assert.deepEqual(applyVersionedPositions(held,'profile-b',{version:'v1'}),{action:'reload',held:undefined});
  assert.deepEqual(applyVersionedPositions(undefined,'profile-a',{version:'v9'}),{action:'reload',held:undefined});
  // A present empty list is a valid full answer: it clears the rows.
  assert.deepEqual(applyVersionedPositions(held,'profile-a',{version:'v2',positions:[]}),{action:'replace',held:{profile:'profile-a',version:'v2'},positions:[]});
  const positions=[{id:'p1'}];
  assert.deepEqual(applyVersionedPositions(held,'profile-b',{version:'v3',positions}),{action:'replace',held:{profile:'profile-b',version:'v3'},positions});
  assert.deepEqual(applyVersionedPositions(held,'profile-a',{positions:[]}),{action:'reload',held:undefined});
  assert.deepEqual(applyVersionedPositions(held,'profile-a',[{id:'p1'}]),{action:'reload',held:undefined});
  assert.equal(versionedPositionsPath(undefined,'profile-a'),'/stop-protection/positions?view=versioned');
  assert.equal(versionedPositionsPath({profile:'profile-b',version:'v1'},'profile-a'),'/stop-protection/positions?view=versioned');
  assert.equal(versionedPositionsPath({profile:'profile-a',version:'v1'},'profile-a'),'/stop-protection/positions?view=versioned&since=v1');
});

test('position reads accept legacy arrays and clear the held version',()=>{
  const held={profile:'profile-a',version:'v1'};
  const positions=[{id:'p1',environment:'demo',status:'MONITORING_ONLY',config}];
  const decision=applyVersionedPositions(held,held.profile,positions);
  assert.deepEqual(decision,{action:'replace',held:undefined,positions});
  assert.equal(versionedPositionsPath(decision.held,held.profile),'/stop-protection/positions?view=versioned');
  assert.deepEqual(applyVersionedPositions(held,held.profile,[]),{action:'replace',held:undefined,positions:[]});
});

test('historical simulation sells at the applied tranche before the initial stop',()=>{
  const day='2026-10-05',start=Date.parse(day+'T13:30:00Z');
  const rows=[99,100,101.5,100.4,98].map((p,index)=>({
    time:start+index*1000,closeTime:start+index*1000+999,low:p,high:p,open:p,close:p,
  }));
  const results=simulateBacktestDay({...config,stopProtection:profile(tier1,tier2)},rows,day,start,start+5000);
  assert.equal(results.trades[0]?.entryPrice,100);
  assert.equal(results.trades[0]?.exitPrice,100.4);
  assert.ok(results.events.some(event=>event.label.includes('tramo 1')&&event.kind==='exit'));
});
