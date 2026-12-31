import Decimal from 'decimal.js';
import { chileLocal, chileToUtc } from '../shared/schedule';
import type { TelegramSummaryWindow } from '../shared/telegram-alerts';
import { roundDisplay } from '../shared/round-display';
import type { Bot } from '../shared/types';

export const TELEGRAM_SUMMARY_GRACE_MS = 30 * 60_000;
const TELEGRAM_MAX_TEXT = 3900;

export interface ChileSummaryRange {
  key: string;
  fromMs: number;
  toExclusiveMs: number;
  fromDay: string;
  label: string;
}

export interface RealSummaryClosedSale {
  symbol: string;
  pnl: Decimal;
  at: number;
  estimated?: boolean;
}

export interface RealSummaryActivePosition {
  symbol: string;
  cost: Decimal;
  value?: Decimal;
  source: 'robot' | 'tramos' | 'spot';
  tierLabel?: string;
  stopLabel?: string;
}

function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function nextMinuteLocal(day: string, hhmm: string): string {
  const total = minutesOf(hhmm) + 1;
  if (total >= 24 * 60) return `${addDays(day, 1)}T00:00:00`;
  const h = String(Math.floor(total / 60)).padStart(2, '0');
  const m = String(total % 60).padStart(2, '0');
  return `${day}T${h}:${m}:00`;
}

/**
 * Resolves the most recently completed occurrence of a Chile-local [start, end] summary
 * window (where `end` is inclusive through :59.999). Returns undefined when a DST transition
 * makes either boundary ambiguous/non-existent.
 */
export function latestChileSummaryRange(window: TelegramSummaryWindow, nowMs: number): ChileSummaryRange | undefined {
  if (!window.enabled || window.start === window.end) return undefined;
  const local = chileLocal(new Date(nowMs), true);
  const today = local.slice(0, 10);
  const nowMinutes = minutesOf(local.slice(11, 16));
  const endMinutes = minutesOf(window.end);
  // A window ending at HH:MM completes once the Chile clock reaches HH:MM + 1 minute.
  const endDay = nowMinutes > endMinutes ? today : addDays(today, -1);
  const overnight = minutesOf(window.start) > endMinutes;
  const startDay = overnight ? addDays(endDay, -1) : endDay;
  try {
    const fromMs = Date.parse(chileToUtc(`${startDay}T${window.start}:00`));
    const toExclusiveMs = Date.parse(chileToUtc(nextMinuteLocal(endDay, window.end)));
    if (!Number.isFinite(fromMs) || !Number.isFinite(toExclusiveMs) || toExclusiveMs <= fromMs) return undefined;
    if (nowMs < toExclusiveMs) return undefined;
    return { key: `${endDay}:${window.start}-${window.end}`, fromMs, toExclusiveMs, fromDay: startDay, label: `${window.start}–${window.end}` };
  } catch {
    return undefined;
  }
}

export function collectRealClosedRobotSales(bots: readonly Bot[], fromMs: number, toExclusiveMs: number): RealSummaryClosedSale[] {
  const sales: RealSummaryClosedSale[] = [];
  for (const bot of bots) {
    if (bot.environment !== 'real' || bot.status !== 'COMPLETED' || bot.realizedPnl === undefined) continue;
    const rawTime = bot.finishedAt ?? bot.updatedAt;
    const at = rawTime ? Date.parse(rawTime) : NaN;
    if (!Number.isFinite(at) || at < fromMs || at >= toExclusiveMs) continue;
    let pnl: Decimal;
    try { pnl = new Decimal(bot.realizedPnl); }
    catch { continue; }
    if (!pnl.isFinite()) continue;
    sales.push({ symbol: bot.config.symbol, pnl, at, estimated: bot.feesComplete === false });
  }
  return sales;
}

function assetLabel(symbol: string): string {
  return symbol.endsWith('USDT') && symbol.length > 4 ? symbol.slice(0, -4) : symbol;
}

function signedUsdt(value: Decimal): string {
  const fixed = value.toFixed(2);
  return value.gt(0) ? `+${fixed}` : fixed;
}

function signedPct(value: Decimal): string {
  const fixed = value.toFixed(2);
  return value.gt(0) ? `+${fixed}%` : `${fixed}%`;
}

export function formatActiveProtectionLabel(bot: Bot): { tierLabel?: string; stopLabel?: string } {
  const tiers = bot.config.stopProtection?.tiers;
  const total = tiers?.filter(Boolean).length ?? 0;
  const applied = bot.stopProtection?.applied ?? -1;
  const tierLabel = total > 0 ? (applied >= 0 ? `tramo ${applied + 1}/${total}` : `tramo 0/${total}`) : undefined;
  const order = bot.exitOrder;
  const active = order && (order.status === 'NEW' || order.status === 'PARTIALLY_FILLED') ? order : undefined;
  let stopLabel: string | undefined;
  if (active?.trailingDelta !== undefined && Number(active.trailingDelta) > 0) {
    stopLabel = `trailing ${new Decimal(active.trailingDelta).div(100).toFixed(2)}%`;
  } else if (active?.stopPrice && Number(active.stopPrice) > 0) {
    try { stopLabel = `stop ${roundDisplay(active.stopPrice, 4)}`; }
    catch { stopLabel = `stop ${active.stopPrice}`; }
  }
  return { tierLabel, stopLabel };
}

export function formatRealSummaryMessage(
  range: ChileSummaryRange,
  sales: readonly RealSummaryClosedSale[],
  active: readonly RealSummaryActivePosition[],
): string {
  const header = `Resumen Binance Real · ${range.label} (Chile)`;
  if (!sales.length && !active.length) {
    return `${header}\nSin actividad en este rango.`;
  }
  const lines: string[] = [header];
  if (sales.length) {
    const byAsset = new Map<string, { gains: Decimal; losses: Decimal; net: Decimal; count: number; estimated: boolean }>();
    let totalGains = new Decimal(0);
    let totalLosses = new Decimal(0);
    let totalNet = new Decimal(0);
    let hasEstimated = false;
    for (const sale of sales) {
      const asset = assetLabel(sale.symbol);
      const bucket = byAsset.get(asset) ?? { gains: new Decimal(0), losses: new Decimal(0), net: new Decimal(0), count: 0, estimated: false };
      if (sale.pnl.gt(0)) { bucket.gains = bucket.gains.add(sale.pnl); totalGains = totalGains.add(sale.pnl); }
      else if (sale.pnl.lt(0)) { bucket.losses = bucket.losses.add(sale.pnl); totalLosses = totalLosses.add(sale.pnl); }
      bucket.net = bucket.net.add(sale.pnl);
      totalNet = totalNet.add(sale.pnl);
      bucket.count++;
      if (sale.estimated) { bucket.estimated = true; hasEstimated = true; }
      byAsset.set(asset, bucket);
    }
    lines.push(
      `Operaciones cerradas: ${sales.length}${hasEstimated ? ' (incluye estimaciones)' : ''}`,
      `Ganancias: ${signedUsdt(totalGains)} USDT`,
      `Pérdidas: ${signedUsdt(totalLosses)} USDT`,
      `Resultado final: ${signedUsdt(totalNet)} USDT`,
      '',
      'Por moneda:',
    );
    const ordered = [...byAsset.entries()].sort((a, b) => b[1].net.abs().cmp(a[1].net.abs()) || a[0].localeCompare(b[0]));
    for (const [asset, bucket] of ordered) {
      const parts = [
        `+${bucket.gains.toFixed(2)}`,
        bucket.losses.lt(0) ? bucket.losses.toFixed(2) : '-0.00',
      ];
      lines.push(`• ${asset}: ${parts.join(' / ')} → ${signedUsdt(bucket.net)} USDT (${bucket.count})`);
    }
  } else {
    lines.push('Sin ventas cerradas en este rango.');
  }
  if (active.length) {
    lines.push('', 'Compras activas:');
    const orderedActive = [...active].sort((a, b) => a.symbol.localeCompare(b.symbol));
    for (const item of orderedActive) {
      const asset = assetLabel(item.symbol);
      const extras = [item.tierLabel, item.stopLabel].filter(Boolean).join(' · ');
      if (item.value && item.cost.gt(0)) {
        const pnl = item.value.sub(item.cost);
        const pct = pnl.div(item.cost).mul(100);
        lines.push(`• ${asset}: inv. ${item.cost.toFixed(2)} · actual ${item.value.toFixed(2)} (${signedPct(pct)} / ${signedUsdt(pnl)} USDT)${extras ? ` · ${extras}` : ''}`);
      } else {
        lines.push(`• ${asset}: inv. ${item.cost.toFixed(2)} · precio sin actualizar${extras ? ` · ${extras}` : ''}`);
      }
    }
  }
  const text = lines.join('\n');
  return text.length > TELEGRAM_MAX_TEXT ? `${text.slice(0, TELEGRAM_MAX_TEXT - 3)}...` : text;
}
