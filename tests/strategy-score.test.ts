import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreV1, verificationDecision } from '../shared/strategies/score';
import { replayMetrics } from '../shared/strategies/metrics';

test('score v1 preserves the six contributions and declines missing inputs', () => {
  const input = {fit: .8, netMean: .4, stressMean: .2, maxDrawdown: 2, activeDays: 5, positiveDays: 4, independent: 24};
  assert.equal(scoreV1(input)?.score, 75);
  assert.equal(scoreV1({...input, netMean: NaN}), null);
  assert.equal(scoreV1({...input, activeDays: 0}), null);
  assert.equal(scoreV1({...input, positiveDays: 6}), null);
});

test('verification vetoes cost stress and drawdown independently of score', () => {
  const row = replayMetrics([], [], 1, 0, 1000);
  const result = verificationDecision({...row, independent: 12, activeDays: 3, netMean: .4}, -.1, 5);
  assert.equal(result.insufficient, false);
  assert.equal(result.vetoes.length, 2);
  assert.equal(verificationDecision({...row, independent: 9, activeDays: 3, netMean: .4}, .2).insufficient, true);
});
