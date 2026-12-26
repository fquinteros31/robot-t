import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { tradingPriority, PRIORITY_LEAD_MS, BackgroundGate, BackgroundPausedError } from '../server/trading-priority';
import { BackgroundRead } from '../server/background-read';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { Runtime } from '../server/runtime';
import { ProbabilityReader } from '../server/probability';
import { fetchCandles } from '../server/backtest';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import { BacktestHistoryCache } from '../server/backtest-history-cache';
import { chileToUtc, START_GRACE_MS } from '../shared/schedule';
import type { Bot, BotConfig } from '../shared/types';
import type { Credentials } from '../server/security';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const scheduled=(at:number):Bot=>({id:'scheduled',config,environment:'real',status:'SCHEDULED',scheduledAt:new Date(at).toISOString(),createdAt:new Date(at).toISOString(),updatedAt:new Date(at).toISOString(),capitalReserved:'100',entryClientId:'buy',exitClientId:'sell',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false});

test('priority covers the lead window, due grace and unconfirmed orders, then releases accepted entries',()=>{
 const due=100_000,bot=scheduled(due);
 assert.equal(tradingPriority([bot],due-PRIORITY_LEAD_MS-1).paused,false);
 assert.equal(tradingPriority([bot],due-PRIORITY_LEAD_MS).paused,true);
 assert.equal(tradingPriority([bot],due+START_GRACE_MS).paused,true);
 assert.equal(tradingPriority([bot],due+START_GRACE_MS+1).paused,false);
 assert.equal(tradingPriority([{...bot,userStopRequested:true}],due).paused,false);
 for(const status of ['CREATING','ENTRY_FILLED','EXIT_CREATING'] as const)assert.equal(tradingPriority([{...bot,status}],due).paused,true);
 assert.equal(tradingPriority([{...bot,status:'ERROR',entrySubmitted:true}],due).paused,true);
 for(const status of ['ENTRY_PENDING','ENTRY_PARTIALLY_FILLED','MONITORING_ONLY','COMPLETED','SCHEDULE_MISSED'] as const)assert.equal(tradingPriority([{...bot,status}],due).paused,false);
 assert.equal(tradingPriority([],due,true).paused,true);
 assert.equal(tradingPriority([{...bot,status:'ENTRY_PENDING',entryOrder:{status:'FILLED'} as Bot['entryOrder']}],due).paused,true);
});

test('background snapshots preserve cached values and hold queued reads until priority clears',async()=>{
 let allowed=true,now=0,reads=0,release!:()=>void;
 const reader=new BackgroundRead<number>(()=>now,1,()=>allowed);
 reader.read('a',async()=>{reads++;await new Promise<void>(resolve=>{release=resolve;});return 1;},1);
 reader.read('b',async()=>{reads++;return 2;},1);await turn();assert.equal(reads,1);
 allowed=false;release();await turn();assert.equal(reads,1);
 assert.equal(reader.read('a',async()=>{reads++;return 9;},1).value,1);
 now=10;reader.read('a',async()=>{reads++;return 9;},1);assert.equal(reads,1);
 allowed=true;reader.read('b',async()=>3,1);await turn();assert.equal(reads,2);
 assert.equal(reader.read('b',async()=>3,1).value,2);
 reader.read('a',async()=>{reads++;return 9;},1);await turn();assert.equal(reads,3);
});

test('a pause between enqueuing and starting a load is deferred without a false read error',async()=>{
 let allowed=true,reads=0;const reader=new BackgroundRead<number>(Date.now,1,()=>allowed);
 reader.read('value',async()=>{reads++;return 1;},60_000);allowed=false;await turn();
 assert.equal(reads,0);assert.equal(reader.read('value',async()=>1,60_000).error,undefined);
 allowed=true;reader.read('value',async()=>{reads++;return 2;},60_000);await turn();
 assert.equal(reads,1);assert.equal(reader.read('value',async()=>3,60_000).value,2);
});

test('manual activation suppresses display balance reads before an order is registered and resumes afterwards',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);
 const account=gateway.account.bind(gateway);let reads=0,release!:()=>void;
 gateway.account=async()=>{reads++;if(reads===1)await new Promise<void>(resolve=>{release=resolve;});return account();};
 const creating=engine.create(config,randomUUID());
 try{
  await turn();assert.equal(engine.criticalWorkActive,true);engine.dashboardSnapshot();await turn();assert.equal(reads,1);
  release();await creating;assert.equal(engine.criticalWorkActive,false);engine.dashboardSnapshot();await turn();assert.equal(reads,2);
 }finally{release?.();await creating;store.close();}
});

test('priority in another environment also suppresses the selected account display',async()=>{
 const store=new Store(':memory:'),vault={encrypt:(c:Credentials)=>JSON.stringify(c),decrypt:(s:string)=>JSON.parse(s) as Credentials};
 const runtime=new Runtime(store,vault),engine=runtime.get('demo'),account=engine.gateway.account.bind(engine.gateway);let reads=0;
 engine.gateway.account=async()=>{reads++;return account();};
 try{
  const bot=scheduled(Date.now()+10_000);store.save(bot);assert.equal(runtime.priority().paused,true);
  engine.dashboardSnapshot();await turn();assert.equal(reads,0);
  store.save({...bot,status:'CANCELLED'});assert.equal(runtime.priority().paused,false);
  engine.dashboardSnapshot();await turn();assert.equal(reads,1);
 }finally{store.close();}
});

test('a purchase is protected and a sale is confirmed during priority while visual prices wait',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),due=Date.parse(chileToUtc('2026-10-21T10:30:00'));let now=due-20_000;
 const engine=new Engine(store,gateway,()=>now);let quotes=0;
 try{
  const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');
  await engine.create({...config,scheduledLocal:'2026-10-21T10:30:00'},randomUUID());
  const ticker=gateway.ticker.bind(gateway);gateway.ticker=async symbol=>{quotes++;return ticker(symbol);};
  await engine.reconcile();const bought=store.bot(bot.id);assert.equal(bought.exitOrder?.side,'SELL');assert.equal(bought.status,'MONITORING_ONLY');assert.equal(quotes,0);
  await gateway.inject(bought.exitClientId,'sell');quotes=0;await engine.reconcile();assert.equal(store.bot(bot.id).status,'COMPLETED');assert.equal(quotes,0);
 }finally{store.close();}
});

test('a protected position resumes visual prices when the next scheduled start is cancelled',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),due=Date.parse(chileToUtc('2026-10-21T10:30:00')),engine=new Engine(store,gateway,()=>due-20_000);
 try{
  const bot=await engine.create(config,randomUUID());await gateway.inject(bot.entryClientId,'filled');
  const next=await engine.create({...config,scheduledLocal:'2026-10-21T10:30:00'},randomUUID());await engine.reconcile();assert.equal(store.bot(bot.id).priceUpdatedAt,undefined);
  engine.requestStop(next.id);await engine.reconcile();assert.ok(store.bot(bot.id).priceUpdatedAt);
 }finally{store.close();}
});

test('probability readers do not download or cache a temporary priority pause as a failure',async()=>{
 const store=new Store(':memory:');let allowed=false,reads=0;
 const reader=new ProbabilityReader(store,async()=>{reads++;throw new Error('real download attempted');},()=>allowed);
 const now=new Date('2026-10-21T13:30:00Z');
 try{await assert.rejects(reader.get('BTCUSDT',now),BackgroundPausedError);assert.equal(reads,0);allowed=true;await assert.rejects(reader.get('BTCUSDT',now),/real download attempted/);assert.equal(reads,1);}finally{store.close();}
});

test('background waits resume automatically and remain cancellable during priority and shutdown',async()=>{
 let paused=true;const gate=new BackgroundGate(()=>({paused}),2);let ran=false;
 const waiting=gate.wait().then(()=>{ran=true;});await turn();assert.equal(ran,false);paused=false;await waiting;assert.equal(ran,true);
 paused=true;const controller=new AbortController(),cancelled=gate.wait(controller.signal);controller.abort();await assert.rejects(cancelled,/abort/i);
 const closing=gate.wait();gate.stop();await assert.rejects(closing,/abort/i);
});

test('history downloads stop between pages and resume without restarting completed pages',async()=>{
 let paused=false,reads=0;const gate=new BackgroundGate(()=>({paused}),2),start=Date.parse('2026-10-19T13:30:00Z'),end=start+1_001_000;
 const request:typeof fetch=async input=>{
  reads++;const cursor=Number(new URL(String(input)).searchParams.get('startTime'));
  const count=Math.min(1000,Math.ceil((end-cursor)/1000));if(reads===1)paused=true;
  return Response.json(Array.from({length:count},(_,i)=>[cursor+i*1000,'100','100','100','100','1',cursor+i*1000+999]));
 };
 const result=fetchCandles('BTCUSDT','1s',start,end,request,undefined,undefined,gate.wait);
 try{await turn();await turn();assert.equal(reads,1);await delay(5);assert.equal(reads,1);paused=false;assert.equal((await result).length,1001);assert.equal(reads,2);}finally{paused=false;await result;}
});

test('an optimizer in progress pauses between candidates and retains its progress',async()=>{
 let paused=false,completed=0;const gate=new BackgroundGate(()=>({paused}),2),controller=new AbortController();
 const plan=optimizationPlan({config,dateFrom:'2026-10-19',dateTo:'2026-10-19',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{entryTrailingPercent:[.5,1]},exitModes:['stop'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'});
 const request:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json(Array.from({length:8},(_,i)=>[start+i*1000,'100','100','100','100','1',start+i*1000+999]));};
 const running=runOptimization(plan,controller.signal,value=>{completed=value;if(value===1)paused=true;},request,new BacktestHistoryCache(),gate.wait);
 try{for(let i=0;i<10&&completed<1;i++)await turn();assert.equal(completed,1);await delay(5);assert.equal(completed,1);paused=false;assert.equal((await running).candidates.length,2);assert.equal(completed,2);}finally{paused=false;await running;}
});
