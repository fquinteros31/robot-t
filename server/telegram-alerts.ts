import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { checkBinance } from './binance-notifications';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { personalProfileRecord } from './profile-identity';
import { openPositionBasis } from '../shared/open-pnl';
import {
  DEFAULT_TELEGRAM_STEP, MAX_TELEGRAM_STEP, MAX_TELEGRAM_SUMMARY_WINDOWS, MIN_TELEGRAM_POSITION_USDT,
  MIN_TELEGRAM_STEP, type TelegramAlertSettings, type TelegramSummaryWindow,
} from '../shared/telegram-alerts';
import type { Bot } from '../shared/types';
import type { Gateway } from './binance';
import { inventoryCost } from './inventory-cost';
import { withReadBudget } from './read-budget';
import type { Vault } from './security';
import type { Store } from './store';
import type { UnprotectedSpotReader } from './unprotected-spot';
import { TELEGRAM_SETTINGS_KEY, telegramTradeText, type TelegramOutcomeInput, type TelegramTrades } from './telegram-trades';
import { telegramProtectionLines } from './telegram-protection';
import {
  TELEGRAM_SUMMARY_GRACE_MS,
  collectRealClosedRobotSales,
  formatActiveProtectionLabel,
  formatRealSummaryMessage,
  latestChileSummaryRange,
  type RealSummaryActivePosition,
  type RealSummaryClosedSale,
} from './telegram-summary';

const levelsKey = 'telegram-price-alert-levels';
const pairingKey = 'telegram-pairing-challenge';
const summaryStateKey = 'telegram-summary-sent';
const minute = 60_000;
const day = 24 * 60 * minute;
const PAIRING_TTL_MS = 5 * minute;
const PAIRING_MAX_ATTEMPTS = 3;
export function maskTelegramChat(chatId:string){
  return `••••${chatId.length>4?chatId.slice(-4):chatId.slice(-1)}`;
}
type PairingChallenge={id:string;destination:string;codeHash:string;expiresAt:number;attempts:number};
type AlertRoute={profileId:string;accountId:string;destinationRevision:string};
export function sameAlertDestination(job:AlertRoute,current:AlertRoute|undefined){
  return current!==undefined&&job.profileId===current.profileId&&job.accountId===current.accountId&&job.destinationRevision===current.destinationRevision;
}
const destinationSchema = z.object({
  token: z.string().trim().regex(/^\d{1,20}:[A-Za-z0-9_-]{20,100}$/, 'Introduce un token válido de BotFather.'),
  chatId: z.string().trim().regex(/^-?[1-9]\d{0,18}$/, 'Introduce el Chat ID numérico de Telegram.'),
});
export const telegramSummaryWindowSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Usa el formato HH:MM.'),
  end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Usa el formato HH:MM.'),
  enabled: z.boolean(),
}).strict().refine(window => window.start !== window.end, 'La hora de inicio y fin deben ser distintas.');
export const telegramSettingsSchema = destinationSchema.partial().extend({
  stepPercent: z.number().min(MIN_TELEGRAM_STEP).max(MAX_TELEGRAM_STEP).multipleOf(0.01),
  summaryWindows: z.array(telegramSummaryWindowSchema).max(MAX_TELEGRAM_SUMMARY_WINDOWS).optional(),
}).strict();
export const telegramTestSchema = destinationSchema.partial().strict();

type Destination = z.infer<typeof destinationSchema>;
type SettingsInput = z.infer<typeof telegramSettingsSchema>;
type SavedSettings = { stepPercent: number; summaryWindows?: TelegramSummaryWindow[]; destination: string; revision: string; levelsId: string };
type SummaryState = Record<string, string>;
const publicIpKey = 'telegram_public_ipv4';
type PublicIpState = {
  current: string;
  previous?: string;
  pending?: boolean;
  retryAt?: number;
};
type Level = { basis: string; index: number; tiers?: Record<string, number> };
type Levels = { id: string; account: string; positions: Record<string, Level>;
  monitored?: Record<string, { at: number; tramos: boolean }> };
type Position = { asset: string; cost: Decimal; value: Decimal; basis: string; tiers?: Record<string, number> };
type CachedCost = { quantity: string; cost?: string; expires: number };
type Tranche = { quantity: Decimal; cost: Decimal; tiers: Record<string, number>; price?: string; at: number; members: Bot[] };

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
    const row = positions.get(symbol) ?? { quantity: new Decimal(0), cost: new Decimal(0), tiers: {}, at: 0, members: [] };
    row.quantity = row.quantity.add(basis.quantity);
    row.cost = row.cost.add(basis.cost);
    row.tiers[bot.id] = (bot.stopProtection?.applied ?? -1) + 1;
    if (!row.members.includes(bot)) row.members.push(bot);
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

function alertText(position: Position, pnl: Decimal, percent: Decimal, tierChanges: string[], level?: Decimal, rising = false, protection: string[] = []) {
  return [
    level === undefined ? `${position.asset} · Cambio de tramo confirmado`
      : `${position.asset} · ${rising ? '↑ Subió' : '↓ Bajó'} al nivel ${signed(level, 2)}%`,
    position.tiers ? 'Fuente: Asegurar tramos' : 'Fuente: Saldos Spot sin tramos configurados',
    ...tierChanges.map(change => `Tramo confirmado: ${change}`),
    `Invertido: ${position.cost.toFixed(2)} USDT`,
    `Valor actual: ${position.value.toFixed(2)} USDT`,
    `P/L: ${signed(percent, 2)}% (${signed(pnl, 2)} USDT)`,
    ...protection,
  ].join('\n');
}

class TelegramDeliveryError extends Error {
  constructor(readonly uncertain: boolean, readonly retryAfterMs = 60_000, readonly code: 'unconfirmed' | 'rejected' | 'rate-limited' = 'rejected') {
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
    if (response.status >= 500) throw new TelegramDeliveryError(true, 60_000, 'unconfirmed');
    if (!response.ok && response.status !== 429) throw new TelegramDeliveryError(false, 60_000, 'rejected');
    const result = await response.json() as { ok?: boolean; parameters?: { retry_after?: number } };
    if (response.ok && result?.ok === true) return;
    if (response.status === 429 || result?.ok === false) {
      const seconds = result?.parameters?.retry_after;
      throw new TelegramDeliveryError(false, typeof seconds === 'number' ? Math.max(60, seconds) * 1_000 : 60_000, response.status === 429 ? 'rate-limited' : 'rejected');
    }
    throw new TelegramDeliveryError(true, 60_000, 'unconfirmed');
  } catch (error) {
    // Transport errors can contain the request URL, including the bot token.
    throw error instanceof TelegramDeliveryError ? error : new TelegramDeliveryError(true, 60_000, 'unconfirmed');
  }
}

export class TelegramAlerts {
  private costs = new WeakMap<Gateway, Map<string, CachedCost>>();
  private error?: string;
  private retryAt = 0;

  constructor(
    private store: Pick<Store, 'get' | 'set' | 'liveBots' | 'remove'> &
      Partial<Pick<Store, 'bots' | 'manualPnl'>> &
      { telegramTrades: Pick<TelegramTrades, 'pending' | 'finish' | 'finishWithOutcome' | 'recordOutcome' | 'report'> },
    private vault: Pick<Vault, 'encryptText' | 'decryptText'>,
    private gateway: () => Gateway | undefined,
    private allowed: () => boolean,
    private request: typeof fetch,
    private unprotected: Pick<UnprotectedSpotReader, 'snapshot'>,
    private now = Date.now,
  ) {}

  private saved() { return this.store.get<SavedSettings>(TELEGRAM_SETTINGS_KEY); }
  private profileId(): string {
    const db = (this.store as { db?: { prepare: (sql: string) => { get: (key: string) => unknown } } }).db;
    if (!db) return '';
    try { return personalProfileRecord(db as never)?.profileId ?? ''; }
    catch { return ''; }
  }
  private normalizeChatId(value: string | undefined, old?: Destination): string | undefined {
    if (value === undefined) return old?.chatId;
    if (old && value === maskTelegramChat(old.chatId)) return old.chatId;
    return value;
  }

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
    // Delivery outcomes are scoped to the current real-account profile: without a
    // gateway there is no scope to read, and another profile's results are not exposed.
    const gateway = this.gateway();
    const scope = gateway ? gateway.manualPnlScope ?? 'real' : undefined;
    const chatLabel = chatId ? maskTelegramChat(chatId) : '';
    return { stepPercent: saved?.stepPercent ?? DEFAULT_TELEGRAM_STEP,
      summaryWindows: saved?.summaryWindows ?? [],
      configured: !!chatId, chatId: chatLabel, chatLabel, destinationVersion: saved?.revision,
      error, delivery: scope ? this.store.telegramTrades.report(scope) : undefined };
  }

  deliveryReport() {
    const gateway = this.gateway();
    const scope = gateway ? gateway.manualPnlScope ?? 'real' : undefined;
    return scope ? this.store.telegramTrades.report(scope) : undefined;
  }

  private recordHealthOutcome(status: 'temporary-error' | 'uncertain', reason: string) {
    try {
      const scope = this.gateway()?.manualPnlScope ?? 'real';
      this.store.telegramTrades.recordOutcome({ scope, kind: 'health', status, reason: reason.slice(0, 80), at: this.now(), data: {} });
    } catch { /* health outcomes must never break the check loop */ }
  }

  private persistDestination(destination: Destination, stepPercent: number, summaryWindows?: TelegramSummaryWindow[]) {
    const previous = this.saved();
    let old: Destination | undefined;
    if (previous) {
      try { old = this.destination(previous); }
      catch { /* A damaged previous destination can be replaced by a validated one. */ }
    }
    const revision = randomUUID();
    const sameDestination = old?.token === destination.token && old.chatId === destination.chatId;
    this.store.set(TELEGRAM_SETTINGS_KEY, {
      stepPercent, revision,
      summaryWindows: summaryWindows ?? previous?.summaryWindows ?? [],
      levelsId: sameDestination && previous?.stepPercent === stepPercent ? previous.levelsId : revision,
      destination: this.vault.encryptText(JSON.stringify(destination)),
    } satisfies SavedSettings);
    if (!sameDestination) this.store.remove(publicIpKey);
    this.error = undefined;
    this.retryAt = 0;
  }

  savePreferences(input: { stepPercent: number; summaryWindows?: TelegramSummaryWindow[] }) {
    const previous = this.saved();
    if (!previous) throw new Error('Configura primero el bot de Telegram antes de editar sus ajustes.');
    const destination = this.destination(previous);
    this.persistDestination(destination, input.stepPercent, input.summaryWindows);
    return this.settings();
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
    const chatId = this.normalizeChatId(input.chatId, old);
    const destination = destinationSchema.parse({ token, chatId });
    this.persistDestination(destination, input.stepPercent, input.summaryWindows);
    return this.settings();
  }

  async requestPairing(input: Partial<Destination>, stepPercent?: number) {
    const previous = this.saved();
    let old: Destination | undefined;
    if (previous) { try { old = this.destination(previous); } catch { /* replace damaged destination */ } }
    const destination = destinationSchema.parse({
      token: input.token ?? old?.token,
      chatId: this.normalizeChatId(input.chatId, old),
    });
    const pending = this.store.get<PairingChallenge>(pairingKey);
    const now = this.now();
    if (pending && pending.expiresAt <= now) this.store.remove(pairingKey);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await sendTelegram(this.request, destination, `Código de verificación de robot-t: ${code}. Vence en 5 minutos. No contiene datos financieros.`);
    const challenge: PairingChallenge = {
      id: randomUUID(), destination: this.vault.encryptText(JSON.stringify(destination)),
      codeHash: createHash('sha256').update(code).digest('hex'),
      expiresAt: now + PAIRING_TTL_MS, attempts: 0,
    };
    this.store.set(pairingKey, challenge);
    return { pairingId: challenge.id, chatLabel: maskTelegramChat(destination.chatId), expiresAt: new Date(challenge.expiresAt).toISOString(),
      ...(stepPercent !== undefined ? { stepPercent } : {}) };
  }

  confirmPairing(pairingId: string, code: string, stepPercent?: number) {
    const challenge = this.store.get<PairingChallenge>(pairingKey);
    if (!challenge || challenge.id !== pairingId) throw new Error('El desafío de emparejamiento no existe o ya fue utilizado.');
    if (challenge.expiresAt <= this.now()) { this.store.remove(pairingKey); throw new Error('El código de emparejamiento venció. Solicita uno nuevo.'); }
    if (challenge.attempts >= PAIRING_MAX_ATTEMPTS) { this.store.remove(pairingKey); throw new Error('Demasiados intentos de emparejamiento. Solicita un código nuevo.'); }
    const expected = Buffer.from(challenge.codeHash, 'hex');
    const provided = createHash('sha256').update(String(code).trim()).digest();
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      const attempts = challenge.attempts + 1;
      if (attempts >= PAIRING_MAX_ATTEMPTS) this.store.remove(pairingKey);
      else this.store.set(pairingKey, { ...challenge, attempts });
      throw new Error('Código de emparejamiento incorrecto.');
    }
    let destination: Destination;
    try { destination = destinationSchema.parse(JSON.parse(this.vault.decryptText(challenge.destination))); }
    catch { this.store.remove(pairingKey); throw new Error('El destino pendiente de emparejamiento no es válido.'); }
    this.store.remove(pairingKey);
    const saved = this.saved();
    this.persistDestination(destination, stepPercent ?? saved?.stepPercent ?? DEFAULT_TELEGRAM_STEP);
    return this.settings();
  }

  // Removes the stored bot token and chat so a new configuration can be entered.
  remove() {
    this.store.remove(pairingKey);
    this.store.remove(TELEGRAM_SETTINGS_KEY);
    this.store.remove(publicIpKey);
    this.store.remove(levelsKey);
    this.store.remove(summaryStateKey);
    this.error = undefined;
    this.retryAt = 0;
    this.costs = new WeakMap();
    return this.settings();
  }

  async test(input: Partial<Destination> = {}) {
    const saved = this.saved();
    let previous: Destination | undefined;
    if (saved) { try { previous = this.destination(saved); } catch { previous = undefined; } }
    const token = input.token ?? previous?.token;
    const chatId = this.normalizeChatId(input.chatId, previous);
    if (!token || !chatId) throw new Error('Introduce el token y el Chat ID para enviar la prueba.');
    const scope = this.gateway()?.manualPnlScope ?? 'real';
    try {
      await sendTelegram(this.request, { token, chatId }, 'Telegram conectado con robot-t. Este es un mensaje de prueba.');
    } catch (error) {
      if (error instanceof TelegramDeliveryError) {
        this.store.telegramTrades.recordOutcome({ scope, kind: 'test', status: error.uncertain ? 'uncertain' : 'temporary-error', reason: error.code, at: this.now(), data: {} });
      }
      throw error;
    }
    this.store.telegramTrades.recordOutcome({ scope, kind: 'test', status: 'confirmed', reason: 'ok', at: this.now(), data: {} });
    return { ok: true };
  }

  async checkPublicIp(publicIp: () => Promise<{ip: string}>) {
    const saved = this.saved();
    if (!saved || !this.allowed()) return;
    const sameRevision = () => this.saved()?.revision === saved.revision;
    let ip: string;
    try { ({ ip } = await publicIp()); }
    catch { this.recordHealthOutcome('temporary-error', 'public-ip-unavailable'); return; }
    if (!sameRevision() || !isIPv4(ip)) return;

    let state = this.store.get<PublicIpState>(publicIpKey);
    if (!state) {
      this.store.set(publicIpKey, { current: ip } satisfies PublicIpState);
      return;
    }
    if (state.current !== ip) {
      state = { current: ip, previous: state.current, pending: true, retryAt: state.retryAt };
      this.store.set(publicIpKey, state);
    }
    if (!state.pending || !state.previous || !this.allowed() || this.now() < (state.retryAt ?? 0)) return;
    const message = `🌐 robot-t · Cambió la IPv4 pública de salida\nAnterior: ${state.previous}\nNueva: ${state.current}\nSi tu API Key de Binance usa una lista de IP permitidas, verifica que esta sea la IP de salida de tu equipo o VPS y actualiza la lista en Binance.`;
    try {
      await sendTelegram(this.request, this.destination(saved), message);
      state = { current: state.current, previous: state.previous };
    } catch (error) {
      const retryAfter = error instanceof TelegramDeliveryError ? error.retryAfterMs : 0;
      this.recordHealthOutcome(error instanceof TelegramDeliveryError && error.uncertain ? 'uncertain' : 'temporary-error', error instanceof TelegramDeliveryError ? error.code : 'send-failed');
      state = { ...state, retryAt: this.now() + Math.max(5 * 60_000, retryAfter) };
    }
    if (sameRevision()) this.store.set(publicIpKey, state);
  }

  async checkConnection(getGateway:()=>Gateway|undefined,publicIp:()=>Promise<{ip:string}>){
    const saved=this.saved();
    if(!saved||!this.allowed())return;
    const gateway=getGateway();
    if(!gateway)return;
    const current=()=>this.saved()?.revision===saved.revision&&getGateway()===gateway;
    try {
      await checkBinance({
        store:this.store,gateway,revision:saved.revision,current,publicIp,now:this.now,
        send:text=>sendTelegram(this.request,this.destination(saved),text),
      });
    } catch (error) {
      this.recordHealthOutcome('temporary-error', error instanceof TelegramDeliveryError ? error.code : 'connection-check-failed');
      throw error;
    }
  }

  async tick() {
    const saved = this.saved();
    if (!saved || !this.allowed() || this.now() < this.retryAt) return;
    const gateway = this.gateway();
    if (!gateway) {
      this.error = 'Configura una conexión válida con Binance Real para vigilar tus compras.';
      return;
    }
    const accountId = gateway.manualPnlScope ?? 'real';
    const route: AlertRoute = { profileId: this.profileId(), accountId, destinationRevision: saved.revision };
    const currentRoute = (): AlertRoute | undefined => {
      const currentSaved = this.saved();
      const currentGateway = this.gateway();
      if (!currentSaved || !currentGateway) return undefined;
      return { profileId: this.profileId(), accountId: currentGateway.manualPnlScope ?? 'real', destinationRevision: currentSaved.revision };
    };
    const sameConfig = () => sameAlertDestination(route, currentRoute()) && this.gateway() === gateway;
    const current = () => this.allowed() && sameConfig();
    try {
      const destination = this.destination(saved);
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

      // The outcome is written together with the local transition inside commit (after the
      // wait, and only if the configuration is still the one that sent the message).
      // Uncertain deliveries commit their transition so they are never resent, but the
      // stored outcome stays 'uncertain', distinct from 'confirmed'. Rejected deliveries
      // record a temporary error and commit nothing, so a later tick retries them.
      const deliver = async (text: string, commit: (outcome: TelegramOutcomeInput) => void,
        base: { kind: TelegramOutcomeInput['kind']; data: Record<string, unknown> }) => {
        if (!current()) return false;
        const outcome = (status: TelegramOutcomeInput['status'], reason: string): TelegramOutcomeInput =>
          ({ scope: accountId, kind: base.kind, status, reason, at: this.now(), data: base.data });
        try { await sendTelegram(this.request, destination, text); }
        catch (error) {
          if (!sameConfig()) return false;
          if (!(error instanceof TelegramDeliveryError)) throw error;
          this.error = error.message;
          this.retryAt = this.now() + error.retryAfterMs;
          if (error.uncertain) commit(outcome('uncertain', error.code));
          else this.store.telegramTrades.recordOutcome(outcome('temporary-error', error.code));
          return false;
        }
        if (!sameConfig()) return false;
        commit(outcome('confirmed', 'ok'));
        return true;
      };
      // Use the recently watched set for a full sale, even after the asset leaves the wallet.
      let delivered = 0;
      for (const trade of this.store.telegramTrades.pending(accountId, now - day)) {
        if (!current() || delivered >= 2) break;
        if (trade.profileId !== undefined || trade.destinationRevision !== undefined) {
          const tradeRoute: AlertRoute = {
            profileId: trade.profileId ?? '',
            accountId: trade.scope ?? accountId,
            destinationRevision: trade.destinationRevision ?? '',
          };
          if (!sameAlertDestination(tradeRoute, route)) {
            this.store.telegramTrades.finishWithOutcome(trade.id, {
              scope: accountId, kind: 'trade', status: 'skipped', reason: 'destination-changed', at: now,
              data: { symbol: trade.symbol, side: trade.side, orderId: trade.orderId },
            });
            continue;
          }
        }
        if (trade.kind !== 'notice' && !trade.managed && trade.side === 'BUY') {
          this.store.telegramTrades.finishWithOutcome(trade.id, {
            scope: accountId, kind: 'trade', status: 'skipped', reason: 'manual-buy', at: now,
            data: { symbol: trade.symbol, side: trade.side, orderId: trade.orderId },
          });
          continue;
        }
        const watched = monitored[trade.symbol];
        const tramosSource = trade.tramos || watched?.tramos;
        if (trade.kind !== 'notice' && !watched && !(trade.tramos && new Decimal(trade.amount).gt(MIN_TELEGRAM_POSITION_USDT))) {
          if (now - trade.at > 15 * minute) {
            this.store.telegramTrades.finishWithOutcome(trade.id, { scope: accountId, kind: 'trade', status: 'skipped', reason: 'not-monitored', at: now, data: { symbol: trade.symbol, side: trade.side, orderId: trade.orderId } });
          }
          continue;
        }
        const text = await telegramTradeText(gateway, trade, !!tramosSource);
        if (!await deliver(text, o => this.store.telegramTrades.finishWithOutcome(trade.id, o), { kind: 'trade', data: { symbol: trade.symbol, side: trade.side, orderId: trade.orderId } })) return;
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
        const protection = tier ? tier.members.flatMap(member => telegramProtectionLines(member)) : [];
        const text = alertText(position, pnl, percent, tierChanges,
          moved ? new Decimal(index).mul(saved.stepPercent) : undefined, index > previous, protection);
        if (!await deliver(text, o => {
          this.store.telegramTrades.recordOutcome(o);
          state.positions[symbol] = checkpoint;
          this.store.set(levelsKey, state);
        }, { kind: 'level', data: { symbol, class: moved ? 'level' : 'tier' } })) return;
      }
      const windows = (saved.summaryWindows ?? []).filter(window => window.enabled);
      if (windows.length) {
        const sentState = this.store.get<SummaryState>(summaryStateKey) ?? {};
        for (const window of windows) {
          if (!current()) return;
          const range = latestChileSummaryRange(window, now);
          if (!range) continue;
          if (now - range.toExclusiveMs > TELEGRAM_SUMMARY_GRACE_MS) continue;
          if (sentState[window.id] === range.key) continue;
          const sales: RealSummaryClosedSale[] = collectRealClosedRobotSales(
            this.store.bots?.() ?? [],
            range.fromMs,
            range.toExclusiveMs,
          );
          if (this.store.manualPnl) {
            try {
              for (const symbol of this.store.manualPnl.symbols(accountId)) {
                for (const { fill, result } of this.store.manualPnl.coinMovements(accountId, 'real', symbol, range.fromDay, range.toExclusiveMs)) {
                  if (fill.side !== 'SELL' || !result) continue;
                  if (fill.time < range.fromMs || fill.time >= range.toExclusiveMs) continue;
                  sales.push({ symbol, pnl: result.net, at: fill.time, estimated: result.missingFee || result.crossedGap });
                }
              }
            } catch { /* Keep robot summary available even if manual ledger cannot be read. */ }
          }
          const active: RealSummaryActivePosition[] = [];
          const activeSymbols = new Set<string>();
          for (const bot of this.store.liveBots()) {
            if (bot.environment !== 'real') continue;
            const basis = openPositionBasis(bot);
            if (!basis) continue;
            activeSymbols.add(bot.config.symbol);
            const priceAt = Date.parse(bot.priceUpdatedAt ?? '');
            const value = bot.price && !bot.priceError && now - priceAt < 2 * minute
              ? basis.quantity.mul(bot.price)
              : undefined;
            const { tierLabel, stopLabel } = formatActiveProtectionLabel(bot);
            active.push({
              symbol: bot.config.symbol,
              cost: basis.cost,
              value,
              source: bot.config.stopProtection ? 'tramos' : 'robot',
              tierLabel,
              stopLabel,
            });
          }
          for (const row of holdings) {
            if (activeSymbols.has(row.symbol) || !row.value.gt(MIN_TELEGRAM_POSITION_USDT)) continue;
            const cached = this.cachedCost(gateway, row.symbol, row.quantity);
            if (!cached?.cost) continue;
            const cost = new Decimal(cached.cost);
            if (!cost.gt(0)) continue;
            active.push({ symbol: row.symbol, cost, value: row.value, source: 'spot' });
          }
          const text = formatRealSummaryMessage(range, sales, active);
          if (!await deliver(text, o => {
            this.store.telegramTrades.recordOutcome(o);
            sentState[window.id] = range.key;
            this.store.set(summaryStateKey, sentState);
          }, { kind: 'summary', data: { windowId: window.id, start: window.start, end: window.end, day: range.key } })) return;
        }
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
