import { join, resolve } from 'node:path';
import { Store } from './store';
import { Vault } from './security';
import { Runtime } from './runtime';
import { Binance } from './binance';
import { ActivationQueue } from './activation-queue';
import { ActivationOperations } from './activation-operations';
import { AfterSaleStarts } from './after-sale';
import { acquireEngineInstanceLock, type EngineInstanceLock } from './engine-instance-lock';
import {
  authorizeEngineCommand, createEngineActivationRunner, createEngineCommandHandlers, updatePolicyWithVerifiedApproval,
} from './engine-commands';
import {
  PrivateEngineWorker, engineScopeSchema, type EngineScope,
} from './worker-access';
import { createEngineReadHandlers } from './engine-read-handlers';
import type { Credentials } from './security';

// Private engine process. It owns persistent data/keys and only answers signed,
// typed commands received through the authenticated IPC boundary.
// M46: unique ownership is acquired BEFORE opening the store/runtime or
// starting any timer; a second process on the same installation + operational
// database exits here, before its timers exist.

const secret = process.env.SPOT_ENGINE_CHANNEL_SECRET ?? '';
let scope: EngineScope;
try {
  if (secret.length < 16) throw new Error('Falta el secreto del canal del motor (SPOT_ENGINE_CHANNEL_SECRET).');
  scope = engineScopeSchema.parse(JSON.parse(process.env.SPOT_ENGINE_SCOPE_JSON ?? '{}'));
} catch (error) {
  console.error(`Motor privado no iniciado: ${error instanceof Error ? error.message : 'configuración inválida'}`);
  process.exit(1);
}
const dataDirectory = process.env.SPOT_ENGINE_DATA_DIR ? resolve(process.env.SPOT_ENGINE_DATA_DIR) : undefined;

let instanceLock: EngineInstanceLock | undefined;
const lockPath = process.env.SPOT_ENGINE_INSTANCE_LOCK_PATH
  ?? (dataDirectory ? join(dataDirectory, 'engine-instance.sqlite') : undefined);
if (lockPath) {
  try {
    instanceLock = acquireEngineInstanceLock({
      lockPath,
      installationId: process.env.SPOT_ENGINE_INSTALLATION_ID ?? (dataDirectory ?? process.cwd()),
      operationalDatabasePath: dataDirectory ? join(dataDirectory, 'spot.sqlite') : ':memory:',
      profileId: scope.profileId,
      accountIds: [scope.accountId],
    });
  } catch (error) {
    console.error(`Motor privado no iniciado: ${error instanceof Error ? error.message : 'instancia única no disponible'}`);
    process.exit(1);
  }
}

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

let activationQueue!: ActivationQueue;
const activationRunner = createEngineActivationRunner({ store, runtime, queue: () => activationQueue });
activationQueue = new ActivationQueue(store, activationRunner);
const activationOperations = new ActivationOperations(store, activationQueue);
const afterSaleStarts = new AfterSaleStarts(
  store, activationQueue,
  (preset, source) => runtime.get(preset.environment).watchManualSale({
    symbol: preset.config.symbol, buyOrderId: source.buyOrderId,
    existingExitId: source.exitOrderId, acceptExistingQuantity: source.acceptExistingQuantity,
  }),
  undefined, environment => runtime.profileFor(environment),
);
activationQueue.start();
const afterSaleTimer = setInterval(() => afterSaleStarts.tick(), 1000);

const engine = new PrivateEngineWorker({
  secret,
  scope,
  // policy.update authorization is re-verified in its handler over the exact
  // limits (a web boolean alone never elevates); see authorizeEngineCommand.
  authorize: command => authorizeEngineCommand(command, scope),
  handlers: {
    ...createEngineReadHandlers({ store, runtime, scope }),
    ...createEngineCommandHandlers({ store, runtime, scope, activationQueue, activationOperations, afterSaleStarts }),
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
    updatePolicy: async command => updatePolicyWithVerifiedApproval(store, command),
  },
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(afterSaleTimer);
  try { activationQueue.stop(); } catch { /* best effort */ }
  try { runtime.stop(); } finally {
    try { store.close(); } catch { /* already closed */ }
    // Released only after the coordinated close finished (M46 point 1).
    try { instanceLock?.release(); } catch { /* process is exiting anyway */ }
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
