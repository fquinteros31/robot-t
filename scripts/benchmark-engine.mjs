// M31: reproducible Motor + Navegación scenarios with controlled adapters.
// No real network and no private data: Demo gateway with a send counter, injected
// engine clock, throwaway file DBs under an exclusive OS temp directory (removed
// and verified gone at the end), fake timers/event targets for navigation cycles.
// Same pattern as benchmark-history.mjs: warmups + reps, p50/p95, aggregate JSON
// without bodies. Short run: BENCH_REPS=5 BENCH_WARMUPS=1 (defaults 10/3; each rep builds a fresh store).
// Storage: BENCH_STORAGE=file (default) or memory. Navigation cycles per rep:
// BENCH_NAV_CYCLES (default 3). Scheduled lateness injected: BENCH_SCHEDULED_DELAY_MS.
process.env.NODE_TEST_CONTEXT ??= 'child-v8'; // before importing server code: keeps diagnostics from writing under .logs/
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const {
  measureReps,
  runScheduledActivationOnce,
  checkScheduledMissedOnce,
  runPartialPurchaseOnce,
  runExitDuplicatesOnce,
  runDelayedStartOnce,
  checkExitLostResponseOnce,
  checkRestartNoDuplicateOnce,
  runNavigationCycleOnce,
} = await import('../tests/benchmark-scenarios.ts');

const intEnv = (name, fallback) => {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
};
const warmups = intEnv('BENCH_WARMUPS', 3);
const reps = Math.max(1, intEnv('BENCH_REPS', 10));
const storage = process.env.BENCH_STORAGE === 'memory' ? 'memory' : 'file';
const navCycles = Math.max(1, intEnv('BENCH_NAV_CYCLES', 3));
const scheduledDelayMs = intEnv('BENCH_SCHEDULED_DELAY_MS', 0);

let gitRev = process.env.BENCH_GIT_REV ?? 'unknown';
if (gitRev === 'unknown') {
  try { gitRev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() || 'unknown'; } catch { /* keep unknown */ }
}

const heapStart = process.memoryUsage().heapUsed;
const tmpRoot = mkdtempSync(join(tmpdir(), 'spot-bench-engine-'));
assert.ok(resolve(tmpRoot).startsWith(resolve(tmpdir())), 'benchmark DBs must live under the OS temp directory');
const fixtureOpts = { storage, root: storage === 'file' ? tmpRoot : undefined };
const scenarios = [];
const invariants = [];
try {
  scenarios.push(await measureReps('motor scheduled activation', 'motor', { warmups, reps },
    () => runScheduledActivationOnce({ delayMs: scheduledDelayMs, ...fixtureOpts })));
  scenarios.push(await measureReps('motor partial purchase then exit', 'motor', { warmups, reps },
    () => runPartialPurchaseOnce(fixtureOpts)));
  scenarios.push(await measureReps('motor exit concurrent duplicates', 'motor', { warmups, reps },
    () => runExitDuplicatesOnce(fixtureOpts)));
  scenarios.push(await measureReps('motor delayed start on eligibility', 'motor', { warmups, reps },
    () => runDelayedStartOnce({ overshootMs: 0, ...fixtureOpts })));
  scenarios.push(await measureReps('motor delayed start late poll', 'motor', { warmups, reps },
    () => runDelayedStartOnce({ overshootMs: 2_000, ...fixtureOpts })));
  scenarios.push(await measureReps('navigation section cycles', 'navegacion', { warmups, reps },
    () => runNavigationCycleOnce({ cycles: navCycles })));

  invariants.push({ name: 'scheduled missed after grace', ...await checkScheduledMissedOnce(fixtureOpts) });
  invariants.push({ name: 'exit lost response never resends', ...await checkExitLostResponseOnce(fixtureOpts) });
  const restart = await checkRestartNoDuplicateOnce();
  assert.equal(restart.tmpCleaned, true, 'restart scenario temp directory must be cleaned');
  invariants.push({ name: 'restart persisted exit no duplicate', checksum: restart.checksum, counts: restart.counts, tmpCleaned: restart.tmpCleaned });
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}
const tmpCleaned = !existsSync(tmpRoot);
assert.equal(tmpCleaned, true, 'exclusive benchmark temp directory must be removed');

console.log(`\n=== BENCH engine+nav warmups=${warmups} reps=${reps} storage=${storage} navCycles=${navCycles} ===`);
for (const s of scenarios) {
  const ops = Object.entries(s.operations).map(([op, v]) => `${op}:p50=${v.p50.toFixed(2)}ms p95=${v.p95.toFixed(2)}ms max=${v.max.toFixed(2)}ms`).join(' ');
  console.log(`${s.name} [${s.area}]: ${ops} checksum="${s.checksum}" counts=${JSON.stringify(s.counts)}`);
}
for (const i of invariants) console.log(`invariant ${i.name}: checksum="${i.checksum}" counts=${JSON.stringify(i.counts)}`);

console.log('\nBENCH DONE');
console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  at: new Date().toISOString(), gitRev, warmups, reps, storage, navCycles, scheduledDelayMs,
  heapDeltaMiB: Number(((process.memoryUsage().heapUsed - heapStart) / 1048576).toFixed(1)),
  rssMiB: Number((process.memoryUsage().rss / 1048576).toFixed(0)),
  tmpCleaned, scenarios, invariants,
}, null, 2));
