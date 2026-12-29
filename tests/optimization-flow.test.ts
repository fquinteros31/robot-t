import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyOptimizationFilters, optimizationResultsView } from '../shared/optimization-results';
import { optimizationMarkdown } from '../shared/optimization-export';
import type { OptimizationCandidate, OptimizationMetrics, OptimizationResult } from '../shared/backtest-optimization';

const metrics = (net: number): OptimizationMetrics => ({
  days: 1, daysWithData: 1, completedTrades: 2, openTrades: 0,
  netPnlPercent: net, averageDailyNetPercent: net, closedNetPnlPercent: net,
  winRate: 50, worstDayPercent: net, worstTradeDrawdownPercent: -0.5,
});
const baseConfig = {
  symbol: 'FLOWUSDT', capitalMode: 'amount' as const, capital: 100, reservePercent: 0,
  activationMode: 'none' as const, activationValue: 0, exitMode: 'trailing' as const,
  exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};
function candidates(count: number): OptimizationCandidate[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    config: { ...baseConfig, entryTrailingPercent: i + 1 },
    eligible: true,
    training: metrics(i + 1),
  }));
}
function result(count: number): OptimizationResult {
  return {
    request: {
      config: { ...baseConfig, entryTrailingPercent: 0.5 },
      dateFrom: '2026-10-05', dateTo: '2026-10-05', startTime: '10:30:00', endTime: '10:30:09',
      includeWeekends: false, variations: { entryTrailingPercent: candidates(count).map(c => c.config.entryTrailingPercent) },
      exitModes: ['trailing'], costPerSidePercent: 0.1, validationPercent: 0, minCompletedTrades: 0, criterion: 'profit',
    },
    candidates: candidates(count),
    combinations: count, eligible: count,
    trainingDates: ['2026-10-05'], validationDates: [], missingDates: [],
    costPerSidePercent: 0.1, criterion: 'profit', analysisVersion: 2,
    marketDays: [{
      date: '2026-10-05', openPrice: 100, lastPrice: 101, highPrice: 102, lowPrice: 99,
      changePercent: 1, maxRiseFromOpenPercent: 2, maxFallFromOpenPercent: -1,
    }],
  };
}

test('row-count boundaries 0/1/50/51 keep the filtered view size and page slices (page size 50)', () => {
  for (const count of [0, 1, 50, 51, 5000]) {
    const view = optimizationResultsView(candidates(count), emptyOptimizationFilters(), { column: 'rank', direction: 1 });
    assert.equal(view.candidates.length, count, `view size for ${count} rows`);
    const pageSize = 50; // same page size rendered by OptimizationResults/Pager
    const pages = count === 0 ? 0 : Math.ceil(count / pageSize);
    for (let page = 0; page < pages; page++) {
      const slice = view.candidates.slice(page * pageSize, (page + 1) * pageSize);
      assert.equal(slice.length, page === pages - 1 ? count - page * pageSize : pageSize, `page ${page} of ${count}`);
    }
    if (count === 51) {
      assert.equal(view.candidates.slice(50, 100).map(c => c.id).join(','), '51', 'second page holds only row 51');
    }
  }
});

test('5000 rows: filter selects 51, descending sort and .md exports every filtered row in order', () => {
  const full = result(5000);
  const filters = { ...emptyOptimizationFilters(), ranges: { buy: { min: '4950', max: '' } } };
  const sort = { column: 'buy' as const, direction: -1 as const };
  const view = optimizationResultsView(full.candidates, filters, sort);
  assert.equal(view.invalid, false);
  assert.equal(view.candidates.length, 51);
  assert.deepEqual(view.candidates.map(c => c.config.entryTrailingPercent), Array.from({ length: 51 }, (_, i) => 5000 - i));

  const report = optimizationMarkdown(full, view.candidates, { filters, sort });
  assert.match(report, /Exportadas 51 de 5000 combinaciones/);
  const block = report.match(/```csv\n([\s\S]*?)\n```/)?.[1];
  assert.ok(block, 'results csv block missing');
  const lines = block.trim().split(/\r?\n/);
  const buyIndex = lines[0].split(';').indexOf('trailing_buy');
  assert.ok(buyIndex >= 0, 'trailing_buy column missing');
  assert.equal(lines.length, 52, 'header + 51 filtered rows, more than one visible page');
  assert.deepEqual(
    lines.slice(1).map(line => Number(line.split(';')[buyIndex])),
    Array.from({ length: 51 }, (_, i) => 5000 - i),
    'exported BUY order must be the filtered descending order',
  );
});
