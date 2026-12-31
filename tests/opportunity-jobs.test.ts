import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { OpportunityJobs } from '../server/opportunity-jobs';
import { BackgroundGate } from '../server/trading-priority';
import { BacktestWorkQueue } from '../server/backtest-work';

test('the job freezes a catalog, survives a persisted failure and preserves idempotency and profile scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'spot-opportunities-'));
  const options = {
    reportDirectory: join(root, 'profile-a'), queue: new BacktestWorkQueue(), gate: new BackgroundGate(() => ({paused: false})),
    request: async () => { throw new Error('Unexpected network request'); },
    snapshots: {
      readCapture: async () => { throw new Error('Unexpected snapshot request'); },
      catalogSnapshot: async () => ({at: Date.now(), stale: false, items: []}),
    },
  };
  const jobs = new OpportunityJobs(options);
  const other = new OpportunityJobs({...options, reportDirectory: join(root, 'profile-b')});
  try {
    const request = {mode: 'list', symbols: ['UNKNOWNUSDT', 'ALSOUNKNOWNUSDT'], strategyIds: ['range']};
    const estimate = await jobs.estimate(request);
    const requestId = randomUUID();
    await assert.rejects(jobs.create({...request, estimateId: randomUUID(), requestId}), /estimación vigente/);
    const created = await jobs.create({...request, estimateId: estimate.id, requestId});
    assert.equal((await jobs.create({...request, estimateId: estimate.id, requestId})).id, created.id);
    let progress = await jobs.get(created.id);
    for (let tries = 0; progress.state !== 'completed' && tries < 100; tries++) {
      await sleep(10);
      progress = await jobs.get(created.id);
    }
    assert.equal(progress.state, 'completed');
    assert.equal(progress.processed, 2);
    assert.equal(progress.errors, 2);
    const page = await jobs.results(created.id, 'error', 0, 1);
    assert.equal(page.items[0].symbol, 'UNKNOWNUSDT');
    assert.equal(page.nextCursor, 1);
    await assert.rejects(other.get(created.id), /no está disponible/);
    await jobs.stop();
    const restarted = new OpportunityJobs(options);
    try { assert.equal((await restarted.get(created.id)).errors, 2); }
    finally { await restarted.stop(); }
  } finally {
    await jobs.stop();
    await other.stop();
    await rm(root, {recursive: true, force: true});
  }
});
