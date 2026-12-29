import assert from 'node:assert/strict';
import test from 'node:test';
import { accumulatedSegments, axisLabel, chartScale, dayIndexAt, expandCoinDays, missingCoinDayRanges } from '../src/coin-chart-scale';
import { compactAmount, dayStateLabel } from '../src/coin-format';
import { coinDayHasClosings, coinDaySpanDays } from '../shared/coin-stats';

function series(...values:number[]) {
  let accumulated=0;
  return values.map((net,i)=>({day:String(i),net,count:1,hasClosings:true,accumulated:accumulated+=net}));
}

test('coin plot scales include zero and the full visible series, with distinct ordered tick labels',()=>{
  for(const days of [series(6,-4),series(-2),series(2),series(0,0),series(-0.00000003,0.00000008),series(800000,-200000),series(1e10,-4e10)]){
    for(const field of ['accumulated','net'] as const){
      const {min,max,ticks}=chartScale(days,field,4);
      assert.ok(max>min&&min<=0&&max>=0);
      assert.ok(days.every(day=>min<=day[field]&&day[field]<=max));
      assert.ok(ticks.includes(0));
      assert.ok(ticks.every((tick,i)=>Number.isFinite(tick)&&(i===0||tick>ticks[i-1])));
      assert.equal(new Set(ticks.map(axisLabel)).size,ticks.length);
    }
  }
  assert.deepEqual(chartScale(series(0),'net',3).ticks,[0]);
});

test('pointer and touch positions refer to the same trading day, including both edges',()=>{
  assert.equal(dayIndexAt(-10,400,4),0);
  assert.equal(dayIndexAt(25,400,4),0);
  assert.equal(dayIndexAt(150,400,4),1);
  assert.equal(dayIndexAt(250,400,4),2);
  assert.equal(dayIndexAt(450,400,4),3);
  assert.equal(dayIndexAt(400,400,1),0);
});

test('days without closings are explicit, read as Sin cierres and never widen the chart scale',()=>{
  assert.equal(coinDayHasClosings({count:0}),false,'legacy payload: count 0 means no closings');
  assert.equal(coinDayHasClosings({count:1}),true,'legacy payload: a valid zero day has count 1');
  assert.equal(coinDayHasClosings({count:1,hasClosings:false}),false,'the explicit flag wins over count');
  assert.equal(dayStateLabel({count:0,hasClosings:false}),'Sin cierres');
  assert.equal(dayStateLabel({count:1,hasClosings:true}),'1 resultado');
  const days=[
    {day:'2026-11-01',net:2,accumulated:2,count:1,hasClosings:true},
    {day:'2026-11-02',net:999,accumulated:999,count:0,hasClosings:false},
    {day:'2026-11-03',net:-1,accumulated:1,count:1,hasClosings:true},
  ];
  for(const field of ['accumulated','net'] as const){
    const {min,max}=chartScale(days,field,3);
    assert.ok(min>=-1&&max<=2,field+' scale only spans days with closings, got '+min+'..'+max);
  }
});

test('expandCoinDays fills internal gaps and range edges from a legacy payload, without inventing closings',()=>{
  const legacy=[
    {day:'2026-11-01',net:5,accumulated:5,count:1},
    {day:'2026-11-03',net:0,accumulated:5,count:1}, // valid zero, stays a closing day
    {day:'2026-11-05',net:-5,accumulated:0,count:1},
  ];
  const expanded=expandCoinDays(legacy,'2026-10-31','2026-11-06');
  assert.deepEqual(expanded.map(day=>[day.day,day.net,day.accumulated,day.count,day.hasClosings]),[
    ['2026-10-31',0,0,0,false],
    ['2026-11-01',5,5,1,true],
    ['2026-11-02',0,5,0,false],
    ['2026-11-03',0,5,1,true],
    ['2026-11-04',0,5,0,false],
    ['2026-11-05',-5,0,1,true],
    ['2026-11-06',0,0,0,false],
  ]);
  assert.deepEqual(expandCoinDays(expanded,'2026-10-31','2026-11-06'),expanded,'expansion is idempotent');
  assert.deepEqual(missingCoinDayRanges(expanded,'2026-10-31','2026-11-06'),[
    {from:'2026-10-31',to:'2026-10-31',days:1},
    {from:'2026-11-02',to:'2026-11-02',days:1},
    {from:'2026-11-04',to:'2026-11-04',days:1},
    {from:'2026-11-06',to:'2026-11-06',days:1},
  ]);
});

test('accumulated segments break at every day without closings, and missing ranges merge consecutive days',()=>{
  const flags=[true,true,false,true,false,false,true,true];
  const days=flags.map((hasClosings,i)=>({
    day:'2026-11-0'+(i+1),net:hasClosings?1:0,accumulated:i+1,count:hasClosings?1:0,hasClosings,
  }));
  assert.deepEqual(accumulatedSegments(days),[{start:0,end:1},{start:3,end:3},{start:6,end:7}]);
  assert.deepEqual(missingCoinDayRanges(days,'2026-11-01','2026-11-08'),[
    {from:'2026-11-03',to:'2026-11-03',days:1},
    {from:'2026-11-05',to:'2026-11-06',days:2},
  ]);
  // Sparse payload: the same gaps are derived between known days and at the edges.
  const sparse=days.filter(day=>day.hasClosings);
  assert.deepEqual(missingCoinDayRanges(sparse,'2026-10-31','2026-11-09'),[
    {from:'2026-10-31',to:'2026-10-31',days:1},
    {from:'2026-11-03',to:'2026-11-03',days:1},
    {from:'2026-11-05',to:'2026-11-06',days:2},
    {from:'2026-11-09',to:'2026-11-09',days:1},
  ]);
});

test('expandCoinDays does not materialise very long spans',()=>{
  const legacy=[
    {day:'2026-11-01',net:5,accumulated:5,count:1},
    {day:'2026-11-05',net:-5,accumulated:0,count:1},
  ];
  const expanded=expandCoinDays(legacy,'2020-01-01','2031-01-01');
  assert.equal(expanded.length,2);
  assert.ok(expanded.every(day=>day.hasClosings));
  const ranges=missingCoinDayRanges(expanded,'2020-01-01','2031-01-01');
  assert.deepEqual(ranges.map(range=>[range.from,range.to]),[
    ['2020-01-01','2026-10-31'],
    ['2026-11-02','2026-11-04'],
    ['2026-11-06','2031-01-01'],
  ]);
  assert.equal(ranges[0].days,coinDaySpanDays('2020-01-01','2026-10-31'));
  assert.equal(ranges.reduce((n,range)=>n+range.days,0),coinDaySpanDays('2020-01-01','2031-01-01')-2);
});

test('compact results round a repeating average but keep tiny losses and gains visible',()=>{
  assert.equal(compactAmount(56.3/30,true),'+1,88');
  assert.equal(compactAmount(-0.00000001234,true),'-0,0000000123');
  assert.equal(compactAmount(0.000003,true),'+0,000003');
  assert.equal(compactAmount(0,true),'0');
});
