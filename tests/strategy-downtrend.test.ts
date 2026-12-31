import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDowntrendRebound } from '../shared/strategies/downtrend-rebound';
import { bar, bars, context, cut, minute } from './helpers/strategy-bars';

const params={requiredCloses:3,minReboundPct:.8,maxChasePct:2,entryTrailingPercent:.3,exitPercent:1.3};
function bearish(){
  const day=bars(310,5*minute,cut).map((row,index)=>bar(row.t,108-Math.floor(index/48)));
  const short=bars(80,minute,cut);
  short[76]=bar(short[76].t,96.1,100,96,100);
  for(const [index,close] of [96.4,96.8,97.1].entries()){
    const row=short[77+index];
    short[77+index]=bar(row.t,close,close,96.2);
  }
  return context({day,short});
}

test('rebote bajista exige estabilidad y descarta la recuperación con un nuevo mínimo severo',()=>{
  const input=bearish();
  assert.equal(evaluateDowntrendRebound({...input,at:cut-minute},params).signal,'watch');
  assert.equal(evaluateDowntrendRebound(input,params).signal,'ready');
  const short=[...input.closed.short];
  short[79]=bar(short[79].t,97.1,97.1,94);
  const lower=evaluateDowntrendRebound({...input,closed:{...input.closed,short}},params);
  assert.equal(lower.signal,'reject');
  assert.ok(lower.reasons.some(reason=>reason.code==='DROP_CONTINUES'));
});
