import type { DatabaseSync } from 'node:sqlite';
import Decimal from 'decimal.js';
import type { Bot, Order } from '../shared/types';
import type { Gateway } from './binance';
import { inventoryCost } from './inventory-cost';
import { withReadBudget } from './read-budget';

export const TELEGRAM_SETTINGS_KEY = 'telegram-price-alerts';
const day = 86_400_000;
type Trade = { symbol: string; orderId: number; side: Order['side']; at: number; amount: string; tramos?: boolean;
  pnl?: string; percent?: string; feesComplete?: boolean };
type PendingTrade = Trade & { id: number };

export class TelegramTrades {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_trades (
        id INTEGER PRIMARY KEY, scope TEXT NOT NULL, symbol TEXT NOT NULL, order_id INTEGER NOT NULL,
        at INTEGER NOT NULL, managed INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL,
        UNIQUE(scope,symbol,order_id)
      );
      CREATE INDEX IF NOT EXISTS telegram_trades_pending ON telegram_trades(scope,done,at);
      CREATE INDEX IF NOT EXISTS telegram_trades_age ON telegram_trades(at);
    `);
  }

  record(scope: string, order: Order, bot?: Bot) {
    if (!order.symbol.endsWith('USDT') || !(Number(order.executedQty) > 0)) return;
    if (!this.db.prepare('SELECT 1 FROM settings WHERE key=?').get(TELEGRAM_SETTINGS_KEY)) return;
    const at = order.updateTime ?? order.time ?? Date.now();
    if (at < Date.now() - day) return;
    const trade: Trade = {
      symbol: order.symbol, orderId: order.orderId, side: order.side, at,
      amount: bot && order.side === 'BUY' ? bot.buyCost ?? order.cummulativeQuoteQty : order.cummulativeQuoteQty,
      ...(bot ? { tramos: !!bot.config.stopProtection, pnl: bot.realizedPnl,
        percent: bot.realizedPercent, feesComplete: bot.feesComplete } : {}),
    };
    this.db.prepare(`INSERT INTO telegram_trades(scope,symbol,order_id,at,managed,data) VALUES (?,?,?,?,?,?)
      ON CONFLICT(scope,symbol,order_id) DO UPDATE SET managed=1,data=excluded.data
      WHERE excluded.managed=1 AND telegram_trades.done=0`)
      .run(scope, trade.symbol, trade.orderId, at, Number(!!bot), JSON.stringify(trade));
  }

  pending(scope: string, cutoff: number): PendingTrade[] {
    this.db.prepare('DELETE FROM telegram_trades WHERE at<?').run(cutoff - day);
    return this.db.prepare(`SELECT t.id,t.data FROM telegram_trades t
      WHERE t.scope=? AND t.done=0 AND t.at>=? AND (t.managed=1 OR NOT EXISTS (
        SELECT 1 FROM manual_pnl_managed_orders m WHERE m.environment='real' AND m.symbol=t.symbol
          AND m.order_id=t.order_id AND (m.released_at IS NULL OR t.at<m.released_at)
      )) ORDER BY t.at,t.id LIMIT 40`).all(scope, cutoff)
      .map(({ id, data }) => ({ ...JSON.parse(String(data)), id: Number(id) }));
  }

  finish(id: number) { this.db.prepare('UPDATE telegram_trades SET done=1 WHERE id=?').run(id); }
}

export async function telegramTradeText(gateway: Pick<Gateway,'tradeHistory'>, trade: Trade, tramos: boolean) {
  const asset = trade.symbol.slice(0, -4);
  const lines = [
    `${asset} · ${trade.side === 'BUY' ? 'Compra' : 'Venta'} confirmada`,
    tramos ? 'Fuente: Asegurar tramos' : 'Fuente: Saldos Spot sin tramos configurados',
    `${trade.side === 'BUY' ? 'Monto de compra' : 'Monto bruto de venta'}: ${new Decimal(trade.amount).toFixed(2)} USDT`,
  ];
  if (trade.side === 'BUY') return lines.join('\n');
  const result = trade.percent !== undefined && trade.pnl !== undefined
    ? { percent: trade.percent, pnl: trade.pnl, estimated: !trade.feesComplete }
    : await spotSaleResult(gateway, trade);
  const signed = (value: string) => new Decimal(value).gt(0) ? '+' + new Decimal(value).toFixed(2) : new Decimal(value).toFixed(2);
  lines.push(result
    ? `P/L${result.estimated ? ' estimado' : ''}: ${signed(result.percent)}% (${signed(result.pnl)} USDT)`
    : 'P/L no disponible: no se pudo comprobar el costo de compra.');
  return lines.join('\n');
}

async function spotSaleResult(gateway: Pick<Gateway,'tradeHistory'>, trade: Trade) {
  if (!gateway.tradeHistory) return;
  try {
    const history = await withReadBudget(8_000, () => gateway.tradeHistory!(trade.symbol));
    if (!history.complete) return;
    const ordered = [...history.trades].sort((a, b) => a.time - b.time || a.id - b.id);
    const first = ordered.findIndex(fill => fill.orderId === trade.orderId && !fill.isBuyer);
    if (first < 0) return;
    const asset = trade.symbol.slice(0, -4);
    const baseFee = (fill: typeof ordered[number]) => fill.commissionAsset === asset ? fill.commission : 0;
    const quoteFee = (fill: typeof ordered[number]) => fill.commissionAsset === 'USDT' ? fill.commission : 0;
    const before = ordered.slice(0, first);
    const sales = ordered.filter(fill => fill.orderId === trade.orderId && !fill.isBuyer);
    const stock = before.reduce((sum, fill) => sum.add(new Decimal(fill.qty).mul(fill.isBuyer ? 1 : -1)).sub(baseFee(fill)), new Decimal(0));
    const amount = sales.reduce((sum, fill) => sum.add(fill.quoteQty), new Decimal(0));
    if (!amount.eq(trade.amount) || stock.lte(0)) return;
    const removed = sales.reduce((sum, fill) => sum.add(fill.qty).add(baseFee(fill)), new Decimal(0));
    if (removed.gt(stock)) return;
    const average = inventoryCost(asset, stock.toFixed(), before, true).averageCost;
    if (!average) return;
    const cost = new Decimal(average).mul(removed);
    if (cost.lte(0)) return;
    const fees = sales.reduce((sum, fill) => sum.add(quoteFee(fill)), new Decimal(0));
    const pnl = amount.sub(fees).sub(cost);
    return { pnl: pnl.toFixed(), percent: pnl.div(cost).mul(100).toFixed(), estimated: true };
  } catch { return; }
}
