import type { BacktestPoint } from './types';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const change = (price: number, base: number) => (price / base - 1) * 100;
const round = (n: number) => Number(n.toFixed(5));

export interface MarketBar extends BacktestPoint {
  quoteVolume?: number;
  takerBuyQuote?: number;
  trades?: number;
}

function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return round((sorted[middle] + sorted[sorted.length - 1 - middle]) / 2);
}

function extremes(rows: MarketBar[]) {
  let high = rows[0].high, low = rows[0].low;
  for (const bar of rows) {
    high = Math.max(high, bar.high);
    low = Math.min(low, bar.low);
  }
  return { high, low };
}

function measure(rows: MarketBar[], btc?: MarketBar[]) {
  const { high, low } = extremes(rows);
  const open = rows[0].open, close = rows[rows.length - 1].close;
  let peak = open, drawdown = 0, volume = 0, takerBuy = 0, trades = 0;
  const moves: number[] = [];
  let last = open;
  for (const bar of rows) {
    peak = Math.max(peak, bar.close);
    drawdown = Math.min(drawdown, change(bar.close, peak));
    moves.push(Math.abs(change(bar.close, last)));
    last = bar.close;
    volume += bar.quoteVolume ?? NaN;
    takerBuy += bar.takerBuyQuote ?? NaN;
    trades += bar.trades ?? NaN;
  }
  const btcReturn = btc?.length === rows.length ? change(btc[btc.length - 1].close, btc[0].open) : null;
  return {
    start: rows[0].time, hours: rows.length / 60, open, high, low, close,
    returnPct: round(change(close, open)), drawdownPct: round(drawdown),
    widthPct: round(change(high, low)), medianMovePct: median(moves),
    positionPct: high > low ? round(100 * (close - low) / (high - low)) : null,
    volumeUsdt: Number.isFinite(volume) ? round(volume) : null,
    takerBuyPct: volume > 0 && Number.isFinite(takerBuy) ? round(100 * takerBuy / volume) : null,
    trades: Number.isFinite(trades) ? trades : null,
    btcReturnPct: btcReturn === null ? null : round(btcReturn),
  };
}

export type MarketWindow = ReturnType<typeof measure>;

// A partially observed minute can contain prices from either side of a fill.
// Use only complete minutes, and leave a missing window out of the report.
export function tradeContext(rows: MarketBar[], entryTime: number | undefined, buy: number, exitTime: number, sell: number) {
  if (!rows.length) return undefined;
  function windowAt(time: number, before: boolean) {
    const offset = (time - rows[0].time) / MINUTE;
    const start = before ? Math.floor(offset) - 15 : Math.ceil(offset);
    if (!Number.isFinite(start) || start < 0 || start + 15 > rows.length) return undefined;
    return extremes(rows.slice(start, start + 15));
  }
  const prior = entryTime !== undefined && buy > 0 ? windowAt(entryTime, true) : undefined;
  const after = sell > 0 ? windowAt(exitTime, false) : undefined;
  return {
    buyVsPreviousHighPct: prior && round(change(buy, prior.high)),
    buyVsPreviousLowPct: prior && round(change(buy, prior.low)),
    afterSaleHighPct: after && round(change(after.high, sell)),
    afterSaleLowPct: after && round(change(after.low, sell)),
  };
}

// Freeze the channel before the last 15 minutes. Count a new visit only
// after a close back across the midpoint, not every bar near the boundary.
function channelAtCutoff(rows: MarketBar[], cost: number) {
  if (rows.length < 255) return null;
  const base = rows.slice(-255, -15);
  const { low, high } = extremes(base);
  const span = high - low;
  if (!span) return null;
  let floors = 0, ceilings = 0, floorArmed = true, ceilingArmed = true;
  for (const bar of base) {
    const fraction = (bar.close - low) / span;
    if (fraction <= 0.15 && floorArmed) { floors++; floorArmed = false; }
    if (fraction >= 0.85 && ceilingArmed) { ceilings++; ceilingArmed = false; }
    if (fraction >= 0.5) floorArmed = true;
    if (fraction <= 0.5) ceilingArmed = true;
  }
  const last = rows.slice(-15), price = last[last.length - 1].close;
  const below = last.filter(bar => bar.close < low).length;
  const above = last.filter(bar => bar.close > high).length;
  const drift = Math.abs(base[base.length - 1].close - base[0].open) / span;
  return {
    low, high, floors, ceilings, below, above, driftPct: round(drift * 100),
    positionPct: round((price - low) / span * 100),
    insideCostMargin: change(high, low) <= cost,
    repeated: floors >= 2 && ceilings >= 2 && drift <= 0.35,
  };
}

export function describeMarket(rows: MarketBar[], btc: MarketBar[] | undefined, costPerSide: number) {
  const windows: MarketWindow[] = [], blocks: MarketWindow[] = [];
  for (const hours of [1, 4, 12, 24, 72, 168]) {
    if (rows.length >= hours * 60) windows.push(measure(rows.slice(-hours * 60), btc?.slice(-hours * 60)));
  }
  for (let offset = 1440; offset >= 240; offset -= 240) {
    const start = rows.length - offset;
    if (start >= 0) blocks.push(measure(rows.slice(start, start + 240)));
  }
  const lowerLows = blocks.filter((block, i) => i > 0 && block.low < blocks[i - 1].low).length;
  const higherHighs = blocks.filter((block, i) => i > 0 && block.high > blocks[i - 1].high).length;
  const breakEvenPct = change(1 + costPerSide / 100, 1 - costPerSide / 100);
  const channel = channelAtCutoff(rows, breakEvenPct);
  const day = windows.find(item => item.hours === 24);
  let state = 'Movimiento mixto';
  let note = 'Compara los rebotes con las caídas posteriores antes de elegir una regla de entrada.';
  if (!day) {
    state = 'Historial corto';
    note = 'Se necesitan 24 horas completas para clasificar la tendencia.';
  } else if (lowerLows >= 4 && day.returnPct < 0) {
    state = 'Mínimos descendentes';
    note = 'Estudia una entrada por caída y una pausa entre intentos. El mínimo de referencia sigue bajando.';
  } else if (higherHighs >= 4 && day.returnPct > 0) {
    state = 'Máximos ascendentes';
    note = 'Compara los retrocesos desde máximos con el recorrido que queda después del rebote.';
  } else if (channel?.repeated) {
    if (channel.below || channel.above) {
      state = 'Rango con ruptura reciente';
      note = 'Hubo cierres fuera de los límites. Revisa la invalidación del rango antes de considerar reentradas.';
    } else {
      state = 'Posible rango';
      note = channel.insideCostMargin
        ? 'La amplitud completa del rango resulta insuficiente para cubrir los costos estimados.'
        : 'Compara entradas cerca del piso y la suspensión de nuevas compras al romperse los límites.';
    }
  }
  return { windows, blocks, lowerLows, higherHighs, channel, state, note, breakEvenPct: round(breakEvenPct) };
}

export const DROP_RULES = [
  { seconds: 60, threshold: 2 }, { seconds: 180, threshold: 3 },
  { seconds: 300, threshold: 5 }, { seconds: 900, threshold: 7 },
];
export const REBOUND_THRESHOLDS = [0.5, 0.8, 1.2, 1.5, 2];

export interface ReferenceLevels { targetPct: number; stopPct: number }
export const DEFAULT_LEVELS: ReferenceLevels = { targetPct: 1, stopPct: 1.3 };

export function firstLevel(bars: MarketBar[], levels: ReferenceLevels) {
  const entry = bars[0].open;
  const target = entry * (1 + (levels.targetPct - 1e-10) / 100);
  const stop = entry * (1 - (levels.stopPct - 1e-10) / 100);
  for (const bar of bars) {
    // A gap at the open resolves the order, even when both extremes cross.
    if (bar.open >= target) return { level: 'target', barTime: bar.time };
    if (bar.open <= stop) return { level: 'stop', barTime: bar.time };
    if (bar.high >= target && bar.low <= stop) return { level: 'ambiguous', barTime: bar.time };
    if (bar.high >= target) return { level: 'target', barTime: bar.time };
    if (bar.low <= stop) return { level: 'stop', barTime: bar.time };
  }
  return { level: 'neither' };
}

function observeDrop(rows: MarketBar[], index: number, reference: number, step: number, cost: number, levels: ReferenceLevels) {
  const signal = rows[index];
  const perMinute = MINUTE / step;
  const future = rows.slice(index + 1, index + 1 + 30 * perMinute);
  const complete = future.length === 30 * perMinute;
  const observations = [1, 5, 15, 30].map(minutes => {
    if (future.length < minutes * perMinute) return null;
    const bars = future.slice(0, minutes * perMinute);
    const { high, low } = extremes(bars);
    return {
      minutes, bestPct: round(change(high, signal.close)), worstPct: round(change(low, signal.close)),
      closePct: round(change(bars[bars.length - 1].close, signal.close)),
    };
  });
  // Comparable experiments all use a complete forward window. Only prices
  // observable at a close may trigger a buy, filled at the next open.
  const entries = [];
  if (complete) {
    for (const rebound of REBOUND_THRESHOLDS) {
      let low = signal.close;
      for (let i = 0; i < 5 * perMinute; i++) {
        low = Math.min(low, future[i].close);
        if (change(future[i].close, low) + 1e-10 < rebound) continue;
        const held = future.slice(i + 1, i + 1 + 15 * perMinute);
        const entry = held[0].open, exit = held[held.length - 1].close;
        const range = extremes(held);
        entries.push({
          rebound, entryTime: held[0].time, entry, exit, first: firstLevel(held, levels),
          bestPct: round(change(range.high, entry)), worstPct: round(change(range.low, entry)),
          netPct: round(change(exit * (1 - cost / 100), entry * (1 + cost / 100))),
        });
        break;
      }
    }
  }
  return {
    time: signal.time + step, reference, low: signal.low, close: signal.close,
    dropPct: round(change(signal.low, reference)), recoveredAtClosePct: round(change(signal.close, signal.low)),
    complete, observations, entries,
  };
}

export function studyDrops(rows: MarketBar[], rule: {seconds: number; threshold: number}, cost: number, step = MINUTE, levels = DEFAULT_LEVELS) {
  const size = rule.seconds * 1000 / step;
  const events = [];
  let armed = true, nextTime = 0;
  for (let i = size - 1; i < rows.length; i++) {
    // The high of the signal bar might follow its low. Use only the open
    // of that bar and highs of strictly earlier bars in the window.
    let reference = rows[i].open;
    for (let j = i - size + 1; j < i; j++) reference = Math.max(reference, rows[j].high);
    const hit = change(rows[i].low, reference) <= -rule.threshold + 1e-10;
    if (!hit) { armed = true; continue; }
    const eligible = armed && rows[i].time >= nextTime;
    armed = false;
    if (!eligible) continue;
    const event = observeDrop(rows, i, reference, step, cost, levels);
    events.push(event);
    nextTime = event.time + 30 * MINUTE;
  }
  const complete = events.filter(event => event.complete);
  const trials = REBOUND_THRESHOLDS.map(rebound => {
    const entries = complete.flatMap(event => event.entries.filter(entry => entry.rebound === rebound));
    return {
      rebound, count: entries.length, positive: entries.filter(entry => entry.netPct > 0).length,
      targetFirst: entries.filter(entry => entry.first.level === 'target').length,
      stopFirst: entries.filter(entry => entry.first.level === 'stop').length,
      ambiguous: entries.filter(entry => entry.first.level === 'ambiguous').length,
      neither: entries.filter(entry => entry.first.level === 'neither').length,
      medianNetPct: median(entries.map(entry => entry.netPct)),
      medianBestPct: median(entries.map(entry => entry.bestPct)),
      medianWorstPct: median(entries.map(entry => entry.worstPct)),
    };
  });
  return {
    ...rule, step, events, trials, complete: complete.length,
    medianBestPct: median(complete.map(event => event.observations[3]!.bestPct)),
    medianWorstPct: median(complete.map(event => event.observations[3]!.worstPct)),
    recoveredOnePct: complete.filter(event => event.observations[3]!.bestPct >= 1).length,
  };
}

export type DropStudy = ReturnType<typeof studyDrops>;
