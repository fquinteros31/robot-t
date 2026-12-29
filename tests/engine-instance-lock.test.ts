import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  EngineInstanceLockError, acquireEngineInstanceLock, inspectEngineInstanceLock,
} from '../server/engine-instance-lock';

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(join(tmpdir(), 'robot-t-lock-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return {
    dir,
    lockPath: join(dir, 'engine-instance.sqlite'),
    dbPath: join(dir, 'spot.sqlite'),
    base: {
      installationId: `install@${dir}`,
      operationalDatabasePath: join(dir, 'spot.sqlite'),
      profileId: 'personal',
      accountIds: ['account-1'],
    },
  };
}

test('M46 instance lock: a second simultaneous holder fails before any runtime starts', async t => {
  const f = await fixture(t);
  const first = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath });
  try {
    const held = inspectEngineInstanceLock(f.lockPath);
    assert.equal(held?.state, 'held');
    assert.equal(held?.instanceId, first.instanceId);
    assert.throws(
      () => acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath }),
      (error: unknown) => error instanceof EngineInstanceLockError && error.code === 'ENGINE_INSTANCE_LOCKED',
    );
    // Binding to another operational database on the same lock file also fails.
    assert.throws(
      () => acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, operationalDatabasePath: join(f.dir, 'other.sqlite') }),
      /otra instalación o base operativa/,
    );
  } finally { first.release(); }
  assert.equal(inspectEngineInstanceLock(f.lockPath)?.state, 'released');
  const second = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath });
  second.release();
  // Releasing twice is idempotent and never steals a later holder.
  const third = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath });
  first.release();
  assert.equal(inspectEngineInstanceLock(f.lockPath)?.instanceId, third.instanceId);
  third.release();
});

test('M46 instance lock: heartbeat keeps ownership; a stale holder can be displaced', async t => {
  const f = await fixture(t);
  // Injected clock: deterministic ages regardless of machine load.
  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const live = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, heartbeatMs: 50, staleAfterMs: 500, now });
  try {
    await delay(250);
    assert.throws(() => acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, heartbeatMs: 50, staleAfterMs: 500, now }),
      (error: unknown) => error instanceof EngineInstanceLockError);
    // Advance the clock: the live heartbeat renews ownership at the new time.
    nowMs += 10_000;
    for (let i = 0; i < 100; i++) {
      if (inspectEngineInstanceLock(f.lockPath)?.heartbeatAt === new Date(nowMs).toISOString()) break;
      await delay(20);
    }
    assert.equal(inspectEngineInstanceLock(f.lockPath)?.heartbeatAt, new Date(nowMs).toISOString(), 'heartbeat renewed ownership');
    assert.throws(() => acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, heartbeatMs: 50, staleAfterMs: 500, now }),
      (error: unknown) => error instanceof EngineInstanceLockError);
  } finally { live.abandon(); }
  nowMs += 10_000;
  const replacement = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, heartbeatMs: 50, staleAfterMs: 500, now });
  assert.equal(replacement.recoveredFrom, live.instanceId, 'takeover records the displaced instance');
  replacement.release();
});

test('M46 instance lock: losing ownership is observable and release requires the holder', async t => {
  const f = await fixture(t);
  const first = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, heartbeatMs: 50, staleAfterMs: 400 });
  first.abandon();
  let second: ReturnType<typeof acquireEngineInstanceLock> | undefined;
  for (let i = 0; i < 50 && !second; i++) {
    try { second = acquireEngineInstanceLock({ ...f.base, lockPath: f.lockPath, heartbeatMs: 50, staleAfterMs: 400 }); }
    catch { await delay(100); }
  }
  assert.ok(second, 'a stale holder is displaced within a bounded wait');
  try {
    assert.equal(first.isReleased, false);
    first.heartbeat();
    assert.equal(first.isLost, true, 'a displaced holder learns it lost ownership');
    assert.throws(() => first.assertOwned(), /propiedad única/);
    assert.equal(inspectEngineInstanceLock(f.lockPath)?.instanceId, second.instanceId);
  } finally { second?.release(); }
});
