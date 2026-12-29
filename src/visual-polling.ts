// B10: shared visual polling for read-only views.
// - At most one run in flight; extra ticks while a run is pending are dropped.
// - While the tab is hidden the cadence is suspended (unless keepWhenHidden, for
//   user-requested alerts/sounds) and exactly one run fires when it becomes visible again.
// - Failures back off exponentially up to a bounded cap; a success restores the cadence.
// - Cleanup clears the pending timer and the visibility listener (safe under remounts).
export function visualPollDelay(intervalMs: number, failures: number): number {
  return Math.min(intervalMs * 2 ** failures, 60_000);
}

export interface VisualPollingOptions {
  intervalMs: number;
  run: () => Promise<boolean>;
  keepWhenHidden?: boolean;
  initialDelayMs?: number;
  /** Intervalo vigente evaluado al programar cada ronda (p. ej. respaldo en curso). */
  getIntervalMs?: () => number;
  /** Si devuelve true tras una ronda, la sonda se detiene sin reprogramar. */
  stopWhen?: () => boolean;
}

export function startVisualPolling({ intervalMs, run, keepWhenHidden = false, initialDelayMs, getIntervalMs, stopWhen }: VisualPollingOptions): () => void {
  let stopped = false;
  let running = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const baseDelay = () => getIntervalMs?.() ?? intervalMs;
  const clear = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
  const halt = () => { stopped = true; clear(); };
  const schedule = (delay: number) => {
    if (stopped) return;
    clear();
    timer = setTimeout(() => { void tick(); }, delay);
  };
  const tick = async () => {
    if (stopped || running) return;
    if (stopWhen?.()) { halt(); return; }
    if (document.hidden && !keepWhenHidden) { schedule(baseDelay()); return; }
    running = true;
    try {
      failures = await run() ? 0 : Math.min(failures + 1, 10);
    } catch {
      failures = Math.min(failures + 1, 10);
    } finally {
      running = false;
    }
    if (stopWhen?.()) { halt(); return; }
    schedule(visualPollDelay(baseDelay(), failures));
  };
  const onVisibility = () => {
    if (stopped || document.hidden) return;
    clear();
    void tick();
  };
  document.addEventListener('visibilitychange', onVisibility);
  if (initialDelayMs !== undefined) schedule(initialDelayMs);
  else void tick();
  return () => {
    stopped = true;
    clear();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
