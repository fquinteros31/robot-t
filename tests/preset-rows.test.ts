import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPendingJobIndex, buildPresetRows, isPresetMobileDetailColumn, paginatePresetRows, PRESET_MOBILE_DETAIL_COLUMNS, PRESET_MOBILE_PRIMARY_COLUMNS, PRESET_PAGE_SIZE, presetMobileSelectionState, presetSortKey, togglePresetDetails } from '../src/preset-rows';
import type { ActivationJob } from '../shared/activations';
import type { RobotPresetView } from '../shared/types';

function row(overrides: Record<string, unknown> = {}): RobotPresetView {
  const config = (overrides.config as Record<string, unknown> | undefined) ?? {};
  const { config: _ignored, ...rest } = overrides;
  return {
    id: 'p1', sortOrder: 1, environment: 'demo', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    changes: {},
    config: {
      symbol: 'SOLUSDT', capitalMode: 'amount', capital: 100, reservePercent: 0,
      entryTrailingPercent: 0.5, activationMode: 'none', activationValue: 0,
      exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
      ...config,
    },
    ...rest,
  } as unknown as RobotPresetView;
}

const ctx = { openingTime: '10:30' };
const withPending = (jobs: ActivationJob[]) => ({ ...ctx, pendingById: buildPendingJobIndex(jobs) });

test('M33 pending index keeps the first pending job per preset and ignores finished jobs', () => {
  const jobs = [
    { id: 'j1', presetId: 'p1', status: 'queued' },
    { id: 'j2', presetId: 'p1', status: 'running' },
    { id: 'j3', presetId: 'p2', status: 'completed' },
    { id: 'pending-p3', presetId: 'p3', status: 'queued' },
  ] as unknown as ActivationJob[];
  const index = buildPendingJobIndex(jobs);
  assert.equal(index.get('p1')?.id, 'j1');
  assert.equal(index.has('p2'), false);
  assert.equal(index.get('p3')?.id, 'pending-p3', 'optimistic jobs keep first-match semantics');
});

test('M33 sort keys preserve the documented missing-value sentinels', () => {
  const empty = withPending([]);
  assert.equal(presetSortKey(row(), 'cancelAfter', empty), Infinity);
  assert.equal(presetSortKey(row(), 'cancelDrop', empty), -Infinity);
  assert.equal(presetSortKey(row(), 'probability', empty), -Infinity);
  assert.equal(presetSortKey(row(), 'repeatBuys', empty), Infinity);
  assert.equal(presetSortKey(row({ config: { cancelAfterMinutes: 30 } }), 'cancelAfter', empty), 30);
  assert.equal(presetSortKey(row({ config: { loop: true } }), 'pursuit', empty), 2);
  assert.equal(presetSortKey(row({ config: { pursuit: { entryTrailingPercent: 1, exitMode: 'stop', exitPercent: 1 } } }), 'pursuit', empty), 1);
});

test('M33 buildPresetRows orders once per row with sortOrder tie-break', () => {
  const rows = [
    row({ id: 'c', sortOrder: 3, recentResults: [{ id: 'r3', realizedPercent: '-2', finishedAt: '2026-01-03T00:00:00.000Z' }] }),
    row({ id: 'a', sortOrder: 2, recentResults: [{ id: 'r1', realizedPercent: '5', finishedAt: '2026-01-01T00:00:00.000Z' }] }),
    row({ id: 'b', sortOrder: 1 }),
    row({ id: 'd', sortOrder: 4, recentResults: [{ id: 'r4', realizedPercent: '5', finishedAt: '2026-01-04T00:00:00.000Z' }] }),
  ];
  const descending = buildPresetRows(rows, { key: 'pnl', direction: -1 }, withPending([]));
  assert.deepEqual(descending.map(r => r.id), ['a', 'd', 'c', 'b'], 'missing P/L (-Infinity) last in descending, ties by number');
  const bySymbol = buildPresetRows(
    [row({ id: 'x', sortOrder: 2, config: { symbol: 'ETHUSDT' } }), row({ id: 'y', sortOrder: 1, config: { symbol: 'ETHUSDT' } }), row({ id: 'z', sortOrder: 3, config: { symbol: 'BTCUSDT' } })],
    { key: 'symbol', direction: 1 },
    withPending([]),
  );
  assert.deepEqual(bySymbol.map(r => r.id), ['z', 'y', 'x'], 'duplicate symbols tie-break by ascending number');
});

test('M33 active key uses the pending index without rescanning jobs', () => {
  const jobs = [{ id: 'j1', presetId: 'p2', status: 'queued' }] as unknown as ActivationJob[];
  const context = withPending(jobs);
  assert.equal(presetSortKey(row({ id: 'p1' }), 'active', context), 0);
  assert.equal(presetSortKey(row({ id: 'p2' }), 'active', context), 1);
  const ordered = buildPresetRows([row({ id: 'p1', sortOrder: 1 }), row({ id: 'p2', sortOrder: 2 })], { key: 'active', direction: -1 }, context);
  assert.deepEqual(ordered.map(r => r.id), ['p2', 'p1']);
});

test('M33 lastExecution key parses the newest start once', () => {
  const preset = row({ lastRun: { status: 'COMPLETED', startedAt: '2026-01-05T10:00:00.000Z', createdAt: '2026-01-05T09:00:00.000Z' } });
  assert.equal(presetSortKey(preset, 'lastExecution', withPending([])), Date.parse('2026-01-05T10:00:00.000Z'));
  assert.equal(presetSortKey(row(), 'lastExecution', withPending([])), -Infinity);
});

test('M16 mobile cards keep selection, number, symbol, status, capital, start, exit, P/L and actions primary', () => {
  assert.deepEqual([...PRESET_MOBILE_PRIMARY_COLUMNS], ['sortOrder', 'symbol', 'start', 'capital', 'exit', 'status', 'pnl', 'controls']);
  for (const column of PRESET_MOBILE_PRIMARY_COLUMNS) assert.equal(isPresetMobileDetailColumn(column), false, `${column} must stay on the card`);
});

test('M16 details panel holds rules, executions and market columns without overlap', () => {
  for (const column of ['trailing', 'cancelDrop', 'pursuit', 'repeatWindow', 'active', 'probability', 'session', 'retorno_1d', 'racha_roja', 'lastExecution'] as const) {
    assert.equal(isPresetMobileDetailColumn(column), true, `${column} must live in Detalles`);
  }
  assert.equal(new Set(PRESET_MOBILE_DETAIL_COLUMNS).size, PRESET_MOBILE_DETAIL_COLUMNS.length, 'no duplicated detail columns');
  assert.deepEqual(PRESET_MOBILE_PRIMARY_COLUMNS.filter(c => (PRESET_MOBILE_DETAIL_COLUMNS as readonly string[]).includes(c)), [], 'primary and detail columns never overlap');
});

test('M16 togglePresetDetails opens and closes one row without mutating previous state', () => {
  const closed = new Set<string>();
  const opened = togglePresetDetails(closed, 'p1');
  assert.deepEqual([...opened], ['p1']);
  assert.equal(closed.size, 0, 'previous set is not mutated');
  const both = togglePresetDetails(opened, 'p2');
  assert.deepEqual([...both].sort(), ['p1', 'p2']);
  assert.deepEqual([...togglePresetDetails(both, 'p1')], ['p2'], 'toggling an open row closes only that row');
});

test('M16 mobile selection bar is visible while picked and only activates a valid unchanged selection', () => {
  assert.deepEqual(presetMobileSelectionState({ pickedCount: 0, selectedCount: 0, selectionChanged: false, busy: false }), { visible: false, canActivate: false, label: '0 seleccionadas' });
  assert.deepEqual(presetMobileSelectionState({ pickedCount: 1, selectedCount: 1, selectionChanged: false, busy: false }), { visible: true, canActivate: true, label: '1 seleccionada' });
  assert.equal(presetMobileSelectionState({ pickedCount: 2, selectedCount: 2, selectionChanged: false, busy: false }).label, '2 seleccionadas');
  assert.equal(presetMobileSelectionState({ pickedCount: 2, selectedCount: 1, selectionChanged: true, busy: false }).canActivate, false, 'stale selection cannot activate but the bar stays to clear it');
  assert.equal(presetMobileSelectionState({ pickedCount: 2, selectedCount: 1, selectionChanged: true, busy: false }).visible, true);
  assert.equal(presetMobileSelectionState({ pickedCount: 1, selectedCount: 1, selectionChanged: false, busy: true }).canActivate, false, 'busy blocks activation like the desktop toolbar');
});

test('M33 pagination slices only the painted window and reports the filtered total', () => {
  const rows = Array.from({ length: 5 }, (_, i) => row({ id: `p${i + 1}`, sortOrder: i + 1 }));
  assert.equal(PRESET_PAGE_SIZE, 50);
  const first = paginatePresetRows(rows, 1, 2);
  assert.deepEqual(first.pageRows.map(r => r.id), ['p1', 'p2']);
  assert.deepEqual([first.page, first.totalPages, first.pageSize, first.total], [1, 3, 2, 5]);
  const last = paginatePresetRows(rows, 3, 2);
  assert.deepEqual(last.pageRows.map(r => r.id), ['p5'], 'last page keeps the remainder without dropping rows');
});

test('M33 pagination clamps out-of-range pages and handles empty lists', () => {
  const rows = Array.from({ length: 5 }, (_, i) => row({ id: `p${i + 1}`, sortOrder: i + 1 }));
  assert.equal(paginatePresetRows(rows, 99, 2).page, 3, 'page beyond the end clamps to the last page');
  assert.deepEqual(paginatePresetRows(rows, 99, 2).pageRows.map(r => r.id), ['p5']);
  assert.equal(paginatePresetRows(rows, 0, 2).page, 1, 'page below 1 clamps to the first page');
  assert.equal(paginatePresetRows(rows, -4, 2).page, 1);
  const empty = paginatePresetRows([], 4, 2);
  assert.deepEqual([empty.pageRows, empty.page, empty.totalPages, empty.total], [[], 1, 1, 0]);
  const union = [1, 2, 3].flatMap(page => paginatePresetRows(rows, page, 2).pageRows.map(r => r.id));
  assert.deepEqual(union, ['p1', 'p2', 'p3', 'p4', 'p5'], 'pages together cover the whole filtered list (nothing limited)');
});
