import assert from 'node:assert/strict';
import test from 'node:test';
import Decimal from 'decimal.js';
import type { AccountTrade, Bot } from '../shared/types';
import type { Gateway } from '../server/binance';
import { BinanceError } from '../server/binance';
import { crossedTelegramLevel, TelegramAlerts, telegramSettingsSchema } from '../server/telegram-alerts';
import { formatRealSummaryMessage, latestChileSummaryRange } from '../server/telegram-summary';
import { localApi } from './helpers/local-api';
import { Store } from '../server/store';
import { describeBotExecution, TelegramTrades, TELEGRAM_SETTINGS_KEY, telegramTradeText } from '../server/telegram-trades';
import type { Order } from '../shared/types';
import type { TelegramAlertOutcomeKind, TelegramAlertOutcomeStatus } from '../shared/telegram-alerts';

const botToken = '123456789:' + 'x'.repeat(35);
const chatId = '-1001234';
const input = telegramSettingsSchema.parse({ stepPercent: 3, chatId, token: botToken });
test('Telegram connection notices use the configured chat and retain the incident after restart',async()=>{
  const {alerts,create,advance,messages,setAllowed}=setup();
  let reads=0,failed=true;
  const gateway={environment:'testnet',account:async()=>{
    reads++;
    if(failed)throw new BinanceError(-2015);
    return {canTrade:true,balances:[]};
  }} as unknown as Gateway;
  const check=(service:TelegramAlerts)=>service.checkConnection(()=>gateway,async()=>({ip:'192.0.2.128'}));
  await check(alerts);
  alerts.save(input);
  setAllowed(false);
  await check(alerts);
  assert.equal(reads,0);
  setAllowed(true);
  await check(alerts);
  const restarted=create();
  advance();await check(restarted);
  assert.equal(messages.length,1);
  assert.match(messages[0],/Testnet.*-2015/);
  assert.ok(!messages[0].includes(botToken));
  failed=false;
  advance();await check(restarted);
  advance();await check(restarted);
  assert.equal(messages.length,2);
  assert.match(messages[1],/restablecido/);
  restarted.remove();
  failed=true;
  advance();await check(restarted);
  assert.equal(messages.length,2);
});
test('public IP alerts retain two addresses, survive restart and retry a failed delivery', async () => {
  const { alerts, create, rows, messages, setDelivery, advance } = setup();
  const key = 'telegram_public_ipv4';
  let ip = '192.0.2.10';
  const read = async () => ({ ip });
  await alerts.checkPublicIp(read);
  assert.equal(rows.has(key), false);

  alerts.save(input);
  await alerts.checkPublicIp(read);
  assert.deepEqual(rows.get(key), { current: ip });
  assert.equal(messages.length, 0);
  await alerts.checkPublicIp(async () => { throw new Error('Offline'); });
  assert.deepEqual(rows.get(key), { current: ip });

  const restarted = create();
  ip = '192.0.2.20';
  setDelivery('rejected');
  await restarted.checkPublicIp(read);
  assert.equal(messages.length, 0);
  assert.deepEqual(rows.get(key), { current: ip, previous: '192.0.2.10', pending: true, retryAt: 300_000 });
  setDelivery('ok');
  await restarted.checkPublicIp(read);
  assert.equal(messages.length, 0);
  for (let i = 0; i < 5; i++) advance();
  await restarted.checkPublicIp(read);
  await restarted.checkPublicIp(read);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Anterior: 192\.0\.2\.10\nNueva: 192\.0\.2\.20/);

  ip = '192.0.2.30';
  await restarted.checkPublicIp(read);
  assert.deepEqual(rows.get(key), { current: ip, previous: '192.0.2.20' });
  restarted.save({ ...input, chatId: '-1009999' });
  await restarted.checkPublicIp(read);
  assert.equal(messages.length, 2);
  assert.deepEqual(rows.get(key), { current: ip });
});

const tier = {
  id: 'btc-tier', environment: 'real', status: 'MONITORING_ONLY', sellableQty: '2', buyCost: '200',
  config: { symbol: 'BTCUSDT', stopProtection: {} },
  exitOrder: { orderId: 1, executedQty: '1' },
  exitOrderHistory: [{ orderId: 1, executedQty: '0.5' }],
} as Bot;
const trade: AccountTrade = {
  id: 1, orderId: 2, time: 0, isBuyer: true, qty: '1', quoteQty: '100', price: '100', commission: '0', commissionAsset: 'USDT',
};

function setup() {
  const rows = new Map<string, unknown>();
  const messages: string[] = [];
  const history: string[] = [];
  const pending: ReturnType<Store['telegramTrades']['pending']> = [];
  let price = '100';
  let wallet = '1';
  let allowed = true;
  let now = 0;
  let delivery: 'ok' | 'uncertain' | 'rejected' | 'rate-limited' | 'change-config' = 'ok';
  let duringRequest: (() => void) | undefined;
  const outcomes: Array<{ scope: string; kind: string; status: string; reason: string; at: number; data: Record<string, unknown> }> = [];
  const position = structuredClone(tier);
  const recordOutcome = (outcome: typeof outcomes[number]) => {
    outcomes.push(outcome);
    const scoped = outcomes.filter(row => row.scope === outcome.scope);
    if (scoped.length > 200) outcomes.splice(outcomes.indexOf(scoped[0]), scoped.length - 200);
  };
  const store = {
    get: <T>(key: string) => structuredClone(rows.get(key)) as T | undefined,
    set: (key: string, value: unknown) => { rows.set(key, structuredClone(value)); },
    remove: (key: string) => { rows.delete(key); },
    liveBots: () => wallet === '0' ? [] : [{...position,price,priceUpdatedAt:new Date(now).toISOString()}],
    telegramTrades: {
      pending: () => [...pending],
      finish: (id: number) => { pending.splice(pending.findIndex(row => row.id === id), 1); },
      finishWithOutcome: (id: number, outcome: typeof outcomes[number]) => {
        pending.splice(pending.findIndex(row => row.id === id), 1);
        recordOutcome(outcome);
      },
      recordOutcome,
      report: (scope: string) => {
        const counts = { confirmed: 0, uncertain: 0, skipped: 0, 'temporary-error': 0 } as Record<string, number>;
        const scoped = outcomes.filter(row => row.scope === scope);
        for (const row of scoped) counts[row.status] = (counts[row.status] ?? 0) + 1;
        const last = scoped.at(-1);
        return { counts, total: scoped.length, oldestAt: scoped[0]?.at, last: last ? { kind: last.kind as TelegramAlertOutcomeKind, status: last.status as TelegramAlertOutcomeStatus, at: last.at, reason: last.reason } : undefined };
      },
    },
  };
  const vault = {
    encryptText: (text: string) => Buffer.from(text).toString('base64'),
    decryptText: (text: string) => Buffer.from(text, 'base64').toString(),
  };
  const gateway = {
    environment: 'real', manualPnlScope: 'test-wallet',
    account: async () => ({ canTrade: true, balances: [
      { asset: 'BTC', free: '0', locked: wallet }, { asset: 'ETH', free: '1', locked: '0' },
      { asset: 'XRP', free: '1', locked: '0' }, { asset: 'SOL', free: '2', locked: '0' },
    ] }),
    prices: async () => [
      { symbol: 'BTCUSDT', price }, { symbol: 'ETHUSDT', price },
      { symbol: 'XRPUSDT', price: '10' }, { symbol: 'SOLUSDT', price },
    ],
    tradeHistory: async (symbol: string) => { history.push(symbol); return { trades: [trade], complete: true }; },
  } as Gateway;
  const request: typeof fetch = async (url, options) => {
    assert.equal(new URL(String(url)).hostname, 'api.telegram.org');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    if (delivery === 'uncertain') throw new Error(`Transport failed: ${url}`);
    if (delivery === 'rejected') return Response.json({ ok: false }, { status: 403 });
    if (delivery === 'rate-limited') return Response.json({ ok: false, parameters: { retry_after: 120 } }, { status: 429 });
    const body = JSON.parse(String(options?.body));
    assert.ok([input.chatId, '-1009999'].includes(body.chat_id), `unexpected chat ${body.chat_id}`);
    messages.push(body.text);
    if (delivery === 'change-config') { const hook = duringRequest; duringRequest = undefined; hook?.(); }
    return Response.json({ ok: true });
  };
  let includeEth = true;
  const unprotected = {
    snapshot: () => ({ at: new Date(now).toISOString(), unverified: 0, pending: false, paused: false, rows: [
      ...(includeEth ? [{ symbol: 'ETHUSDT', withoutTiersQuantity: '1', withoutTiersValue: price, free: '1', hasStop: false, canLinkStop: false }] : []),
      { symbol: 'SOLUSDT', withoutTiersQuantity: '2', withoutTiersValue: String(Number(price)*2), free: '2', hasStop: false, canLinkStop: false },
    ] }),
  };
  const create = () => new TelegramAlerts(store, vault, () => gateway, () => allowed, request, unprotected, () => now);
  const alerts = create();
  return { rows, messages, history, pending, outcomes, alerts, create, removeEth: () => { includeEth = false; },
    setDuringRequest: (hook: () => void) => { duringRequest = hook; },
    setScope: (value: string) => { (gateway as { manualPnlScope: string }).manualPnlScope = value; },
    setPrice: (value: string) => { price = value; },
    setBot: (changes: Record<string, unknown>) => { Object.assign(position, changes); },
    setWallet: (value: string) => { wallet = value; },
    setTier: (reached: number, applied: number) => { position.stopProtection = { reached, applied, fallback: false }; },
    setAllowed: (value: boolean) => { allowed = value; },
    setDelivery: (value: typeof delivery) => { delivery = value; },
    advance: () => { now += 61_000; },
  };
}

test('Telegram levels advance or retreat a full configured step and include zero', () => {
  let previous = 0;
  for (const [pnl, expected] of [['2.999', 0], ['3', 1], ['7.1', 2], ['5.99', 2], ['3', 1], ['0', 0], ['-3', -1], ['-7', -2], ['-2', -1], ['0', 0]] as const) {
    previous = crossedTelegramLevel(new Decimal(pnl), previous, 3);
    assert.equal(previous, expected);
  }
});

test('Telegram uses the remainder in Tramos first and falls back to reconciled Spot holdings', async () => {
  const f = setup();
  f.setPrice('107');
  await f.alerts.tick();
  assert.deepEqual(f.messages, []);
  const settings = f.alerts.save(input);
  assert.equal(settings.configured, true);
  assert.doesNotMatch(JSON.stringify(settings), new RegExp(botToken));
  // M28: the client summary only ever receives the masked chat label.
  assert.equal(settings.chatId, '••••1234');
  assert.equal(JSON.stringify(settings).includes(chatId), false, 'full chat id is never returned to the browser');
  assert.doesNotMatch(JSON.stringify([...f.rows]), new RegExp(botToken));
  await f.alerts.tick();
  assert.equal(f.messages.length, 2);
  assert.match(f.messages[0], /BTC.*\+6\.00%/);
  assert.match(f.messages[0], /Asegurar tramos\nInvertido: 100\.00 USDT\nValor actual: 107\.00 USDT\nP\/L: \+7\.00% \(\+7\.00 USDT\)/);
  assert.match(f.messages[1], /ETH.*\+6\.00%\nFuente: Saldos Spot sin tramos configurados/);
  assert.deepEqual(f.history, ['ETHUSDT', 'SOLUSDT']);
  await f.create().tick();
  assert.equal(f.messages.length, 2);
  f.setPrice('103');
  await f.alerts.tick();
  assert.match(f.messages[2], /BTC · ↓ Bajó al nivel \+3\.00%/);
  f.setPrice('100');
  await f.alerts.tick();
  assert.match(f.messages[4], /BTC · ↓ Bajó al nivel 0\.00%/);
  f.setWallet('0');
  f.setPrice('90');
  await f.alerts.tick();
  assert.match(f.messages.at(-1)!, /ETH.*-9\.00%/);
  assert.equal(f.messages.length, 7);
});

test('Telegram alerts include current stop percentage from purchase and the next tier target', async () => {
  const f = setup();
  f.setBot({
    averageBuyPrice: '100',
    config: { symbol: 'BTCUSDT', stopProtection: { id: 'p', name: 'Plan', tiers: [{ rise: 2, mode: 'stop', gain: 1 }, { rise: 5, mode: 'stop', gain: 2 }] } },
    exitOrder: { symbol: 'BTCUSDT', orderId: 1, clientOrderId: 'sell-btc', side: 'SELL', type: 'STOP_LOSS', status: 'NEW', origQty: '2', executedQty: '0.5', cummulativeQuoteQty: '0', stopPrice: '99.12345678' },
    stopProtection: { reached: 0, applied: 0, fallback: false },
  });
  f.alerts.save(input);
  f.setPrice('107');
  await f.alerts.tick();
  const btc = f.messages.find(message => message.startsWith('BTC'))!;
  assert.match(btc, /Stop loss: 99\.1235 USDT \(-0\.88% desde la compra\)/);
  assert.match(btc, /Tramo actual: 1 de 2/);
  assert.match(btc, /Próximo \(2\/2\): si llega a \+5% → stop fijo \+2%/);
  const eth = f.messages.find(message => message.startsWith('ETH'))!;
  assert.doesNotMatch(eth, /Stop loss|Trailing stop|Tramo actual|Próximo/);
});

test('Telegram alerts describe a trailing stop with its level and percentage since the purchase', async () => {
  const f = setup();
  f.setBot({
    averageBuyPrice: '100',
    config: { symbol: 'BTCUSDT', stopProtection: { id: 'p', name: 'Plan', tiers: [{ rise: 2, mode: 'stop', gain: 1 }, { rise: 5, mode: 'trailing', percent: 2 }] } },
    exitOrder: { symbol: 'BTCUSDT', orderId: 1, clientOrderId: 'sell-btc', side: 'SELL', type: 'STOP_LOSS', status: 'NEW', origQty: '2', executedQty: '0.5', cummulativeQuoteQty: '0', trailingDelta: 100, trailingTime: 0 },
    stopProtection: { reached: 0, applied: 0, fallback: false, high: '110' },
  });
  f.alerts.save(input);
  f.setPrice('107');
  await f.alerts.tick();
  const btc = f.messages.find(message => message.startsWith('BTC'))!;
  assert.match(btc, /Trailing stop: 1\.00% · nivel 108\.9 USDT \(\+8\.90% desde la compra\)/);
  assert.match(btc, /Próximo \(2\/2\): si llega a \+5% → trailing 2%/);
  // Without an active trailing high, the level is shown as an estimate.
  f.setBot({ stopProtection: { reached: 0, applied: 0, fallback: false, high: '110' }, exitOrder: { symbol: 'BTCUSDT', orderId: 1, clientOrderId: 'sell-btc', side: 'SELL', type: 'STOP_LOSS', status: 'NEW', origQty: '2', executedQty: '0.5', cummulativeQuoteQty: '0', trailingDelta: 150, trailingTime: -1 } });
  f.setPrice('110');
  await f.alerts.tick();
  const estimated = f.messages.filter(message => message.startsWith('BTC')).at(-1)!;
  assert.match(estimated, /Trailing stop: 1\.50% · nivel 108\.35 USDT \(\+8\.35% desde la compra\) · estimado/);
});

test('trade notices carry the stop and tier snapshot captured from the bot', async () => {
  const store = new Store(':memory:');
  const now = Date.now();
  store.set(TELEGRAM_SETTINGS_KEY, {});
  const order = { symbol: 'ETHUSDT', orderId: 10, side: 'SELL', executedQty: '1', cummulativeQuoteQty: '110', updateTime: now } as Order;
  const bot = {
    id: 'b1', environment: 'real', status: 'COMPLETED', averageBuyPrice: '100',
    config: { symbol: 'ETHUSDT', loop: true, loopMaxBuys: 5, stopProtection: { id: 'p', name: 'Plan', tiers: [{ rise: 3, mode: 'stop', gain: 1 }, { rise: 6, mode: 'stop', gain: 2 }] } },
    exitOrder: { symbol: 'ETHUSDT', orderId: 10, clientOrderId: 'x', side: 'SELL', type: 'STOP_LOSS', status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '110', stopPrice: '101' },
    stopProtection: { reached: 1, applied: 1, fallback: false },
    loopBuyCount: 3, loopCumulativePnlPercent: '8.25', loopCumulativePnlUsdt: '7.4', realizedPnl: '10', realizedPercent: '10', feesComplete: true,
  } as unknown as Bot;
  try {
    store.telegramTrades.record('acct', order, bot);
    const [notice] = store.telegramTrades.pending('acct', now);
    const text = await telegramTradeText({ tradeHistory: async () => ({ complete: true, trades: [] }) }, notice, true);
    assert.match(text, /Venta confirmada/);
    assert.match(text, /P\/L neto acumulado de la sesión: \+8\.25% · \+7\.40 USDT/);
    assert.match(text, /P\/L: \+10\.00% \(\+10\.00 USDT\)/);
    assert.match(text, /Stop loss: 101 USDT \(\+1\.00% desde la compra\)/);
    assert.match(text, /Tramo actual: 2 de 2/);
    assert.doesNotMatch(text, /Próximo/);
  } finally { store.close(); }
});

test('an eligible Spot buy and a full sale each produce one notification', async () => {
  const f = setup();
  f.alerts.save(input);
  f.pending.push({id:1,at:0,symbol:'ETHUSDT',orderId:10,side:'BUY',amount:'100',managed:true});
  await f.alerts.tick();
  assert.match(f.messages[0], /ETH · Compra confirmada/);
  // Unmanaged manual buys are skipped.
  f.pending.push({id:3,at:0,symbol:'ETHUSDT',orderId:12,side:'BUY',amount:'100',managed:false});
  await f.alerts.tick();
  assert.equal(f.messages.length, 1);
  assert.equal(f.pending.length, 0);
  assert.equal(f.alerts.settings().delivery?.last?.reason, 'manual-buy');
  f.pending.push({id:2,at:0,symbol:'ETHUSDT',orderId:11,side:'SELL',amount:'108',pnl:'8',percent:'8',feesComplete:true});
  f.removeEth();
  await f.alerts.tick();
  assert.match(f.messages[1], /ETH · Venta confirmada\nFuente: Saldos Spot sin tramos configurados/);
  assert.match(f.messages[1], /P\/L: \+8\.00% \(\+8\.00 USDT\)/);
  await f.create().tick();
  assert.equal(f.messages.length, 2);
});

test('trade notices deduplicate the stream and managed confirmation, and estimate manual sale P/L', async () => {
  const store = new Store(':memory:');
  const now = Date.now();
  const sale = { symbol:'ETHUSDT', orderId:9, side:'SELL', executedQty:'1', cummulativeQuoteQty:'110', updateTime:now } as Order;
  try {
    store.set(TELEGRAM_SETTINGS_KEY, {});
    store.telegramTrades.record('account', sale);
    store.manualPnl.markManaged('real', sale);
    assert.equal(store.telegramTrades.pending('account', now).length, 0);
    store.telegramTrades.record('account', sale, { config:{stopProtection:{}}, realizedPnl:'9', realizedPercent:'9', feesComplete:true } as Bot);
    const [notice] = store.telegramTrades.pending('account', now);
    assert.equal(notice.pnl, '9');
    store.telegramTrades.finish(notice.id);
    store.telegramTrades.record('account', sale);
    assert.equal(store.telegramTrades.pending('account', now).length, 0);
    const gateway = { tradeHistory: async () => ({ complete:true,trades:[trade,{ ...trade, id:2, orderId:9,
      isBuyer:false, quoteQty:'110', commission:'1', time:now }] }) };
    assert.match(await telegramTradeText(gateway,{symbol:'ETHUSDT',orderId:9,side:'SELL',amount:'110',at:now},false),
      /P\/L estimado: \+9\.00% \(\+9\.00 USDT\)/);
  } finally { store.close(); }
});

test('Telegram defers while trading has priority and never exposes a failed request URL', async () => {
  const f = setup();
  f.alerts.save(input);
  f.setPrice('103');
  f.setAllowed(false);
  await f.alerts.tick();
  assert.deepEqual(f.messages, []);
  f.setAllowed(true);
  f.setDelivery('uncertain');
  await f.alerts.tick();
  const error = f.alerts.settings().error!;
  assert.match(error, /no confirmó/);
  assert.doesNotMatch(error, new RegExp(botToken));
  f.advance();
  f.setDelivery('ok');
  await f.alerts.tick();
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0], /^ETH/);
  await f.alerts.test();
  assert.match(f.messages[1], /mensaje de prueba/);
  f.setPrice('106');
  f.setDelivery('rejected');
  await f.alerts.tick();
  assert.match(f.alerts.settings().error!, /rechazó/);
  f.setDelivery('ok');
  await f.alerts.tick();
  assert.equal(f.messages.length, 2);
  f.advance();
  await f.alerts.tick();
  assert.match(f.messages[2], /^BTC/);
});

test('a confirmed tranche change alerts without a P/L crossing and combines simultaneous events', async () => {
  const f = setup();
  f.setTier(0, 0);
  f.alerts.save(input);
  await f.alerts.tick();
  f.setTier(1, 0);
  await f.alerts.tick();
  assert.deepEqual(f.messages, []);
  f.setTier(1, 1);
  await f.alerts.tick();
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0], /BTC · Cambio de tramo confirmado/);
  assert.match(f.messages[0], /Tramo confirmado: 1 → 2/);
  f.setTier(2, 2);
  f.setPrice('103');
  await f.alerts.tick();
  assert.equal(f.messages.length, 3);
  assert.match(f.messages[1], /BTC.*\+3\.00%/);
  assert.match(f.messages[1], /Tramo confirmado: 2 → 3/);
  assert.match(f.messages[2], /^ETH/);
});

test('delivery report distinguishes confirmed, rate-limited waits and uncertain without resend, scoped by profile', async () => {
  const f = setup();
  f.alerts.save(input);
  f.setPrice('103');
  await f.alerts.tick();
  let delivery = f.alerts.settings().delivery!;
  assert.equal(f.messages.length, 2);
  assert.equal(delivery.counts.confirmed, 2);
  assert.equal(delivery.last?.status, 'confirmed');
  assert.equal(delivery.last?.kind, 'level');
  assert.equal(delivery.last?.reason, 'ok');

  // 429 with retry_after=120: one attempt, temporary-error, no retry inside the wait.
  const limited = setup();
  limited.alerts.save(input);
  limited.setPrice('103');
  limited.setDelivery('rate-limited');
  await limited.alerts.tick();
  delivery = limited.alerts.settings().delivery!;
  assert.deepEqual(limited.messages, []);
  assert.equal(delivery.last?.status, 'temporary-error');
  assert.equal(delivery.last?.reason, 'rate-limited');
  assert.equal(delivery.counts['temporary-error'], 1);
  limited.advance(); // +61 s, still inside the 120 s wait
  await limited.alerts.tick();
  assert.equal(limited.alerts.settings().delivery!.counts['temporary-error'], 1);
  limited.advance(); // +122 s total, wait elapsed
  limited.setDelivery('ok');
  await limited.alerts.tick();
  delivery = limited.alerts.settings().delivery!;
  assert.equal(limited.messages.length, 2);
  assert.equal(delivery.counts.confirmed, 2);
  assert.equal(delivery.counts['temporary-error'], 1);
  assert.equal(delivery.last?.status, 'confirmed');

  // Uncertain: sent but unconfirmed commits the checkpoint, is never resent, and
  // stays distinguishable in a fresh instance over the same stored outcomes.
  const uncertain = setup();
  uncertain.alerts.save(input);
  uncertain.setPrice('103');
  uncertain.setDelivery('uncertain');
  await uncertain.alerts.tick();
  delivery = uncertain.alerts.settings().delivery!;
  assert.deepEqual(uncertain.messages, []);
  assert.equal(delivery.last?.status, 'uncertain');
  assert.equal(delivery.last?.reason, 'unconfirmed');
  uncertain.advance();
  uncertain.setDelivery('ok');
  await uncertain.alerts.tick();
  assert.equal(uncertain.messages.length, 1, 'only the next asset is delivered; the uncertain one is not resent');
  assert.match(uncertain.messages[0], /^ETH/);
  delivery = uncertain.create().settings().delivery!;
  assert.equal(delivery.counts.uncertain, 1);
  assert.equal(delivery.counts.confirmed, 1);

  // Changing the account profile must not expose the previous profile's results.
  uncertain.setScope('other-wallet');
  assert.equal(uncertain.alerts.settings().delivery!.total, 0);
  uncertain.setScope('test-wallet');
  assert.equal(uncertain.alerts.settings().delivery!.total, 2);
});

test('rejected deliveries retry after the wait, unwatched trades are skipped, and a mid-send config change commits nothing', async () => {
  const rejected = setup();
  rejected.alerts.save(input);
  rejected.setPrice('103');
  rejected.setDelivery('rejected');
  await rejected.alerts.tick();
  assert.equal(rejected.alerts.settings().delivery!.last?.reason, 'rejected');
  await rejected.alerts.tick(); // still inside the 60 s retry wait
  assert.deepEqual(rejected.messages, []);
  assert.equal(rejected.alerts.settings().delivery!.counts['temporary-error'], 1);
  rejected.advance();
  rejected.setDelivery('ok');
  await rejected.alerts.tick();
  assert.equal(rejected.messages.length, 2);

  const skipped = setup();
  skipped.alerts.save(input);
  skipped.pending.push({ id: 9, at: 0, symbol: 'XRPUSDT', orderId: 77, side: 'BUY', amount: '5', managed: true });
  for (let i = 0; i < 16; i++) skipped.advance();
  await skipped.alerts.tick();
  assert.equal(skipped.pending.length, 0);
  assert.deepEqual(skipped.messages, []);
  const skippedDelivery = skipped.alerts.settings().delivery!;
  assert.equal(skippedDelivery.last?.status, 'skipped');
  assert.equal(skippedDelivery.last?.reason, 'not-monitored');
  assert.equal(skippedDelivery.counts.skipped, 1);

  const changed = setup();
  changed.alerts.save(input);
  changed.pending.push({ id: 1, at: 0, symbol: 'ETHUSDT', orderId: 10, side: 'BUY', amount: '100', managed: true });
  changed.setDuringRequest(() => changed.alerts.save({ ...input, chatId: '-1009999' }));
  changed.setDelivery('change-config');
  await changed.alerts.tick();
  assert.equal(changed.messages.length, 1, 'the message went to the previous destination');
  assert.equal(changed.pending.length, 1, 'sameConfig changed during the wait: nothing is committed');
  assert.equal(changed.alerts.settings().delivery!.total, 0, 'no outcome is written under a stale configuration');
  changed.setDelivery('ok');
  await changed.alerts.tick();
  assert.equal(changed.messages.length, 2);
  assert.equal(changed.pending.length, 0);
  assert.equal(changed.alerts.settings().delivery!.last?.status, 'confirmed');
});

test('stored outcomes survive a restart, legacy finished trades stay unclassified, and retention is bounded per scope', () => {
  const store = new Store(':memory:');
  try {
    store.set(TELEGRAM_SETTINGS_KEY, {});
    const now = Date.now();
    const order = { symbol: 'ETHUSDT', orderId: 41, side: 'SELL', executedQty: '1', cummulativeQuoteQty: '110', updateTime: now } as Order;
    store.telegramTrades.record('scope-a', order);
    const [legacy] = store.telegramTrades.pending('scope-a', now);
    store.telegramTrades.finish(legacy.id); // legacy completion without outcome evidence
    let report = new TelegramTrades(store.db).report('scope-a');
    assert.equal(report.total, 0, 'legacy finished rows stay unclassified');
    assert.equal(report.last, undefined);

    const second = { ...order, orderId: 42 };
    store.telegramTrades.record('scope-a', second);
    const [uncertain] = store.telegramTrades.pending('scope-a', now);
    store.telegramTrades.finishWithOutcome(uncertain.id, { scope: 'scope-a', kind: 'trade', status: 'uncertain', reason: 'unconfirmed', at: now, data: { symbol: 'ETHUSDT' } });
    const restarted = new TelegramTrades(store.db);
    report = restarted.report('scope-a');
    assert.equal(report.counts.uncertain, 1);
    assert.equal(report.last?.status, 'uncertain');
    assert.equal(store.telegramTrades.pending('scope-a', now).length, 0, 'an uncertain outcome is not resent after restart');

    restarted.recordOutcome({ scope: 'scope-b', kind: 'test', status: 'confirmed', reason: 'ok', at: now, data: {} });
    assert.equal(restarted.report('scope-a').total, 1, 'another scope must not leak into this report');
    assert.equal(restarted.report('scope-b').counts.confirmed, 1);

    for (let i = 0; i < 205; i++) restarted.recordOutcome({ scope: 'scope-a', kind: 'test', status: 'confirmed', reason: 'ok', at: now + i, data: {} });
    report = restarted.report('scope-a');
    assert.equal(report.total, 200);
    assert.equal(report.oldestAt, now + 5);
  } finally { store.close(); }
});

test('Telegram settings require the local session and only the explicit test sends a message', async () => {
  const http = await localApi({
    telegramVault: {
      encryptText: text => Buffer.from(text).toString('base64'),
      decryptText: text => Buffer.from(text, 'base64').toString(),
    },
    externalResponse: async () => Response.json({ ok: true }),
  });
  try {
    const route = '/settings/telegram';
    const origin = `http://127.0.0.1:${http.service.port}`;
    const session = await http.call('/session', 'GET', undefined, { Origin: origin });
    const headers = { Origin: origin, Cookie: session.cookie!, 'X-CSRF-Token': session.body.csrf };
    assert.equal((await http.call(route, 'PUT', input, { Origin: origin })).status, 401);
    assert.equal((await http.call(route, 'PUT', { ...input, stepPercent: 0 }, headers)).status, 400);
    const { token: _token, ...unchanged } = input;
    assert.equal((await http.call(route + '/test', 'POST', { token: input.token, chatId: input.chatId }, headers)).status, 200);
    assert.equal((await http.call(route, 'GET', undefined, headers)).body.configured, false);
    assert.equal(http.outbound.length, 1);
    const saved = await http.call(route, 'PUT', input, headers);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.configured, true);
    assert.equal(saved.body.token, undefined);
    assert.equal((await http.call(route, 'GET', undefined, headers)).body.token, undefined);
    assert.equal((await http.call(route, 'PUT', unchanged, headers)).status, 200);
    assert.equal(http.outbound.length, 1);
    assert.equal((await http.call(route + '/test', 'POST', {}, headers)).status, 200);
    assert.equal(http.outbound.length, 2);
    const removed = await http.call(route, 'DELETE', undefined, headers);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.configured, false);
    assert.equal(removed.body.chatId, '');
    assert.equal((await http.call(route, 'GET', undefined, headers)).body.configured, false);
    assert.equal((await http.call(route + '/test', 'POST', {}, headers)).status, 422, 'after deleting there is no saved bot to test');
  } finally { await http.close(); }
});

test('M38 public IP check failures record a health outcome and deliveryReport exposes it', async () => {
  const { alerts, outcomes } = setup();
  alerts.save(input);
  await alerts.checkPublicIp(async () => { throw new Error('Offline'); });
  const health = outcomes.filter(outcome => outcome.kind === 'health');
  assert.equal(health.length, 1);
  assert.equal(health[0].status, 'temporary-error');
  assert.equal(health[0].reason, 'public-ip-unavailable');
  const report = alerts.deliveryReport();
  assert.equal(report?.counts['temporary-error'], 1);
});

test('Telegram legacy queued SELL strips Próximo lines and preferences update without re-entering token', async () => {
  const legacyText = await telegramTradeText(
    { tradeHistory: async () => ({ complete: true, trades: [] }) },
    {
      symbol: 'FFUSDT', orderId: 99, side: 'SELL', at: 1, amount: '178.40',
      pnl: '3.02', percent: '1.72', feesComplete: true,
      protection: [
        'Stop loss: 0.0244 USDT (+2.01% desde la compra)',
        'Tramo actual: 3 de 22',
        'Próximo tramo: 4 de 22 cuando suba +4% desde la compra · stop fijo +3%',
      ],
    },
    true,
  );
  assert.match(legacyText, /Tramo actual: 3 de 22/);
  assert.doesNotMatch(legacyText, /Próximo/);

  const f = setup();
  f.alerts.save(input);
  const updated = f.alerts.savePreferences({
    stepPercent: 5,
    summaryWindows: [{ id: 'day', start: '09:00', end: '23:59', enabled: true }],
  });
  assert.equal(updated.configured, true);
  assert.equal(updated.stepPercent, 5);
  assert.deepEqual(updated.summaryWindows, [{ id: 'day', start: '09:00', end: '23:59', enabled: true }]);
  assert.equal(updated.chatId, '••••1234');
});

test('Telegram scheduled summary resolves Chile ranges (day and overnight) and formats Real results', () => {
  // 2026-12-30T12:05:00Z = 2026-12-30 09:05:00 Chile (UTC-3)
  const nineOhFive = Date.parse('2026-12-30T12:05:00Z');
  const nightWindow = latestChileSummaryRange({ id: 'night', start: '00:00', end: '08:59', enabled: true }, nineOhFive);
  assert.ok(nightWindow);
  assert.equal(nightWindow.label, '00:00–08:59');
  assert.equal(new Date(nightWindow.fromMs).toISOString(), '2026-12-30T03:00:00.000Z');
  assert.equal(new Date(nightWindow.toExclusiveMs).toISOString(), '2026-12-30T12:00:00.000Z');

  // 2026-12-31T03:02:00Z = 2026-12-31 00:02:00 Chile -> previous day 09:00-23:59 just finished
  const justAfterMidnight = Date.parse('2026-12-31T03:02:00Z');
  const dayWindow = latestChileSummaryRange({ id: 'day', start: '09:00', end: '23:59', enabled: true }, justAfterMidnight);
  assert.ok(dayWindow);
  assert.equal(new Date(dayWindow.fromMs).toISOString(), '2026-12-30T12:00:00.000Z');
  assert.equal(new Date(dayWindow.toExclusiveMs).toISOString(), '2026-12-31T03:00:00.000Z');

  // Overnight crossing midnight: 22:00-06:00 at 06:05 Chile
  const sixOhFive = Date.parse('2026-12-30T09:05:00Z');
  const cross = latestChileSummaryRange({ id: 'cross', start: '22:00', end: '06:00', enabled: true }, sixOhFive);
  assert.ok(cross);
  assert.equal(new Date(cross.fromMs).toISOString(), '2026-12-30T01:00:00.000Z');
  assert.equal(new Date(cross.toExclusiveMs).toISOString(), '2026-12-30T09:01:00.000Z');

  const empty = formatRealSummaryMessage(nightWindow, [], []);
  assert.match(empty, /Resumen Binance Real · 00:00–08:59 \(Chile\)/);
  assert.match(empty, /Sin actividad en este rango\./);

  const populated = formatRealSummaryMessage(
    nightWindow,
    [
      { symbol: 'FFUSDT', pnl: new Decimal('5.20'), at: nightWindow.fromMs + 1000 },
      { symbol: 'FFUSDT', pnl: new Decimal('-1.10'), at: nightWindow.fromMs + 2000 },
    ],
    [
      { symbol: 'BTCUSDT', cost: new Decimal('100'), value: new Decimal('103'), source: 'tramos', tierLabel: 'tramo 2/10', stopLabel: 'stop 101' },
    ],
  );
  assert.match(populated, /Ganancias: \+5\.20 USDT/);
  assert.match(populated, /Pérdidas: -1\.10 USDT/);
  assert.match(populated, /Resultado final: \+4\.10 USDT/);
  assert.match(populated, /• FF: \+5\.20 \/ -1\.10 → \+4\.10 USDT \(2\)/);
  assert.match(populated, /• BTC: inv\. 100\.00 · actual 103\.00 \(\+3\.00% \/ \+3\.00 USDT\) · tramo 2\/10 · stop 101/);
});

test('Telegram describes robot types, repetition progress, stop reasons and skips manual buys/stops', async () => {
  const single = { config: { symbol: 'FFUSDT' } } as Bot;
  assert.deepEqual(describeBotExecution(single, 'BUY'), ['Tipo: Compra única']);
  const scheduled = { config: { symbol: 'FFUSDT', scheduledLocal: '10:30:00' } } as Bot;
  assert.deepEqual(describeBotExecution(scheduled, 'BUY'), ['Tipo: Programada (10:30:00 Chile)']);

  const repeatMid = { config: { symbol: 'FFUSDT', loop: true, loopMaxBuys: 5 }, loopBuyCount: 3, loopCumulativePnlPercent: '-1.5', loopCumulativePnlUsdt: '-0.75' } as Bot;
  assert.deepEqual(describeBotExecution(repeatMid, 'BUY'), ['Tipo: Repetición', 'Repetición: compra 3 de 5', 'P/L neto acumulado de la sesión: -1.50% · -0.75 USDT']);
  assert.deepEqual(describeBotExecution({ ...repeatMid, loopCumulativePnlUsdt: undefined }, 'BUY'),
    ['Tipo: Repetición', 'Repetición: compra 3 de 5', 'P/L neto acumulado de la sesión: -1.50%']);
  assert.deepEqual(describeBotExecution({ ...repeatMid, loopCumulativePnlPercent: '0', loopCumulativePnlUsdt: '0', feesComplete: false }, 'SELL'),
    ['Tipo: Repetición', 'Repetición: venta 3 de 5 · sigue repitiendo', 'P/L neto acumulado de la sesión (estimado): 0.00% · 0.00 USDT']);

  const repeatLast = { config: { symbol: 'FFUSDT', loop: true, loopMaxBuys: 5 }, loopBuyCount: 5, loopLimitReached: true } as Bot;
  assert.deepEqual(describeBotExecution(repeatLast, 'BUY'), ['Tipo: Repetición', 'Repetición: última compra (5 de 5)']);
  assert.deepEqual(describeBotExecution(repeatLast, 'SELL'), ['Tipo: Repetición', 'Última venta (5 de 5): alcanzó el máximo de compras']);

  const stoppedLoss = { config: { symbol: 'FFUSDT', loop: true, loopMaxBuys: 5 }, loopBuyCount: 2, loopLossStopped: true } as Bot;
  assert.deepEqual(describeBotExecution(stoppedLoss, 'SELL'), ['Tipo: Repetición', 'Última venta (2 de 5): detenida por pérdida acumulada']);

  const stoppedRise = { config: { symbol: 'FFUSDT', loop: true }, loopBuyCount: 2, loopRiseStopped: true } as Bot;
  assert.deepEqual(describeBotExecution(stoppedRise, 'SELL'), ['Tipo: Repetición', 'Última venta (compra 2): detenida por subida de la sesión']);

  const store = new Store(':memory:');
  try {
    const now = Date.now();
    store.set(TELEGRAM_SETTINGS_KEY, { revision: 'rev-1' });
    // Manual buy and manual Asegurar tramos purchase are skipped.
    store.telegramTrades.record('acct', { symbol: 'FFUSDT', orderId: 1, side: 'BUY', executedQty: '10', cummulativeQuoteQty: '100', updateTime: now } as Order);
    store.telegramTrades.record('acct', { symbol: 'FFUSDT', orderId: 2, side: 'BUY', executedQty: '10', cummulativeQuoteQty: '100', updateTime: now } as Order,
      { id: 'manual-1', manualPosition: true, config: { symbol: 'FFUSDT', stopProtection: {} } } as unknown as Bot);
    assert.equal(store.telegramTrades.pending('acct', now).length, 0);

    // User manual stop cancellation is skipped; insufficient-funds cancellation is recorded.
    store.telegramTrades.recordCancellation('acct', { id: 'u1', userStopRequested: true, config: { symbol: 'FFUSDT', loop: true } } as unknown as Bot, 'Detención manual', now);
    assert.equal(store.telegramTrades.pending('acct', now).length, 0);
    store.telegramTrades.recordCancellation('acct', { ...repeatMid, id: 'c1', loopBuyCount: 2 }, 'Saldo disponible insuficiente', now);
    const notices = store.telegramTrades.pending('acct', now);
    assert.equal(notices.length, 1);
    const text = await telegramTradeText({ tradeHistory: async () => ({ complete: true, trades: [] }) }, notices[0], false);
    assert.match(text, /FF · Compra cancelada \/ repetición detenida/);
    assert.match(text, /llevaba 2 de 5/);
    assert.match(text, /P\/L neto acumulado de la sesión: -1\.50% · -0\.75 USDT/);
    assert.match(text, /Motivo: Saldo disponible insuficiente/);
  } finally { store.close(); }
});
