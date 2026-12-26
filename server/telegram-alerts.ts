import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { openPositionBasis } from '../shared/open-pnl';
import {
  DEFAULT_TELEGRAM_STEP, MAX_TELEGRAM_STEP, MIN_TELEGRAM_POSITION_USDT,
  MIN_TELEGRAM_STEP, type TelegramAlertSettings,
} from '../shared/telegram-alerts';
import type { Bot } from '../shared/types';
import type { Gateway } from './binance';
import { inventoryCost } from './inventory-cost';
import { withReadBudget } from './read-budget';
import type { Vault } from './security';
import type { Store } from './store';
import type { UnprotectedSpotReader } from './unprotected-spot';
import { TELEGRAM_SETTINGS_KEY, telegramTradeText, type TelegramTrades } from './telegram-trades';

const levelsKey = 'telegram-price-alert-levels';
const minute = 60_000;
const day = 24 * 60 * minute;
const destinationSchema = z.object({
  token: z.string().trim().regex(/^\d{1,20}:[A-Za-z0-9_-]{20,100}$/, 'Introduce un token válido de BotFather.'),
  chatId: z.string().trim().regex(/^-?[1-9]\d{0,18}$/, 'Introduce el Chat ID numérico de Telegram.'),
});
export const telegramSettingsSchema = destinationSchema.partial({ token: true }).extend({
  stepPercent: z.number().min(MIN_TELEGRAM_STEP).max(MAX_TELEGRAM_STEP).multipleOf(0.01),
}).strict();
export const telegramTestSchema = destinationSchema.partial().strict();

type Destination = z.infer<typeof destinationSchema>;
type SettingsInput = z.infer<typeof telegramSettingsSchema>;
type SavedSettings = { stepPercent: number; destination: string; revision: string; levelsId: string };
type Level = { basis: string; index: number; tiers?: Record<string, number> };
type Levels = { id: string; account: string; positions: Record<string, Level>;
  monitored?: Record<string, { at: number; tramos: boolean }> };
type Position = { asset: string; cost: Decimal; value: Decimal; basis: string; tiers?: Record<string, number> };
type CachedCost = { quantity: string; cost?: string; expires: number };
type Tranche = { quantity: Decimal; cost: Decimal; tiers: Record<string, number>; price?: string; at: number };

export function crossedTelegramLevel(percent: Decimal, previous: number, step: number) {
  const units = percent.div(step);
  if (units.gte(previous + 1)) return units.floor().toNumber();
  if (units.lte(previous - 1)) return units.ceil().toNumber();
  return previous;
}

function tranchePositions(bots: Bot[]) {
  const positions = new Map<string, Tranche>();
  for (const bot of bots) {
    if (bot.environment !== 'real' || !bot.config.stopProtection) continue;
    const basis = openPositionBasis(bot);
    if (!basis) continue;
    const symbol = bot.config.symbol;
    const row = positions.get(symbol) ?? { quantity: new Decimal(0), cost: new Decimal(0), tiers: {}, at: 0 };
    row.quantity = row.quantity.add(basis.quantity);
    row.cost = row.cost.add(basis.cost);
    row.tiers[bot.id] = (bot.stopProtection?.applied ?? -1) + 1;
    const at = Date.parse(bot.priceUpdatedAt ?? '');
    if (bot.price && !bot.priceError && at >= row.at) {
      row.price = bot.price;
      row.at = at;
    }
    positions.set(symbol, row);
  }
  return positions;
}

function signed(value: Decimal, places: number) {
  const formatted = value.toFixed(places);
  return value.gt(0) ? '+' + formatted : formatted;
}

function alertText(position: Position, pnl: Decimal, percent: Decimal, tierChanges: string[], level?: Decimal, rising = false) {
  return [
    level === undefined ? `${position.asset} · Cambio de tramo confirmado`
      : `${position.asset} · ${rising ? '↑ Subió' : '↓ Bajó'} al nivel ${signed(level, 2)}%`,
    position.tiers ? 'Fuente: Asegurar tramos' : 'Fuente: Saldos Spot sin tramos configurados',
    ...tierChanges.map(change => `Tramo confirmado: ${change}`),
    `Invertido: ${position.cost.toFixed(2)} USDT`,
    `Valor actual: ${position.value.toFixed(2)} USDT`,
    `P/L: ${signed(percent, 2)}% (${signed(pnl, 2)} USDT)`,
  ].join('\n');
}

class TelegramDeliveryError extends Error {
  constructor(readonly uncertain: boolean, readonly retryAfterMs = 60_000) {
    super(uncertain
      ? 'Telegram no confirmó el envío. Revisa el chat antes de volver a enviar.'
      : 'Telegram rechazó el mensaje. Revisa el token, el Chat ID y el acceso del bot al chat.');
  }
}

async function sendTelegram(request: typeof fetch, destination: Destination, text: string) {
  try {
    const response = await request(`https://api.telegram.org/bot${destination.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: destination.chatId, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status >= 500) throw new TelegramDeliveryError(true);
    if (!response.ok && response.status !== 429) throw new TelegramDeliveryError(false);
    const result = await response.json() as { ok?: boolean; parameters?: { retry_after?: number } };
    if (response.ok && result?.ok === true) return;
    if (response.status === 429 || result?.ok === false) {
      const seconds = result?.parameters?.retry_after;
      throw new TelegramDeliveryError(false, typeof seconds === 'number' ? Math.max(60, seconds) * 1_000 : undefined);
    }
    throw new TelegramDeliveryError(true);
  } catch (error) {
    // Transport errors can contain the request URL, including the bot token.
    throw error instanceof TelegramDeliveryError ? error : new TelegramDeliveryError(true);
  }
}

export class TelegramAlerts {
  private costs = new WeakMap<Gateway, Map<string, CachedCost>>();
  private error?: string;
  private retryAt = 0;

  constructor(
    private store: Pick<Store, 'get' | 'set' | 'liveBots'> & { telegramTrades: Pick<TelegramTrades, 'pending' | 'finish'> },
    private vault: Pick<Vault, 'encryptText' | 'decryptText'>,
    private gateway: () => Gateway | undefined,
    private allowed: () => boolean,
    private request: typeof fetch,
    private unprotected: Pick<UnprotectedSpotReader, 'snapshot'>,
    private now = Date.now,
  ) {}

  private saved() { return this.store.get<SavedSettings>(TELEGRAM_SETTINGS_KEY); }

  private destination(saved: SavedSettings): Destination {
    try { return destinationSchema.parse(JSON.parse(this.vault.decryptText(saved.destination))); }
    catch { throw new Error('No se pudo leer el destino de Telegram. Vuelve a guardar el token y el Chat ID.'); }
  }

  settings(): TelegramAlertSettings {
    const saved = this.saved();
    let chatId = '';
    let error = this.error;
    if (saved) {
      try { chatId = this.destination(saved).chatId; }
      catch (failure) { error = (failure as Error).message; }
    }
    return { stepPercent: saved?.stepPercent ?? DEFAULT_TELEGRAM_STEP,
      configured: !!chatId, chatId, error };
  }

  save(input: SettingsInput) {
    const previous = this.saved();
    let old: Destination | undefined;
    if (previous) {
      try { old = this.destination(previous); }
      catch (error) { if (!input.token) throw error; }
    }
    const token = input.token ?? old?.token;
    if (!token) throw new Error('Introduce el token del bot de Telegram.');
    const revision = randomUUID();
    const sameDestination = old?.token === token && old.chatId === input.chatId;
    this.store.set(TELEGRAM_SETTINGS_KEY, {
      stepPercent: input.stepPercent, revision,
      levelsId: sameDestination && previous?.stepPercent === input.stepPercent ? previous.levelsId : revision,
      destination: this.vault.encryptText(JSON.stringify({ token, chatId: input.chatId })),
    } satisfies SavedSettings);
    this.error = undefined;
    this.retryAt = 0;
    return this.settings();
  }

  async test(input: Partial<Destination> = {}) {
    const saved = this.saved();
    const previous = saved && (!input.token || !input.chatId) ? this.destination(saved) : undefined;
    const token = input.token ?? previous?.token;
    const chatId = input.chatId ?? previous?.chatId;
    if (!token || !chatId) throw new Error('Introduce el token y el Chat ID para enviar la prueba.');
    await sendTelegram(this.request, { token, chatId }, 'Telegram conectado con robot-t. Este es un mensaje de prueba.');
    return { ok: true };
  }

  async tick() {
    const saved = this.saved();
    if (!saved || !this.allowed() || this.now() < this.retryAt) return;
    const gateway = this.gateway();
    if (!gateway) {
      this.error = 'Configura una conexión válida con Binance Real para vigilar tus compras.';
      return;
    }
    const sameConfig = () => this.saved()?.revision === saved.revision && this.gateway() === gateway;
    const current = () => this.allowed() && sameConfig();
    try {
      const destination = this.destination(saved);
      const accountId = gateway.manualPnlScope ?? 'real';
      const stored = this.store.get<Levels>(levelsKey);
      const state: Levels = stored?.id === saved.levelsId && stored.account === accountId
        ? stored : { id: saved.levelsId, account: accountId, positions: {} };
      this.error = undefined;
      const snapshot = this.unprotected.snapshot(gateway);
      const tramos = tranchePositions(this.store.liveBots());
      const now = this.now();
      const freshSpot = !!snapshot.progress?.checked || (!!snapshot.at && !snapshot.error && now - Date.parse(snapshot.at) < 2 * minute);
      const holdings = (freshSpot ? snapshot.rows : []).filter(row => !tramos.has(row.symbol)).map(row => ({
        symbol: row.symbol, quantity: new Decimal(row.withoutTiersQuantity), value: new Decimal(row.withoutTiersValue),
      }));
      const symbols = new Set([...tramos.keys(), ...holdings.map(({ symbol }) => symbol)]);
      const costs = this.costs.get(gateway);
      if (freshSpot && !snapshot.pending && !snapshot.unverified) {
        for (const symbol of costs?.keys() ?? []) if (!symbols.has(symbol)) costs?.delete(symbol);
        for (const symbol of Object.keys(state.positions)) if (!symbols.has(symbol)) delete state.positions[symbol];
      }
      const tramosValue = (tier: Tranche) =>
        tier.price && now - tier.at < 2 * minute ? tier.quantity.mul(tier.price) : new Decimal(0);
      const monitored = state.monitored ??= {};
      for (const symbol of Object.keys(monitored)) if (monitored[symbol].at < now - day) delete monitored[symbol];
      for (const row of holdings) monitored[row.symbol] = { at: now, tramos: false };
      for (const [symbol, tier] of tramos) {
        if (tramosValue(tier).gt(MIN_TELEGRAM_POSITION_USDT)) monitored[symbol] = { at: now, tramos: true };
      }
      this.store.set(levelsKey, state);

      const deliver = async (text: string, commit: () => void) => {
        if (!current()) return false;
        try { await sendTelegram(this.request, destination, text); }
        catch (error) {
          if (!sameConfig()) return false;
          if (!(error instanceof TelegramDeliveryError)) throw error;
          this.error = error.message;
          this.retryAt = this.now() + error.retryAfterMs;
          if (error.uncertain) commit();
          return false;
        }
        if (!sameConfig()) return false;
        commit();
        return true;
      };
      // Use the recently watched set for a full sale, even after the asset leaves the wallet.
      let delivered = 0;
      for (const trade of this.store.telegramTrades.pending(accountId, now - day)) {
        if (!current() || delivered >= 2) break;
        const watched = monitored[trade.symbol];
        const tramosSource = trade.tramos || watched?.tramos;
        if (!watched && !(trade.tramos && new Decimal(trade.amount).gt(MIN_TELEGRAM_POSITION_USDT))) {
          if (now - trade.at > 15 * minute) this.store.telegramTrades.finish(trade.id);
          continue;
        }
        const text = await telegramTradeText(gateway, trade, !!tramosSource);
        if (!await deliver(text, () => this.store.telegramTrades.finish(trade.id))) return;
        delivered++;
      }
      // Give new or stale histories a turn even if several other assets keep failing.
      const costAge = ({ symbol, quantity }: typeof holdings[number]) => {
        const cached = costs?.get(symbol);
        return cached?.quantity === quantity.toFixed() ? cached.expires : 0;
      };
      const ordered = [
        ...[...tramos].map(([symbol, tier]) => ({ symbol, tier, quantity: tier.quantity, value: tramosValue(tier) })),
        ...holdings.sort((a, b) => costAge(a) - costAge(b)).map(row => ({ ...row, tier: undefined })),
      ];
      let historyReads = 0;
      for (const { symbol, quantity, value, tier } of ordered) {
        if (!current()) return;
        if (!value.isFinite() || !value.gt(tier ? MIN_TELEGRAM_POSITION_USDT : 0)) continue;
        const asset = symbol.slice(0, -4);
        let position: Position;
        if (tier) {
          position = { asset, cost: tier.cost, value,
            basis: 'tramos:' + Object.keys(tier.tiers).sort().join(',') + ':' + tier.cost.div(tier.quantity).toSignificantDigits(12), tiers: tier.tiers };
        } else {
          let cost = this.cachedCost(gateway, symbol, quantity);
          if (!cost && historyReads < 2 && gateway.tradeHistory) {
            historyReads++;
            cost = await this.readCost(gateway, asset, symbol, quantity);
          }
          if (!cost?.cost) continue;
          position = { asset, cost: new Decimal(cost.cost), value,
            basis: `wallet:${quantity.toFixed()}:${cost.cost}` };
        }
        if (!current()) return;
        if (!position.cost.gt(0)) continue;
        const prior = state.positions[symbol];
        const previous = prior?.basis === position.basis ? prior.index : 0;
        const pnl = position.value.sub(position.cost);
        const percent = pnl.div(position.cost).mul(100);
        const index = crossedTelegramLevel(percent, previous, saved.stepPercent);
        const moved = Number.isSafeInteger(index) && index !== previous;
        const tierChanges = Object.entries(position.tiers ?? {}).flatMap(([id, tier]) => {
          const old = prior?.tiers?.[id];
          return old !== undefined && old !== tier ? [`${old || 'Inicial'} → ${tier || 'Inicial'}`] : [];
        });
        const checkpoint = { basis: position.basis, index: moved ? index : previous, tiers: position.tiers };
        if (!moved && !tierChanges.length) {
          if (JSON.stringify(prior) !== JSON.stringify(checkpoint)) {
            state.positions[symbol] = checkpoint;
            this.store.set(levelsKey, state);
          }
          continue;
        }
        const text = alertText(position, pnl, percent, tierChanges,
          moved ? new Decimal(index).mul(saved.stepPercent) : undefined, index > previous);
        if (!await deliver(text, () => {
          state.positions[symbol] = checkpoint;
          this.store.set(levelsKey, state);
        })) return;
      }
    } catch {
      if (current()) this.error = 'No se pudieron comprobar las posiciones para las alertas de Telegram.';
    }
  }

  private cachedCost(gateway: Gateway, symbol: string, quantity: Decimal) {
    const cost = this.costs.get(gateway)?.get(symbol);
    return cost && cost.quantity === quantity.toFixed() && cost.expires > this.now() ? cost : undefined;
  }

  private async readCost(gateway: Gateway, asset: string, symbol: string, quantity: Decimal) {
    let cost: string | undefined;
    try {
      const history = await withReadBudget(8_000, () => gateway.tradeHistory!(symbol));
      cost = inventoryCost(asset, quantity.toFixed(), history.trades, history.complete).cost;
    } catch { /* Treat unavailable history as missing cost and retry on a later scan. */ }
    const entry = { quantity: quantity.toFixed(), cost, expires: this.now() + (cost ? 15 : 5) * 60_000 };
    let cache = this.costs.get(gateway);
    if (!cache) { cache = new Map(); this.costs.set(gateway, cache); }
    cache.set(symbol, entry);
    return entry;
  }
}
