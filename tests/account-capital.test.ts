import test from 'node:test';
import assert from 'node:assert/strict';
import { accountCapitalView } from '../src/AccountCapitalSummary';
import type { Dashboard } from '../shared/types';

function dashboard(overrides: Partial<Dashboard> = {}): Dashboard {
  return {
    environment: 'demo', connected: true, stream: 'qa',
    available: '120', usdtLocked: '30', usdtTotal: '150', reserved: '20', invested: '80',
    openPnl: '0', openPnlPercent: '0', utilization: 0, bots: [],
    balanceUpdatedAt: '2026-01-02T15:00:00.000Z',
    ...overrides,
  } as Dashboard;
}

test('M14 ficha case: free 120, locked 30, assigned 150, reserved 20 -> difference -30 without re-subtracting reserved', () => {
  const view = accountCapitalView(dashboard(), '150');
  assert.equal(view.available, '120');
  assert.equal(view.locked, '30');
  assert.equal(view.reserved, '20');
  assert.equal(view.assigned, '150');
  assert.equal(view.difference, '-30');
});

test('M14 unknown available stays unknown instead of becoming a zero difference', () => {
  const view = accountCapitalView(dashboard({ available: undefined }), '150');
  assert.equal(view.available, undefined);
  assert.equal(view.difference, undefined);
  const noAssigned = accountCapitalView(dashboard(), undefined);
  assert.equal(noAssigned.difference, undefined);
});

test('M14 switching masks amounts and balance error keeps the last reading label', () => {
  const switching = accountCapitalView(dashboard(), '150', true);
  assert.equal(switching.available, undefined);
  assert.equal(switching.difference, undefined);
  assert.equal(switching.balanceLabel, 'Cambiando cuenta…');
  const stale = accountCapitalView(dashboard({ balanceError: 'Saldo temporalmente inaccesible' }), '150');
  assert.match(stale.balanceLabel, /Saldo sin actualizar/);
  assert.equal(stale.differenceNote, 'Calculada con el saldo anterior');
});
