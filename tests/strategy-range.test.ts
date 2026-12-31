import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRange } from '../shared/strategies/range';
import { bar, bars, context, cut, minute } from './helpers/strategy-bars';

const params={zoneFraction:.2,entryTrailingPercent:.5,exitPercent:1.2,breakBufferPct:.2};

function channel(){
  const short=bars(255,minute,cut,100.4);
  const closes=[100.1,102,103.9,102];
  for(let index=0;index<240;index++){
    const close=index===239?100.1:closes[index%4];
    short[index]=bar(short[index].t,close,close===103.9?104:close,close===100.1?100:close);
  }
  const micro=bars(20,15_000,cut,100.2);
  micro[19]=bar(micro[19].t,100.4,100.5,100.3,100.4);
  return context({short,micro});
}

test('rango lateral confirma la zona baja y conserva los niveles tras romper el piso',()=>{
  const input=channel();
  const initial=evaluateRange(input,params);
  assert.equal(initial.signal,'ready');
  assert.equal(initial.rule?.kind,'range');
  if(initial.rule?.kind!=='range')return;
  assert.equal(initial.rule.floor,'100');
  assert.equal(initial.rule.ceiling,'104');
  const short=[...input.closed.short];
  short[short.length-1]=bar(short.at(-1)!.t,99);
  const broken=evaluateRange({...input,closed:{...input.closed,short}},params,initial.rule);
  assert.equal(broken.signal,'reject');
  assert.ok(broken.reasons.some(reason=>reason.code==='RANGE_BROKE_FLOOR'));
  assert.deepEqual(broken.rule,initial.rule);
});

test('el coste veta un rango aunque haya visitas independientes y recuperación',()=>{
  const result=evaluateRange({...channel(),costFloorPct:4},params);
  assert.equal(result.signal,'reject');
  assert.ok(result.reasons.some(reason=>reason.code==='COST_EXCEEDS_ROOM'));
});
