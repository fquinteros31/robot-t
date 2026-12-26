import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { Binance, BinanceError } from '../server/binance';
import { D, floorStep } from '../server/rules';
import type { BotConfig, Order } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:2,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true};
function fixture(){const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);return {store,gateway,engine};}

test('an external protective SELL locking the bought lots is monitored without a duplicate SELL',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');
    const buy=await f.gateway.order(config.symbol,bot.entryClientId),fills=await f.gateway.fills(config.symbol,buy!.orderId);
    const sellable=D(buy!.executedQty).sub(fills.reduce((sum,fill)=>sum.add(fill.commission),D(0)));
    const qty=floorStep(sellable,'0.00001');
    const external=await f.gateway.place({symbol:config.symbol,side:'SELL',type:'STOP_LOSS_LIMIT',quantity:qty,stopPrice:'63000',newClientOrderId:'web-manual-sell'});
    f.gateway.symbols=async()=>{throw new Error('La descarga completa de símbolos está lenta');};
    const query=f.gateway.order.bind(f.gateway);let unsentExitQueries=0;
    f.gateway.order=async(symbol,clientId,orderId)=>{if(clientId===bot.exitClientId)unsentExitQueries++;return query(symbol,clientId,orderId);};
    await f.engine.reconcile();
    const adopted=f.store.bot(bot.id);
    assert.equal(adopted.status,'MONITORING_ONLY');assert.equal(adopted.externalExit,true);assert.equal(adopted.exitOrder?.orderId,external.orderId);
    assert.match(adopted.error!,/STOP_LOSS_LIMIT/);assert.equal(unsentExitQueries,0);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
    await f.engine.reconcile();assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
    await f.gateway.cancel(config.symbol,external.clientOrderId);await f.engine.reconcile();
    assert.equal(f.store.bot(bot.id).stopProtection?.recovering,true);
    f.engine.pollStopProtection();
    for(let attempt=0;attempt<25&&f.store.bot(bot.id).stopProtection?.recovering;attempt++){
      await new Promise(resolve=>setTimeout(resolve,10));
      f.engine.pollStopProtection();
    }
    const rearmed=f.store.bot(bot.id);
    assert.equal(rearmed.externalExit,false);assert.equal(rearmed.exitOrder?.type,'STOP_LOSS');
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,3);
  }finally{f.store.close();}
});

test('an unrelated small external SELL is never treated as full protection',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');
    await f.gateway.place({symbol:config.symbol,side:'SELL',type:'STOP_LOSS_LIMIT',quantity:'0.00001',stopPrice:'63000',newClientOrderId:'unrelated-sell'});
    await f.engine.reconcile();const current=f.store.bot(bot.id);
    assert.equal(current.externalExit,undefined);assert.equal(current.exitOrder,undefined);
    assert.match(current.error!,/venta\(s\) externa\(s\)/);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);
  }finally{f.store.close();}
});

test('an externally cancelled partial BUY protects its fills and stops repetition',async()=>{
  const f=fixture();try{
    const id=randomUUID(),now=new Date().toISOString();f.store.savePreset({id,sortOrder:1,environment:'demo',config,loopEnabled:true,createdAt:now,updatedAt:now});
    const bot=await f.engine.create(config,randomUUID(),id);
    await f.gateway.inject(bot.entryClientId,'partial');await f.gateway.cancel(config.symbol,bot.entryClientId);
    await f.engine.reconcile();const recovered=f.store.bot(bot.id);
    assert.equal(recovered.status,'MONITORING_ONLY');assert.equal(recovered.exitOrder?.side,'SELL');
    assert.equal(recovered.buyQty,recovered.entryOrder?.executedQty);
    assert.equal(f.store.preset(id).loopEnabled,false);
    await f.engine.runLoopRestarts();assert.equal(f.store.bots().length,1);
  }finally{f.store.close();}
});

test('an explicitly stopped robot can manually reprotect a cancelled SELL',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();
    f.engine.requestStop(bot.id);
    const original=f.store.bot(bot.id).exitOrder!;await f.gateway.cancel(config.symbol,original.clientOrderId);await f.engine.reconcile();
    const stopped=f.store.bot(bot.id);assert.equal(stopped.exitOrder?.status,'CANCELED');assert.match(stopped.error!,/SIN PROTECCIÓN/);
    assert.equal((await f.gateway.openOrders(config.symbol)).length,0);
    const replaced=await f.engine.reprotect(bot.id);assert.equal(replaced.status,'MONITORING_ONLY');
    assert.equal(replaced.exitOrderHistory?.[0].orderId,original.orderId);assert.notEqual(replaced.exitClientId,original.clientOrderId);
    assert.equal((await f.gateway.openOrders(config.symbol)).length,1);
    await assert.rejects(()=>f.engine.reprotect(bot.id),/sigue activa o sin confirmar/);
  }finally{f.store.close();}
});

test('a partially sold, externally cancelled exit reprotects only the remainder and totals both sales',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();
    const first=f.store.bot(bot.id).exitOrder!;await f.gateway.inject(first.clientOrderId,'sell-partial');await f.gateway.cancel(config.symbol,first.clientOrderId);await f.engine.reconcile();
    const rearmed=await f.engine.reprotect(bot.id);
    assert.equal(Number(rearmed.exitQty)<Number(first.origQty),true);
    assert.equal(Number(rearmed.exitQty)<=Number(first.origQty)-Number((await f.gateway.order(config.symbol,first.clientOrderId))!.executedQty),true);
    await f.gateway.inject(rearmed.exitClientId,'sell');await f.engine.reconcile();
    const done=f.store.bot(bot.id);assert.equal(done.status,'COMPLETED');assert.ok(done.realizedPnl);
    assert.equal(done.exitOrderHistory?.length,1);assert.ok(Number(done.averageSellPrice)>0);
    assert.ok(Number(done.remainingQty)>=0);
  }finally{f.store.close();}
});

test('reprotection refuses to compete with another open SELL on the same symbol',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();
    await f.gateway.cancel(config.symbol,bot.exitClientId);await f.engine.reconcile();
    await f.gateway.place({symbol:config.symbol,side:'SELL',type:'STOP_LOSS',quantity:'0.001',trailingDelta:'100',newClientOrderId:'manual-sell'});
    await assert.rejects(()=>f.engine.reprotect(bot.id),/otra venta abierta/);
    assert.equal(f.store.bot(bot.id).exitClientId,bot.exitClientId);
  }finally{f.store.close();}
});

test('a definite reprotection rejection leaves the old cancelled order visible and does not retry',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();
    await f.gateway.cancel(config.symbol,bot.exitClientId);await f.engine.reconcile();
    const place=f.gateway.place.bind(f.gateway);let attempts=0;
    f.gateway.place=async params=>{if(params.side==='SELL'){attempts++;throw new BinanceError(-2010);}return place(params);};
    const failed=await f.engine.reprotect(bot.id);
    assert.equal(failed.exitClientId,bot.exitClientId);assert.equal(failed.exitOrder?.status,'CANCELED');
    assert.equal(failed.tradingDisabled,true);assert.match(failed.error!,/SIN PROTECCIÓN/);
    await f.engine.reconcile();assert.equal(attempts,1);
  }finally{f.store.close();}
});

test('a lost reprotection response is recovered by its new ID without placing another SELL',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create(config,randomUUID());await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();
    await f.gateway.cancel(config.symbol,bot.exitClientId);await f.engine.reconcile();
    const place=f.gateway.place.bind(f.gateway);let attempts=0;
    f.gateway.place=async params=>{const accepted=await place(params);if(params.side==='SELL'){attempts++;throw new BinanceError(-1007,true);}return accepted;};
    const pending=await f.engine.reprotect(bot.id);assert.equal(pending.status,'EXIT_CREATING');
    await new Engine(f.store,f.gateway).reconcile();
    assert.equal(f.store.bot(bot.id).status,'MONITORING_ONLY');assert.equal(attempts,1);
    assert.equal((await f.gateway.openOrders(config.symbol)).length,1);
  }finally{f.store.close();}
});

test('missing client ID searches only exact IDs under the symbol, never adopts another order',async()=>{
  const original=globalThis.fetch;const wanted:Order={symbol:'BTCUSDT',orderId:42,clientOrderId:'wanted',side:'BUY',type:'STOP_LOSS',status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'};
  globalThis.fetch=async input=>{const url=new URL(String(input));if(url.pathname==='/api/v3/time')return Response.json({serverTime:Date.now()});
    if(url.pathname==='/api/v3/order'&&url.searchParams.has('origClientOrderId'))return Response.json({code:-2013},{status:400});
    if(url.pathname==='/api/v3/order'&&url.searchParams.has('orderId'))return Response.json(wanted);
    if(url.pathname==='/api/v3/allOrders')return Response.json([{...wanted,orderId:99,clientOrderId:'manual'},wanted]);
    throw new Error('Unexpected endpoint');};
  try{const gateway=new Binance({environment:'testnet',apiKey:'a',apiSecret:'b'});
    assert.deepEqual(await gateway.order('BTCUSDT','wanted',42),wanted);
    assert.deepEqual(await gateway.order('BTCUSDT','wanted',undefined,new Date().toISOString()),wanted);
    await assert.rejects(()=>gateway.order('BTCUSDT','different',42),/otra orden/);
  }finally{globalThis.fetch=original;}
});
