import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateBacktestDay } from '../server/backtest';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:1,activationMode:'none',activationValue:0,cancelDropPercent:2,cancelAfterMinutes:1,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
const start=Date.parse('2026-10-02T13:30:00Z'),end=start+120_000;
const row=(second:number,price:number)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999});

test('historical pursuit uses its own stop and keeps the initial general deadline',()=>{
  const result=simulateBacktestDay({...config,pursuit:{entryTrailingPercent:1,exitMode:'stop',exitPercent:3}},[row(0,100),row(10,98),row(11,99),row(12,97.5),row(60,96.1),row(70,95)],'2026-10-02',start,end);
  assert.equal(result.trades.length,1);assert.equal(result.trades[0].pursuitUsed,true);assert.equal(result.trades[0].exitTime,start+70_000);assert.equal(result.events.filter(event=>event.kind==='timeout').length,1);assert.equal(result.events.find(event=>event.kind==='timeout')?.time,start+60_000);
});

test('historical loop cannot reset the general deadline or enter a third cycle',()=>{
  const result=simulateBacktestDay({...config,cancelDropPercent:undefined,loop:true},[row(0,100),row(1,101),row(2,99),row(3,100),row(60,100),row(61,98),row(62,100)],'2026-10-02',start,end);
  assert.equal(result.trades.length,2);assert.equal(result.trades[1].exitTime,start+61_000);assert.equal(result.events.filter(event=>event.kind==='timeout').length,1);assert.equal(result.events.find(event=>event.kind==='timeout')?.time,start+60_000);
});

test('historical decline without pursuit cancels from fixed initial reference',()=>{
  const result=simulateBacktestDay({...config,entryTrailingPercent:10,startDelaySeconds:30,cancelOpenDropPercent:2},[row(0,100),row(1,105),row(2,99),row(3,98)],'2026-10-02',start,end);
  assert.equal(result.status,'cancelled');assert.equal(result.events.find(event=>event.kind==='cancelled')?.time,start+3_000);assert.equal(result.trades.length,0);
});
