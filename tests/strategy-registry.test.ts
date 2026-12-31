import test from 'node:test';
import assert from 'node:assert/strict';
import { STRATEGY_IDS, strategyCandidates } from '../shared/strategies/research-plan';
import { evaluateStrategy, strategyRegistry } from '../shared/strategies/registry';
import { strategyRequestSchema } from '../shared/strategies/parameters';
import { context } from './helpers/strategy-bars';

test('cada familia tiene candidatos versionados y rechaza una versión desconocida',()=>{
  for(const id of STRATEGY_IDS){
    const candidates=strategyCandidates(id);
    assert.ok(candidates.length>0);
    assert.equal(strategyRegistry[id][1].id,id);
    for(const candidate of candidates){
      assert.equal(strategyRequestSchema.parse(candidate).id,id);
      assert.equal(evaluateStrategy(context(),candidate).strategyId,id);
      assert.throws(()=>evaluateStrategy(context(),{...candidate,revision:2}));
    }
  }
  assert.throws(()=>evaluateStrategy(context(),{id:'support-reclaim',revision:1,params:{entryTrailingPercent:.5,
    exitPercent:.8,maxSweepPct:1.01,retestTolerancePct:.2}}));
});
