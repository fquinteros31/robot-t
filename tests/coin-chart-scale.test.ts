import assert from 'node:assert/strict';
import test from 'node:test';
import { axisLabel, chartScale, dayIndexAt } from '../src/coin-chart-scale';
import { compactAmount } from '../src/coin-format';

function series(...values:number[]) {
  let accumulated=0;
  return values.map((net,i)=>({day:String(i),net,count:1,accumulated:accumulated+=net}));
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

test('compact results round a repeating average but keep tiny losses and gains visible',()=>{
  assert.equal(compactAmount(56.3/30,true),'+1,88');
  assert.equal(compactAmount(-0.00000001234,true),'-0,0000000123');
  assert.equal(compactAmount(0.000003,true),'+0,000003');
  assert.equal(compactAmount(0,true),'0');
});
