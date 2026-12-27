import { join, resolve } from 'node:path';
import { Store } from './store';
import { Vault } from './security';
import { Runtime } from './runtime';
import { Demo } from './demo';
import { Binance } from './binance';
import { PrivateEngineWorker, engineScopeSchema, type EngineScope } from './worker-access';
import { updateTradingPolicy } from './trading-policy';
import type { Credentials } from './security';

// Private engine process. It owns persistent data/keys and only answers signed,
// typed commands received through the authenticated IPC boundary.

const secret = process.env.SPOT_ENGINE_CHANNEL_SECRET ?? '';
const scope: EngineScope = engineScopeSchema.parse(JSON.parse(process.env.SPOT_ENGINE_SCOPE_JSON ?? '{}'));
const dataDirectory = process.env.SPOT_ENGINE_DATA_DIR ? resolve(process.env.SPOT_ENGINE_DATA_DIR) : undefined;

const store = new Store(dataDirectory ? join(dataDirectory, 'spot.sqlite') : ':memory:');
const memoryVault: Pick<Vault, 'encrypt' | 'decrypt' | 'encryptText' | 'decryptText'> = {
  encrypt: value => Buffer.from(JSON.stringify(value)).toString('base64'),
  decrypt: value => JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as Credentials,
  encryptText: value => Buffer.from(value, 'utf8').toString('base64'),
  decryptText: value => Buffer.from(value, 'base64').toString('utf8'),
};
const vault = dataDirectory ? new Vault(dataDirectory) : memoryVault;
const runtime = new Runtime(store, vault, credentials =>
  new Binance(credentials, undefined, undefined, {
    keyPolicy: process.env.SPOT_ACCESS_MODE === 'vps' ? 'vps-real-strict' : 'standard',
  }));
runtime.start();

const engine = new PrivateEngineWorker({
  secret,
  scope,
  authorize: command => command.scope.profileId === scope.profileId &&
    command.scope.environment === scope.environment &&
    command.scope.accountId === scope.accountId &&
    command.scope.credentialVersion === scope.credentialVersion,
  handlers: {
    status: () => ({
      ready: true,
      environment: scope.environment,
      profileId: scope.profileId,
      activeBots: store.liveBots().filter(bot => bot.environment === scope.environment).length,
    }),
    createEntry: async command => {
      if (command.scope.environment !== scope.environment) throw new Error('Entorno fuera de alcance');
      return runtime.get(command.scope.environment).create(command.config, command.requestId, command.presetId);
    },
    cancelBot: async command => runtime.botEngine(command.botId).cancel(command.botId),
    reconcile: async command => {
      await runtime.get(command.scope.environment).reconcile(command.botId);
      return { reconciled: true };
    },
    updatePolicy: async command => updateTradingPolicy(
      store,
      { maxOrderUsdt: command.maxOrderUsdt, maxExposureUsdt: command.maxExposureUsdt },
      { confirmedByPasskey: true, actorUserId: command.actor.userId },
    ),
  },
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try { runtime.stop(); } finally {
    try { store.close(); } catch { /* already closed */ }
  }
  process.exit(0);
}

process.on('message', async raw => {
  if (typeof raw !== 'string') return;
  const response = await engine.handle(raw);
  if (typeof process.send === 'function') process.send(response);
});
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
process.on('disconnect', () => void shutdown());
if (typeof process.send === 'function') process.send({ ready: true });
