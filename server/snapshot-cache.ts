import { decodeBar, type Bar } from '../shared/market-snapshot';

/**
 * In-memory LRU cache for complete public v2 blocks.
 *
 * It is intentionally separate from `BacktestHistoryCache` ("Probar robot") and from the
 * legacy market-report cache. Keys include version, source, symbol, interval and the exact
 * block bounds. Only complete, gap-free blocks are stored.
 */

export const SNAPSHOT_CACHE_VERSION = 2 as const;
export const SNAPSHOT_CACHE_SOURCE = 'binance-spot-public' as const;
export const SNAPSHOT_CACHE_MAX_BYTES = 32 * 1024 * 1024;

export type SnapshotCacheInterval = '15s' | '1s' | '1m' | '5m' | '1h' | '4h';

export const SNAPSHOT_CACHE_STEP_MS: Record<SnapshotCacheInterval, number> = {
  '15s': 15_000,
  '1s': 1_000,
  '1m': 60_000,
  '5m': 300_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
};

/**
 * Block size used to store finished data:
 * - micro (15 s aggregated) is stored in UTC 15-minute blocks;
 * - native source intervals use small UTC-aligned blocks so later captures only request
 *   missing edges. Cold downloads are still performed page by page (1000 source candles).
 */
export const SNAPSHOT_CACHE_BLOCK_MS: Record<SnapshotCacheInterval, number> = {
  '15s': 15 * 60_000,
  '1s': 1_000,
  '1m': 60 * 60_000,
  '5m': 6 * 60 * 60_000,
  '1h': 24 * 60 * 60_000,
  '4h': 24 * 60 * 60_000,
};

export interface SnapshotCacheKey {
  version?: 2;
  source?: typeof SNAPSHOT_CACHE_SOURCE;
  symbol: string;
  interval: SnapshotCacheInterval;
  start: number;
  end: number;
}

interface StoredBlock {
  key: Required<SnapshotCacheKey>;
  bars: readonly Bar[];
  bytes: number;
}

interface Flight {
  controller: AbortController;
  consumers: number;
  settled: boolean;
  promise: Promise<unknown>;
}

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted', 'AbortError');
}

function validBar(bar: Bar): boolean {
  return decodeBar(bar) !== null;
}

export function snapshotCacheKey(part: SnapshotCacheKey): string {
  const version = part.version ?? SNAPSHOT_CACHE_VERSION;
  const source = part.source ?? SNAPSHOT_CACHE_SOURCE;
  return JSON.stringify([version, source, part.symbol, part.interval, part.start, part.end]);
}

export function cacheBlockBounds(interval: SnapshotCacheInterval, time: number): { start: number; end: number } {
  const blockMs = SNAPSHOT_CACHE_BLOCK_MS[interval];
  const start = Math.floor(time / blockMs) * blockMs;
  return { start, end: start + blockMs };
}

export interface SnapshotCacheStats {
  entries: number;
  bytes: number;
  maxBytes: number;
  inFlight: number;
}

export class SnapshotCache {
  private readonly entries = new Map<string, StoredBlock>();
  private readonly flights = new Map<string, Flight>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(private readonly maxBytes = SNAPSHOT_CACHE_MAX_BYTES) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Tamaño de caché v2 inválido');
  }

  get(part: SnapshotCacheKey): readonly Bar[] | undefined {
    const key = snapshotCacheKey(part);
    const found = this.entries.get(key);
    if (!found) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    // Refresh LRU position.
    this.entries.delete(key);
    this.entries.set(key, found);
    return found.bars;
  }

  has(part: SnapshotCacheKey): boolean {
    return this.entries.has(snapshotCacheKey(part));
  }

  /**
   * Stores a complete block only. Incomplete, misaligned or invalid blocks are rejected
   * and never displace valid cached data.
   */
  set(part: SnapshotCacheKey, bars: readonly Bar[]): boolean {
    const keyPart: Required<SnapshotCacheKey> = {
      version: part.version ?? SNAPSHOT_CACHE_VERSION,
      source: part.source ?? SNAPSHOT_CACHE_SOURCE,
      symbol: part.symbol,
      interval: part.interval,
      start: part.start,
      end: part.end,
    };
    if (!keyPart.symbol || typeof keyPart.symbol !== 'string') return false;
    if (!Number.isSafeInteger(keyPart.start) || !Number.isSafeInteger(keyPart.end) || keyPart.end <= keyPart.start) return false;
    const stepMs = SNAPSHOT_CACHE_STEP_MS[keyPart.interval];
    if (!stepMs) return false;
    const blockMs = SNAPSHOT_CACHE_BLOCK_MS[keyPart.interval];
    if (keyPart.start % blockMs !== 0 || keyPart.end - keyPart.start !== blockMs) return false;
    const expected = (keyPart.end - keyPart.start) / stepMs;
    if (!Number.isSafeInteger(expected) || expected <= 0 || bars.length !== expected) return false;
    for (let index = 0; index < expected; index++) {
      const bar = bars[index];
      if (!bar || bar.t !== keyPart.start + index * stepMs || !validBar(bar)) return false;
    }
    const key = snapshotCacheKey(keyPart);
    const copy = bars.map(bar => ({ ...bar }));
    const record: StoredBlock = { key: keyPart, bars: copy, bytes: 0 };
    record.bytes = Buffer.byteLength(JSON.stringify({ ...keyPart, bars: copy }), 'utf8');
    if (record.bytes > this.maxBytes) return false;

    const previous = this.entries.get(key);
    if (previous) {
      this.bytes -= previous.bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, record);
    this.bytes += record.bytes;
    while (this.bytes > this.maxBytes && this.entries.size) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      if (oldestKey === key && this.entries.size === 1) break;
      const oldest = this.entries.get(oldestKey)!;
      this.entries.delete(oldestKey);
      this.bytes -= oldest.bytes;
      this.evictions++;
    }
    return true;
  }

  delete(part: SnapshotCacheKey): boolean {
    const key = snapshotCacheKey(part);
    const found = this.entries.get(key);
    if (!found) return false;
    this.entries.delete(key);
    this.bytes -= found.bytes;
    return true;
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  stats(): SnapshotCacheStats {
    return { entries: this.entries.size, bytes: this.bytes, maxBytes: this.maxBytes, inFlight: this.flights.size };
  }

  counters(): { hits: number; misses: number; evictions: number } {
    return { hits: this.hits, misses: this.misses, evictions: this.evictions };
  }

  /**
   * Deduplicates identical in-flight requests. A consumer cancellation rejects only that
   * consumer; the shared loader is aborted only when the last consumer leaves and it has
   * not settled yet.
   */
  async share<T>(key: string, loader: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<{ value: T; shared: boolean }> {
    signal?.throwIfAborted();
    let flight = this.flights.get(key);
    const shared = Boolean(flight);
    if (!flight) {
      const controller = new AbortController();
      const created: Flight = {
        controller,
        consumers: 0,
        settled: false,
        promise: Promise.resolve(undefined as unknown as T),
      };
      flight = created;
      created.promise = (async () => {
        try {
          return await loader(controller.signal);
        } finally {
          created.settled = true;
          if (this.flights.get(key) === created) this.flights.delete(key);
        }
      })();
      void created.promise.catch(() => {});
      this.flights.set(key, created);
    }
    const active = flight;
    active.consumers++;
    try {
      const value = await new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(abortReason(signal));
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        active.promise.then(
          result => {
            signal?.removeEventListener('abort', onAbort);
            resolve(result as T);
          },
          error => {
            signal?.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
      return { value, shared };
    } finally {
      if (--active.consumers === 0 && !active.settled) {
        active.controller.abort(abortReason(signal));
        if (this.flights.get(key) === active) this.flights.delete(key);
      }
    }
  }
}
