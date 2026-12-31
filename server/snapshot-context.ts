import {bookSchema, type InsightInputs} from '../shared/snapshot-insights';
import {PUBLIC_DATA_HOST, requestPublicJson, type PublicRequestOptions} from './public-spot-catalog';
import type {GenerateFiveSeriesResult, SnapshotSource} from './snapshot-source';

function levels(value: unknown) {
  if (!Array.isArray(value) || value.length > 100) return null;
  return value.map(row => Array.isArray(row) && row.length === 2 &&
    row.every(item => typeof item === 'string' && item.length <= 100 && /^\d+(?:\.\d+)?$/.test(item))
    ? [Number(row[0]), Number(row[1])] : null);
}

// All supplements are optional. A missing book must never be treated as a zero-cost fill.
export async function collectReportContext(
  source: SnapshotSource, result: GenerateFiveSeriesResult, inputs: InsightInputs, offsetMs: number,
  options: PublicRequestOptions & {signal: AbortSignal},
  progress: (phase: 'depth' | 'benchmark' | 'extended', pagesRead?: number, pagesPlanned?: number) => void,
  historical: boolean,
) {
  const {snapshot} = result;
  const {signal} = options;
  const warn = (code: string, message: string) => snapshot.warnings.push({code, message});
  if (historical) {
    warn('BOOK_HISTORICAL_UNAVAILABLE', 'El libro de órdenes histórico no está disponible para este corte.');
  } else {
    progress('depth');
    try {
      const url = PUBLIC_DATA_HOST + '/api/v3/depth?symbol=' + encodeURIComponent(snapshot.symbol) + '&limit=100';
      const {data, receivedAt} = await requestPublicJson<{bids: unknown; asks: unknown}>(url,
        {...options, timeoutMs: 4000, retries: 0});
      const book = bookSchema.parse({
        observedAt: Math.round(receivedAt + offsetMs), bids: levels(data.bids), asks: levels(data.asks),
      });
      if (book.observedAt >= snapshot.asOf) inputs.book = book;
    } catch {
      signal.throwIfAborted();
    }
    if (!inputs.book) warn('BOOK_UNAVAILABLE', 'Libro de órdenes no disponible. Se omiten spread y costos de ejecución.');
  }
  signal.throwIfAborted();
  progress('benchmark');
  try {
    const btc = snapshot.symbol === 'BTCUSDT' ? snapshot.series.short :
      (await source.collectScale('short', 'BTCUSDT', snapshot.asOf, signal)).series;
    if (btc.status === 'complete') inputs.btcMinutes = btc.bars.map(row => [row.t, Number(row.o), Number(row.c)]);
  } catch {
    signal.throwIfAborted();
  }
  if (!inputs.btcMinutes.length) warn('BTC_UNAVAILABLE', 'Faltan velas de BTC/USDT para comparar las mismas ventanas.');
  if (!inputs.extended) return;
  // Two adjacent 4-hour windows keep the original five scales and their time boundaries intact.
  let edge = snapshot.series.micro.from;
  let read = result.pagesRead;
  const planned = result.pagesPlanned + 30;
  for (let block = 0; block < 2; block++) {
    signal.throwIfAborted();
    progress('extended', read, planned);
    try {
      const extra = await source.collectScale('micro', snapshot.symbol, edge, signal,
        current => progress('extended', read + current.pagesRead, planned));
      inputs.earlierBars.unshift(...extra.series.bars);
      read += extra.pagesRead;
      edge = extra.series.from;
    } catch {
      signal.throwIfAborted();
      break;
    }
  }
  if (inputs.earlierBars.length < 1920) warn('EXTENDED_PARTIAL',
    'Historial ampliado incompleto. Cada hueco interrumpe la detección y el seguimiento de rebotes.');
}
