import test from 'node:test';
import assert from 'node:assert/strict';
import { describeMarket, firstLevel, MINUTE, studyDrops, tradeContext, type MarketBar } from '../shared/market-analysis';
import { reportHistory, type MarketReport } from '../shared/market-report';
import { marketReportMarkdown } from '../shared/market-report-export';
import type { Bot } from '../shared/types';
import { localApi } from './helpers/local-api';

function bar(i: number, close = 100): MarketBar {
  return {time: i * MINUTE, open: close, low: close, high: close, close};
}

test('a falling floor takes precedence over a recent channel, with independent four-hour blocks', () => {
  const bars = Array.from({length: 1440}, (_, i) => bar(i, 100 - Math.floor(i / 240)));
  const market = describeMarket(bars, undefined, 0.1);
  assert.equal(market.state, 'Mínimos descendentes');
  assert.deepEqual(market.blocks.map(b => b.low), [100, 99, 98, 97, 96, 95]);
  assert.equal(market.lowerLows, 5);
  assert.deepEqual(market.windows.map(w => w.hours), [1, 4, 12, 24]);
  assert.equal(market.windows.at(-1)?.volumeUsdt, null);
  assert.equal(market.windows.at(-1)?.btcReturnPct, null);
  assert.equal(market.windows.at(-1)?.drawdownPct, -5);
});

test('visits to the same boundary need a return across the midpoint and a break does not redraw the range', () => {
  const bars = Array.from({length: 1440}, (_, i) => bar(i));
  for (const i of [1190, 1191, 1250, 1320, 1321, 1380]) {
    bars[i] = bar(i, i === 1250 || i === 1380 ? 105 : 95);
  }
  const range = describeMarket(bars, undefined, 0.1);
  assert.equal(range.state, 'Posible rango');
  assert.equal(range.channel?.floors, 2);
  assert.equal(range.channel?.ceilings, 2);
  bars[1439] = bar(1439, 90);
  const broken = describeMarket(bars, undefined, 0.1);
  assert.equal(broken.state, 'Rango con ruptura reciente');
  assert.equal(broken.channel?.low, 95);
  assert.equal(broken.channel?.below, 1);
});

test('drops use information available at the signal and skip overlapping and unfinished trials', () => {
  const bars = Array.from({length: 50}, (_, i) => bar(i));
  bars[0].high = 120; // The minute high could have come after its low.
  bars[1] = {...bar(1, 97), open: 100, high: 100, low: 96};
  bars[2] = bar(2, 98);
  bars[3] = {...bar(3, 100), open: 99, low: 99};
  bars[10].low = 94;
  bars[47].low = 90;
  const study = studyDrops(bars, {seconds: 60, threshold: 2}, 0.1);
  assert.deepEqual(study.events.map(e => e.time), [2 * MINUTE, 48 * MINUTE]);
  assert.equal(study.complete, 1);
  assert.equal(study.events[0].reference, 100);
  assert.equal(study.events[0].entries[0].entry, 99);
  assert.equal(study.events[0].entries[0].entryTime, 3 * MINUTE);
  assert.equal(study.events[0].entries[0].netPct, Number(((100 * 0.999 / (99 * 1.001) - 1) * 100).toFixed(5)));
  assert.equal(study.events[1].entries.length, 0);
  assert.equal(study.events[1].observations[2], null);
  assert.equal(study.trials[0].count, 1);
  assert.equal(study.trials[0].targetFirst, 1);
  assert.equal(study.trials[0].stopFirst, 0);
});

test('level order uses gaps and leaves unresolved intrabar touches ambiguous', () => {
  const levels = {targetPct: 1, stopPct: 1.3};
  const both = {...bar(1), high: 102, low: 98};
  assert.deepEqual(firstLevel([bar(0), both], levels), {level: 'ambiguous', barTime: MINUTE});
  assert.equal(firstLevel([bar(0), {...both, open: 102}], levels).level, 'target');
  assert.equal(firstLevel([bar(0), {...both, open: 98}], levels).level, 'stop');
  assert.equal(firstLevel([bar(0), {...bar(1), low: 98.7}, both], levels).level, 'stop');
  assert.equal(firstLevel([bar(0), bar(1)], levels).level, 'neither');
  assert.equal(firstLevel([bar(0), bar(1, 110)], {...levels, targetPct: 10}).level, 'target');
});

test('trade comparisons exclude partial minutes around the fill and incomplete periods', () => {
  const rows = Array.from({length: 33}, (_, i) => bar(i));
  rows[0].high = 125;
  rows[14].low = 80;
  rows[15].low = 60;
  rows[17].high = 200;
  rows[18].low = 97;
  rows[32].high = 102;
  assert.deepEqual(tradeContext(rows, 15.5 * MINUTE, 100, 17.5 * MINUTE, 100), {
    buyVsPreviousHighPct: -20, buyVsPreviousLowPct: 25, afterSaleHighPct: 2, afterSaleLowPct: -3,
  });
  const partial = tradeContext(rows, 14.5 * MINUTE, 100, 18.5 * MINUTE, 100);
  assert.equal(partial?.buyVsPreviousLowPct, undefined);
  assert.equal(partial?.afterSaleHighPct, undefined);
});

test('the reported history relates reentries to the same robot while removing identifiers', () => {
  const start = Date.UTC(2024, 3, 1);
  const trade = (index: number, presetId: string): Bot => ({
    id: 'private-id-' + index, presetId, status: 'COMPLETED', environment: 'real',
    entryClientId: 'private-client', exitClientId: 'private-exit', loopSessionId: 'private-session',
    entryOrder: {symbol: 'FFUSDT', orderId: 42, clientOrderId: 'private-order', side: 'BUY', type: 'STOP_LOSS',
      status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '10', updateTime: start + index * MINUTE},
    capitalReserved: '0', entrySubmitted: true, exitSubmitted: true, tradingDisabled: false,
    createdAt: new Date(start + index * MINUTE).toISOString(), updatedAt: new Date(start + (index + 1) * MINUTE).toISOString(),
    finishedAt: new Date(start + (index + 1) * MINUTE).toISOString(), realizedPnl: '-1',
    config: {symbol: 'FFUSDT', loop: true, entryTrailingPercent: 1.2, exitMode: 'stop', exitPercent: 1.3,
      capitalMode: 'amount', capital: 10, reservePercent: 0, activationMode: 'none', activationValue: 0,
      sellPercent: 100, partialConfirmed: false},
  });
  const history = reportHistory([trade(0, 'private-a'), trade(1, 'private-b'), trade(2, 'private-a'),
    {...trade(3, 'private-a'), manualPosition: true}]);
  assert.equal(history.total.net, -3);
  assert.equal(history.longestLossStreak, 3);
  assert.equal(history.quickReentries.completed, 1);
  assert.equal(history.trades[2].gapSeconds, 60);
  assert.equal(history.configurations.length, 1);
  assert.equal(history.byConfiguration[0].net, -3);
  assert.doesNotMatch(JSON.stringify(history), /private-/);
});

const klines: typeof fetch = async input => {
  const url = new URL(String(input));
  const q = url.searchParams;
  const step = q.get('interval') === '1s' ? 1000 : MINUTE;
  const rows = [];
  for (let t = Number(q.get('startTime')); t <= Number(q.get('endTime')) && rows.length < 1000; t += step) {
    rows.push([t, '100', '102', '99', '101', '1', t + step - 1, '100', 6, '0.4', '40', '0']);
  }
  return Response.json(rows);
};

const request = {symbol: 'ff/usdt', environment: 'demo', cutoff: '2024-01-20T15:30', days: 1, costPerSide: 0.1, seconds: true, save: true};

test('market reports use scoped storage, preserve immutable cases, and only remove selected files', async () => {
  const api = await localApi({externalResponse: klines});
  try {
    const session = await api.call('/session');
    const auth = {cookie: session.cookie!, 'x-csrf-token': session.body.csrf};
    const path = '/market-reports';
    const list = () => api.call(path + '?environment=demo', 'GET', undefined, auth);
    const result = await api.call(path, 'POST', {...request, targetPct: 1.6, stopPct: 0.9}, auth);
    assert.equal(result.status, 200);
    const report: MarketReport = result.body.report;
    assert.equal(report.symbol, 'FFUSDT');
    assert.equal(report.minutes.length, 1440);
    assert.equal(report.seconds?.length, 3600);
    assert.equal(report.minutes.at(-1)!.time, report.end - MINUTE);
    assert.equal(report.market.windows[0].volumeUsdt, 6000);
    assert.equal(report.market.windows[0].takerBuyPct, 40);
    assert.equal(report.targetPct, 1.6);
    assert.equal(report.stopPct, 0.9);
    const markdown = marketReportMarkdown(report);
    assert.match(markdown, /FFUSDT.*Informe de mercado/);
    assert.ok(markdown.includes('Objetivo +1.6 % y stop −0.9 %'));
    const file = result.body.file;
    assert.deepEqual((await list()).body, [file]);
    const read = (env: string) => api.call(path + '/' + file.id + '?environment=' + env, 'GET', undefined, auth);
    assert.equal((await read('real')).status, 404);
    assert.deepEqual((await read('demo')).body, report);
    const temp = await api.call(path, 'POST', {...request, save: false, seconds: false}, auth);
    assert.equal(temp.status, 200);
    assert.equal(temp.body.file, undefined);
    assert.deepEqual((await list()).body, [file]);
    const other = await api.call(path, 'POST', {...request, seconds: false}, auth);
    const remove = (ids: string[]) => api.call(path, 'DELETE', {environment: 'demo', ids}, auth);
    assert.equal((await remove([file.id, '../spot.sqlite'])).status, 400);
    assert.equal((await list()).body.length, 2);
    assert.equal((await remove([file.id])).status, 200);
    assert.equal((await remove([file.id])).status, 200);
    assert.deepEqual((await list()).body, [other.body.file]);
    assert.equal(api.realOrders(), 0);
    assert.ok(api.outbound.some(url => url.startsWith('https://data-api.binance.vision/api/v3/klines?')));
  } finally { await api.close(); }
});

test('rejects gaps and future cutoffs without publishing a partial report', async () => {
  const api = await localApi({externalResponse: async () => Response.json([])});
  try {
    const session = await api.call('/session');
    const auth = {cookie: session.cookie!, 'x-csrf-token': session.body.csrf};
    const path = '/market-reports';
    const future = await api.call(path, 'POST', {...request, cutoff: '2099-01-01T10:00'}, auth);
    assert.ok(future.status >= 400);
    assert.equal(api.outbound.length, 0);
    const missing = await api.call(path, 'POST', request, auth);
    assert.match(missing.body.error, /Historial incompleto/);
    assert.deepEqual((await api.call(path + '?environment=demo', 'GET', undefined, auth)).body, []);
  } finally { await api.close(); }
});
