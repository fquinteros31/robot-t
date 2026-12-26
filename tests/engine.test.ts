import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { Demo, demoSymbols } from '../server/demo';
import { Engine } from '../server/engine';
import { BinanceError } from '../server/binance';
import { bips, configSchema, D, entryParams, floorStep } from '../server/rules';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:10,entryTrailingPercent:.5,activationMode:'none',activationValue:.2,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
function fixture(){const store=new Store(':memory:');const gateway=new Demo(store);const engine=new Engine(store,gateway);return {store,gateway,engine};}
test('immediate activation reuses the validated account instead of reading it twice',async()=>{
  const {engine,store,gateway}=fixture();const original=gateway.account.bind(gateway);let reads=0;
  gateway.account=async()=>{reads++;return original();};
  try{const bot=await engine.create(config,randomUUID());assert.equal(bot.status,'ENTRY_PENDING');assert.equal(reads,1);}
  finally{store.close();}
});
test('opt-in fallback sizes a fixed entry from fresh free and total USDT, and sends once',async()=>{
  const {engine,store,gateway}=fixture();
  const account=gateway.account.bind(gateway);
  let free='400',locked='0';
  gateway.account=async()=>{
    const snapshot=await account();
    Object.assign(snapshot.balances.find(balance=>balance.asset==='USDT')!,{free,locked});
    return snapshot;
  };
  const settings={...config,capital:450,capitalFallbackPercent:97};
  try{
    const id=randomUUID(),run=await engine.create(settings,id);
    assert.equal(run.capitalReserved,'388');
    assert.equal(run.config.capital,450);
    const info=await gateway.symbolInfo(settings.symbol);
    const quote=await gateway.ticker(settings.symbol);
    assert.equal(run.entryOrder?.origQty,entryParams(settings,info!,quote,'388').quantity);
    assert.equal((await engine.create(settings,id)).entryOrder?.orderId,run.entryOrder?.orderId);
    assert.equal((await gateway.openOrders(settings.symbol)).length,1);
    free='410';locked='100';
    assert.equal((await engine.preview(settings)).target,'410');
    free='450';
    assert.equal((await engine.preview(settings)).target,'450');
    free='0';
    await assert.rejects(engine.create(settings,randomUUID()),/LOT_SIZE|NOTIONAL/);
    assert.equal((await gateway.openOrders(settings.symbol)).length,1);
  }finally{store.close();}
});
test('native parameters, decimal precision and side-specific trailing filters',()=>{
  assert.equal(floorStep('0.123456789','0.00001'),'0.12345');assert.equal(bips(.5,demoSymbols[0],'BUY'),'50');assert.throws(()=>bips(.001,demoSymbols[0],'BUY'));
  const params=entryParams(config,demoSymbols[0],'64250','200');assert.equal(params.type,'STOP_LOSS');assert.equal(params.trailingDelta,'50');assert.equal(params.stopPrice,undefined);assert.equal(params.quoteOrderQty,undefined);
  const activated=entryParams({...config,activationMode:'percent',activationValue:.2},demoSymbols[0],'64250','200');assert.equal(activated.stopPrice,'64378.5');
  assert.throws(()=>entryParams({...config,activationMode:'price',activationValue:1},demoSymbols[0],'64250','200'));
  assert.throws(()=>configSchema.parse({...config,sellPercent:50}));
});
test('pending configurations may exceed available capital and actual free balance remains visible',async()=>{
  const {engine,store}=fixture();const results=await Promise.allSettled([engine.create({...config,capital:600},randomUUID()),engine.create({...config,capital:600},randomUUID())]);assert.equal(results.filter(r=>r.status==='fulfilled').length,2);const d=await engine.dashboard();assert.equal(d.reserved,'1200');assert.equal(d.available,'1000');store.close();
});
test('when several entries compete, earlier fills consume balance and a later entry is cancelled with its reason',async()=>{
  const {engine,store,gateway}=fixture();const first=await engine.create({...config,capital:600},randomUUID());const second=await engine.create({...config,capital:600},randomUUID());await gateway.inject(first.entryClientId,'filled');await engine.reconcile();await gateway.inject(second.entryClientId,'filled');await engine.reconcile();const rejected=store.bot(second.id);assert.equal(rejected.status,'CANCELLED');assert.match(rejected.error!,/saldo disponible/i);store.close();
});
test('a definite insufficient-balance rejection at submission is recorded as a cancelled run',async()=>{
  const {engine,store,gateway}=fixture();gateway.place=async()=>{throw new BinanceError(-2010);};const bot=await engine.create(config,randomUUID());assert.equal(bot.status,'CANCELLED');assert.equal(bot.tradingDisabled,true);assert.match(bot.error!,/saldo disponible insuficiente/i);assert.equal((await engine.dashboard()).reserved,'0');store.close();
});
test('duplicate creation and partial fills produce exactly ONE exit only after FILLED',async()=>{
  const {engine,store,gateway}=fixture();const id=randomUUID();const bot=await engine.create(config,id);const same=await engine.create(config,id);assert.equal(same.id,bot.id);assert.equal(store.bots().length,1);
  await gateway.inject(bot.entryClientId,'partial');await engine.reconcile();assert.equal(store.bot(id).status,'ENTRY_PARTIALLY_FILLED');assert.equal(store.bot(id).exitOrder,undefined);
  await gateway.inject(bot.entryClientId,'filled');await Promise.all([engine.reconcile(),engine.reconcile(),engine.reconcile()]);const protectedBot=store.bot(id);assert.equal(protectedBot.status,'MONITORING_ONLY');assert.equal(protectedBot.tradingDisabled,true);assert.ok(D(protectedBot.exitQty!).lt(protectedBot.buyQty!));assert.ok(D(protectedBot.exitQty!).lte(protectedBot.sellableQty!));assert.equal(protectedBot.exitOrder?.type,'STOP_LOSS');
  const count=store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n;assert.equal(count,2);await engine.reconcile();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);store.close();
});
test('after accepted SELL no routine creates, changes or cancels any order',async()=>{
  const {engine,store,gateway}=fixture();const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();
  const original=store.bot(bot.id).exitOrder;gateway.place=async()=>{throw new Error('FORBIDDEN create');};gateway.cancel=async()=>{throw new Error('FORBIDDEN cancel');};
  await gateway.inject(bot.entryClientId,'price','66000');await engine.reconcile();assert.deepEqual(store.bot(bot.id).exitOrder,original);assert.equal(store.bot(bot.id).highest,'66000');await engine.cancel(bot.id);assert.deepEqual(store.bot(bot.id).exitOrder,original);assert.equal(store.bot(bot.id).userStopRequested,true);
  await gateway.inject(bot.exitClientId,'sell');await engine.reconcile();const done=store.bot(bot.id);assert.equal(done.status,'COMPLETED');assert.ok(done.realizedPnl);assert.equal(done.tradingDisabled,true);assert.equal(done.feesComplete,true);await engine.reconcile();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM trades').get()!.n,1);store.close();
});
test('partial SELL selection leaves remaining inventory unmanaged and no second exit',async()=>{
  const {engine,store,gateway}=fixture();const bot=await engine.create({...config,sellPercent:50,partialConfirmed:true},randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();await gateway.inject(bot.exitClientId,'sell');await engine.reconcile();const done=store.bot(bot.id);assert.equal(done.status,'COMPLETED');assert.ok(D(done.remainingQty!).gt(0));assert.ok(D(done.exitQty!).lt(D(done.sellableQty!).mul('.501')));assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);store.close();
});
test('STOP_LOSS market protection uses average fill price and no trailingDelta',async()=>{
  const {engine,store,gateway}=fixture();const bot=await engine.create({...config,exitMode:'stop'},randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();const done=store.bot(bot.id);assert.equal(done.exitOrder?.stopPrice,'63607.5');const params=JSON.parse(String(store.db.prepare('SELECT params FROM demo_orders WHERE client_id=?').get(bot.exitClientId)!.params));assert.equal(params.type,'STOP_LOSS');assert.equal(params.trailingDelta,undefined);store.close();
});
test('manual cancellation releases reserve or protects an already partial purchase',async()=>{
  const {engine,store,gateway}=fixture();const bot=await engine.create(config,randomUUID());await engine.cancel(bot.id);assert.equal(store.bot(bot.id).status,'CANCELLED');assert.equal((await engine.dashboard()).available,'1000');const b=await engine.create(config,randomUUID());await gateway.inject(b.entryClientId,'partial');await engine.cancel(b.id);assert.equal(store.bot(b.id).status,'MONITORING_ONLY');assert.equal(store.bot(b.id).entryOrder?.status,'CANCELED');assert.equal(store.bot(b.id).exitOrder?.side,'SELL');store.close();
});
test('lost SELL response, recovery finds already-filled exit without resubmitting',async()=>{
  const {engine,store,gateway}=fixture();const original=gateway.place.bind(gateway);let sells=0;gateway.place=async p=>{const order=await original(p);if(p.side==='SELL'){sells++;await gateway.inject(p.newClientOrderId,'sell');throw new BinanceError(-1007,true);}return order;};
  const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();assert.equal(store.bot(bot.id).status,'EXIT_CREATING');
  const recovered=new Engine(store,gateway);await recovered.reconcile();assert.equal(store.bot(bot.id).status,'COMPLETED');assert.equal(sells,1);assert.equal(store.bot(bot.id).tradingDisabled,true);store.close();
});
test('unknown SELL outcome not found stays unprotected and never blindly retries',async()=>{
  const {engine,store,gateway}=fixture();const original=gateway.place.bind(gateway);let sells=0;gateway.place=async p=>{if(p.side==='SELL'){sells++;throw new BinanceError(-1007,true);}return original(p);};const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();await engine.reconcile();await engine.reconcile();assert.equal(sells,1);assert.equal(store.bot(bot.id).tradingDisabled,false);assert.match(store.bot(bot.id).error!,/SIN PROTECCIÓN/);store.close();
});
test('definite SELL rejection retries protection, then disables permanently',async()=>{
  const {engine,store,gateway}=fixture();const original=gateway.place.bind(gateway);let attempts=0;gateway.place=async p=>{if(p.side==='SELL'&&attempts++===0)throw new BinanceError(-2010);return original(p);};const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();assert.equal(store.bot(bot.id).tradingDisabled,false);await engine.reconcile();assert.equal(store.bot(bot.id).tradingDisabled,true);assert.equal(attempts,2);store.close();
});
test('SQLite restart recovers FILLED entry and never duplicates persisted exit',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'spot-robots-test-'));const path=join(dir,'db.sqlite');let store=new Store(path);
  try{let gateway=new Demo(store);let engine=new Engine(store,gateway);const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');store.close();store=new Store(path);gateway=new Demo(store);engine=new Engine(store,gateway);await engine.reconcile();assert.equal(store.bot(bot.id).tradingDisabled,true);store.close();store=new Store(path);gateway=new Demo(store);engine=new Engine(store,gateway);await engine.reconcile();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,2);}finally{store.close();for(const suffix of ['','-wal','-shm'])rmSync(path+suffix,{force:true});rmdirSync(dir);}
});
test('restart before intent sends entry once; uncertain entry never resubmits',async()=>{
  const {engine,store,gateway}=fixture();const id=randomUUID();const bot=await engine.create(config,id);
  // Model a crash after saving configuration and before a network request.
  store.db.prepare('DELETE FROM demo_orders WHERE client_id=?').run(bot.entryClientId);
  bot.entryOrder=undefined;bot.entrySubmitted=false;bot.status='CREATING';store.save(bot);
  await engine.reconcile();assert.equal(store.bot(id).status,'ENTRY_PENDING');assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  // Model lost confirmation with no order discoverable at the exchange.
  store.db.prepare('DELETE FROM demo_orders WHERE client_id=?').run(bot.entryClientId);
  let sent=0;const original=gateway.place.bind(gateway);gateway.place=async p=>{sent++;return original(p);};
  await engine.reconcile();await engine.reconcile();assert.equal(sent,0);assert.equal(store.bot(id).status,'ERROR');assert.equal((await engine.dashboard()).reserved,'200');store.close();
});

for(const loop of [false,true])test(`additional reserve is ignored for ${loop?'repeat':'normal'} robots`,async()=>{
 const {engine,store}=fixture();try{
  const value={...config,loop,reservePercent:25};
  assert.equal(configSchema.parse(value).reservePercent,0);
  const {reservePercent:ignored,...withoutReserve}=value;
  assert.equal(configSchema.parse(withoutReserve).reservePercent,0);
  const preview=await engine.preview(value);assert.equal(preview.target,'200');assert.equal(preview.reserved,'200');
  const bot=await engine.create(value,randomUUID());assert.equal(bot.config.reservePercent,0);assert.equal(bot.capitalReserved,'200');
  assert.equal((await engine.dashboard()).reserved,'200');
 }finally{store.close();}
});
test('older pending runs report their original capital without the former reserve and keep orders intact',async()=>{
 const {engine,store}=fixture();try{
  const bot=await engine.create(config,randomUUID());
  bot.config={...bot.config,reservePercent:10};bot.capitalReserved='220';store.save(bot);
  const orders=JSON.stringify(bot.entryOrder),params=JSON.stringify(bot.entryParams);
  assert.equal((await engine.dashboard()).reserved,'200');
  const same=await engine.create(config,bot.id);assert.equal(JSON.stringify(same.entryOrder),orders);assert.equal(JSON.stringify(same.entryParams),params);
 }finally{store.close();}
});
