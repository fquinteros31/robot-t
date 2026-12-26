import assert from 'node:assert/strict';
import test from 'node:test';
import Decimal from 'decimal.js';
import type { AccountTrade, Bot } from '../shared/types';
import type { Gateway } from '../server/binance';
import { crossedTelegramLevel, TelegramAlerts, telegramSettingsSchema } from '../server/telegram-alerts';
import { localApi } from './helpers/local-api';
import { Store } from '../server/store';
import { TELEGRAM_SETTINGS_KEY, telegramTradeText } from '../server/telegram-trades';
import type { Order } from '../shared/types';

const botToken = '123456789:' + 'x'.repeat(35);
const input = telegramSettingsSchema.parse({ stepPercent: 3, chatId: '-1001234', token: botToken });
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
  let delivery: 'ok' | 'uncertain' | 'rejected' = 'ok';
  const position = structuredClone(tier);
  const store = {
    get: <T>(key: string) => structuredClone(rows.get(key)) as T | undefined,
    set: (key: string, value: unknown) => { rows.set(key, structuredClone(value)); },
    liveBots: () => wallet === '0' ? [] : [{...position,price,priceUpdatedAt:new Date(now).toISOString()}],
    telegramTrades: {
      pending: () => [...pending],
      finish: (id: number) => { pending.splice(pending.findIndex(row => row.id === id), 1); },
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
    const body = JSON.parse(String(options?.body));
    assert.equal(body.chat_id, input.chatId);
    messages.push(body.text);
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
  return { rows, messages, history, pending, alerts, create, removeEth: () => { includeEth = false; },
    setPrice: (value: string) => { price = value; },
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

test('an eligible Spot buy and a full sale each produce one notification', async () => {
  const f = setup();
  f.alerts.save(input);
  f.pending.push({id:1,at:0,symbol:'ETHUSDT',orderId:10,side:'BUY',amount:'100'});
  await f.alerts.tick();
  assert.match(f.messages[0], /ETH · Compra confirmada/);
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
  } finally { await http.close(); }
});
