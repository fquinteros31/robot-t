import { z } from 'zod';
import type { Bar, Scale } from '../shared/market-snapshot';
import type { SymbolInfo } from '../shared/types';
import { PUBLIC_DATA_HOST, requestPublicJson } from './public-spot-catalog';
import { collectSeries, ExchangeClock } from './snapshot-source';
import { SnapshotCache } from './snapshot-cache';
import type { BackgroundGate } from './trading-priority';

const symbolInfoSchema = z.object({
  symbol: z.string(), baseAsset: z.string(), quoteAsset: z.string(), status: z.string(),
  isSpotTradingAllowed: z.boolean(), allowTrailingStop: z.boolean(), orderTypes: z.array(z.string()),
  filters: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))),
});

export class OpportunityMarket {
  private readonly clock: ExchangeClock;
  private readonly liveClock:ExchangeClock;
  private readonly cache = new SnapshotCache();
  private readonly filtersCache = new Map<string, {info: SymbolInfo; until: number}>();

  constructor(readonly request: typeof fetch, readonly gate: BackgroundGate, readonly now: () => number = Date.now) {
    this.clock = new ExchangeClock({request, now, waitForBackground: gate.wait});
    this.liveClock=new ExchangeClock({request,now,waitForBackground:gate.wait,timeoutMs:3000,retries:0},
      {maxLatencyMs:1500,retryMs:8000});
  }

  time(signal: AbortSignal) { return this.clock.refresh(signal); }
  liveTime(signal:AbortSignal){return this.liveClock.refresh(signal);}

  async filters(symbol: string, signal: AbortSignal) {
    const existing = this.filtersCache.get(symbol);
    if (existing && existing.until > this.now()) return existing.info;
    const url = PUBLIC_DATA_HOST + '/api/v3/exchangeInfo?symbol=' + encodeURIComponent(symbol);
    const response = await requestPublicJson<unknown>(url, {request: this.request, now: this.now, signal, waitForBackground: this.gate.wait});
    const parsed = z.object({symbols: z.array(symbolInfoSchema)}).parse(response.data);
    const info = parsed.symbols.find(row => row.symbol === symbol);
    if (!info) throw new Error('Binance no devolvió filtros para ' + symbol + '.');
    if (this.filtersCache.size >= 500) this.filtersCache.delete(this.filtersCache.keys().next().value!);
    this.filtersCache.set(symbol, {info, until: this.now() + 60_000});
    return info;
  }

  series(symbol: string, scale: Scale, at: number, signal: AbortSignal, onPages?: (count: number) => void) {
    let previous = 0;
    return collectSeries({symbol, scale, asOf: at, signal, request: this.request, now: this.now,
      cache: this.cache, waitForBackground: this.gate.wait, onProgress: state => {
        if (state.pagesRead > previous) {
          onPages?.(state.pagesRead - previous);
          previous = state.pagesRead;
        }
      }});
  }

  async warmup(symbol: string, at: number, signal: AbortSignal, onPages?: (count: number) => void,
    onScale?: (scale: 'day'|'short'|'micro') => void) {
    const result: Record<Scale, Bar[]> = {micro: [], short: [], day: [], week: [], macro: []};
    for (const scale of ['day', 'short', 'micro'] as const) {
      onScale?.(scale);
      const {series} = await this.series(symbol, scale, at, signal, onPages);
      if (series.status !== 'complete') throw new Error('Calentamiento incompleto en ' + scale + ' para ' + symbol + '.');
      result[scale] = series.bars;
    }
    return result;
  }
}
