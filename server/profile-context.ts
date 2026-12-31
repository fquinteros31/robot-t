import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app';
import { Backups } from './backups';
import { BacktestHistoryCache } from './backtest-history-cache';
import { OptimizationJobs } from './backtest-optimization';
import { BacktestWorkQueue } from './backtest-work';
import { OptimizationFiles } from './optimization-files';
import { BStocksReader } from './bstocks';
import type { Gateway } from './binance';
import { diagnostics } from './diagnostics';
import { ProbabilityReader } from './probability';
import type { Runtime } from './runtime';
import { RuntimeHealth } from './runtime-health';
import type { Credentials, Vault } from './security';
import type { Store } from './store';
import { BackgroundGate } from './trading-priority';
import { ServiceLifecycle } from './service-drain';
import { TelegramAlerts } from './telegram-alerts';
import { publicIpReader } from './public-ip';
import { UnprotectedSpotReader } from './unprotected-spot';
import { CredentialRotation, type CredentialApprovalVerifier } from './credential-rotation';
import type { AccessMode } from './access-mode';
import type { AuthService } from './auth';
import { ActionApproval, type WebAuthnAdapter } from './action-approval';
import { ProductionStartupGate, type ProductionReadinessReport } from './production-config';
import type { AccountClaimGuard } from './account-registry';
import type { EngineSendClient } from './engine-read';
import type { EngineScope } from './worker-access';
import { SnapshotJobs } from './snapshot-jobs';
import { OpportunityJobs } from './opportunity-jobs';
import { publicAdmissionState } from './entry-pause';
import type { Environment } from '../shared/types';

export interface ProfileContextOptions {
  sharedQueue?: BacktestWorkQueue;
  sharedPriority?: () => ReturnType<Runtime['priority']>;
  configureStore?: (store:Store)=>void;
  profileId: string;
  allowedOrigins: readonly string[];
  openStore: () => Store;
  createRuntime: (store: Store) => Runtime;
  credentialGateway: (credentials: Credentials) => Gateway;
  backupDirectory: string;
  historyDirectory?: string;
  optimizationDirectory: string;
  staticDirectory?: string;
  request: typeof fetch;
  readPublicIp?: ReturnType<typeof publicIpReader>;
  backgroundTasks?: boolean;
  openTelegramVault?: () => Pick<Vault, 'encryptText' | 'decryptText'>;
  verifyCredentialChange?: CredentialApprovalVerifier;
  accountGuard?: AccountClaimGuard;
  lifecycle?: ServiceLifecycle;
  accessMode?: AccessMode;
  auth?: AuthService;
  webauthn?: WebAuthnAdapter;
  approvalNow?: () => number;
  startupGate?: { evaluate: () => Promise<ProductionReadinessReport> | ProductionReadinessReport; lockReason?: string };
  onShutdown?: () => Promise<void>;
  onCoordinatedShutdown?: () => void;
  separatedMode?: boolean;
  privateEngineClient?: EngineSendClient;
  resolveEngineScope?: (environment: Environment) => EngineScope;
}

export interface ProfileContext {
  profileId: string;
  store: Store;
  runtime: Runtime;
  health: RuntimeHealth;
  lifecycle: ServiceLifecycle;
  activationQueue: Awaited<ReturnType<typeof createApp>>['activationQueue'];
  afterSaleStarts: Awaited<ReturnType<typeof createApp>>['afterSaleStarts'];
  optimizationJobs: OptimizationJobs;
  snapshotJobs: SnapshotJobs;
  app: Awaited<ReturnType<typeof createApp>>['app'];
  startupGate?: ProductionStartupGate;
  startupReport?: ProductionReadinessReport;
  dispose(): void;
  stop(): Promise<void>;
  close(): void;
}

export async function createProfileContext(options: ProfileContextOptions): Promise<ProfileContext> {
  mkdirSync(options.optimizationDirectory, { recursive: true });
  const store = options.openStore();
  let runtime:Runtime;
  try{
    options.configureStore?.(store);
    runtime=options.createRuntime(store);
  }catch(error){store.close();throw error;}
  if (options.accountGuard) runtime.setAccountGuard(options.accountGuard, options.profileId);
  const lifecycle = options.lifecycle ?? new ServiceLifecycle({ controlToken: process.env.SPOT_CONTROL_TOKEN });
  runtime.attachLifecycle(lifecycle);
  const health = new RuntimeHealth();
  let stopping = false;
  const backgroundGate = new BackgroundGate(() => {
    const own=runtime.priority();
    return own.paused?own:options.sharedPriority?.()??own;
  }, 100, state => diagnostics.log('info', 'TRADING_PRIORITY_CHANGED', { ...state, profileId: options.profileId }));
  const unprotectedSpot = new UnprotectedSpotReader(
    () => !stopping && backgroundGate.allowed(),
    Date.now,
    () => store.liveBots().filter(bot => store.profileVisible(bot.id, runtime.profileFor(bot.environment))),
  );
  const telegram = options.openTelegramVault && new TelegramAlerts(
    store,
    options.openTelegramVault(),
    () => store.get('credentials-real') ? runtime.get('real').gateway : undefined,
    () => !stopping && backgroundGate.allowed(),
    options.request,
    unprotectedSpot,
  );
  const backups = new Backups(options.backupDirectory, backgroundGate.allowed);
  const bstocksReader = new BStocksReader(store, backgroundGate.allowed, options.request);
  const probabilityReader = new ProbabilityReader(store, options.request, backgroundGate.allowed);
  const historyCache = new BacktestHistoryCache(options.historyDirectory);
  const optimizationJobs = new OptimizationJobs(options.request, historyCache, backgroundGate.wait, options.optimizationDirectory,options.sharedQueue);
  const backtestQueue = options.sharedQueue??new BacktestWorkQueue();
  const reportDirectory = join(options.backupDirectory, 'informes-mercado');
  const snapshotJobs = new SnapshotJobs({
    request: options.request,
    backgroundGate,
    backtestQueue,
    reportDirectory,
    profileId: options.profileId,
  });
  const opportunityJobs = new OpportunityJobs({reportDirectory, queue: backtestQueue,
    snapshots: snapshotJobs, request: options.request, gate: backgroundGate,
    entryBlocked: () => {
      const state = publicAdmissionState(store);
      return state.admitted ? undefined : state.reason ?? 'La instalación tiene bloqueadas las nuevas entradas.';
    }});
  await OptimizationFiles.cleanupOrphans(options.optimizationDirectory).catch(() => {});
  const credentialRotation = new CredentialRotation({
    store,
    runtime,
    createGateway: options.credentialGateway,
    verifyApproval: options.verifyCredentialChange,
    accountRegistry: options.accountGuard,
    registryProfileId: options.profileId,
  });
  const actionApproval = new ActionApproval({ store, webauthn: options.webauthn, now: options.approvalNow });
  const createdApp = createApp({
    store,
    runtime,
    health,
    backups,
    backgroundGate,
    bstocksReader,
    probabilityReader,
    historyCache,
    reportDirectory,
    snapshotJobs,
    opportunityJobs,
    optimizationJobs,
    backtestQueue,
    request: options.request,
    credentialGateway: options.credentialGateway,
    allowedOrigins: options.allowedOrigins,
    staticDirectory: options.staticDirectory,
    lifecycle,
    telegram,
    unprotectedSpot,
    credentialRotation,
    accessMode: options.accessMode,
    auth: options.auth,
    registryProfileId: options.profileId,
    actionApproval,
    onShutdown: options.onShutdown,
    separatedMode: options.separatedMode,
    privateEngineClient: options.privateEngineClient,
    resolveEngineScope: options.resolveEngineScope,
  });
  const { app, activationQueue, afterSaleStarts } = createdApp;
  const startupGate = options.startupGate
    ? new ProductionStartupGate({ store, runtime, activationQueue, evaluate: options.startupGate.evaluate, lockReason: options.startupGate.lockReason })
    : undefined;
  const startupReport = startupGate ? await startupGate.start() : undefined;

  const timers: ReturnType<typeof setInterval>[] = [];
  const refreshes = new Set<Promise<void>>();
  const every = (interval: number, name: string, refresh: () => Promise<void>) => {
    let active = false;
    const tick = () => {
      if (stopping || active) return;
      active = true;
      const job = Promise.resolve().then(refresh).catch(error => diagnostics.log('error', name, { profileId: options.profileId }, error))
        .finally(() => { active = false; refreshes.delete(job); });
      refreshes.add(job);
    };
    timers.push(setInterval(tick, interval));
    tick();
  };
  const stop = async () => {
    stopping = true;
    createdApp.dispose?.();
    const stoppingOptimizations = optimizationJobs.stop();
    const stoppingSnapshots = snapshotJobs.stop();
    const stoppingOpportunities = opportunityJobs.stop();
    for (const timer of timers) clearInterval(timer);
    health.stop();
    backgroundGate.stop();
    if(!options.sharedQueue)backtestQueue.stop();
    activationQueue.stop();
    runtime.stop();
    const idle = await lifecycle.waitIdle(5000);
    await Promise.allSettled([...refreshes, stoppingOptimizations, stoppingSnapshots, stoppingOpportunities, backups.stop()]);
    if (!idle) throw new Error('El cierre coordinado agotó la espera con operaciones críticas en curso; no se cerró SQLite.');
  };

  if (options.backgroundTasks !== false) {
    health.start();
    runtime.start();
    backups.start();
    afterSaleStarts.tick();
    timers.push(setInterval(() => afterSaleStarts.tick(), 1000));
    every(60_000, 'BSTOCKS_REFRESH_FAILED', async () => { await bstocksReader.refresh(); });
    every(15_000, 'PROBABILITY_REFRESH_FAILED', () => probabilityReader.refresh(store.presets().filter(preset => !preset.config.loop).map(preset => preset.config.symbol)));
    if (telegram) {
      const readIp=options.readPublicIp??publicIpReader(options.request);
      every(60_000, 'PUBLIC_IP_CHECK_FAILED', () => telegram.checkPublicIp(readIp));
      for(const env of ['real','testnet'] as const){
        every(60_000,'BINANCE_CONNECTION_CHECK_FAILED',()=>telegram.checkConnection(
          ()=>!stopping&&store.get('credentials-'+env)?runtime.get(env).gateway:undefined,readIp,
        ));
      }
      every(60_000, 'TELEGRAM_ALERT_REFRESH_FAILED', () => telegram.tick());
    }
  }
  activationQueue.start();

  return {
    profileId: options.profileId,
    store,
    runtime,
    health,
    lifecycle,
    activationQueue,
    afterSaleStarts,
    optimizationJobs,
    snapshotJobs,
    app,
    startupGate,
    startupReport,
    dispose: () => { createdApp.dispose?.(); void snapshotJobs.stop(); void opportunityJobs.stop(); },
    stop,
    close: () => store.close(),
  };
}
