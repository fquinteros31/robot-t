import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Store} from '../server/store';
import {Engine} from '../server/engine';
import {Demo,demoSymbols} from '../server/demo';
import {ProtectionOrders} from '../server/protection-orders';
import {ActivationQueue} from '../server/activation-queue';
import {AfterSaleStarts} from '../server/after-sale';
import {presetStateViews,savePresetConfiguration} from '../server/preset-state';
import type {RobotPreset} from '../shared/types';
import {validatePresetMarkets} from '../server/preset-validation';
import {deleteFinishedHistory} from '../server/history';
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(){
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),symbol='SOLUSDT';
  store.set('demo-price-'+symbol,'100');
  const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'manual'});
  await gateway.inject(buy.clientOrderId,'filled');
  const position=await engine.addManualProtection({symbol,buyOrderId:buy.orderId,initialStop:'98',profile:{id:randomUUID(),name:'Perfil',tiers:[{rise:1,mode:'stop',gain:.4},...Array(24).fill(null)]}});
  const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),config:{symbol,capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopMaxBuys:2}};
  store.savePreset(preset);
  let starts=0;
  const run=async(p:RobotPreset,id:string)=>{
    const existing=store.bots().find(b=>b.id===id);if(existing)return existing;
    starts++;const fresh=store.preset(p.id);fresh.loopEnabled=true;store.savePreset(fresh);
    return engine.create(p.config,id,p.id);
  };
  const queue=new ActivationQueue(store,run),service=new AfterSaleStarts(store,queue);
  return {store,gateway,engine,position,preset,queue,service,run,starts:()=>starts};
}
test('waits for a verified full sale, then starts exactly one fresh repeat session',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  try{
    queue.start();service.arm(position.id,preset.id);service.tick();await turn();
    assert.equal(f.starts(),0);assert.equal(presetStateViews(store)[0].canPlay,false);
    await gateway.inject(position.exitClientId,'sell-partial');await engine.reconcile();
    service.tick();await turn();assert.equal(f.starts(),0);assert.equal(store.bot(position.id).exitOrder?.status,'PARTIALLY_FILLED');
    // A FILLED report alone is insufficient while the engine still awaits complete fills.
    const pending=store.bot(position.id),previous=pending.exitOrder!;pending.exitOrder={...previous,status:'FILLED'};store.save(pending);
    service.tick();assert.equal(queue.list().length,0);pending.exitOrder=previous;store.save(pending);
    await gateway.inject(position.exitClientId,'sell');await engine.reconcile();assert.equal(store.bot(position.id).status,'COMPLETED');
    service.tick();for(let i=0;i<20&&!store.bots().some(b=>b.presetId===preset.id);i++)await turn();
    assert.equal(f.starts(),1);assert.equal(store.preset(preset.id).afterSale,undefined);
    const next=store.bots().find(b=>b.presetId===preset.id)!;assert.ok(next);assert.equal(next.loopBuyCount,0);assert.equal(next.config.capital,50);
    for(let i=0;i<10;i++)service.tick();await turn();assert.equal(f.starts(),1);
  }finally{queue.stop();store.close();}
});
test('a filled sale waits for verified buy fills before closing or queuing a repetition',async()=>{
  const {store,gateway,engine,position,preset,queue,service}=await fixture();
  const buyId=position.entryOrder!.orderId;
  const originalFills=gateway.fills.bind(gateway);
  try{
    service.arm(position.id,preset.id);
    await gateway.inject(position.exitClientId,'sell');
    store.db.prepare("DELETE FROM fills_profile WHERE json_extract(data,'$.orderId')=?").run(buyId);
    gateway.fills=(symbol,id)=>id===buyId?Promise.resolve([]):originalFills(symbol,id);
    await engine.reconcile();
    service.tick();
    assert.equal(store.bot(position.id).exitOrder?.status,'FILLED');
    assert.notEqual(store.bot(position.id).status,'COMPLETED');
    assert.equal(queue.list().length,0);

    store.fills(position.environment,position.config.symbol,await originalFills(position.config.symbol,buyId),store.botProfileKey(position.id));
    await engine.reconcile();
    service.tick();
    await engine.reconcile();
    service.tick();
    const closed=store.bot(position.id);
    assert.equal(closed.status,'COMPLETED');
    assert.equal(closed.fees?.SOL,'0.001');
    assert.equal(closed.feesComplete,true);
    assert.equal(queue.list().length,1);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM trades').get()?.count,1);
  }finally{
    queue.stop();
    store.close();
  }
});

test('canceling the wait leaves the manual stop untouched and prevents a later start',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  try{
    queue.start();service.arm(position.id,preset.id);service.cancel(preset.id);
    assert.equal((await gateway.orderById(position.config.symbol,position.exitOrder!.orderId))?.status,'NEW');
    await gateway.inject(position.exitClientId,'sell');await engine.reconcile();service.tick();await turn();
    assert.equal(f.starts(),0);assert.equal(queue.list().length,0);
  }finally{queue.stop();store.close();}
});
test('editing the waiting repeat keeps its sale and dispatches the updated settings once',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  try{
    const armed=service.arm(position.id,preset.id),waiting=armed.afterSale!;
    const config={...armed.config,capital:75,scheduledLocal:'10:35:00'};
    const changed={...armed,config};
    assert.throws(()=>savePresetConfiguration(store,changed,undefined,randomUUID()),/espera de venta ya terminó o cambió/);
    const updated=savePresetConfiguration(store,changed,undefined,waiting.activationId);
    assert.equal(updated.afterSale?.activationId,waiting.activationId);
    assert.equal(updated.afterSale?.positionId,position.id);
    assert.equal(updated.afterSale?.config.capital,75);
    assert.equal(updated.afterSale?.config.scheduledLocal,undefined);
    assert.equal((await gateway.orderById(position.config.symbol,position.exitOrder!.orderId))?.status,'NEW');
    queue.start();
    await gateway.inject(position.exitClientId,'sell-partial');await engine.reconcile();
    service.tick();await turn();assert.equal(f.starts(),0);
    await gateway.inject(position.exitClientId,'sell');await engine.reconcile();
    assert.throws(()=>savePresetConfiguration(store,{...changed,config:{...config,capital:90}},undefined,waiting.activationId),/espera de venta ya terminó o cambió/);
    service.tick();
    for(let i=0;i<30&&!store.bots().some(bot=>bot.id===waiting.activationId);i++)await turn();
    assert.equal(store.bot(waiting.activationId).config.capital,75);
    assert.equal(queue.list().length,1);
    assert.equal(f.starts(),1);
  }finally{queue.stop();store.close();}
});
test('saving the robot source never arms a purchase; Play arms it and dispatch clears the source only from the queued snapshot',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  try{
    const configured={...preset,afterSalePositionId:position.id};service.validateSelection(configured);
    savePresetConfiguration(store,configured);queue.start();service.tick();await turn();
    assert.equal(store.preset(preset.id).afterSale,undefined);assert.equal(queue.list().length,0);assert.equal(f.starts(),0);
    await service.armConfigured(preset.id);assert.ok(store.preset(preset.id).afterSale);service.tick();assert.equal(f.starts(),0);
    await gateway.inject(position.exitClientId,'sell');await engine.reconcile();service.tick();
    for(let i=0;i<30&&!store.bots().some(b=>b.presetId===preset.id);i++)await turn();
    assert.equal(f.starts(),1);assert.equal(store.preset(preset.id).afterSalePositionId,position.id);
    const savedJobs=store.get<{preset:RobotPreset}[]>('activation-queue')!;assert.equal(savedJobs[0].preset.afterSalePositionId,undefined);
    await assert.rejects(async()=>service.armConfigured(preset.id),/compra manual en seguimiento/);
    assert.equal(f.starts(),1);
  }finally{queue.stop();store.close();}
});
test('Play uses immediate activation after the saved manual position is fully sold',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  const configured={...preset,afterSalePositionId:position.id};
  try{
    store.savePreset(configured);
    assert.equal(service.prepareStart(configured).afterSalePositionId,position.id);
    await gateway.inject(position.exitClientId,'sell-partial');await engine.reconcile();
    assert.equal(service.prepareStart(configured).afterSalePositionId,position.id);
    await gateway.inject(position.exitClientId,'sell');await engine.reconcile();
    service.validateSelection(configured);
    assert.equal(queue.list().length,0);

    const otherBuy=await gateway.place({symbol:position.config.symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'second-manual'});
    await gateway.inject(otherBuy.clientOrderId,'filled');
    const otherPosition=await engine.addManualProtection({symbol:position.config.symbol,buyOrderId:otherBuy.orderId,initialStop:'98',profile:position.config.stopProtection});
    assert.throws(()=>service.prepareStart(configured),/otra compra manual en seguimiento/);
    await gateway.inject(otherPosition.exitClientId,'sell');await engine.reconcile();

    const ready=service.prepareStart(configured);
    assert.deepEqual(ready,{...configured,afterSalePositionId:undefined,config:{...configured.config,scheduledLocal:undefined}});
    assert.equal(store.preset(preset.id).afterSalePositionId,position.id);
    assert.equal(f.starts(),0);
    const first=queue.enqueue([ready])[0];
    assert.equal(queue.enqueue([service.prepareStart(configured)])[0].id,first.id);
    queue.start();
    for(let i=0;i<30&&!store.bots().some(bot=>bot.id===first.id);i++)await turn();
    assert.equal(f.starts(),1);
    assert.equal(store.bot(first.id).status,'ENTRY_PENDING');
    assert.equal(store.preset(preset.id).afterSale,undefined);
  }finally{queue.stop();store.close();}
});
test('a percentage-funded repeat may be saved before the manual sale releases its USDT',async()=>{
  const f=await fixture();
  try{
    const configured={...f.preset,afterSalePositionId:f.position.id,config:{...f.preset.config,capitalMode:'percent' as const,capital:100}};
    for(const candidate of [configured,{...configured,afterSalePositionId:undefined,manualSaleDraft:true}]){
      const deferred=await validatePresetMarkets([candidate],()=>f.gateway.symbols(),{ticker:()=>f.gateway.ticker('SOLUSDT'),usdtTotal:async()=>{assert.fail('The balance must be checked after the sale');}},true);
      assert.deepEqual(deferred,['SOLUSDT']);assert.equal(f.starts(),0);
    }
  }finally{f.queue.stop();f.store.close();}
});
test('the manual form protects and arms in one request, and reports an explicit partial failure',async()=>{
  const f=await fixture();
  try{
    const result=await f.service.protectAndArm('demo','SOLUSDT',f.preset.id,async()=>f.position);
    assert.equal(result.repeatAfterSaleStart?.presetId,f.preset.id);assert.ok(f.store.preset(f.preset.id).afterSale);assert.equal(f.queue.list().length,0);assert.equal(f.starts(),0);
    f.service.cancel(f.preset.id);
    let protectedAgain=false;
    await assert.rejects(f.service.protectAndArm('demo','BTCUSDT',f.preset.id,async()=>{protectedAgain=true;return f.position;}),/misma moneda/);
    assert.equal(protectedAgain,false);
    f.service.arm=()=>{throw new Error('La venta ya se completó antes de programar la espera');};
    const partial=await f.service.protectAndArm('demo','SOLUSDT',f.preset.id,async()=>f.position);
    assert.equal(partial.id,f.position.id);assert.equal(partial.repeatAfterSaleStart,undefined);assert.match(partial.repeatAfterSaleError!,/venta ya se completó/);
    assert.equal(f.store.bot(f.position.id).exitOrder?.status,'NEW');assert.equal(f.starts(),0);
  }finally{f.queue.stop();f.store.close();}
});
test('editing a repeat robot during protection leaves the stop and asks for a new confirmation',async()=>{
  const {store,position,preset,queue,service}=await fixture();
  try{
    const originalExit=position.exitOrder?.orderId;
    const result=await service.protectAndArm(position.environment,position.config.symbol,preset.id,async()=>{
      store.savePreset({...store.preset(preset.id),config:{...preset.config,capital:99}});
      return position;
    });
    assert.match(result.repeatAfterSaleError??'',/cambió/);
    assert.equal(store.preset(preset.id).afterSale,undefined);
    assert.equal(store.bot(position.id).exitOrder?.orderId,originalExit);
    assert.deepEqual(queue.list(),[]);
  }finally{queue.stop();store.close();}
});

test('the history cannot delete the sold position still selected in a repeat robot',async()=>{
  const {store,gateway,engine,position,preset,queue}=await fixture();
  try{
    store.savePreset({...preset,afterSalePositionId:position.id});
    await gateway.inject(position.exitClientId,'sell');
    await engine.reconcile();
    assert.equal(store.bot(position.id).status,'COMPLETED');
    assert.throws(()=>deleteFinishedHistory(store,position.id),/Desvincúlala/);
    store.savePreset({...preset,afterSalePositionId:null});
    deleteFinishedHistory(store,position.id);
    assert.equal(store.findBot(position.id),undefined);
  }finally{queue.stop();store.close();}
});

test('waiting survives restart and an enqueue/save crash never creates a duplicate activation',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  try{
    const armed=service.arm(position.id,preset.id);const id=armed.afterSale!.activationId;
    const recovered=new AfterSaleStarts(store,queue);recovered.tick();assert.equal(queue.list().length,0);
    await gateway.inject(position.exitClientId,'sell');await engine.reconcile();
    const update=store.updatePresetState.bind(store);let fail=true;
    store.updatePresetState=(presetId,mutate,event,write)=>{if(event==='REPEAT_AFTER_SALE_QUEUED'&&fail){fail=false;throw new Error('simulated interrupted save');}return update(presetId,mutate,event,write);};
    recovered.tick();assert.equal(queue.list()[0].id,id);assert.ok(store.preset(preset.id).afterSale);
    const recoveredQueue=new ActivationQueue(store,f.run),again=new AfterSaleStarts(store,recoveredQueue);
    try{again.tick();assert.equal(recoveredQueue.list().length,1);assert.equal(store.preset(preset.id).afterSale,undefined);recoveredQueue.start();await turn();await turn();assert.equal(f.starts(),1);}finally{recoveredQueue.stop();}
  }finally{queue.stop();store.close();}
});
test('a canceled stop never triggers a buy and incompatible robots cannot be armed',async()=>{
  const f=await fixture();const {store,gateway,engine,position,preset,queue,service}=f;
  try{
    store.savePreset({...preset,config:{...preset.config,symbol:'BTCUSDT'}});
    assert.throws(()=>service.arm(position.id,preset.id),/misma moneda/);store.savePreset(preset);
    service.arm(position.id,preset.id);
    await gateway.cancel(position.config.symbol,position.exitClientId);await engine.pauseProtection(position.id);await engine.reconcile();
    assert.throws(()=>service.prepareStart({...preset,afterSalePositionId:position.id}),/venta protectora abierta/);
    service.tick();queue.start();await turn();assert.equal(f.starts(),0);assert.ok(store.preset(preset.id).afterSale);
  }finally{queue.stop();store.close();}
});
test('a raw Binance purchase and stop can be watched without a profile and without placing or replacing orders',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),symbol='SOLUSDT';
  let sales=0,cancels=0;
  try{
    store.set('demo-price-'+symbol,'100');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'raw-buy'});await gateway.inject(buy.clientOrderId,'filled');
    const exit=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'.999',stopPrice:'98',newClientOrderId:'raw-stop'});
    const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),afterSaleExternal:{buyOrderId:buy.orderId,exitOrderId:exit.orderId},config:{symbol,capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true}};
    store.savePreset(preset);assert.equal(store.bots().length,0);
    const place=gateway.place.bind(gateway),cancel=gateway.cancel.bind(gateway);
    gateway.place=async params=>{if(params.side==='SELL')sales++;return place(params);};gateway.cancel=async(...args)=>{cancels++;return cancel(...args);};
    const queue=new ActivationQueue(store,async(p,id)=>{const fresh=store.preset(p.id);fresh.loopEnabled=true;store.savePreset(fresh);return engine.create(p.config,id,p.id);});
    const service=new AfterSaleStarts(store,queue,(p,s)=>engine.watchManualSale({symbol:p.config.symbol,buyOrderId:s.buyOrderId,existingExitId:s.exitOrderId}));
    try{
      queue.start();service.validateSelection(preset);assert.equal(store.bots().length,0);
      await service.armConfigured(preset.id);const watcher=store.bots()[0];
      assert.equal(watcher.manualSaleWatch,true);assert.equal(watcher.config.stopProtection,undefined);assert.equal(watcher.exitOrder?.orderId,exit.orderId);assert.equal(sales,0);assert.equal(cancels,0);
      service.tick();assert.equal(queue.list().length,0);
      await gateway.inject(exit.clientOrderId,'sell-partial');await engine.reconcile();service.tick();assert.equal(queue.list().length,0);
      await gateway.inject(exit.clientOrderId,'sell');await engine.reconcile();service.tick();
      for(let i=0;i<30&&!store.bots().some(b=>b.presetId===preset.id);i++)await turn();
      assert.equal(store.bots().filter(b=>b.presetId===preset.id).length,1);assert.equal(sales,0);assert.equal(cancels,0);
    }finally{queue.stop();}
  }finally{store.close();}
});
test('a canceled external stop stays canceled: observation never auto-restores or starts a new buy',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),symbol='SOLUSDT';
  try{
    store.set('demo-price-'+symbol,'100');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'observe-buy'});await gateway.inject(buy.clientOrderId,'filled');
    const stop=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'.999',stopPrice:'98',newClientOrderId:'observe-stop'});
    const watcher=await engine.watchManualSale({symbol,buyOrderId:buy.orderId,existingExitId:stop.orderId});
    assert.equal((await engine.watchManualSale({symbol,buyOrderId:buy.orderId,existingExitId:stop.orderId})).id,watcher.id);
    await gateway.cancel(symbol,stop.clientOrderId);await engine.reconcile();await engine.reconcile();
    assert.equal(store.bot(watcher.id).exitOrder?.status,'CANCELED');assert.equal(store.bot(watcher.id).stopProtection?.recovering,false);
    assert.equal((await gateway.openOrders(symbol)).length,0);assert.equal(store.bots().length,1);
  }finally{store.close();}
});
test('adding tranches to an observed sale keeps the same position and repeat activation, even after its stop is replaced',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway),symbol='SOLUSDT';
  const queue=new ActivationQueue(store,async(p,id)=>{const fresh=store.preset(p.id);fresh.loopEnabled=true;store.savePreset(fresh);return engine.create(p.config,id,p.id);});
  const service=new AfterSaleStarts(store,queue,(p,s)=>engine.watchManualSale({symbol:p.config.symbol,buyOrderId:s.buyOrderId,existingExitId:s.exitOrderId}));
  try{
    store.set('demo-price-'+symbol,'100');
    const buy=await gateway.place({symbol,side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'promote-buy'});await gateway.inject(buy.clientOrderId,'filled');
    const stop=await gateway.place({symbol,side:'SELL',type:'STOP_LOSS',quantity:'.999',stopPrice:'98',newClientOrderId:'promote-stop'});
    const preset:RobotPreset={id:randomUUID(),sortOrder:1,environment:'demo',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),afterSaleExternal:{buyOrderId:buy.orderId,exitOrderId:stop.orderId},config:{symbol,capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true}};
    store.savePreset(preset);queue.start();await service.armConfigured(preset.id);
    const link=store.preset(preset.id).afterSale!,profile={id:randomUUID(),name:'Tramos añadidos',tiers:[{rise:2,mode:'stop' as const,gain:1},...Array(24).fill(null)]};
    const promoted=await engine.resumeProtection(link.positionId,{existingExitId:stop.orderId,profile});
    assert.equal(promoted.id,link.positionId);assert.equal(promoted.manualSaleWatch,undefined);assert.equal(promoted.config.stopProtection?.id,profile.id);assert.equal(promoted.exitOrder?.orderId,stop.orderId);
    assert.deepEqual(store.preset(preset.id).afterSale,link);assert.equal((await gateway.openOrders(symbol)).length,1);assert.equal(queue.list().length,0);
    store.set('demo-price-'+symbol,'103');
    await new ProtectionOrders(store,()=>gateway,Date.now).step(promoted,'103','103',Date.now()+5000,async()=>demoSymbols.find(s=>s.symbol===symbol),async()=>'103');
    const raised=store.bot(promoted.id);assert.equal(raised.exitOrder?.stopPrice,'101');assert.notEqual(raised.exitOrder?.orderId,stop.orderId);assert.equal(store.preset(preset.id).afterSale?.positionId,promoted.id);
    await gateway.inject(raised.exitClientId,'sell');await engine.reconcile();service.tick();
    for(let i=0;i<30&&!store.bots().some(b=>b.presetId===preset.id);i++)await turn();
    assert.equal(store.bots().filter(b=>b.presetId===preset.id).length,1);
  }finally{queue.stop();store.close();}
});
