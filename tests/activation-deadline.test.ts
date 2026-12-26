import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ActivationDeadlineError, retryDeadline } from '../server/activation-deadline';
import { ActivationQueue } from '../server/activation-queue';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { BinanceError } from '../server/binance';
import { isActiveRun } from '../shared/execution-state';
import { prepareImmediateRetry } from '../server/immediate-retry';
import type { RobotPreset } from '../shared/types';

const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
for(const action of ['stop','expire','continue','read-error'] as const){
  test(`recovered entry respects ${action} during reconciliation`,{timeout:5000},async()=>{
    const store=new Store(':memory:'),gateway=new Demo(store),robot=preset();
    let now=Date.parse('2026-10-14T13:29:58Z');
    const engine=new Engine(store,gateway,()=>now);
    const id=randomUUID(),createdAt=new Date(now).toISOString();
    store.savePreset(robot);
    store.save({id,presetId:robot.id,environment:'demo',config:robot.config,status:'CREATING',createdAt,updatedAt:createdAt,
      capitalReserved:'50',entryClientId:id,exitClientId:'exit',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,
      startDeadlineAt:new Date(now+1000).toISOString(),
      entryParams:{symbol:'BTCUSDT',newClientOrderId:id,side:'BUY',type:'STOP_LOSS',quantity:'0.001',trailingDelta:'100'}});
    let release!:()=>void,notify!:()=>void;
    const entered=new Promise<void>(resolve=>{notify=resolve;});
    const wait=new Promise<void>(resolve=>{release=resolve;});
    const lookup=gateway.order.bind(gateway),place=gateway.place.bind(gateway);
    let sends=0;
    gateway.place=async params=>{sends++;return place(params);};
    gateway.order=async (...args)=>{
      notify();
      await wait;
      if(action==='read-error')throw new Error('Simulated read error');
      return lookup(...args);
    };
    const running=engine.reconcile();
    try{
      await entered;
      if(action==='stop')assert.equal(engine.requestStop(id).status,'CANCELLED');
      if(action==='expire')now+=1000;
      release();
      await running;
      gateway.order=lookup;
      if(action==='read-error'){
        assert.equal(store.bot(id).status,'ERROR');
        assert.equal(isActiveRun(store.bot(id)),true);
        assert.throws(()=>prepareImmediateRetry(robot,store.bots(),[]),/pendiente/);
      }
      await engine.reconcile();
      await engine.reconcile();
      const blocked=action==='stop'||action==='expire';
      assert.equal(sends,blocked?0:1);
      assert.equal(store.bot(id).status,blocked?'CANCELLED':'ENTRY_PENDING');
      assert.equal(store.bot(id).entrySubmitted,!blocked);
    }finally{
      release();
      await running;
      store.close();
    }
  });
}
const preset=():RobotPreset=>({id:randomUUID(),sortOrder:1,environment:'demo',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),config:{symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}});
test('optional maximum time means today in Chile; past and invalid times are rejected',()=>{
  const now=new Date('2026-10-14T13:29:45Z');assert.equal(retryDeadline('10:30:00',now),'2026-10-14T13:30:00.000Z');assert.equal(retryDeadline(undefined,now),undefined);
  assert.throws(()=>retryDeadline('10:29:30',now),/futura/);assert.throws(()=>retryDeadline('25:00:00',now));
});
test('queued retry expires on restart without invoking its callback',async()=>{
  const store=new Store(':memory:');let clock=Date.now();const originalNow=Date.now;Date.now=()=>clock;let calls=0;
  const queue=new ActivationQueue(store,async()=>{calls++;throw new Error('Must not start');});
  try{queue.enqueue([preset()],new Date(clock+1000).toISOString());clock+=1000;const recovered=new ActivationQueue(store,async()=>{calls++;throw new Error('Must not start');});recovered.start();await turn();assert.equal(calls,0);assert.equal(recovered.list()[0].status,'expired');recovered.stop();}
  finally{Date.now=originalNow;queue.stop();store.close();}
});
test('transient retry delay is bounded by maximum time and becomes expired without another attempt',async()=>{
  const store=new Store(':memory:');let clock=Date.now();const originalNow=Date.now;Date.now=()=>clock;let calls=0;
  const queue=new ActivationQueue(store,async()=>{calls++;throw new BinanceError(-1001);});
  try{const deadline=new Date(clock+1000).toISOString();queue.enqueue([preset()],deadline);queue.start();await turn();assert.equal(queue.list()[0].retryAt,deadline);queue.stop();clock+=1000;
    const recovered=new ActivationQueue(store,async()=>{calls++;throw new Error('Must not retry');});recovered.start();await turn();assert.equal(calls,1);assert.equal(recovered.list()[0].status,'expired');recovered.stop();
  }finally{Date.now=originalNow;queue.stop();store.close();}
});
test('validation finishing after maximum time cannot send or persist a fresh BUY',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);let clock=Date.parse('2026-10-14T13:29:50Z');const engine=new Engine(store,gateway,()=>clock);
  const ticker=gateway.ticker.bind(gateway);gateway.ticker=async symbol=>{const value=await ticker(symbol);clock+=10_000;return value;};
  try{await assert.rejects(()=>engine.create(preset().config,randomUUID(),undefined,undefined,undefined,'2026-10-14T13:30:00Z'),ActivationDeadlineError);assert.equal(store.bots().length,0);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);}
  finally{store.close();}
});
test('a persisted unsent intent recovered after maximum time is cancelled instead of replayed',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway,()=>Date.parse('2026-10-14T13:30:00Z'));const p=preset();
  try{store.save({id:'unfinished',environment:'demo',config:p.config,status:'CREATING',startDeadlineAt:'2026-10-14T13:30:00Z',entryParams:{symbol:'BTCUSDT',newClientOrderId:'buy'},entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,capitalReserved:'100',entryClientId:'buy',exitClientId:'sell',createdAt:p.createdAt,updatedAt:p.updatedAt});
    await engine.reconcile();assert.equal(store.bot('unfinished').status,'CANCELLED');assert.equal(store.bot('unfinished').entryParams,undefined);assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{store.close();}
});
test('a retry started before maximum time keeps its order after the deadline',async()=>{
  const store=new Store(':memory:'),gateway=new Demo(store);let clock=Date.parse('2026-10-14T13:29:59Z');const engine=new Engine(store,gateway,()=>clock);
  try{const bot=await engine.create(preset().config,randomUUID(),undefined,undefined,undefined,'2026-10-14T13:30:00Z');assert.equal(bot.status,'ENTRY_PENDING');clock+=2000;await engine.reconcile();assert.equal(store.bot(bot.id).status,'ENTRY_PENDING');assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,1);}
  finally{store.close();}
});
