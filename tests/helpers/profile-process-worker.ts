import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../server/store';
import { migrateProfileIdentity, personalAccountFor } from '../../server/profile-identity';
import type { Bot, Order } from '../../shared/types';

const [directory, profileId, profileName, botId, pnl, readyFile, startFile] = process.argv.slice(2);
if (!directory || !profileId || !profileName || !botId || !pnl || !readyFile || !startFile) {
  throw new Error('Argumentos insuficientes para el proceso de perfil');
}
const config = {
  symbol: 'BTCUSDT', capitalMode: 'amount' as const, capital: 50, reservePercent: 0,
  entryTrailingPercent: 1, activationMode: 'none' as const, activationValue: 0,
  exitMode: 'trailing' as const, exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};
const store = new Store(join(directory, 'spot.sqlite'));
try {
  migrateProfileIdentity(store, { profileId, profileName });
  const scope = personalAccountFor(store.db, 'real')!.ledgerScope;
  writeFileSync(readyFile, 'ready', 'utf8');
  const deadline = Date.now() + 10_000;
  while (!existsSync(startFile)) {
    if (Date.now() > deadline) throw new Error('Tiempo de espera agotado para la barrera de procesos');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const order = (orderId: number, quoteQty: string): Order => ({
    symbol: 'BTCUSDT', orderId, clientOrderId: 'same-client', side: 'BUY', type: 'STOP_LOSS',
    status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: quoteQty,
    time: Date.parse('2026-12-10T15:00:00.000Z'),
  });
  const bot: Bot = {
    id: botId, environment: 'real', config, status: 'COMPLETED', capitalReserved: '50',
    entryClientId: 'same-client', exitClientId: 'same-sell', entrySubmitted: true, exitSubmitted: true,
    tradingDisabled: true, buyCost: '100', realizedPnl: pnl, realizedPercent: pnl,
    createdAt: '2026-12-10T15:00:00.000Z', updatedAt: '2026-12-10T15:00:00.000Z', finishedAt: '2026-12-10T15:00:00.000Z',
  };
  store.attributeBot(bot.id, scope);
  store.save(bot, 'ROBOT_CREATED');
  store.order('real', order(900, pnl), scope);
  store.fills('real', 'BTCUSDT', [{ id: 555, orderId: 900, price: '100', qty: '1', quoteQty: pnl, commission: '0', commissionAsset: 'USDT', time: 1 }], scope);
  store.confirmBuyReport('real', order(900, pnl), scope);
  const result = {
    profileId,
    scope,
    botPnl: store.bot(botId).realizedPnl,
    fillQuoteQty: store.orderFills('real', 'BTCUSDT', 900, scope)[0]?.quoteQty,
    reportQuoteQty: store.buyReport('real', 'same-client', scope)?.cummulativeQuoteQty,
    totalBots: store.bots().length,
  };
  process.stdout.write(JSON.stringify(result) + '\n');
} finally {
  store.close();
}
