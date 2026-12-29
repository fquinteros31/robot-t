import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExecutionReview } from '../src/confirmExecution';
import type { BotConfig } from '../shared/types';

function config(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    symbol: 'SOLUSDT', capitalMode: 'amount', capital: 80, reservePercent: 0,
    entryTrailingPercent: 0.5, activationMode: 'none', activationValue: 0,
    exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
    ...overrides,
  } as BotConfig;
}

test('M20 ficha case: 3 of 5 real, 105 fixed USDT plus one percent entry kept separate', () => {
  const review = buildExecutionReview([
    { id: 'a', environment: 'real', config: config({ capital: 80 }) },
    { id: 'b', environment: 'real', config: config({ symbol: 'ETHUSDT', capital: 25 }) },
    { id: 'c', environment: 'real', config: config({ symbol: 'BTCUSDT', capitalMode: 'percent', capital: 5 }) },
    { id: 'd', environment: 'demo', config: config({ capital: 10 }) },
    { id: 'e', environment: 'demo', config: config({ capitalMode: 'percent', capital: 20 }) },
  ]);
  assert.equal(review.header, '3 de 5 robots usarán dinero real');
  assert.equal(review.summary, '105 USDT fijos por ronda + 1 entrada porcentual calculada al ejecutar');
  assert.equal(review.rows.length, 3);
  assert.equal(review.fixedTotal, '105');
  assert.equal(review.percentCount, 1);
  assert.match(review.rows[0].exitLabel, /Stop Loss 1 % · Venta 100 %/);
});

test('M20 proposal row matches by id, not by position', () => {
  const review = buildExecutionReview(
    [{ id: 'target', environment: 'real', config: config() }],
    {
      proposal: {
        id: 'proposal-1', rows: [
          { id: 'other', environment: 'real', config: config(), effectiveStart: 'scheduled' },
          { id: 'target', environment: 'real', config: config(), linkedSaleAlreadyCompleted: true },
        ],
      } as never,
    },
  );
  assert.match(review.rows[0].startLabel, /ya se vendió/);
});
