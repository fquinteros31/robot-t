import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import Decimal from 'decimal.js';
import type { Bot, Order } from '../shared/types';
import type { TelegramAlertDeliveryReport, TelegramAlertOutcomeKind, TelegramAlertOutcomeStatus } from '../shared/telegram-alerts';
import type { Gateway } from './binance';
import { inventoryCost } from './inventory-cost';
import { withReadBudget } from './read-budget';
import { telegramProtectionLines } from './telegram-protection';
import { identityActive, knownLedgerScope, personalProfileRecord } from './profile-identity';

export interface TelegramOutcomeInput {
  scope: string;
  kind: TelegramAlertOutcomeKind;
  status: TelegramAlertOutcomeStatus;
  reason: string;
  at: number;
  data: Record<string, unknown>;
}
const MAX_OUTCOMES_PER_SCOPE = 200;

export const TELEGRAM_SETTINGS_KEY = 'telegram-price-alerts';
const day = 86_400_000;
type Trade = { symbol: string; orderId: number; side: Order['side']; at: number; amount: string; tramos?: boolean;
  pnl?: string; percent?: string; feesComplete?: boolean; protection?: string[];
  kind?: 'notice'; title?: string; detail?: string[]; execution?: string[]; managed?: boolean };
type PendingTrade = Trade & { id: number; scope?: string; profileId?: string; destinationRevision?: string };

function signed(value: string): string {
  const amount = new Decimal(value);
  return `${amount.gt(0) ? '+' : ''}${amount.toFixed(2)}`;
}

function botTypeLabel(bot: Bot): string {
  const scheduled = bot.config.scheduledLocal ? ` (${bot.config.scheduledLocal} Chile)` : '';
  if (bot.config.loop) return bot.config.scheduledLocal ? `Repetición programada${scheduled}` : 'Repetición';
  if (bot.config.scheduledLocal) return `Programada${scheduled}`;
  return 'Compra única';
}

function loopStopReason(bot: Bot): string | undefined {
  if (!bot.config.loop) return undefined;
  if (bot.loopLossStopped) return 'detenida por pérdida acumulada';
  if (bot.loopRiseStopped) return 'detenida por subida de la sesión';
  if (bot.loopLimitReached || (bot.config.loopMaxBuys && (bot.loopBuyCount ?? 0) >= bot.config.loopMaxBuys)) {
    return 'alcanzó el máximo de compras';
  }
  if (bot.userStopRequested) return 'detención manual';
  if (bot.generalCancelRequested || bot.entryCancelReason === 'deadline') return 'alcanzó la hora límite';
  if (bot.status === 'COMPLETED' && bot.feesComplete === false && bot.config.loopMaxLossPercent) {
    return 'falta confirmar comisiones para validar pérdida';
  }
  return undefined;
}

export function describeBotExecution(bot: Bot, event: 'BUY' | 'SELL' | 'CANCEL'): string[] {
  const lines = [`Tipo: ${botTypeLabel(bot)}`];
  if (!bot.config.loop) return lines;
  const max = bot.config.loopMaxBuys;
  const count = bot.loopBuyCount ?? (event === 'CANCEL' ? 0 : 1);
  if (event === 'BUY') {
    const isLast = Boolean(max && (bot.loopLimitReached || count >= max));
    if (max) lines.push(isLast ? `Repetición: última compra (${count} de ${max})` : `Repetición: compra ${count} de ${max}`);
    else lines.push(`Repetición: compra ${count} (sin límite)`);
    if (bot.loopRiseStopped) lines.push('Última de la sesión: detenida por subida');
    else if (bot.userStopRequested) lines.push('Última de la sesión: detención manual');
  } else if (event === 'SELL') {
    const reason = loopStopReason(bot);
    if (reason) {
      const progress = max ? ` (${count} de ${max})` : count > 0 ? ` (compra ${count})` : '';
      lines.push(`Última venta${progress}: ${reason}`);
    } else {
      const progress = max ? ` ${count} de ${max}` : count > 0 ? ` ${count} (sin límite)` : '';
      lines.push(`Repetición: venta${progress} · sigue repitiendo`);
    }
  } else if (max) {
    lines.push(`Repetición: compra no realizada (llevaba ${count} de ${max})`);
  } else if (count > 0) {
    lines.push(`Repetición: compra no realizada (llevaba ${count})`);
  }
  const cumulative = [];
  if (bot.loopCumulativePnlPercent !== undefined) cumulative.push(`${signed(bot.loopCumulativePnlPercent)}%`);
  if (bot.loopCumulativePnlUsdt !== undefined) cumulative.push(`${signed(bot.loopCumulativePnlUsdt)} USDT`);
  if (cumulative.length) {
    const estimate = bot.feesComplete === false ? ' (estimado)' : '';
    lines.push(`P/L neto acumulado de la sesión${estimate}: ${cumulative.join(' · ')}`);
  }
  return lines;
}

function noticeOrderId(botId: string): number {
  return -Math.max(1, parseInt(createHash('sha256').update(botId).digest('hex').slice(0, 12), 16));
}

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
      CREATE TABLE IF NOT EXISTS telegram_alert_outcomes (
        id INTEGER PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
        reason TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS telegram_alert_outcomes_scope ON telegram_alert_outcomes(scope,id);
    `);
    const columns=new Set((db.prepare('PRAGMA table_info(telegram_trades)').all() as Array<{name:string}>).map(column=>column.name));
    if(!columns.has('profile_id'))db.exec("ALTER TABLE telegram_trades ADD COLUMN profile_id TEXT NOT NULL DEFAULT ''");
    if(!columns.has('destination_revision'))db.exec("ALTER TABLE telegram_trades ADD COLUMN destination_revision TEXT NOT NULL DEFAULT ''");
  }

  record(scope: string, order: Order, bot?: Bot) {
    if (identityActive(this.db) && !knownLedgerScope(this.db, scope)) throw new Error('Cuenta no disponible');
    if (!order.symbol.endsWith('USDT') || !(Number(order.executedQty) > 0)) return;
    // Do not notify manual buys or purchases added manually to Asegurar tramos.
    if (bot?.manualPosition) return;
    if (!bot && order.side === 'BUY') return;
    const settings=this.db.prepare('SELECT value FROM settings WHERE key=?').get(TELEGRAM_SETTINGS_KEY) as {value:string}|undefined;
    if (!settings) return;
    let destinationRevision='';
    try{
      const saved=JSON.parse(String(settings.value)) as {revision?:unknown};
      if(typeof saved?.revision==='string')destinationRevision=saved.revision;
    }catch{/* Legacy or synthetic setting without a revision cannot be routed. */}
    const profileId=personalProfileRecord(this.db)?.profileId ?? '';
    const at = order.updateTime ?? order.time ?? Date.now();
    if (at < Date.now() - day) return;
    const trade: Trade = {
      symbol: order.symbol, orderId: order.orderId, side: order.side, at,
      amount: bot && order.side === 'BUY' ? bot.buyCost ?? order.cummulativeQuoteQty : order.cummulativeQuoteQty,
      managed: !!bot,
      ...(bot ? { tramos: !!bot.config.stopProtection, pnl: bot.realizedPnl,
        percent: bot.realizedPercent, feesComplete: bot.feesComplete,
        execution: describeBotExecution(bot, order.side),
        protection: telegramProtectionLines(bot, { includeNext: order.side !== 'SELL' }) } : {}),
    };
    this.db.prepare(`INSERT INTO telegram_trades(scope,symbol,order_id,at,managed,data,profile_id,destination_revision) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(scope,symbol,order_id) DO UPDATE SET managed=1,data=excluded.data,profile_id=excluded.profile_id,destination_revision=excluded.destination_revision
      WHERE excluded.managed=1 AND telegram_trades.done=0`)
      .run(scope, trade.symbol, trade.orderId, at, Number(!!bot), JSON.stringify(trade), profileId, destinationRevision);
  }

  recordCancellation(scope: string, bot: Bot, reason: string, at = Date.now()) {
    if (identityActive(this.db) && !knownLedgerScope(this.db, scope)) throw new Error('Cuenta no disponible');
    if (bot.manualPosition || bot.userStopRequested) return;
    if (!bot.config.symbol.endsWith('USDT')) return;
    const settings = this.db.prepare('SELECT value FROM settings WHERE key=?').get(TELEGRAM_SETTINGS_KEY) as { value: string } | undefined;
    if (!settings) return;
    let destinationRevision = '';
    try {
      const saved = JSON.parse(String(settings.value)) as { revision?: unknown };
      if (typeof saved?.revision === 'string') destinationRevision = saved.revision;
    } catch { /* Legacy setting without revision cannot be routed. */ }
    const profileId = personalProfileRecord(this.db)?.profileId ?? '';
    const asset = bot.config.symbol.slice(0, -4);
    const cleanedReason = reason.trim().slice(0, 300) || 'Cancelado antes de ejecutar la compra.';
    const trade: Trade = {
      symbol: bot.config.symbol,
      orderId: noticeOrderId(bot.id),
      side: 'BUY',
      at,
      amount: '0',
      managed: true,
      tramos: !!bot.config.stopProtection,
      kind: 'notice',
      title: `${asset} · ${bot.config.loop ? 'Compra cancelada / repetición detenida' : 'Compra cancelada sin ejecutar'}`,
      detail: [
        ...describeBotExecution(bot, 'CANCEL'),
        `Motivo: ${cleanedReason}`,
      ],
    };
    this.db.prepare(`INSERT OR IGNORE INTO telegram_trades(scope,symbol,order_id,at,managed,data,profile_id,destination_revision) VALUES (?,?,?,?,?,?,?,?)`)
      .run(scope, trade.symbol, trade.orderId, at, 1, JSON.stringify(trade), profileId, destinationRevision);
  }

  pending(scope: string, cutoff: number): PendingTrade[] {
    const exact = identityActive(this.db);
    if (!exact) this.db.prepare('DELETE FROM telegram_trades WHERE at<?').run(cutoff - day);
    else {
      if (!knownLedgerScope(this.db, scope)) return [];
      this.db.prepare('DELETE FROM telegram_trades WHERE scope=? AND at<?').run(scope, cutoff - day);
    }
    const managedScope = exact ? 'm.scope=t.scope' : "(m.scope=t.scope OR m.scope='')";
    const rows=this.db.prepare(`SELECT t.id,t.scope,t.profile_id,t.destination_revision,t.managed,t.data FROM telegram_trades t
      WHERE t.scope=? AND t.done=0 AND t.at>=? AND (t.managed=1 OR NOT EXISTS (
        SELECT 1 FROM manual_pnl_managed_profile m WHERE ${managedScope} AND m.environment='real' AND m.symbol=t.symbol
          AND m.order_id=t.order_id AND (m.released_at IS NULL OR t.at<m.released_at)
      )) ORDER BY t.at,t.id LIMIT 40`).all(scope, cutoff) as Array<{id:number;scope:string;profile_id:string;destination_revision:string;managed:number;data:string}>;
    return rows.map(row=>({...JSON.parse(String(row.data)),managed:Boolean(row.managed),id:Number(row.id),scope:row.scope,profileId:row.profile_id,destinationRevision:row.destination_revision}));
  }

  finish(id: number) { this.db.prepare('UPDATE telegram_trades SET done=1 WHERE id=?').run(id); }

  // B12.2/3: outcomes are stored apart from the trade lifecycle so a delivery that was sent
  // but not confirmed stays distinguishable from a confirmed one after a restart, and is
  // never resent just because the process restarted. Only bounded, non-sensitive fields are
  // kept (kind, status, reason code, time and small identifiers provided by the caller).
  recordOutcome(outcome: TelegramOutcomeInput) {
    if (identityActive(this.db) && !knownLedgerScope(this.db, outcome.scope)) throw new Error('Cuenta no disponible');
    this.db.prepare('INSERT INTO telegram_alert_outcomes(scope,kind,status,reason,at,data) VALUES(?,?,?,?,?,?)')
      .run(outcome.scope, outcome.kind, outcome.status, outcome.reason, outcome.at, JSON.stringify(outcome.data));
    this.db.prepare(`DELETE FROM telegram_alert_outcomes WHERE scope=? AND id NOT IN (
      SELECT id FROM telegram_alert_outcomes WHERE scope=? ORDER BY id DESC LIMIT ${MAX_OUTCOMES_PER_SCOPE})`)
      .run(outcome.scope, outcome.scope);
  }

  // Outcome + local transition together: one transaction when not already inside one.
  finishWithOutcome(id: number, outcome: TelegramOutcomeInput) {
    if (identityActive(this.db) && !knownLedgerScope(this.db, outcome.scope)) throw new Error('Cuenta no disponible');
    const run = () => { this.finish(id); this.recordOutcome(outcome); };
    if (this.db.isTransaction) { run(); return; }
    this.db.exec('BEGIN IMMEDIATE');
    try { run(); this.db.exec('COMMIT'); }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  // Scoped report for the settings read contract. Legacy finished trades without an outcome
  // row stay unclassified and are not counted here.
  report(scope: string): TelegramAlertDeliveryReport {
    const counts: Record<TelegramAlertOutcomeStatus, number> = { confirmed: 0, uncertain: 0, skipped: 0, 'temporary-error': 0 };
    let total = 0, oldestAt: number | undefined;
    if (identityActive(this.db) && !knownLedgerScope(this.db, scope)) {
      return { counts, total: 0, pending: 0, oldestAt: undefined, last: undefined };
    }
    const pendingRow = this.db.prepare('SELECT COUNT(*) AS n FROM telegram_trades WHERE scope=? AND done=0').get(scope) as { n: number } | undefined;
    const pending = pendingRow ? Number(pendingRow.n) : 0;
    for (const row of this.db.prepare('SELECT status,COUNT(*) AS n FROM telegram_alert_outcomes WHERE scope=? GROUP BY status').all(scope) as Array<{ status: string; n: number }>) {
      if (row.status in counts) counts[row.status as TelegramAlertOutcomeStatus] = Number(row.n);
    }
    for (const status of Object.keys(counts)) total += counts[status as TelegramAlertOutcomeStatus];
    const oldest = this.db.prepare('SELECT MIN(at) AS at FROM telegram_alert_outcomes WHERE scope=?').get(scope) as { at: number | null } | undefined;
    if (oldest?.at !== null && oldest?.at !== undefined) oldestAt = Number(oldest.at);
    const lastRow = this.db.prepare('SELECT kind,status,at,reason FROM telegram_alert_outcomes WHERE scope=? ORDER BY id DESC LIMIT 1').get(scope) as { kind: string; status: string; at: number; reason: string } | undefined;
    return {
      counts, total, pending, oldestAt,
      last: lastRow ? { kind: lastRow.kind as TelegramAlertOutcomeKind, status: lastRow.status as TelegramAlertOutcomeStatus, at: Number(lastRow.at), reason: String(lastRow.reason) } : undefined,
    };
  }
}

export async function telegramTradeText(gateway: Pick<Gateway,'tradeHistory'>, trade: Trade, tramos: boolean) {
  if (trade.kind === 'notice') {
    return [trade.title ?? `${trade.symbol} · Aviso de ejecución`, ...(trade.detail ?? [])].join('\n');
  }
  const asset = trade.symbol.slice(0, -4);
  const lines = [
    `${asset} · ${trade.side === 'BUY' ? 'Compra' : 'Venta'} confirmada`,
    tramos ? 'Fuente: Asegurar tramos' : 'Fuente: Saldos Spot sin tramos configurados',
    ...(trade.execution ?? []),
    `${trade.side === 'BUY' ? 'Monto de compra' : 'Monto bruto de venta'}: ${new Decimal(trade.amount).toFixed(2)} USDT`,
  ];
  if (trade.side === 'BUY') return lines.join('\n');
  const result = trade.percent !== undefined && trade.pnl !== undefined
    ? { percent: trade.percent, pnl: trade.pnl, estimated: !trade.feesComplete }
    : await spotSaleResult(gateway, trade);
  lines.push(result
    ? `P/L${result.estimated ? ' estimado' : ''}: ${signed(result.percent)}% (${signed(result.pnl)} USDT)`
    : 'P/L no disponible: no se pudo comprobar el costo de compra.');
  lines.push(...(trade.protection ?? []).filter(line => !/^Próximo(?: tramo:|\s*\()/.test(line)));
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
