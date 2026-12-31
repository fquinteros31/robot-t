import test from 'node:test';
import assert from 'node:assert/strict';
import { netPct, replayMetrics } from '../shared/strategies/metrics';
import { researchPlan, strategyCandidates } from '../shared/strategies/research-plan';
import { selectCandidate, stressMean } from '../server/strategy-research';
import type { CandidateReplay } from '../server/strategy-replay';

test('research cuts are UTC, ordered and preserve a full observation hour', () => {
  const now = Date.parse('2026-08-17T19:20:00Z');
  const plan = researchPlan({}, now, ['range', 'flash-rebound', 'downtrend-rebound']);
  assert.deepEqual(plan.blocks.map(block => (block.end - block.from) / 86_400_000), [14, 7, 7]);
  assert.equal(plan.blocks[0].end, plan.blocks[1].from);
  assert.equal(plan.blocks[1].end, plan.blocks[2].from);
  assert.equal(plan.end, Date.parse('2026-08-17T00:00:00Z'));
  for (const block of plan.blocks) assert.equal(block.end - block.stopEntriesAt, 3_600_000);
  assert.equal(plan.barsPerUnit, 10_800);
  assert.throws(() => researchPlan({endDate: '2026-08-18'}, now, ['range']));
});

test('fixed costs apply on each side and ambiguous paired trades do not count as unambiguous wins', () => {
  assert.ok(Math.abs(netPct(100, 100, .1, .1) + .1998002) < 1e-7);
  const left = {episode: 1, buy: 100, sell: 103, netPct: 3, entryAt: 1_000, exitAt: 2_000};
  const right = {...left, sell: 97, netPct: -3};
  const open = {...left, episode: 2, netPct: 1, exitAt: undefined};
  const result = replayMetrics([left, open], [right, open], 4, 0, 4_000);
  assert.equal(result.closed, 1);
  assert.equal(result.open, 1);
  assert.equal(result.wins, 0);
  assert.equal(result.ambiguousRatio, 1);
});

test('selection requires independent training and selection trades and uses adverse returns for ranking', () => {
  const [a, b, undertrained] = strategyCandidates('range');
  function row(id: string, request: typeof a, count: number, raw: number, stress: number): CandidateReplay {
    function make(netPct: number) {
      const trades = Array.from({length: count}, (_, i) => ({
        episode: i, buy: 100, sell: 101, entryAt: i * 4000, exitAt: i * 4000 + 1000, netPct,
      }));
      const metrics = replayMetrics(trades, trades, 1, 0, 86_400_000);
      return {conservative: metrics, favorable: metrics, paths: {'low-first': metrics, 'high-first': metrics}, filtersRejected: 0};
    }
    return {candidate: {id, request}, scenarios: {base: make(raw), cost: make(stress), delay: make(stress + 0.1)}};
  }
  const training = [row('a', a, 20, 1, .1), row('b', b, 21, .8, .2), row('c', undertrained, 19, 3, 2)];
  const selection = [row('a', a, 10, 1, .1), row('b', b, 10, .8, .2), row('c', undertrained, 30, 3, 2)];
  assert.equal(selectCandidate(training, selection)?.candidate.id, 'b');
  assert.ok(Math.abs(stressMean(selection[1])! - 0.2) < 1e-8);
});
