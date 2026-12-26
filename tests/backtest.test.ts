import test from 'node:test';
import assert from 'node:assert/strict';
import { backtestSampleCount, runBacktest, selectedBacktestDays, simulateBacktestDay, summarizeBacktestDays } from '../server/backtest';
import { maxBacktestEnd } from '../shared/backtest-range';
import type { BotConfig } from '../shared/types';

const base:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:1,activationMode:'none',activationValue:.4,cancelDropPercent:2,cancelAfterMinutes:120,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
const start=Date.parse('2026-10-02T13:30:00Z');
const row=(second:number,price:number,high=price,low=price)=>({time:start+second*1000,open:price,high,low,close:price,closeTime:start+second*1000+999});

test('repetition ignores drop cancellation and submitted trailing orders never reset by attempt time while general expiry remains a cancellation',()=>{
  const config={...base,loop:true,loopEntryTimeoutSeconds:30,cancelAfterMinutes:undefined};
  const result=simulateBacktestDay(config,[row(0,100),row(1,98),row(31,98)],'2026-10-02',start,start+32_000);
  assert.equal(result.events.some(e=>e.kind==='drop'),false);assert.equal(result.events.some(e=>e.kind==='timeout'),false);assert.equal(result.events.some(e=>e.kind==='cancelled'),false);
  assert.equal(result.events.some(e=>e.label.includes('reinicia el intento')),false);
  const expired=simulateBacktestDay({...config,cancelAfterMinutes:1},[row(0,100),row(60,100)],'2026-10-02',start,start+61_000);
  assert.equal(expired.status,'cancelled');assert.equal(expired.events.some(e=>e.kind==='cancelled'),true);
});

test('historical simulation follows a low, buys on rebound and closes at stop loss',()=>{
  const result=simulateBacktestDay(base,[row(0,100),row(1,99),row(2,100),row(3,98.5)],'2026-10-02',start,start+4_000);
  assert.equal(result.status,'completed');assert.equal(result.trades.length,1);assert.equal(result.trades[0].entryPrice,100);assert.equal(result.trades[0].exitPrice,98.5);assert.ok(Math.abs(result.trades[0].pnlPercent+1.5)<1e-10);assert.deepEqual(result.events.filter(event=>event.kind==='entry'||event.kind==='exit').map(event=>event.kind),['entry','exit']);
});

test('a price drop before activation starts the configured pursuit only once',()=>{
  const config:BotConfig={...base,activationMode:'percent',activationValue:10,pursuit:{entryTrailingPercent:1,exitMode:'trailing',exitPercent:2}};
  const result=simulateBacktestDay(config,[row(0,100),row(1,100),row(2,98),row(3,99.1),row(4,99),row(5,99)],'2026-10-02',start,start+6_000);
  assert.equal(result.status,'open');assert.equal(result.trades.length,1);assert.equal(result.trades[0].pursuitUsed,true);assert.equal(result.events.filter(event=>event.kind==='pursuit').length,1);assert.equal(result.events.some(event=>event.kind==='activation'),false);
});

test('a finite entry with no trigger is reported as cancelled',()=>{
  const result=simulateBacktestDay({...base,cancelAfterMinutes:1},[row(0,100),row(1,100),row(60,100),row(61,100)],'2026-10-02',start,start+62_000);
  assert.equal(result.status,'cancelled');assert.equal(result.trades.length,0);assert.equal(result.pnlPercent,0);assert.match(result.events.at(-1)?.label??'',/cancelada/i);
});

test('historical ranges exclude weekends by default and can include them explicitly',()=>{
  assert.deepEqual(selectedBacktestDays('2026-10-02','2026-10-05',false),['2026-10-02','2026-10-05']);
  assert.deepEqual(selectedBacktestDays('2026-10-02','2026-10-05',true),['2026-10-02','2026-10-03','2026-10-04','2026-10-05']);
});

test('range workload counts the same one-second samples used by individual days',()=>{
  assert.equal(backtestSampleCount(2,'10:30:00','10:40:00'),1200);
  assert.equal(backtestSampleCount(5,'10:29:50','10:30:30'),200);
});

test('the range daily average is the arithmetic mean of the same individual results',()=>{
  const days=[{date:'2026-10-05',status:'completed' as const,pnlPercent:1.2,trades:[],events:[]},{date:'2026-10-06',status:'completed' as const,pnlPercent:.8,trades:[],events:[]}];
  const summary=summarizeBacktestDays(days);assert.equal(summary.averageDailyPnlPercent,1);assert.equal(summary.totalPnlPercent,2);assert.ok(summary.averageDailyPnlPercent>0);
});

test('95 calendar months respects leap days and month ends',()=>{
  assert.equal(maxBacktestEnd('2018-11-08'),'2026-10-08');
  assert.equal(maxBacktestEnd('2018-03-31'),'2026-02-28');
  assert.equal(maxBacktestEnd('2016-03-31'),'2024-02-29');
  assert.throws(()=>maxBacktestEnd('2026-02-30'),/inválida/);
});

test('a full 95-month backtest processes all days at one-second precision without the former workload cap',async()=>{
  let calls=0,active=0,peak=0;
  const request:typeof fetch=async input=>{
    active++;peak=Math.max(peak,active);calls++;
    try{
      await new Promise(resolve=>setImmediate(resolve));
      const query=new URL(String(input)).searchParams;assert.equal(query.get('interval'),'1s');
      const start=Number(query.get('startTime')),end=Number(query.get('endTime'));
      const rows=Array.from({length:Math.max(0,Math.ceil((end-start+1)/1000))},(_,i)=>{const t=start+i*1000;return [t,'100','100','100','100','1',t+999];});
      return new Response(JSON.stringify(rows));
    }finally{active--;}
  };
  const from='2018-11-08',to='2026-10-08';
  const result=await runBacktest({config:{...base,symbol:'LONGTESTUSDT'},dateFrom:from,dateTo:to,startTime:'10:30:00',endTime:'10:40:00',includeWeekends:true},request);
  const expected=selectedBacktestDays(from,to,true);
  assert.ok(backtestSampleCount(expected.length,'10:30:00','10:40:00')>120_000);
  assert.equal(calls,expected.length);assert.equal(peak,4);assert.equal(result.days.length,expected.length);
  assert.equal(result.days[0].date,from);assert.equal(result.days.at(-1)?.date,to);
  assert.equal(result.precision,'1s');assert.equal(result.summary.days,expected.length);assert.deepEqual(result.points,[]);
});

test('a range exceeding 95 months is rejected before requesting historical data',async()=>{
  await assert.rejects(()=>runBacktest({config:base,dateFrom:'2018-11-08',dateTo:'2026-10-09',startTime:'10:30:00',endTime:'10:40:00',includeWeekends:true},async()=>{throw new Error('Must not request data');}),/95 meses/);
});

test('incomplete or empty days are excluded from backtest summary and listed in missingDates',async()=>{
  const request:typeof fetch=async input=>{
    const query=new URL(String(input)).searchParams;
    const start=Number(query.get('startTime'));
    const day=new Date(start).toISOString().slice(0,10);
    if(day==='2026-10-01')return new Response(JSON.stringify([[start,'100','100','100','100','1',start+999]]));
    if(day==='2026-10-02')return new Response(JSON.stringify([]));
    return new Response(JSON.stringify([0,1000,2000].map(offset=>[start+offset,'100','100','100','100','1',start+offset+999])));
  };
  const result=await runBacktest({config:{...base,symbol:'INCOMPLETETESTUSDT'},dateFrom:'2026-10-01',dateTo:'2026-10-03',startTime:'10:30:00',endTime:'10:30:03',includeWeekends:true},request);
  assert.equal(result.requestedDays,3);
  assert.deepEqual(result.missingDates,['2026-10-01','2026-10-02']);
  assert.deepEqual(result.days.map(day=>day.date),['2026-10-03']);
  assert.equal(result.summary.days,1);
});
