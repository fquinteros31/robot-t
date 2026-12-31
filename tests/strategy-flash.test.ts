import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFlashRebound } from '../shared/strategies/flash-rebound';
import { bar, bars, context, cut } from './helpers/strategy-bars';

const params={minReboundPct:.7,maxChasePct:1.5,entryTrailingPercent:.4,exitPercent:1.2};
const step=15_000;

function flash(followUp:number,volume=200,fallClose=96.1){
  const micro=bars(40,step,cut);
  micro[38]=bar(micro[38].t,fallClose,100,96,100,volume);
  micro[39]=bar(micro[39].t,followUp,Math.max(followUp,fallClose),Math.min(followUp,96.1),fallClose);
  return context({micro});
}

test('caída rápida exige recuperación posterior al mínimo, incluso si la misma vela recupera',()=>{
  const input=flash(97,200,97.1);
  const atDrop=evaluateFlashRebound({...input,at:cut-step},params);
  assert.equal(atDrop.signal,'watch');
  const recovered=evaluateFlashRebound(flash(97),params);
  assert.equal(recovered.signal,'ready');
  assert.equal(recovered.rule?.kind,'flash-rebound');
  if(recovered.rule?.kind==='flash-rebound')assert.equal(recovered.rule.low,'96');
});

test('volumen insuficiente y continuación del desplome impiden la entrada',()=>{
  assert.notEqual(evaluateFlashRebound(flash(97,100),params).signal,'ready');
  const continued=evaluateFlashRebound(flash(94),params);
  assert.equal(continued.signal,'reject');
  assert.ok(continued.reasons.some(reason=>reason.code==='DROP_CONTINUES'));
});
