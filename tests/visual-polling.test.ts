import test from 'node:test';
import assert from 'node:assert/strict';
import { startVisualPolling, visualPollDelay } from '../src/visual-polling';

test('visualPollDelay grows exponentially and is capped', () => {
  assert.equal(visualPollDelay(1000, 0), 1000);
  assert.equal(visualPollDelay(1000, 1), 2000);
  assert.equal(visualPollDelay(1000, 2), 4000);
  assert.equal(visualPollDelay(1000, 10), 60_000);
  assert.equal(visualPollDelay(5000, 10), 60_000);
});

// Deterministic harness: manual timers + a stubbed document visibility state.
function harness() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const listeners = new Set<() => void>();
  const state = { hidden: false };
  (globalThis as { setTimeout: typeof setTimeout }).setTimeout = ((cb: () => void, ms = 0) => {
    const id = nextId++;
    timers.set(id, { at: now + ms, cb });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  (globalThis as { clearTimeout: typeof clearTimeout }).clearTimeout = ((id: unknown) => {
    timers.delete(id as number);
  }) as typeof clearTimeout;
  (globalThis as { document: unknown }).document = {
    get hidden() { return state.hidden; },
    addEventListener: (_event: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_event: string, cb: () => void) => listeners.delete(cb),
  };
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return {
    state,
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].cb();
        await flush();
      }
      now = target;
      await flush();
    },
    dispatchVisibility() { for (const cb of [...listeners]) cb(); },
    listenerCount: () => listeners.size,
    restore() {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      delete (globalThis as { document?: unknown }).document;
    },
  };
}

test('visual polling keeps a single run in flight, suspends while hidden and refreshes once on return', async () => {
  const h = harness();
  try {
    let calls = 0;
    let release: ((value: boolean) => void) | undefined;
    const stop = startVisualPolling({
      intervalMs: 1000,
      run: () => { calls++; return new Promise<boolean>(resolve => { release = resolve; }); },
    });
    assert.equal(calls, 1);
    await h.advance(5000);
    assert.equal(calls, 1, 'a second tick must not start a parallel run');
    release!(true);
    await h.advance(0);
    h.state.hidden = true;
    h.dispatchVisibility();
    await h.advance(10_000);
    assert.equal(calls, 1, 'hidden tab must not poll');
    h.state.hidden = false;
    h.dispatchVisibility();
    assert.equal(calls, 2, 'returning to visible must refresh immediately, once');
    release!(true);
    await h.advance(0);
    stop();
    assert.equal(h.listenerCount(), 0, 'cleanup removes the visibility listener');
    await h.advance(5000);
    assert.equal(calls, 2, 'cleanup stops the cadence');
  } finally { h.restore(); }
});

test('visual polling backs off after failures and recovers the cadence after a success', async () => {
  const h = harness();
  try {
    const results = [false, false, true, true];
    let calls = 0;
    const stop = startVisualPolling({ intervalMs: 1000, run: async () => results[calls++] ?? true });
    await h.advance(0);
    assert.equal(calls, 1);
    await h.advance(1000);
    assert.equal(calls, 1, 'first failure waits 2000 ms');
    await h.advance(1000);
    assert.equal(calls, 2);
    await h.advance(2000);
    assert.equal(calls, 2, 'second failure waits 4000 ms');
    await h.advance(2000);
    assert.equal(calls, 3);
    await h.advance(1000);
    assert.equal(calls, 4, 'success restores the base cadence');
    stop();
  } finally { h.restore(); }
});

test('M32 stopWhen halts the poller after a terminal state without rescheduling', async () => {
  const h = harness();
  try {
    let calls = 0;
    const stop = startVisualPolling({
      intervalMs: 1000,
      run: async () => { calls++; return true; },
      stopWhen: () => calls >= 2,
    });
    await h.advance(0);
    assert.equal(calls, 1);
    await h.advance(1000);
    assert.equal(calls, 2, 'the scheduled tick reaches the terminal condition and halts');
    await h.advance(10_000);
    assert.equal(calls, 2, 'no further rounds after stopWhen');
    assert.equal(h.listenerCount(), 1, 'visibility listener remains until explicit cleanup');
    stop();
    assert.equal(h.listenerCount(), 0);
  } finally { h.restore(); }
});

test('M32 getIntervalMs switches cadence dynamically (15s normal, 2.5s busy)', async () => {
  const h = harness();
  try {
    let calls = 0;
    let busy = false;
    const stop = startVisualPolling({
      intervalMs: 15_000,
      getIntervalMs: () => busy ? 2500 : 15_000,
      run: async () => { calls++; return true; },
    });
    await h.advance(0);
    assert.equal(calls, 1);
    await h.advance(14_000);
    assert.equal(calls, 1, 'normal cadence waits the full interval');
    busy = true;
    await h.advance(1000);
    assert.equal(calls, 2, 'the already-scheduled normal tick still fires');
    await h.advance(2499);
    assert.equal(calls, 2, 'busy cadence waits 2.5s after the switch');
    await h.advance(1);
    assert.equal(calls, 3);
    stop();
  } finally { h.restore(); }
});

test('M32 hidden tab with sounds off produces zero rounds in 60s and one on return', async () => {
  const h = harness();
  try {
    let calls = 0;
    const stop = startVisualPolling({ intervalMs: 1000, run: async () => { calls++; return true; } });
    await h.advance(0);
    assert.equal(calls, 1);
    h.state.hidden = true;
    await h.advance(60_000);
    assert.equal(calls, 1, 'hidden without keepWhenHidden must not run');
    h.state.hidden = false;
    h.dispatchVisibility();
    assert.equal(calls, 2, 'returning visible runs exactly once');
    stop();
  } finally { h.restore(); }
});
