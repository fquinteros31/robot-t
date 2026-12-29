// M31: invariants of the controlled-adapter benchmark scenarios (fast in-memory reps).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkExitLostResponseOnce,
  checkRestartNoDuplicateOnce,
  checkScheduledMissedOnce,
  measureReps,
  runDelayedStartOnce,
  runExitDuplicatesOnce,
  runNavigationCycleOnce,
  runPartialPurchaseOnce,
  runScheduledActivationOnce,
} from './benchmark-scenarios';

test('scheduled activation sends exactly one BUY at due and lateness equals the injected delay', async () => {
  const onTime = await runScheduledActivationOnce({ delayMs: 0, storage: 'memory' });
  assert.deepEqual(onTime.counts, { buys: 1, sells: 0, orders: 1, latenessMs: 0 });
  assert.match(onTime.checksum, /status=ENTRY_PENDING buys=1 sells=0 latenessMs=0/);
  const delayed = await runScheduledActivationOnce({ delayMs: 5_000, storage: 'memory' });
  assert.equal(delayed.counts.latenessMs, 5_000);
  assert.equal(delayed.counts.buys, 1);
});

test('scheduled activation past the grace window is missed with zero sends', async () => {
  const r = await checkScheduledMissedOnce({ storage: 'memory' });
  assert.deepEqual(r.counts, { buys: 0, sells: 0, orders: 0 });
  assert.match(r.checksum, /status=SCHEDULE_MISSED/);
});

test('partial purchase creates no exit; filled creates one and duplicates never resend', async () => {
  const r = await runPartialPurchaseOnce({ storage: 'memory' });
  assert.deepEqual(r.counts, { buys: 1, sells: 1, orders: 2 });
  assert.match(r.checksum, /partialStatus=ENTRY_PARTIALLY_FILLED/);
  assert.ok('reconcilePartialMs' in r.durations && 'reconcileFilledMs' in r.durations && 'reconcileDuplicateMs' in r.durations);
});

test('concurrent reconciles racing a filled BUY create a single exit', async () => {
  const r = await runExitDuplicatesOnce({ storage: 'memory' });
  assert.deepEqual(r.counts, { buys: 1, sells: 1, orders: 2 });
});

test('delayed start sends nothing before eligibility and exactly one BUY after, on-time or late-polled', async () => {
  const onTime = await runDelayedStartOnce({ overshootMs: 0, storage: 'memory' });
  assert.deepEqual(onTime.counts, { buys: 1, sells: 0, orders: 1, overshootMs: 0 });
  const latePoll = await runDelayedStartOnce({ overshootMs: 2_000, storage: 'memory' });
  assert.equal(latePoll.counts.overshootMs, 2_000);
  assert.equal(latePoll.counts.buys, 1);
});

test('lost SELL response is recovered without a second send', async () => {
  const r = await checkExitLostResponseOnce({ storage: 'memory' });
  assert.equal(r.counts.sells, 1);
  assert.equal(r.counts.orders, 2);
  assert.match(r.checksum, /status=COMPLETED/);
});

test('restart over the persisted DB never duplicates the exit and cleans its temp directory', async () => {
  const r = await checkRestartNoDuplicateOnce();
  assert.equal(r.counts.sellSendsAfterRestart, 0);
  assert.equal(r.counts.orders, 2);
  assert.equal(r.tmpCleaned, true);
});

test('navigation cycles leave zero listeners and zero timers behind', async () => {
  const r = await runNavigationCycleOnce({ cycles: 2 });
  assert.equal(r.counts.sections, 9);
  assert.equal(r.counts.finalListeners, 0);
  assert.equal(r.counts.finalTimers, 0);
  assert.ok(r.counts.peakTimers <= 1, `peak pending timers must stay bounded, got ${r.counts.peakTimers}`);
  assert.ok(r.counts.runs >= 9 * 2 * 3, 'every section must poll in every cycle');
});

test('measureReps aggregates a stable, body-free JSON summary', async () => {
  const summary = await measureReps('motor partial purchase then exit', 'motor', { warmups: 1, reps: 2 },
    () => runPartialPurchaseOnce({ storage: 'memory' }));
  assert.equal(summary.reps, 2);
  assert.equal(summary.warmups, 1);
  assert.equal(summary.area, 'motor');
  for (const op of ['reconcilePartialMs', 'reconcileFilledMs', 'reconcileDuplicateMs']) {
    const v = summary.operations[op];
    assert.ok(v && Number.isFinite(v.p50) && Number.isFinite(v.p95) && Number.isFinite(v.max), `${op} percentiles`);
    assert.ok(v.p50 >= 0 && v.p95 >= v.p50 - 50 && v.max >= v.p95 - 50, `${op} ordering`);
  }
  const parsed = JSON.parse(JSON.stringify(summary)) as typeof summary;
  assert.deepEqual(Object.keys(parsed).sort(), ['area', 'checksum', 'counts', 'name', 'operations', 'reps', 'warmups']);
  assert.doesNotMatch(JSON.stringify(parsed), /password|secret|token|credential/i);
});
