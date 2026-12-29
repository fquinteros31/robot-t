import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { BinanceError } from '../server/binance';
import { setEntryPause } from '../server/entry-pause';
import { updateTradingPolicy } from '../server/trading-policy';
import type { BotConfig } from '../shared/types';

// Reference traces for M40: ordered events recorded around the fake gateway,
// store persistence and per-bot locks. The pure session-rise extraction must
// leave every sequence in this file byte-for-byte equivalent in ordering.
const baseConfig:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const loopConfig:BotConfig={...baseConfig,loop:true,loopStopRisePercent:5,loopEntryTimeoutSeconds:60,loopMaxBuys:3,exitMode:'trailing',exitPercent:2};

async function tracedFixture(extra:Partial<BotConfig>={},price='100'){
  const store=new Store(':memory:'),gateway=new Demo(store),trace:string[]=[];
  let now=Date.parse('2026-10-05T13:30:00Z');
  const counts={placeBuy:0,placeSell:0,loopSaves:0};
  const fills=gateway.fills.bind(gateway);
  gateway.fills=async(symbol,id)=>(await fills(symbol,id)).map(fill=>({...fill,time:now}));
  const save=store.save.bind(store);
  store.save=(...args:Parameters<typeof save>)=>{const [bot,kind]=args;if(kind==='LOOP_SESSION_RISE_LIMIT_REACHED')counts.loopSaves++;trace.push(`save:${kind??''}:entry=${bot.entrySubmitted?1:0}:exit=${bot.exitSubmitted?1:0}:rise=${bot.loopRiseStopped?1:0}`);return save(...args);};
  const savePreset=store.savePreset.bind(store);
  store.savePreset=(...args:Parameters<typeof savePreset>)=>{const [preset,kind]=args;trace.push(`savePreset:${kind??''}:loopEnabled=${preset.loopEnabled?1:0}`);return savePreset(...args);};
  const place=gateway.place.bind(gateway);
  gateway.place=async params=>{trace.push(`place:${params.side}:${params.type}:${params.newClientOrderId}`);if(params.side==='BUY')counts.placeBuy++;else counts.placeSell++;return place(params);};
  const cancel=gateway.cancel.bind(gateway);
  gateway.cancel=async(...args:Parameters<typeof cancel>)=>{trace.push(`cancel:${args[1]}`);return cancel(...args);};
  const order=gateway.order.bind(gateway);
  gateway.order=async(...args:Parameters<typeof order>)=>{trace.push(`order:${args[1]}`);return order(...args);};
  const ticker=gateway.ticker.bind(gateway);
  gateway.ticker=async(...args:Parameters<typeof ticker>)=>{trace.push(`ticker:${args[0]}`);return ticker(...args);};
  const wrapEngine=(engine:Engine)=>{const exclusiveBot=engine.exclusiveBot.bind(engine);engine.exclusiveBot=async<T>(id:string,fn:()=>Promise<T>)=>{trace.push(`exclusiveBot:enter:${id}`);try{return await exclusiveBot(id,fn);}finally{trace.push(`exclusiveBot:exit:${id}`);}};return engine;};
  const engine=wrapEngine(new Engine(store,gateway,()=>now));
  store.set('demo-price-BTCUSDT',price);
  const presetId=randomUUID(),date=new Date(now).toISOString(),config={...baseConfig,...extra};
  if(config.loop)store.savePreset({id:presetId,sortOrder:1,environment:'demo',config,loopEnabled:true,createdAt:date,updatedAt:date});
  trace.length=0;counts.placeBuy=0;counts.placeSell=0;counts.loopSaves=0;
  return {store,gateway,engine,wrapEngine,trace,counts,presetId,config,clock:()=>now,advance:(ms:number)=>{now+=ms;},quote:(p:string)=>store.set('demo-price-BTCUSDT',p),
    idx:(prefix:string)=>trace.findIndex(e=>e.startsWith(prefix)),idxAfter:(prefix:string,from:number)=>trace.findIndex((e,i)=>i>=from&&e.startsWith(prefix)),phase:(prefix:string)=>trace.filter(e=>e.startsWith(prefix)).length,
    before:(a:string,b:string)=>{
      const ia=trace.findIndex(e=>e.startsWith(a)),ib=trace.findIndex(e=>e.startsWith(b));
      assert.ok(ia>=0&&ib>ia,`${a} debe preceder a ${b}\n${trace.join('\n')}`);return ia;}};
}
function ordersCount(store:Store){return (store.db.prepare('SELECT COUNT(*) n FROM demo_orders').get()!.n) as number;}

test('trace: mandatory case 100/5% — 104.9999 no, 105 stop once inside exclusiveBot, 105.01 and a later fall never restart',async ()=>{
  const f=await tracedFixture(loopConfig);try{
    const first=await f.engine.create(f.config,randomUUID(),f.presetId);
    assert.equal(first.loopSessionStartPrice,'100');assert.equal(first.status,'ENTRY_PENDING');
    assert.equal(f.store.bot(first.id).entryOrder?.status,'NEW');
    // Below the limit: price is read inside the per-bot lock, nothing persists.
    f.quote('104.9999');f.trace.length=0;await f.engine.runPursuits();
    f.before('exclusiveBot:enter:','ticker:BTCUSDT');f.before('ticker:BTCUSDT','exclusiveBot:exit:');
    assert.equal(f.phase('save:LOOP_SESSION_RISE_LIMIT_REACHED'),0);
    assert.equal(f.store.bot(first.id).loopRiseStopped,undefined);
    assert.equal(f.store.bot(first.id).entryOrder?.status,'NEW');
    // Exactly at the limit: intent persisted first, loop disabled after it, entry cancelled last.
    const stoppedAt=new Date(f.clock()).toISOString();
    f.quote('105');f.trace.length=0;await f.engine.runPursuits();
    f.before('exclusiveBot:enter:','ticker:BTCUSDT');
    f.before('ticker:BTCUSDT','save:LOOP_SESSION_RISE_LIMIT_REACHED');
    f.before('save:LOOP_SESSION_RISE_LIMIT_REACHED','savePreset:ROBOT_LOOP_STOPPED');
    f.before('savePreset:ROBOT_LOOP_STOPPED',`cancel:${first.entryClientId}`);
    f.before(`cancel:${first.entryClientId}`,'exclusiveBot:exit:');
    assert.equal(f.counts.loopSaves,1);
    let bot=f.store.bot(first.id);
    assert.equal(bot.loopRiseStopped,true);assert.equal(bot.loopRiseStoppedAt,stoppedAt);
    assert.match(bot.error!,/subida de 5% desde el precio inicial de sesión 100/);
    assert.equal(bot.status,'CANCELLED');assert.equal(bot.entryOrder?.status,'CANCELED');
    assert.equal(f.store.preset(f.presetId).loopEnabled,false);
    // Above the limit and then a fall: the latch holds, persists nothing again, sends nothing again.
    f.advance(60_000);f.quote('105.01');await f.engine.runPursuits();await f.engine.runLoopRestarts();
    f.quote('90');await f.engine.runPursuits();await f.engine.runLoopRestarts();
    bot=f.store.bot(first.id);
    assert.equal(bot.loopRiseStopped,true);assert.equal(bot.loopRiseStoppedAt,stoppedAt);
    assert.equal(f.counts.loopSaves,1);assert.equal(f.counts.placeBuy,1);assert.equal(f.counts.placeSell,0);
    assert.equal(f.store.bots().length,1);assert.equal(ordersCount(f.store),1);
    // A latched final bot needs no fresh quote at all.
    f.gateway.ticker=async()=>{throw new Error('A latched stop needs no new quote');};
    await f.wrapEngine(new Engine(f.store,f.gateway,f.clock)).runPursuits();
    assert.equal(f.store.bot(first.id).loopRiseStopped,true);assert.equal(f.store.bots().length,1);
  }finally{f.store.close();}
});

test('trace: rise stop persisted before an uncertain cancellation; reconciliation queries, then protects the simultaneous fill exactly once',async ()=>{
  const f=await tracedFixture(loopConfig);try{
    const first=await f.engine.create(f.config,randomUUID(),f.presetId);
    const tracedCancel=f.gateway.cancel.bind(f.gateway);let cancels=0;
    f.gateway.cancel=async(symbol,id)=>{cancels++;if(id===first.entryClientId&&cancels===1){f.trace.push(`cancel:${id}`);await f.gateway.inject(first.entryClientId,'filled');throw new Error('uncertain cancel');}return tracedCancel(symbol,id);};
    f.quote('105');f.trace.length=0;await f.engine.runPursuits();
    f.before('save:LOOP_SESSION_RISE_LIMIT_REACHED',`cancel:${first.entryClientId}`);
    const cancelIdx=f.idx(`cancel:${first.entryClientId}`);
    const queryIdx=f.idxAfter(`order:${first.entryClientId}`,cancelIdx);
    assert.ok(cancelIdx>=0&&queryIdx>cancelIdx,f.trace.join('\n'));
    assert.ok(f.idxAfter('save:EXIT_SENT',queryIdx)>queryIdx,f.trace.join('\n'));
    assert.ok(f.idx('save:EXIT_SENT')>=0&&f.idx('save:EXIT_SENT')<f.idx('place:SELL:'),f.trace.join('\n'));
    assert.equal(f.phase('place:SELL:'),1);
    const bot=f.store.bot(first.id);
    assert.equal(bot.loopRiseStopped,true);assert.equal(bot.entryOrder?.status,'FILLED');
    assert.equal(bot.exitOrder?.side,'SELL');assert.equal(bot.exitOrder?.status,'NEW');
    assert.equal(f.store.preset(f.presetId).loopEnabled,false);
    // Reopening (a fresh Engine) during/after that cancellation replays nothing.
    f.gateway.cancel=tracedCancel;f.trace.length=0;
    const reopened=f.wrapEngine(new Engine(f.store,f.gateway,f.clock));
    await reopened.reconcile();await reopened.runPursuits();
    assert.ok(f.phase('place:SELL:')===0&&f.phase('place:BUY:')===0,f.trace.join('\n'));
    assert.equal(f.phase('save:LOOP_SESSION_RISE_LIMIT_REACHED'),0);
    assert.equal(f.store.bot(first.id).exitClientId,bot.exitClientId);
    assert.equal(ordersCount(f.store),2);
  }finally{f.store.close();}
});

test('trace: entry intention is persisted before sending, and an uncertain send is reconciled by query without replay',async ()=>{
  const f=await tracedFixture();try{
    const tracedPlace=f.gateway.place.bind(f.gateway);let sends=0;
    f.gateway.place=async params=>{sends++;const placed=await tracedPlace(params);if(params.side==='BUY')throw new BinanceError(-1007,true);return placed;};
    const bot=await f.engine.create(f.config,randomUUID());
    assert.equal(bot.status,'ERROR');assert.equal(sends,1);
    const intent=f.idx('save:ENTRY_SENT:entry=1');assert.ok(intent>=0,f.trace.join('\n'));
    assert.ok(intent<f.idx('place:BUY:'),f.trace.join('\n'));
    // Reconciliation after uncertainty: query the client ID, never resend.
    f.gateway.place=tracedPlace;f.trace.length=0;
    await f.engine.reconcile();
    f.before(`order:${bot.entryClientId}`,'exclusiveBot:exit:');
    assert.equal(f.phase('place:BUY:'),0);assert.equal(f.counts.placeBuy,1);
    const recovered=f.store.bot(bot.id);
    assert.equal(recovered.status,'ENTRY_PENDING');assert.equal(recovered.entryOrder?.status,'NEW');
    assert.equal(ordersCount(f.store),1);
  }finally{f.store.close();}
});

test('trace: partial fill gets no exit; filled fill persists exit intention before one SELL, recovered by query after uncertainty',async ()=>{
  const f=await tracedFixture();try{
    const bot=await f.engine.create(f.config,randomUUID());
    await f.gateway.inject(bot.entryClientId,'partial');f.trace.length=0;await f.engine.reconcile();
    assert.equal(f.store.bot(bot.id).status,'ENTRY_PARTIALLY_FILLED');
    assert.equal(f.phase('place:SELL:'),0);assert.equal(f.store.bot(bot.id).exitOrder,undefined);
    const tracedPlace=f.gateway.place.bind(f.gateway);let sells=0;
    f.gateway.place=async params=>{const placed=await tracedPlace(params);if(params.side==='SELL'&&sells++===0)throw new BinanceError(-1007,true);return placed;};
    await f.gateway.inject(bot.entryClientId,'filled');f.trace.length=0;
    await f.engine.reconcile();
    const intent=f.idx('save:EXIT_SENT:');assert.ok(intent>=0&&f.trace[intent].includes('exit=1'),f.trace.join('\n'));
    assert.ok(intent<f.idx('place:SELL:'),f.trace.join('\n'));
    assert.ok(f.idx('place:SELL:')<f.idx('save:EXIT_ERROR'),f.trace.join('\n'));
    assert.equal(f.store.bot(bot.id).status,'EXIT_CREATING');assert.equal(f.counts.placeSell,1);
    // Recovery queries the sent exit ID and accepts it; it never places a second SELL.
    f.gateway.place=tracedPlace;f.trace.length=0;
    const exitClientId=f.store.bot(bot.id).exitClientId;
    await f.wrapEngine(new Engine(f.store,f.gateway,f.clock)).reconcile();
    f.before(`order:${exitClientId}`,'save:EXIT_ACCEPTED_ROBOT_DISABLED');
    assert.equal(f.phase('place:SELL:'),0);assert.equal(f.counts.placeSell,1);
    const protectedBot=f.store.bot(bot.id);
    assert.equal(protectedBot.status,'MONITORING_ONLY');assert.equal(protectedBot.exitOrder?.side,'SELL');
    assert.equal(ordersCount(f.store),2);
  }finally{f.store.close();}
});

test('trace: pause and trading limit block before intention/send; a working exit keeps priority and is never touched',async ()=>{
  const f=await tracedFixture();try{
    setEntryPause(f.store,true,{reason:'trace pause'});f.trace.length=0;
    await assert.rejects(f.engine.create(f.config,randomUUID()),/pausadas/);
    assert.equal(f.phase('place:'),0);assert.equal(f.phase('save:ENTRY_SENT'),0);assert.equal(f.store.bots().length,0);
    setEntryPause(f.store,false);
    updateTradingPolicy(f.store,{maxOrderUsdt:50,maxExposureUsdt:50_000});
    f.trace.length=0;
    await assert.rejects(f.engine.create(f.config,randomUUID()),/supera el límite máximo por orden/);
    assert.equal(f.phase('place:'),0);assert.equal(f.phase('save:ENTRY_SENT'),0);assert.equal(f.store.bots().length,0);
    updateTradingPolicy(f.store,{maxOrderUsdt:10_000,maxExposureUsdt:50_000},{confirmedByPasskey:true});
    const bot=await f.engine.create(f.config,randomUUID());
    await f.gateway.inject(bot.entryClientId,'filled');await f.engine.reconcile();
    const protectedBot=f.store.bot(bot.id);assert.equal(protectedBot.exitOrder?.side,'SELL');
    const exitClientId=protectedBot.exitClientId;
    // While entries are paused the exit is only monitored: no place, no cancel on it.
    setEntryPause(f.store,true,{reason:'trace pause again'});f.trace.length=0;
    await f.engine.reconcile();await f.engine.cancel(bot.id);
    f.before('exclusiveBot:enter:','save:ROBOT_STOP_REQUESTED_BY_USER');
    assert.equal(f.phase('place:SELL:'),0);assert.equal(f.phase(`cancel:${exitClientId}`),0);
    assert.equal(f.store.bot(bot.id).exitClientId,exitClientId);assert.equal(f.counts.placeSell,1);
    assert.equal(ordersCount(f.store),2);
  }finally{f.store.close();}
});
