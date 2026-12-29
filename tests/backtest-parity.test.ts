import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, simulateBacktestDay } from '../server/backtest';
import { runOptimization } from '../server/backtest-optimization';
import { chileToUtc } from '../shared/schedule';
import type { BotConfig } from '../shared/types';

const base:BotConfig={
  symbol:'PARITYUSDT',capitalMode:'amount',capital:100,reservePercent:0,
  entryTrailingPercent:1,activationMode:'none',activationValue:0,
  exitMode:'stop',exitPercent:2,sellPercent:100,partialConfirmed:false,
};

test('runBacktest and runOptimization match identically on complete 1s data with zero cost',async()=>{
  const day='2026-10-05';
  Date.parse(chileToUtc(`${day}T10:30:00`));
  // Price drops to 98 (arms trailing buy), rebounds to 99.5 (buys), rises to 103, drops to 100.5 (exits stop).
  const closes=[100,98,99.5,103,100.5];
  const fetcher:typeof fetch=async input=>{
    const query=new URL(String(input)).searchParams;
    const reqStart=Number(query.get('startTime'));
    const rows=closes.map((price,index)=>{
      const t=reqStart+index*1000;
      return [t,String(price),String(price),String(price),String(price),'1',t+999];
    });
    return new Response(JSON.stringify(rows));
  };
  const range={dateFrom:day,dateTo:day,startTime:'10:30:00',endTime:'10:30:05',includeWeekends:true};
  const single=await runBacktest({config:base,...range},fetcher);
  const request={
    config:base,...range,
    fields:{entryTrailingPercent:{values:[1]},exitPercent:{values:[2]}},
    costPerSidePercent:0,
    validationPercent:0,
    criterion:'return',
    minTrades:0,
  };
  const optimized=await runOptimization(
    {request,configs:[base],dates:[day],combinations:1} as unknown as Parameters<typeof runOptimization>[0],
    new AbortController().signal,
    ()=>{},
    fetcher,
  );

  assert.equal(single.days.length,1);
  assert.equal(optimized.candidates.length,1);
  assert.deepEqual(optimized.missingDates,single.missingDates);
  const candidate=optimized.candidates[0].training;
  assert.ok(Math.abs(candidate.averageDailyNetPercent-single.summary.averageDailyPnlPercent)<1e-9);
  assert.equal(candidate.completedTrades,single.summary.completedTrades);
  assert.equal(candidate.openTrades,single.summary.openTrades);
});

test('simulation session-rise boundary matches the decimal predicate at reference 100 / 5%',()=>{
  // The documented live rule (shared/engine-policy sessionRiseReached) and the
  // simulator latch coincide on this exact boundary: 104.9999 no, 105 yes.
  const start=Date.parse('2026-10-05T13:30:00Z');
  const config={...base,loop:true,loopEntryTimeoutSeconds:60,loopMaxBuys:3,loopStopRisePercent:5};
  const candles=(prices:number[])=>prices.map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p}));
  const below=simulateBacktestDay(config,candles([100,104.9999,100]),'2026-10-05',start,start+3000);
  assert.equal(below.events.some(e=>e.label.includes('inicio de sesión')),false);
  const atLimit=simulateBacktestDay(config,candles([100,104.9999,105,100,99,101]),'2026-10-05',start,start+6000);
  const latch=atLimit.events.find(e=>e.label.includes('inicio de sesión'));
  assert.ok(latch);assert.equal(latch.time,start+2000);assert.equal(latch.price,105);
  assert.equal(atLimit.events.filter(e=>e.label.includes('inicio de sesión')).length,1);
});
