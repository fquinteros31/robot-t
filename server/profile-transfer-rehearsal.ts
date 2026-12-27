import { randomUUID } from 'node:crypto';
import { Store } from './store';
import { Vault, type VaultKeyring, type VaultKeyProvider } from './security';
import {
  migrateProfileIdentity,
  personalAccountFor,
  personalProfileRecord,
} from './profile-identity';
import { ActionApproval } from './action-approval';
import { Demo } from './demo';
import { Engine } from './engine';
import { entryPauseState, setEntryPause } from './entry-pause';
import { updateTradingPolicy } from './trading-policy';
import { STOP_PROFILES_KEY } from '../shared/stop-protection';
import {
  PROFILE_TRANSFER_VERSION,
  ProfileTransferError,
  decryptProfileTransfer,
  exportProfileTransfer,
  importProfileTransfer,
  prepareSourceForTransfer,
  rollbackAfterOperation,
  rollbackBeforeOperation,
  type ProfileTransferCounts,
  type ProfileTransferPayload,
} from './profile-transfer';
import type { ExecutionReport } from './execution-report';
import type { Bot, BotConfig, Fill, Order, RobotPreset } from '../shared/types';

function memoryKeyProvider(): VaultKeyProvider {
  let keyring: VaultKeyring | undefined;
  const clone = (value: VaultKeyring | undefined): VaultKeyring | undefined => value ? {
    active: value.active,
    versions: value.versions.map(entry => ({ ...entry, key: Buffer.from(entry.key) })),
  } : undefined;
  return {
    load: () => clone(keyring),
    save: value => { keyring = clone(value); },
  };
}

export interface TransferRehearsalReport {
  ok: boolean;
  generatedAt: string;
  rehearsalVersion: 1;
  transfer: {
    format: string;
    version: number;
    counts: ProfileTransferCounts;
    excluded: {
      credentials: boolean;
      telegram: boolean;
      proposals: number;
      pendingApprovals: number;
      pendingQueue: number;
      pendingAlerts: number;
      unattributedBots: number;
    };
    packageBytes: number;
  };
  steps: Array<{ step: number; name: string; ok: boolean; detail: string }>;
  rejections: Array<{ case: 'tampered' | 'different-account' | 'future-version' | 'source-operating'; rejected: boolean; code: string }>;
  rollbacks: {
    beforeOperation: { ok: boolean; destinationLocked: boolean; destinationStopped: boolean; sourceResumed: boolean };
    afterOperation: { ok: boolean; destinationLocked: boolean; destinationStopped: boolean; credentialVerified: boolean; sourceResumed: boolean; reconciledBots: number; reconciledOrders: number };
  };
  security: {
    credentialsIncluded: boolean;
    telegramIncluded: boolean;
    proposalsIncluded: boolean;
    pendingApprovalsIncluded: boolean;
    activationQueueIncluded: boolean;
    sessionsIncluded: boolean;
    secretsInReport: boolean;
  };
}

const rehearsalConfig: BotConfig = {
  symbol: 'BTCUSDT', capitalMode: 'amount', capital: 50, reservePercent: 0,
  entryTrailingPercent: 1, activationMode: 'none', activationValue: 0,
  exitMode: 'stop', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
};

function seedSourceStore(store: Store, sourceVault: Vault, sourceSecrets: {
  apiKey: string; apiSecret: string; telegramToken: string; chatId: string; proposalId: string; approvalId: string;
}, now: number) {
  migrateProfileIdentity(store, { profileName: 'Personal' });
  const profile = personalProfileRecord(store.db)!;
  const real = personalAccountFor(store.db, 'real')!;
  const testnet = personalAccountFor(store.db, 'testnet')!;
  store.db.prepare('UPDATE trading_accounts SET verified_uid_ciphertext=?, credential_version=? WHERE account_id=?')
    .run(sourceVault.encryptText('9007199254740993'), 2, real.accountId);
  store.db.prepare('UPDATE trading_accounts SET verified_uid_ciphertext=?, credential_version=? WHERE account_id=?')
    .run(sourceVault.encryptText('9007199254740995'), 1, testnet.accountId);
  store.set('credentials-real', sourceVault.encrypt({ environment: 'real', apiKey: sourceSecrets.apiKey, apiSecret: sourceSecrets.apiSecret }));
  store.set('credentials-testnet', sourceVault.encrypt({ environment: 'testnet', apiKey: sourceSecrets.apiKey, apiSecret: sourceSecrets.apiSecret }));
  const destination = sourceVault.encryptText(JSON.stringify({ token: sourceSecrets.telegramToken, chatId: sourceSecrets.chatId }));
  store.set('telegram-price-alerts', { stepPercent: 3, revision: randomUUID(), levelsId: randomUUID(), destination });
  store.set('telegram-pairing-challenge', { id: randomUUID(), destination, codeHash: '0'.repeat(64), expiresAt: now + 60_000, attempts: 0 });
  store.set('credential-rotation-proposals', [{
    proposalId: sourceSecrets.proposalId, profileId: profile.profileId, accountId: real.accountId,
    environment: 'real', intent: 'replace', credentialVersion: 2, accountLabel: 'Binance Real · UID ••••0993',
    candidateCiphertext: sourceVault.encryptText(JSON.stringify({ environment: 'real', apiKey: sourceSecrets.apiKey, apiSecret: sourceSecrets.apiSecret })),
    uidCiphertext: sourceVault.encryptText('9007199254740993'), createdAt: now, expiresAt: now + 120_000,
  }]);
  new ActionApproval({ store, now: () => now });
  store.db.prepare(`INSERT INTO action_approvals(approval_id,session_id,user_id,profile_id,account_id,environment,credential_version,
    action,digest,snapshot,summary,challenge,origin,rp_id,status,attempts,created_at,expires_at,confirmed_at,receipt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    sourceSecrets.approvalId, 'screen-source', 'owner-source', profile.profileId, real.accountId, 'real', 2,
    'POST /api/activations', 'digest-rehearsal', '{}', '{}', 'challenge-rehearsal', 'https://panel.example.test', 'panel.example.test',
    'pending', 0, now, now + 120_000, null, null,
  );

  const preset: RobotPreset = {
    id: randomUUID(), identity: 'normal|BTCUSDT|demo', revision: 0, sortOrder: 1, environment: 'demo',
    config: { ...rehearsalConfig },
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  store.savePreset(preset);
  store.set(STOP_PROFILES_KEY, [{ id: randomUUID(), name: 'Perfil de ensayo', tiers: [{ rise: 2, mode: 'stop', gain: 1 }, ...Array(24).fill(null)] }]);
  updateTradingPolicy(store, { maxOrderUsdt: 1000, maxExposureUsdt: 5000 }, { actorUserId: 'rehearsal', now });

  const orderId = 990001;
  const buyOrder: Order = {
    symbol: 'BTCUSDT', orderId, clientOrderId: `rehearsal-buy-${orderId}`, side: 'BUY', type: 'STOP_LOSS',
    status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '50',
    time: now - 120_000,
  };
  const sellOrder: Order = {
    ...buyOrder, orderId: orderId + 1, clientOrderId: `rehearsal-sell-${orderId + 1}`, side: 'SELL', cummulativeQuoteQty: '51', time: now - 60_000,
  };
  const bot: Bot = {
    id: randomUUID(), presetId: preset.id, environment: 'real', config: { ...rehearsalConfig },
    status: 'COMPLETED', capitalReserved: '50', entryClientId: buyOrder.clientOrderId, exitClientId: sellOrder.clientOrderId,
    entrySubmitted: true, exitSubmitted: true, tradingDisabled: true, buyCost: '50', buyQty: '1', sellableQty: '1',
    realizedPnl: '1', realizedPercent: '2', entryOrder: buyOrder, exitOrder: sellOrder,
    createdAt: new Date(now - 180_000).toISOString(), updatedAt: new Date(now - 60_000).toISOString(), finishedAt: new Date(now - 60_000).toISOString(),
  };
  store.attributeBot(bot.id, real.ledgerScope);
  store.save(bot, 'SELL_FILLED_COMPLETED');
  // An old unattributed row stays isolated in the PC and is never exported to the destination.
  store.db.prepare('INSERT INTO bots(id,data) VALUES(?,?)').run('legacy-unattributed-row', JSON.stringify({
    ...bot, id: 'legacy-unattributed-row', presetId: undefined,
    entryClientId: 'legacy-unattributed-buy', exitClientId: 'legacy-unattributed-sell',
    entryOrder: undefined, exitOrder: undefined,
  }));
  store.order('real', buyOrder, real.ledgerScope);
  store.order('real', sellOrder, real.ledgerScope);
  const buyFill: Fill = { id: 991001, orderId: buyOrder.orderId, price: '50', qty: '1', quoteQty: '50', commission: '0.001', commissionAsset: 'USDT', time: buyOrder.time! };
  const sellFill: Fill = { id: 991002, orderId: sellOrder.orderId, price: '51', qty: '1', quoteQty: '51', commission: '0.001', commissionAsset: 'USDT', time: sellOrder.time! };
  store.fills('real', 'BTCUSDT', [buyFill, sellFill], real.ledgerScope);
  store.confirmBuyReport('real', buyOrder, real.ledgerScope);
  const report = (order: Order, fill: Fill): ExecutionReport => ({ order, fill });
  store.manualPnl.connect(real.ledgerScope, 'rehearsal-segment', now - 200_000);
  store.manualPnl.record(real.ledgerScope, 'rehearsal-segment', report(buyOrder, buyFill));
  store.manualPnl.record(real.ledgerScope, 'rehearsal-segment', report(sellOrder, sellFill));
  store.manualPnl.disconnect(real.ledgerScope, 'rehearsal-segment', now - 30_000, 'engine-stop');
  store.manualPnl.markManaged('real', buyOrder, real.ledgerScope);
  return { profile, real, testnet, preset, bot, sourceSecrets };
}

function failedCode(error: unknown) {
  return error instanceof ProfileTransferError ? error.code : 'UNEXPECTED_ERROR';
}

export async function runSimulatedTransferRehearsal(options: { now?: number } = {}): Promise<TransferRehearsalReport> {
  const now = options.now ?? Date.parse('2026-12-27T12:00:00Z');
  const sourceSecrets = {
    apiKey: 'RehearsalApiKeyOnly0000001', apiSecret: 'RehearsalApiSecretOnly01',
    telegramToken: '123456789:' + 'r'.repeat(35), chatId: '-100123456789',
    proposalId: randomUUID(), approvalId: randomUUID(),
  };
  const sourceProvider = memoryKeyProvider();
  const destinationProvider = memoryKeyProvider();
  const transferProvider = memoryKeyProvider();
  const sourceVault = new Vault('', { keyProvider: sourceProvider, scope: 'profile:source' });
  const destinationVault = new Vault('', { keyProvider: destinationProvider, scope: 'profile:destination' });
  const transferCipher = new Vault('', { keyProvider: transferProvider, scope: 'transfer-rehearsal' });
  const source = new Store(':memory:');
  const destinations: Store[] = [];
  try {
    const seeded = seedSourceStore(source, sourceVault, sourceSecrets, now);
    const steps: TransferRehearsalReport['steps'] = [];

    // Step 1: verified copy, migration and reconciliation before changing anything.
    const countsBefore = source.db.prepare('SELECT COUNT(*) AS n FROM bots b JOIN bot_profiles p ON p.bot_id=b.id').get() as { n: number };
    if (countsBefore.n !== 1) throw new ProfileTransferError('SOURCE_COUNTS_INVALID', 'La copia de origen no contiene el histórico esperado.');
    steps.push({ step: 1, name: 'Copia verificada y migración en el PC', ok: true, detail: `Perfil ${seeded.profile.name} migrado; ${countsBefore.n} ejecución histórica atribuida.` });

    // An unquiesced export must be rejected by the destination as an operating origin.
    const operatingExport = exportProfileTransfer(source, { cipher: transferCipher, unsealText: value => sourceVault.decryptText(value), now });
    const operatingTarget = new Store(':memory:'); destinations.push(operatingTarget);
    let operatingCode = '';
    try {
      importProfileTransfer(operatingTarget, operatingExport.package, { cipher: transferCipher, sealText: value => destinationVault.encryptText(value), destinationUids: { real: '9007199254740993', testnet: '9007199254740995' }, now });
    } catch (error) { operatingCode = failedCode(error); }

    // Step 2: lock entries, stop the source engine and export the immutable encrypted copy.
    let sourceEngineStopped = false;
    const prepared = await prepareSourceForTransfer(source, { stopEngine: () => { sourceEngineStopped = true; }, now });
    const exported = exportProfileTransfer(source, { cipher: transferCipher, unsealText: value => sourceVault.decryptText(value), now });
    const payload = decryptProfileTransfer(exported.package, transferCipher);
    steps.push({ step: 2, name: 'Conciliación y detención del origen', ok: sourceEngineStopped && !payload.source.operating, detail: `Entradas bloqueadas y exportación cifrada preparada (${exported.summary.packageBytes} bytes).` });

    const serializedPackage = JSON.stringify(payload);
    const excludedSecrets = {
      credentialsIncluded: serializedPackage.includes(sourceSecrets.apiKey) || serializedPackage.includes(sourceSecrets.apiSecret),
      telegramIncluded: serializedPackage.includes(sourceSecrets.telegramToken) || serializedPackage.includes(sourceSecrets.chatId),
      proposalsIncluded: serializedPackage.includes(sourceSecrets.proposalId) || serializedPackage.includes('credential-rotation-proposals'),
      pendingApprovalsIncluded: serializedPackage.includes(sourceSecrets.approvalId) || serializedPackage.includes('action_approvals'),
      activationQueueIncluded: serializedPackage.includes('activation-queue'),
      sessionsIncluded: serializedPackage.includes('__Host-spot_session') || serializedPackage.includes('screen-source'),
    };
    if (Object.values(excludedSecrets).some(Boolean)) throw new ProfileTransferError('TRANSFER_SECRET_LEAK', 'La exportación contenía secretos o trabajo pendiente.');

    // Rejections at the destination: tampering, another account and future version.
    const rejections: TransferRehearsalReport['rejections'] = [];
    const tryReject = (label: 'tampered' | 'different-account' | 'future-version', packageText: string, destinationUids: { real: string; testnet: string }) => {
      const target = new Store(':memory:'); destinations.push(target);
      let code = '';
      try { importProfileTransfer(target, packageText, { cipher: transferCipher, sealText: value => destinationVault.encryptText(value), destinationUids, now }); }
      catch (error) { code = failedCode(error); }
      rejections.push({ case: label, rejected: code !== '', code });
    };
    const tamperedEnvelope = JSON.parse(exported.package) as { ciphertext: string };
    tamperedEnvelope.ciphertext = tamperedEnvelope.ciphertext.slice(0, -2) + (tamperedEnvelope.ciphertext.endsWith('AA') ? 'BB' : 'AA');
    tryReject('tampered', JSON.stringify(tamperedEnvelope), { real: '9007199254740993', testnet: '9007199254740995' });
    tryReject('different-account', exported.package, { real: '9007199254740999', testnet: '9007199254740995' });
    const futureEnvelope = JSON.parse(exported.package) as { version: number };
    futureEnvelope.version = PROFILE_TRANSFER_VERSION + 1;
    tryReject('future-version', JSON.stringify(futureEnvelope), { real: '9007199254740993', testnet: '9007199254740995' });
    rejections.push({ case: 'source-operating', rejected: operatingCode === 'SOURCE_STILL_OPERATING', code: operatingCode });

    // Step 3: destination is new, compares the dedicated Binance UID and remains locked.
    const destinationA = new Store(':memory:'); destinations.push(destinationA);
    const importedA = importProfileTransfer(destinationA, exported.package, {
      cipher: transferCipher, sealText: value => destinationVault.encryptText(value),
      destinationUids: { real: '9007199254740993', testnet: '9007199254740995' }, now,
    });
    const destinationCounts = destinationA.db.prepare('SELECT COUNT(*) AS n FROM bots').get() as { n: number };
    if (destinationCounts.n !== exported.summary.counts.bots || !entryPauseState(destinationA).paused) {
      throw new ProfileTransferError('DESTINATION_PREPARATION_FAILED', 'El destino no conservó los recuentos o no quedó bloqueado.');
    }
    steps.push({ step: 3, name: 'Destino nuevo y comparación de UID', ok: true, detail: `Recuentos coincidentes; motor bloqueado; cuenta Real verificada como ${seeded.real.accountId}; versión de credencial ${importedA.credentialVersions.real}.` });

    // Step 4 rolled-back branch: failure before operating returns to the source.
    let destinationAStopped = false;
    const stoppedBeforeOperation = await rollbackBeforeOperation({
      source, destination: destinationA, payload,
      stopDestination: () => { destinationAStopped = true; },
      resumeSource: () => {}, now,
    });
    const beforeOk = stoppedBeforeOperation.rolledBack && entryPauseState(destinationA).paused &&
      entryPauseState(destinationA).paused && entryPauseState(source).paused === false;
    steps.push({ step: 4, name: 'Cambio y bloqueo del destino', ok: beforeOk, detail: 'Traslado aceptado solo con origen detenido; destino bloqueado; reversión antes de operar verificada.' });

    // Step 5: prepare a second destination, operate with a simulated Demo order and roll back after operation.
    await prepareSourceForTransfer(source, { stopEngine: () => {}, now: now + 1_000 });
    const exportedB = exportProfileTransfer(source, { cipher: transferCipher, unsealText: value => sourceVault.decryptText(value), now: now + 1_000 });
    const destinationB = new Store(':memory:'); destinations.push(destinationB);
    importProfileTransfer(destinationB, exportedB.package, {
      cipher: transferCipher, sealText: value => destinationVault.encryptText(value),
      destinationUids: { real: '9007199254740993', testnet: '9007199254740995' }, now: now + 1_000,
    });
    setEntryPause(destinationB, false, { by: 'rehearsal-operator', now: now + 2_000 });
    const demo = new Demo(destinationB);
    const engine = new Engine(destinationB, demo, () => now + 2_000);
    const operated = await engine.create({ ...rehearsalConfig }, randomUUID());
    await demo.inject(operated.entryClientId, 'filled');
    await engine.reconcile();
    const managed = destinationB.bot(operated.id);
    await demo.inject(managed.exitClientId, 'sell');
    await engine.reconcile();
    const destinationAfterOperation = destinationB.bot(operated.id);
    if (destinationAfterOperation.status !== 'COMPLETED') throw new ProfileTransferError('DESTINATION_OPERATION_FAILED', 'La orden simulada del destino no completó su ciclo.');

    let destinationBStopped = false;
    let sourceResumed = false;
    const rollbackB = await rollbackAfterOperation({
      source, destination: destinationB, payload: payload,
      stopDestination: () => { destinationBStopped = true; engine.stop(); },
      verifySourceCredentials: () => true,
      resumeSource: () => { sourceResumed = true; }, now: now + 3_000,
    });
    const sourceHasBot = source.bots().some(bot => bot.id === operated.id && bot.status === 'COMPLETED');
    const sourceOrders = Number((source.db.prepare("SELECT COUNT(*) AS n FROM orders_profile WHERE profile_id='demo'").get() as { n: number }).n);
    const afterOk = rollbackB.rolledBack && rollbackB.destinationLocked && destinationBStopped && entryPauseState(destinationB).paused &&
      !entryPauseState(source).paused && sourceResumed && sourceHasBot && sourceOrders >= 2 && !source.get('activation-queue');
    steps.push({ step: 5, name: 'Reversión después de una orden simulada', ok: afterOk, detail: 'Destino bloqueado y detenido primero; actividad posterior conciliada en el origen; credenciales verificadas y cola antigua no reproducida.' });

    const rejectedAll = rejections.every(item => item.rejected) && rejections.length === 4;
    const report: TransferRehearsalReport = {
      ok: rejectedAll && steps.every(step => step.ok) && !Object.values(excludedSecrets).some(Boolean),
      generatedAt: new Date(now).toISOString(),
      rehearsalVersion: 1,
      transfer: {
        format: exported.summary.format, version: exported.summary.version,
        counts: exported.summary.counts, excluded: exported.summary.excluded, packageBytes: exported.summary.packageBytes,
      },
      steps, rejections,
      rollbacks: {
        beforeOperation: { ok: beforeOk, destinationLocked: entryPauseState(destinationA).paused, destinationStopped: destinationAStopped, sourceResumed: !entryPauseState(source).paused },
        afterOperation: {
          ok: afterOk, destinationLocked: entryPauseState(destinationB).paused, destinationStopped: destinationBStopped,
          credentialVerified: rollbackB.credentialVerified, sourceResumed,
          reconciledBots: rollbackB.reconciled.bots, reconciledOrders: rollbackB.reconciled.orders,
        },
      },
      security: { ...excludedSecrets, secretsInReport: false },
    };
    const reportText = JSON.stringify(report);
    const leaked = [sourceSecrets.apiKey, sourceSecrets.apiSecret, sourceSecrets.telegramToken, sourceSecrets.chatId, sourceSecrets.proposalId, sourceSecrets.approvalId]
      .some(secret => reportText.includes(secret));
    if (leaked) {
      report.security.secretsInReport = true;
      report.ok = false;
    }
    return report;
  } finally {
    for (const destination of destinations) { try { destination.close(); } catch { /* already closed */ } }
    source.close();
  }
}
