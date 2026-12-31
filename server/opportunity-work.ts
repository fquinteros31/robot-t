import { BacktestQueueFullError, type BacktestWorkQueue } from './backtest-work';
import { cancellableSleep, SnapshotBudgetError, SnapshotRateLimitError } from './public-spot-catalog';
import type { OpportunityMarket } from './opportunity-market';

export interface WorkState {reason: string; retryAt?: number}
export type WorkNotice = (pause?: WorkState) => void;

export async function opportunityWork<T>(queue: BacktestWorkQueue, market: OpportunityMarket, signal: AbortSignal,
  notify: WorkNotice, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  while (true) {
    signal.throwIfAborted();
    if (!market.gate.allowed()) {
      notify({reason: 'Los robots tienen prioridad.'});
      await market.gate.wait(signal);
    }
    notify();
    try { return await queue.run(signal, action); }
    catch (error) {
      if (error instanceof BacktestQueueFullError) {
        notify({reason: 'Esperando un turno en la cola de análisis.'});
        await cancellableSleep(500, signal);
        continue;
      }
      if (!(error instanceof SnapshotBudgetError) && !(error instanceof SnapshotRateLimitError)) throw error;
      notify({reason: error.message, retryAt: error.retryAt});
      await cancellableSleep(Math.max(250, error.retryAt - market.now()), signal);
    }
  }
}
