import test from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import type { Bot } from '../shared/types';
import { money } from '../src/ui-common';
import { dailyPnlAmount, dailyPnlGapLabel, dailyPnlPercent, dailyPnlSigned } from '../src/DailyPnl';
import { entryMovementMetrics } from '../src/AccountBotCard';

test('M39 daily P/L helpers keep the signs, gaps and percent of the inline originals', () => {
  assert.equal(dailyPnlGapLabel('disconnected'), 'desconexión');
  assert.equal(dailyPnlGapLabel('abnormal-close'), 'cierre sin confirmación posterior');
  assert.equal(dailyPnlGapLabel('service-stopped'), 'servicio detenido');
  assert.equal(dailyPnlGapLabel('before-first-segment'), 'antes del primer registro');
  assert.equal(dailyPnlGapLabel('unknown-reason'), 'sin evidencia suficiente');
  assert.equal(dailyPnlSigned('5'), '+');
  assert.equal(dailyPnlSigned('0'), '');
  assert.equal(dailyPnlSigned('-3'), '');
  assert.equal(dailyPnlAmount('0'), money(0));
  assert.equal(dailyPnlAmount('-3'), money(-3));
  assert.ok(dailyPnlAmount('12.5').startsWith('+'));
  assert.equal(dailyPnlPercent(new Decimal(10), new Decimal(200)).toNumber(), 5);
  assert.equal(dailyPnlPercent(new Decimal(10), new Decimal(0)).toNumber(), 0);
});

function fakeBot(partial: Record<string, unknown>): Bot {
  return {
    id: 'bot-1',
    environment: 'testnet',
    status: 'CREATING',
    config: { entryTrailingPercent: 2 },
    ...partial,
  } as unknown as Bot;
}

test('M39 entry movement metrics match the inline calculations of EntryMovement', () => {
  const metrics = entryMovementMetrics(fakeBot({
    entryCurrentPrice: '102',
    entryReferencePrice: '100',
    entryTrackingPrice: '101',
    entryObservedLow: '100',
  }));
  assert.ok(Math.abs((metrics.change ?? 0) - (102 / 101 - 1) * 100) < 1e-9);
  assert.ok(Math.abs((metrics.rebound ?? 0) - 2) < 1e-9);
  assert.equal(metrics.progress, 100);
  assert.equal(metrics.target, undefined);
  assert.equal(metrics.status, 'Esperando confirmación de activación de Binance');

  const scheduled = entryMovementMetrics(fakeBot({ status: 'SCHEDULED' }));
  assert.equal(scheduled.status, 'Inicio programado; entrada aún no enviada');
  assert.equal(scheduled.change, undefined);
  assert.equal(scheduled.rebound, undefined);
  assert.equal(scheduled.progress, undefined);

  const demo = entryMovementMetrics(fakeBot({ environment: 'demo', entryOrder: { trailingTime: 0 } }));
  assert.equal(demo.status, 'Prueba local: compra mediante eventos manuales');
});
