import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { BinanceError } from '../server/binance';
import { chileLocal, chileScheduleLabel, chileStartTime, chileToUtc, defaultChileSchedule, todayChileSchedule, START_GRACE_MS } from '../shared/schedule';
import { configSchema, D } from '../server/rules';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:10,entryTrailingPercent:.5,activationMode:'percent',activationValue:.2,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,scheduledLocal:'2026-10-02T10:29'};
const due=Date.parse(chileToUtc(config.scheduledLocal!));
function fixture(){const store=new Store(':memory:');const gateway=new Demo(store);let clock=due-3600_000;const engine=new Engine(store,gateway,()=>clock);return {store,gateway,engine,time:(value:number)=>{clock=value;}};}
test('a slow first order response does not prevent simultaneous scheduled robots from starting',async()=>{
  const f=fixture();let release!:()=>void;
  const place=f.gateway.place.bind(f.gateway);let calls=0,bulkReads=0;
  const prices=f.gateway.prices.bind(f.gateway);
  f.gateway.prices=async symbols=>{bulkReads++;assert.deepEqual(symbols,['BTCUSDT','ETHUSDT']);return prices(symbols);};
  f.gateway.place=async params=>{calls++;assert.equal(f.store.bots().find(b=>b.entryClientId===params.newClientOrderId)?.entrySubmitted,true);if(params.symbol==='BTCUSDT')await new Promise<void>(resolve=>{release=resolve;});return place(params);};
  try{
    const first=await f.engine.create(config,randomUUID()),second=await f.engine.create({...config,symbol:'ETHUSDT'},randomUUID());
    f.time(due);const starting=f.engine.runScheduled();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,2);assert.equal(bulkReads,0);assert.equal(f.store.bot(second.id).status,'ENTRY_PENDING');
    assert.equal(f.store.bot(second.id).startedAt,new Date(due).toISOString());
    f.time(due+START_GRACE_MS+1);release();await starting;
    assert.notEqual(f.store.bot(first.id).status,'SCHEDULE_MISSED');assert.notEqual(f.store.bot(second.id).status,'SCHEDULE_MISSED');
    await f.engine.runScheduled();assert.equal(calls,2);
  }finally{f.store.close();}
});

test('a failed symbol lookup does not prevent another scheduled symbol from starting',async()=>{
  const f=fixture(),lookup=f.gateway.symbolInfo.bind(f.gateway);
  f.gateway.symbols=async()=>{throw new Error('must not download the whole catalog');};
  f.gateway.symbolInfo=async symbol=>{if(symbol==='BTCUSDT')throw new BinanceError(-1001);return lookup(symbol);};
  try{
    const first=await f.engine.create(config,randomUUID()),second=await f.engine.create({...config,symbol:'ETHUSDT'},randomUUID());
    f.time(due);await f.engine.runScheduled();
    assert.equal(f.store.bot(first.id).status,'SCHEDULED');assert.equal(f.store.bot(first.id).entrySubmitted,false);
    assert.equal(f.store.bot(second.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(second.id).entrySubmitted,true);
  }finally{f.store.close();}
});

test('scheduled robots avoid bulk prices and validate invalid symbols independently',async()=>{
  const f=fixture(),lookup=f.gateway.symbolInfo.bind(f.gateway);
  f.gateway.prices=async()=>{throw new BinanceError(-1121);};
  f.gateway.symbolInfo=async symbol=>symbol==='BTCUSDT'?undefined:lookup(symbol);
  try{
    const first=await f.engine.create(config,randomUUID()),second=await f.engine.create({...config,symbol:'ETHUSDT'},randomUUID());
    f.time(due);await f.engine.runScheduled();
    assert.equal(f.store.bot(first.id).entrySubmitted,false);
    assert.equal(f.store.bot(second.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(second.id).entrySubmitted,true);
  }finally{f.store.close();}
});

test('scheduled dispatch limits concurrent sends and does not wait for monitoring between orders',async()=>{
  const f=fixture();const place=f.gateway.place.bind(f.gateway),releases:(()=>void)[]=[];
  let inflight=0,maxInflight=0,calls=0;
  f.gateway.place=async params=>{calls++;inflight++;maxInflight=Math.max(maxInflight,inflight);await new Promise<void>(resolve=>releases.push(resolve));try{return await place(params);}finally{inflight--;}};
  try{
    for(let i=0;i<10;i++)await f.engine.create(config,randomUUID());
    f.time(due);const starting=f.engine.runScheduled();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,8);releases.shift()!();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,9);
    while(calls<10){releases.shift()!();await new Promise(resolve=>setImmediate(resolve));}
    for(const release of releases)release();await starting;
    assert.equal(maxInflight,8);assert.equal(f.store.bots().every(b=>b.entrySubmitted),true);
  }finally{f.store.close();}
});

test('stopping during shared schedule validation prevents that robot from sending a BUY',async()=>{
  const f=fixture();const account=f.gateway.account.bind(f.gateway);let release!:()=>void;
  f.gateway.account=async()=>{await new Promise<void>(resolve=>{release=resolve;});return account();};
  try{
    const one=await f.engine.create(config,randomUUID()),two=await f.engine.create({...config,symbol:'ETHUSDT'},randomUUID());
    f.time(due);const starting=f.engine.runScheduled();await new Promise(resolve=>setImmediate(resolve));
    f.engine.requestStop(one.id);release();await starting;
    assert.equal(f.store.bot(one.id).entrySubmitted,false);assert.equal(f.store.bot(two.id).entrySubmitted,true);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  }finally{f.store.close();}
});
test('scheduled exact activation compares against the quote at execution, not when scheduling',async()=>{
  const f=fixture();try{
    f.store.set('demo-price-BTCUSDT','70000');
    const bot=await f.engine.create({...config,activationMode:'price',activationValue:65000},randomUUID());
    assert.equal(bot.status,'SCHEDULED');assert.equal(bot.entrySubmitted,false);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
    f.store.set('demo-price-BTCUSDT','60000');f.time(due);await f.engine.runScheduled();
    assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(bot.id).entryOrder?.stopPrice,'65000');
  }finally{f.store.close();}
});
test('scheduled exact activation still blocks sending if it is invalid at the due time',async()=>{
  const f=fixture();try{
    const bot=await f.engine.create({...config,activationMode:'price',activationValue:60000},randomUUID());
    assert.equal(bot.status,'SCHEDULED');f.time(due);await f.engine.runScheduled();
    assert.equal(f.store.bot(bot.id).status,'ERROR');assert.equal(f.store.bot(bot.id).entrySubmitted,false);
    assert.match(f.store.bot(bot.id).error!,/superar el precio actual/);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.store.close();}
});
test('Chile local time converts independently of host/browser zone, including seasonal offset',()=>{
  assert.equal(chileToUtc('2026-10-02T10:29'),'2026-10-02T13:29:00.000Z');
  assert.equal(chileToUtc('2026-07-02T10:29'),'2026-07-02T14:29:00.000Z');
  for(const local of ['2026-01-15T10:29','2026-07-15T10:29','2026-10-02T10:29'])assert.equal(chileLocal(new Date(chileToUtc(local))),local);
  assert.throws(()=>chileToUtc('2026-02-30T10:29'));assert.throws(()=>chileToUtc('2026-10-02T25:29'));assert.throws(()=>chileToUtc('2026-09-06T00:30'),/no existe/);assert.throws(()=>chileToUtc('2026-04-04T23:30'),/se repite/);
});
test('scheduled bot reserves capital but places no order before selected Chile time',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());assert.equal(bot.status,'SCHEDULED');assert.equal(bot.entrySubmitted,false);assert.equal(bot.entryParams,undefined);assert.equal((await f.engine.dashboard()).reserved,'200');
    await f.engine.reconcile();f.time(due-1);await f.engine.runScheduled();assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
    f.time(due);await Promise.all([f.engine.runScheduled(),f.engine.runScheduled()]);assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(bot.id).startedAt,new Date(due).toISOString());assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);await f.engine.runScheduled();assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  }finally{f.store.close();}
});

test('fixed-capital schedules register locally while Binance reads and reconciliation are stalled',async()=>{
  const f=fixture();let release!:()=>void;let reads=0;
  const account=f.gateway.account.bind(f.gateway),symbols=f.gateway.symbols.bind(f.gateway),ticker=f.gateway.ticker.bind(f.gateway);
  f.gateway.account=async()=>{reads++;throw new Error('Binance unavailable');};
  f.gateway.symbols=async()=>{reads++;throw new Error('Binance unavailable');};
  f.gateway.ticker=async()=>{reads++;throw new Error('Binance unavailable');};
  try{
    const blocked=f.engine.exclusive(()=>new Promise<void>(resolve=>{release=resolve;}));
    const one=await f.engine.create(config,randomUUID());
    const two=await f.engine.create({...config,symbol:'ETHUSDT'},randomUUID());
    assert.equal(one.status,'SCHEDULED');assert.equal(two.status,'SCHEDULED');assert.equal(reads,0);
    assert.equal(one.capitalReserved,'200');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
    release();await blocked;
    f.time(due);await f.engine.runScheduled();
    assert.equal(reads,3); // Account and two public quotes start independently; no full catalog read.
    assert.equal(f.store.bot(one.id).entrySubmitted,false);assert.equal(f.store.bot(two.id).entrySubmitted,false);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.gateway.account=account;f.gateway.symbols=symbols;f.gateway.ticker=ticker;f.store.close();}
});

test('temporary Binance outage at the scheduled time retries within grace without duplicate BUY',async()=>{
  const f=fixture();const original=f.gateway.account.bind(f.gateway);let attempts=0;
  try{
    const bot=await f.engine.create(config,randomUUID());
    f.gateway.account=async()=>{if(++attempts===1)throw new BinanceError(-1001);return original();};
    f.time(due);await f.engine.runScheduled();
    assert.equal(f.store.bot(bot.id).status,'SCHEDULED');assert.equal(f.store.bot(bot.id).entrySubmitted,false);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
    f.time(Date.parse(f.store.bot(bot.id).scheduledRetryAt!));await f.engine.runScheduled();
    assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
    await f.engine.runScheduled();assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  }finally{f.gateway.account=original;f.store.close();}
});

test('a rejected schedule with no BUY intent does not poll an order ID that was never sent',async()=>{
  const f=fixture();let queries=0;
  try{
    const bot=await f.engine.create(config,randomUUID());
    f.gateway.symbolInfo=async()=>{throw new Error('Símbolo no disponible');};
    f.gateway.order=async()=>{queries++;return undefined;};
    f.time(due);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).status,'ERROR');
    assert.equal(f.store.bot(bot.id).entrySubmitted,false);
    await f.engine.reconcile();assert.equal(queries,0);
  }finally{f.store.close();}
});

test('seconds and default 10:29:50 survive Chile conversion and select the next future date',()=>{
  assert.equal(chileToUtc('2026-10-02T10:29:50'),'2026-10-02T13:29:50.000Z');
  assert.equal(chileToUtc('2026-07-02T10:29:50'),'2026-07-02T14:29:50.000Z');
  assert.equal(chileLocal(new Date('2026-10-02T13:29:50Z'),true),'2026-10-02T10:29:50');
  assert.equal(defaultChileSchedule(new Date('2026-10-02T13:29:49Z')),'2026-10-02T10:29:50');
  assert.equal(defaultChileSchedule(new Date('2026-10-02T13:29:50Z')),'2026-10-03T10:29:50');
  assert.equal(defaultChileSchedule(new Date('2026-12-31T23:00:00Z')),'2027-01-01T10:29:50');
  assert.throws(()=>chileToUtc('2026-10-02T10:29:60'));
  assert.throws(()=>chileToUtc('2026-09-06T00:30:40'),/no existe/);
  assert.throws(()=>chileToUtc('2026-04-04T23:30:40'),/se repite/);
  assert.equal(chileStartTime('2026-10-02T10:29:50'),'10:29:50');
  assert.equal(chileStartTime('10:29'),'10:29:00');
  assert.throws(()=>chileStartTime('24:00'));
  assert.throws(()=>chileStartTime('28:72:99'));
  assert.throws(()=>chileStartTime('10:60:00'));
  assert.throws(()=>chileStartTime('10:29:60'));
  assert.equal(configSchema.safeParse({...config,scheduledLocal:'28:72:99'}).success,false);
  assert.equal(configSchema.safeParse({...config,scheduledLocal:'2026-02-30T10:00:00'}).success,false);
  assert.equal(configSchema.safeParse({...config,scheduledLocal:'23:59:59'}).success,true);
  assert.equal(todayChileSchedule('10:29:50',new Date('2026-10-06T12:00:00Z')),'2026-10-06T10:29:50');
});

test('M19 chileScheduleLabel renders full Chilean date and time',()=>{
  assert.equal(chileScheduleLabel('10:29:50',new Date('2026-12-30T12:00:00Z')),'30 dic 2026 · 10:29:50 Chile');
  assert.equal(chileScheduleLabel('2026-12-30T10:29:50'),'30 dic 2026 · 10:29:50 Chile');
});

test('second-precision start persists and never submits at the preceding second',async()=>{
  const f=fixture();const secondsConfig={...config,scheduledLocal:'2026-10-02T10:29:50'};const secondsDue=Date.parse(chileToUtc(secondsConfig.scheduledLocal));
  try{const bot=await f.engine.create(secondsConfig,randomUUID());assert.equal(bot.scheduledAt,'2026-10-02T13:29:50.000Z');
    f.time(secondsDue-1);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).entrySubmitted,false);
    f.time(secondsDue);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).entrySubmitted,true);assert.equal(f.store.bot(bot.id).startedAt,'2026-10-02T13:29:50.000Z');
  }finally{f.store.close();}
});
test('start uses fresh price/filters and percentage activation but keeps reserved capital fixed',async()=>{
  const f=fixture();try{const bot=await f.engine.create({...config,capitalMode:'percent',capital:20},randomUUID());f.store.set('demo-price-BTCUSDT','70000');f.time(due);await f.engine.runScheduled();const started=f.store.bot(bot.id);assert.equal(started.capitalReserved,'200');assert.equal(started.entryOrder?.stopPrice,'70140');assert.ok(D(started.entryOrder!.origQty).mul(70000).lt(200));
  }finally{f.store.close();}
});
test('restart preserves schedule; late startup misses it and releases reservation without trading',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());const restarted=new Engine(f.store,f.gateway,()=>due+START_GRACE_MS+1);await restarted.runScheduled();const missed=f.store.bot(bot.id);assert.equal(missed.status,'SCHEDULE_MISSED');assert.equal(missed.entrySubmitted,false);assert.equal((await restarted.dashboard()).reserved,'0');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);await restarted.reconcile();assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.store.close();}
});
test('recovery within grace sends once; a second recovery reconciles rather than sends again',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());const first=new Engine(f.store,f.gateway,()=>due+5000);await first.runScheduled();const second=new Engine(f.store,f.gateway,()=>due+6000);await second.runScheduled();await second.reconcile();assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  }finally{f.store.close();}
});
test('cancellation before scheduled start releases reserve and never touches Binance',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());f.gateway.cancel=async()=>{throw new Error('Should never cancel an unsent order');};await f.engine.cancel(bot.id);f.time(due);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).status,'CANCELLED');assert.equal((await f.engine.dashboard()).available,'1000');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.store.close();}
});
test('low balance does not block a conditional scheduled entry before its purchase condition',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());const original=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{const a=await original();a.balances.find(b=>b.asset==='USDT')!.free='100';return a;};f.time(due);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(f.store.bot(bot.id).entrySubmitted,true);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);await f.engine.cancel(bot.id);assert.equal(f.store.bot(bot.id).status,'CANCELLED');
  }finally{f.store.close();}
});
test('past dates rejected and changed activation prices revalidated at execution',async()=>{
  const f=fixture();try{f.time(due);await assert.rejects(()=>f.engine.create(config,randomUUID()),/futuras/);f.time(due-3600_000);const bot=await f.engine.create({...config,activationMode:'price',activationValue:65000},randomUUID());f.store.set('demo-price-BTCUSDT','70000');f.time(due);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).status,'ERROR');assert.equal(f.store.bot(bot.id).entrySubmitted,false);assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.store.close();}
});
test('slow validation crossing the deadline omits the start and releases the reserve',async()=>{
  const f=fixture();try{const bot=await f.engine.create(config,randomUUID());const original=f.gateway.account.bind(f.gateway);f.gateway.account=async()=>{const a=await original();f.time(due+START_GRACE_MS+1);return a;};f.time(due);await f.engine.runScheduled();assert.equal(f.store.bot(bot.id).status,'SCHEDULE_MISSED');assert.equal(f.store.bot(bot.id).entrySubmitted,false);assert.equal((await f.engine.dashboard()).reserved,'0');assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{f.store.close();}
});
test('schedule, environment and frozen reservation survive a full SQLite close/reopen',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'spot-schedule-test-'));const path=join(dir,'db.sqlite');let store=new Store(path);
  try{const engine=new Engine(store,new Demo(store),()=>due-3600_000);const bot=await engine.create(config,randomUUID());store.close();store=new Store(path);const recovered=new Engine(store,new Demo(store),()=>due);assert.equal(store.bot(bot.id).scheduledAt,new Date(due).toISOString());assert.equal(store.bot(bot.id).capitalReserved,'200');assert.equal(store.bot(bot.id).environment,'demo');await recovered.runScheduled();await recovered.runScheduled();assert.equal(store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);
  }finally{store.close();for(const suffix of ['','-wal','-shm'])rmSync(path+suffix,{force:true});rmdirSync(dir);}
});
