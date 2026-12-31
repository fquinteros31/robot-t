import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOpportunityList } from '../shared/opportunity-list';
import { rankOpportunities, resultStatus, type OpportunityResult } from '../shared/opportunities';
import { scoreV1 } from '../shared/strategies/score';
import { replayMetrics } from '../shared/strategies/metrics';

test('the list supports abbreviations, deduplicates rows and reports overflow', () => {
  const sample = parseOpportunityList('symbol\nff; FF/USDT, sol, ETH/BTC');
  assert.deepEqual(sample.symbols, ['FFUSDT', 'SOLUSDT']);
  assert.deepEqual(sample.invalid, ['ETH/BTC']);
  assert.equal(sample.duplicates, 1);
  const large = parseOpportunityList(Array.from({length: 501}, (_, i) => 'ASSET' + i).join('\n'));
  assert.equal(large.symbols.length, 500);
  assert.equal(large.excess, 1);
});

test('ranking caps distinct symbols, breaks ties deterministically and excludes expired signals from current results', () => {
  const scoring = scoreV1({fit: 1, netMean: 1, stressMean: 1, maxDrawdown: 0, activeDays: 7, positiveDays: 7, independent: 30});
  const metrics = {...replayMetrics([], [], 1, 0, 60_000), independent: 30};
  const rows: OpportunityResult[] = Array.from({length: 13}, (_, i) => {
    const row: OpportunityResult = {id: 'row-' + i, symbol: 'COIN' + String(i).padStart(2, '0') + 'USDT', asOf: 0,
      status: 'candidate', detailed: true, assessments: ['range', 'flash-rebound'].map((id, j) => {
        const strategyId = j === 0 ? 'range' as const : 'flash-rebound' as const;
        return {strategyId, fit: 100, score: scoring, status: 'candidate' as const, reasons: [id], metrics,
          decision: {strategyId, revision: 1 as const, signal: 'ready' as const, decidedAt: 0,
            setupFit: 1, validUntil: i < 3 ? 1000 : 10, reasons: []}};
      })};
    return row;
  });
  assert.equal(rankOpportunities(rows).length, 10);
  assert.equal(rankOpportunities(rows)[0].symbol, 'COIN00USDT');
  assert.equal(rankOpportunities(rows, 11).length, 3);
  assert.equal(rankOpportunities(rows, 1000).length, 0);
  assert.equal(resultStatus(rows[3], 11), 'watch');
});
