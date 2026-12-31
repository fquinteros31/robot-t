import test from 'node:test';
import assert from 'node:assert/strict';
import { transitionStrategy, type StrategyExecution } from '../shared/strategies/transition';
import { advance, startWatch, watchPolicy, type WatchEvent } from '../shared/strategies/watch';
import type { SignalDecision } from '../shared/strategies/types';

const proposal:SignalDecision={strategyId:'range',revision:1,signal:'ready',setupFit:90,reasons:[],decidedAt:10,validUntil:50_000,
  rule:{kind:'range',floor:'100',ceiling:'104',zoneTop:'100.8',rearmAt:'102',breakBufferPct:.2}};
const policy=watchPolicy('range',true);

test('el estado persistido y el reductor del replay resuelven la misma cancelación con fill y conservan la salida',()=>{
  let replay=startWatch(proposal,10,policy)!;
  let persisted:StrategyExecution={sessionId:'session',armedAt:10,watch:replay,authorization:{reviewId:'review',
    presetId:'preset',revision:0,environment:'demo',ledgerScope:'ledger',configDigest:'cfg',marketDigest:'filters',
    evidenceId:'evidence',decision:proposal,approvedAt:10,expiresAt:50_000}};
  const events:WatchEvent[]=[
    {kind:'price',at:15,price:100.4},{kind:'buy-sent',at:20},
    {kind:'minute-close',at:60_000,price:104.1},{kind:'buy-filled',at:60_001},
    {kind:'position-closed',at:63_000,netPct:-.5},
  ];
  for(const event of events){
    const simulated=advance(replay,event,policy);
    replay=simulated.state;
    const running=transitionStrategy(persisted,event,policy);
    assert.deepEqual(running.execution.watch,replay);
    assert.equal(running.effect,simulated.effect);
    persisted=JSON.parse(JSON.stringify(running.execution)) as StrategyExecution;
  }
  assert.equal(persisted.cancelRequestedAt,60_000);
  assert.equal(persisted.watch.buys,1);
  assert.equal(persisted.watch.phase,'stopped');
  assert.equal(persisted.lastReason,'RANGE_CLOSE_OUTSIDE');
});
