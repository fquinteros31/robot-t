import test from 'node:test';
import assert from 'node:assert/strict';
import { bounceSince, costFloorPct, dropMeasurement, returnPct, volumeRatio } from '../shared/market-features';
import { bar, bars, cut, minute } from './helpers/strategy-bars';

test('las medidas usan suficientes velas consecutivas y distinguen recuperación de retorno',()=>{
  const base=bars(21,minute,cut);
  base[18]=bar(base[18].t,96,100,95,100);
  base[19]=bar(base[19].t,97,97,96,96);
  base[20]=bar(base[20].t,98,98,95,97,200);
  assert.ok(Math.abs(dropMeasurement(base,4,minute)!.dropPct-5)<1e-9);
  assert.ok(Math.abs(bounceSince(base,base[18].t,minute)!.pct-(98/95-1)*100)<1e-9);
  assert.ok(Math.abs(returnPct(base,1,minute)!-(98/97-1)*100)<1e-9);
  assert.equal(volumeRatio(base,minute),2);
  assert.equal(volumeRatio(base.filter((_,index)=>index!==19),minute),null);
  assert.equal(returnPct(base.filter((_,index)=>index!==19),1,minute),null);
  assert.ok(costFloorPct(.1,.1)>.2);
});
