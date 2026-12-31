import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bounds, buildSeries, SCALE_KEYS, type Bar, type Scale, type SnapshotV2, type SourceInterval } from '../shared/market-bars';
import { caseOutcomes, featuresAtDecision } from '../shared/market-features';
import { groupMarketCases, type NewMarketCase } from '../shared/market-case';
import { MarketCases } from '../server/market-cases';
import type { SnapshotJobs } from '../server/snapshot-jobs';

const BASE = Date.UTC(2026, 4, 31, 14, 0, 0);
const MINUTE = 60_000;

function sourceStep(key: Scale): { interval: SourceInterval; stepMs: number } {
  return key === 'micro' ? { interval: '1s', stepMs: 1_000 }
    : key === 'short' ? { interval: '1m', stepMs: 60_000 }
      : key === 'day' ? { interval: '5m', stepMs: 300_000 }
        : key === 'week' ? { interval: '1h', stepMs: 3_600_000 }
          : { interval: '4h', stepMs: 14_400_000 };
}

function rowAt(t: number, scale: Scale): Bar {
  const base = 100 + (Math.floor(t / (scale === 'micro' ? 15_000 : 60_000)) % 5);
  const open = base;
  const close = base + (Math.floor(t / 60_000) % 2 === 0 ? 0.2 : -0.2);
  return {
    t, o: String(open), h: String(Math.max(open, close) + 0.5), l: String(Math.min(open, close) - 0.5),
    c: String(close), baseVolume: '1', quoteVolume: '100', trades: 1, takerBuyBase: '0.4', takerBuyQuote: '40',
  };
}

function snapshotAt(asOf: number, id: string): SnapshotV2 {
  const series = {} as Record<Scale, ReturnType<typeof buildSeries>>;
  for (const key of SCALE_KEYS) {
    const range = bounds(key, asOf);
    const { stepMs } = sourceStep(key);
    const rows: Bar[] = [];
    for (let t = range.from; t < range.toExclusive; t += stepMs) rows.push(rowAt(t, key));
    series[key] = buildSeries(key, asOf, rows);
  }
  return {
    version: 2, id, source: 'binance-spot-public', symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT',
    asOf, generatedAt: asOf + 100, clockSource: 'exchange', catalogAt: asOf - 60_000, series, warnings: [],
  };
}

function caseInput(captureId: string, decisionAt = BASE): NewMarketCase {
  return {
    captureId, scale: 'micro', startAt: decisionAt - 15_000, decisionAt,
    label: 'caída y rebote', family: 'flash-rebound', note: 'prueba', hypothesis: '',
    targetPct: 1, stopPct: 1, entryCostPct: 0, exitCostPct: 0,
  };
}

function casesWith(snapshots: Map<string, SnapshotV2>) {
  const repository = {
    readFile: async (id: string) => {
      const snapshot = snapshots.get(id);
      if (!snapshot) throw new Error('missing ' + id);
      return { snapshot, saved: true, fileName: id + '.json' };
    },
    deleteFiles: async (body: { ids: string[] }) => {
      const removed: string[] = [], missing: string[] = [];
      for (const id of body.ids) {
        if (snapshots.delete(id)) removed.push(id); else missing.push(id);
      }
      return { deleted: removed, missing, failed: [] };
    },
  } as unknown as SnapshotJobs;
  return repository;
}

test('B-A: features at decision ignore every later candle change; outcome reflects only the future', () => {
  const decisionAt = BASE;
  const later = snapshotAt(BASE + 60 * MINUTE, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const original = featuresAtDecision(later, decisionAt, decisionAt - MINUTE, 0.1, 0.1);
  const originalOutcome = caseOutcomes([later], decisionAt, 100, 1, 1);

  const changed = structuredClone(later);
  for (const key of SCALE_KEYS) {
    for (const bar of changed.series[key].bars) {
      if (bar.t < decisionAt) continue;
      bar.o = '500'; bar.h = '510'; bar.l = '490'; bar.c = '505';
    }
  }
  const changedFeatures = featuresAtDecision(changed, decisionAt, decisionAt - MINUTE, 0.1, 0.1);
  const changedOutcome = caseOutcomes([changed], decisionAt, 100, 1, 1);
  assert.deepEqual(changedFeatures, original);
  assert.notDeepEqual(changedOutcome, originalOutcome);

  const humanLabel = { ...original, label: 'por revisar' } as typeof original & { label: string };
  assert.deepEqual(featuresAtDecision(changed, decisionAt, decisionAt - MINUTE, 0.1, 0.1), original);
  assert.notEqual(humanLabel.label, 'caída y rebote');
});

test('B-B: overlapping captures share one episode and references, while an insufficient capture leaves the horizon pending', async () => {
  const decisionAt = BASE - 45 * MINUTE;
  const capture1 = snapshotAt(BASE, '11111111-1111-4111-8111-111111111111');
  const capture2 = snapshotAt(BASE + 20 * MINUTE, '22222222-2222-4222-8222-222222222222');
  const shortCapture = snapshotAt(BASE + 2 * MINUTE, '33333333-3333-4333-8333-333333333333');
  const snapshots = new Map<string, SnapshotV2>([
    [capture1.id, capture1], [capture2.id, capture2], [shortCapture.id, shortCapture],
  ]);
  const repo = casesWith(snapshots);
  const root = await mkdtemp(join(tmpdir(), 'market-cases-'));
  try {
    const cases = new MarketCases(root, repo);
    const pendingItem = await cases.create(caseInput(capture1.id, decisionAt));
    assert.equal(pendingItem.outcome.find(row => row.minutes === 60)?.status, 'pending');
    const completed = await cases.followUp(pendingItem.id, capture2.id);
    assert.deepEqual(completed.captureIds, [capture1.id, capture2.id]);
    const observed = completed.outcome.find(row => row.minutes === 60);
    assert.equal(observed?.status, 'observed');
    if (observed?.status === 'observed') {
      assert.ok(observed.captureIds.includes(capture1.id));
      assert.ok(observed.captureIds.includes(capture2.id));
    }
    const insufficientItem = await cases.create(caseInput(capture1.id, decisionAt));
    const insufficient = await cases.followUp(insufficientItem.id, shortCapture.id);
    assert.equal(insufficient.outcome.find(row => row.minutes === 60)?.status, 'pending');
    const grouped = groupMarketCases([completed, insufficient]);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].cases.length, 2);
    assert.deepEqual(completed.captureIds, [capture1.id, capture2.id]);
    assert.deepEqual(insufficient.captureIds, [capture1.id, shortCapture.id]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deleting a linked capture keeps case notes by default and removes them only when explicitly selected', async () => {
  const decisionAt = BASE - 30 * MINUTE;
  const capture1 = snapshotAt(BASE, '44444444-4444-4444-8444-444444444444');
  const capture2 = snapshotAt(BASE, '55555555-5555-4555-8555-555555555555');
  const snapshots = new Map<string, SnapshotV2>([[capture1.id, capture1], [capture2.id, capture2]]);
  const repo = casesWith(snapshots);
  const root = await mkdtemp(join(tmpdir(), 'market-cases-delete-'));
  try {
    const cases = new MarketCases(root, repo);
    const first = await cases.create(caseInput(capture1.id, decisionAt));
    const second = await cases.create(caseInput(capture2.id, decisionAt));
    const kept = await cases.deleteCaptures([capture1.id], []);
    assert.deepEqual(kept.deleted, [capture1.id]);
    assert.equal((await cases.list()).some(row => row.id === first.id), true, 'orphan notes remain by default');
    assert.equal((await cases.list()).some(row => row.id === second.id), true);

    const removed = await cases.deleteCaptures([capture2.id], [second.id]);
    assert.deepEqual(removed.deleted, [capture2.id]);
    assert.equal((await cases.list()).some(row => row.id === second.id), false, 'explicitly selected linked notes are removed');
    assert.equal((await cases.list()).some(row => row.id === first.id), true, 'unselected notes remain');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
