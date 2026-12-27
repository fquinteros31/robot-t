import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from './store';
import { canonicalUid, migrateProfileIdentity, personalProfileRecord } from './profile-identity';
import { entriesPaused, entryPauseState, setEntryPause } from './entry-pause';
import { isActiveRun } from '../shared/execution-state';
import type { Bot, RobotPreset } from '../shared/types';

export const PROFILE_TRANSFER_FORMAT = 'robot-t-profile-transfer' as const;
export const PROFILE_TRANSFER_VERSION = 1;
export const TRANSFER_QUIESCENCE_KEY = 'transfer-quiescence';

export const TRANSFER_SAFE_SETTINGS = [
  'stop-protection-profiles',
  'engine-trading-policy',
  'market-opening-time',
  'protection_activity_alerts',
] as const;
export const TRANSFER_EXCLUDED_SETTINGS = [
  'credentials', 'credentials-real', 'credentials-testnet',
  'telegram-price-alerts', 'telegram-pairing-challenge',
  'credential-rotation-proposals', 'activation-queue', 'entry-pause',
  'transfer-quiescence',
] as const;

export class ProfileTransferError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
  }
}

export interface ProfileTransferCipher {
  encryptText(value: string): string;
  decryptText(value: string): string;
}

export interface ProfileTransferCounts {
  presets: number;
  bots: number;
  orders: number;
  fills: number;
  buyReports: number;
  trades: number;
  events: number;
  manualAccounts: number;
  manualFills: number;
  manualManaged: number;
  manualSegments: number;
  protectionActivity: number;
  protectionHistory: number;
}

type TransferValue = string | number | null;
export interface ProfileTransferPayload {
  format: typeof PROFILE_TRANSFER_FORMAT;
  version: number;
  exportedAt: string;
  profile: { profileId: string; name: string; createdAt: string };
  accounts: Array<{
    accountId: string;
    profileId: string;
    environment: 'demo' | 'testnet' | 'real';
    ledgerScope: string;
    verifiedUid: string | null;
    credentialVersion: number;
  }>;
  source: {
    operating: boolean;
    quiescedAt: string | null;
    activeBots: number;
    pendingQueue: number;
  };
  data: {
    presets: RobotPreset[];
    bots: Bot[];
    botProfiles: Array<{ botId: string; profileId: string }>;
    orders: Array<{ profileId: string; environment: string; clientId: string; data: string }>;
    fills: Array<{ profileId: string; environment: string; symbol: string; tradeId: number; data: string }>;
    buyReports: Array<{ profileId: string; environment: string; clientId: string; data: string }>;
    trades: Array<{ botId: string; data: string }>;
    events: Array<{ botId: string | null; kind: string; createdAt: string; receivedAt: string | null; activationId: string | null }>;
    manual: {
      accounts: Array<{ scope: string; since: number }>;
      fills: Array<Record<string, TransferValue>>;
      managed: Array<Record<string, TransferValue>>;
      segments: Array<Record<string, TransferValue>>;
    };
    protection: {
      activity: Array<{ data: string; profileId: string | null }>;
      history: Array<Record<string, TransferValue>>;
    };
    settings: Record<string, unknown>;
  };
  counts: ProfileTransferCounts;
}

export interface ProfileTransferExcluded {
  credentials: boolean;
  telegram: boolean;
  proposals: number;
  pendingApprovals: number;
  pendingQueue: number;
  pendingAlerts: number;
  unattributedBots: number;
}

export interface ProfileTransferSummary {
  format: typeof PROFILE_TRANSFER_FORMAT;
  version: number;
  createdAt: string;
  counts: ProfileTransferCounts;
  excluded: ProfileTransferExcluded;
  sourceOperating: boolean;
  packageBytes: number;
}

const envelopeSchema = z.object({
  format: z.literal(PROFILE_TRANSFER_FORMAT),
  version: z.number().int().positive(),
  algorithm: z.literal('aes-256-gcm'),
  ciphertext: z.string().min(1),
}).strict();

function tableExists(store: Store, table: string) {
  return !!store.db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?").get(table);
}
function countRows(store: Store, sql: string, params: Array<string | number> = []) {
  try { return Number((store.db.prepare(sql).get(...params) as { n: number }).n); } catch { return 0; }
}
function placeholders(count: number) { return Array.from({ length: count }, () => '?').join(','); }

function readExcluded(store: Store, scopes: string[], bots: Bot[]): ProfileTransferExcluded {
  const proposals = store.get<unknown>('credential-rotation-proposals');
  let pendingApprovals = 0;
  if (tableExists(store, 'action_approvals')) pendingApprovals = countRows(store, "SELECT COUNT(*) AS n FROM action_approvals WHERE status='pending'");
  const queue = store.get<Array<{ status?: string }>>('activation-queue') ?? [];
  const pendingQueue = Array.isArray(queue) ? queue.filter(job => job?.status === 'queued' || job?.status === 'running').length : 0;
  const pendingAlerts = tableExists(store, 'telegram_trades') ? countRows(store, "SELECT COUNT(*) AS n FROM telegram_trades WHERE done=0 AND scope IN (" + placeholders(Math.max(1, scopes.length)) + ")", scopes.length ? scopes : ['']) : 0;
  return {
    credentials: !!(store.get('credentials') || store.get('credentials-real') || store.get('credentials-testnet')),
    telegram: !!(store.get('telegram-price-alerts') || store.get('telegram-pairing-challenge')),
    proposals: Array.isArray(proposals) ? proposals.length : (proposals ? 1 : 0),
    pendingApprovals,
    pendingQueue,
    pendingAlerts,
    unattributedBots: countRows(store, 'SELECT COUNT(*) AS n FROM bots') - bots.length,
  };
}

function buildSnapshot(store: Store, unsealText: (value: string) => string, now: number): { payload: ProfileTransferPayload; summary: ProfileTransferSummary } {
  if (!store.usesProfileIdentity()) throw new ProfileTransferError('SOURCE_IDENTITY_PENDING', 'La instalación de origen todavía no tiene identidad de perfiles migrada.');
  const profile = personalProfileRecord(store.db);
  if (!profile) throw new ProfileTransferError('SOURCE_PROFILE_MISSING', 'No existe el perfil Personal de origen.');
  const accountRows = store.db.prepare('SELECT * FROM trading_accounts WHERE profile_id=? ORDER BY environment').all(profile.profileId) as Array<Record<string, unknown>>;
  const accounts = accountRows.map(row => {
    let verifiedUid: string | null = null;
    if (row.verified_uid_ciphertext !== null && row.verified_uid_ciphertext !== undefined) {
      try { verifiedUid = canonicalUid(unsealText(String(row.verified_uid_ciphertext))); }
      catch { throw new ProfileTransferError('SOURCE_UID_UNVERIFIED', 'El vínculo verificado de una cuenta de origen no se pudo abrir.'); }
    }
    return {
      accountId: String(row.account_id), profileId: String(row.profile_id),
      environment: String(row.environment) as 'demo' | 'testnet' | 'real',
      ledgerScope: String(row.ledger_scope), verifiedUid, credentialVersion: Number(row.credential_version),
    };
  });
  const scopes = accounts.map(account => account.ledgerScope);
  const scopeList = scopes.length ? scopes : [''];
  const scopeSql = placeholders(scopeList.length);
  const botRows = store.db.prepare(`SELECT b.id,b.data,bp.profile_id FROM bots b JOIN bot_profiles bp ON bp.bot_id=b.id WHERE bp.profile_id IN (${scopeSql}) ORDER BY b.id`).all(...scopeList) as Array<{ id: string; data: string; profile_id: string }>;
  const bots = botRows.map(row => JSON.parse(row.data) as Bot);
  const botIds = botRows.map(row => row.id);
  const presets = store.db.prepare('SELECT data FROM robot_presets ORDER BY id').all().map(row => JSON.parse(String(row.data)) as RobotPreset);
  const orders = store.db.prepare(`SELECT profile_id,environment,client_id,data FROM orders_profile WHERE profile_id IN (${scopeSql}) ORDER BY profile_id,environment,client_id`).all(...scopeList) as Array<Record<string, unknown>>;
  const fills = store.db.prepare(`SELECT profile_id,environment,symbol,trade_id,data FROM fills_profile WHERE profile_id IN (${scopeSql}) ORDER BY profile_id,environment,symbol,trade_id`).all(...scopeList) as Array<Record<string, unknown>>;
  const buyReports = store.db.prepare(`SELECT profile_id,environment,client_id,data FROM confirmed_buy_reports_profile WHERE profile_id IN (${scopeSql}) ORDER BY profile_id,environment,client_id`).all(...scopeList) as Array<Record<string, unknown>>;
  const trades = botIds.length ? store.db.prepare(`SELECT bot_id,data FROM trades WHERE bot_id IN (${placeholders(botIds.length)}) ORDER BY bot_id`).all(...botIds) as Array<Record<string, unknown>> : [];
  const events = botIds.length ? store.db.prepare(`SELECT bot_id,kind,created_at,received_at,activation_id FROM events WHERE bot_id IN (${placeholders(botIds.length)}) ORDER BY id`).all(...botIds) as Array<Record<string, unknown>> : [];
  const manualAccounts = store.db.prepare(`SELECT scope,since FROM manual_pnl_accounts WHERE scope IN (${scopeSql}) ORDER BY scope`).all(...scopeList) as Array<Record<string, unknown>>;
  const manualFills = store.db.prepare(`SELECT scope,symbol,trade_id,order_id,time,day,side,segment,data FROM manual_pnl_fills WHERE scope IN (${scopeSql}) ORDER BY scope,symbol,trade_id`).all(...scopeList) as Array<Record<string, unknown>>;
  const manualManaged = store.db.prepare(`SELECT scope,environment,symbol,order_id,released_at FROM manual_pnl_managed_profile WHERE scope IN (${scopeSql}) ORDER BY scope,environment,symbol,order_id`).all(...scopeList) as Array<Record<string, unknown>>;
  const manualSegments = store.db.prepare(`SELECT scope,segment,started_at,last_activity_at,ended_at,end_reason FROM manual_pnl_segments WHERE scope IN (${scopeSql}) ORDER BY scope,segment`).all(...scopeList) as Array<Record<string, unknown>>;
  const protectionActivity = tableExists(store, 'protection_activity')
    ? store.db.prepare(`SELECT data,profile_id FROM protection_activity WHERE profile_id IN (${scopeSql}) ORDER BY id`).all(...scopeList) as Array<Record<string, unknown>>
    : [];
  const protectionHistory = tableExists(store, 'protection_history_events')
    ? store.db.prepare(`SELECT profile_id,environment,symbol,bot_id,seq,at,received_at,day,kind,tier_index,order_id,dedupe_key,data FROM protection_history_events WHERE profile_id IN (${scopeSql}) ORDER BY id`).all(...scopeList) as Array<Record<string, unknown>>
    : [];
  const settings: Record<string, unknown> = {};
  for (const key of TRANSFER_SAFE_SETTINGS) {
    const value = store.get<unknown>(key);
    if (value !== undefined) settings[key] = value;
  }
  const payload: ProfileTransferPayload = {
    format: PROFILE_TRANSFER_FORMAT,
    version: PROFILE_TRANSFER_VERSION,
    exportedAt: new Date(now).toISOString(),
    profile: { profileId: profile.profileId, name: profile.name, createdAt: profile.createdAt },
    accounts,
    source: {
      operating: false,
      quiescedAt: null,
      activeBots: bots.filter(bot => isActiveRun(bot)).length,
      pendingQueue: Array.isArray(store.get<Array<{ status?: string }>>('activation-queue'))
        ? (store.get<Array<{ status?: string }>>('activation-queue') ?? []).filter(job => job.status === 'queued' || job.status === 'running').length
        : 0,
    },
    data: {
      presets, bots, botProfiles: botRows.map(row => ({ botId: row.id, profileId: row.profile_id })),
      orders: orders.map(row => ({ profileId: String(row.profile_id), environment: String(row.environment), clientId: String(row.client_id), data: String(row.data) })),
      fills: fills.map(row => ({ profileId: String(row.profile_id), environment: String(row.environment), symbol: String(row.symbol), tradeId: Number(row.trade_id), data: String(row.data) })),
      buyReports: buyReports.map(row => ({ profileId: String(row.profile_id), environment: String(row.environment), clientId: String(row.client_id), data: String(row.data) })),
      trades: trades.map(row => ({ botId: String(row.bot_id), data: String(row.data) })),
      events: events.map(row => ({ botId: row.bot_id === null ? null : String(row.bot_id), kind: String(row.kind), createdAt: String(row.created_at), receivedAt: row.received_at === null ? null : String(row.received_at), activationId: row.activation_id === null ? null : String(row.activation_id) })),
      manual: {
        accounts: manualAccounts.map(row => ({ scope: String(row.scope), since: Number(row.since) })),
        fills: manualFills.map(row => ({ scope: String(row.scope), symbol: String(row.symbol), trade_id: Number(row.trade_id), order_id: Number(row.order_id), time: Number(row.time), day: String(row.day), side: String(row.side), segment: String(row.segment), data: String(row.data) })),
        managed: manualManaged.map(row => ({ scope: String(row.scope), environment: String(row.environment), symbol: String(row.symbol), order_id: Number(row.order_id), released_at: row.released_at === null ? null : Number(row.released_at) })),
        segments: manualSegments.map(row => ({ scope: String(row.scope), segment: String(row.segment), started_at: Number(row.started_at), last_activity_at: Number(row.last_activity_at), ended_at: row.ended_at === null ? null : Number(row.ended_at), end_reason: row.end_reason === null ? null : String(row.end_reason) })),
      },
      protection: {
        activity: protectionActivity.map(row => ({ data: String(row.data), profileId: row.profile_id === null ? null : String(row.profile_id) })),
        history: protectionHistory.map(row => ({
          profile_id: String(row.profile_id), environment: String(row.environment), symbol: String(row.symbol), bot_id: String(row.bot_id),
          seq: Number(row.seq), at: Number(row.at), received_at: Number(row.received_at), day: String(row.day), kind: String(row.kind),
          tier_index: row.tier_index === null ? null : Number(row.tier_index), order_id: row.order_id === null ? null : Number(row.order_id),
          dedupe_key: String(row.dedupe_key), data: String(row.data),
        })),
      },
      settings,
    },
    counts: {
      presets: presets.length, bots: bots.length, orders: orders.length, fills: fills.length, buyReports: buyReports.length,
      trades: trades.length, events: events.length,
      manualAccounts: manualAccounts.length, manualFills: manualFills.length, manualManaged: manualManaged.length, manualSegments: manualSegments.length,
      protectionActivity: protectionActivity.length, protectionHistory: protectionHistory.length,
    },
  };
  const quiescence = store.get<{ at?: unknown; token?: unknown }>(TRANSFER_QUIESCENCE_KEY);
  const quiescedAt = quiescence && typeof quiescence.at === 'string' && typeof quiescence.token === 'string' ? quiescence.at : null;
  payload.source.quiescedAt = quiescedAt;
  payload.source.operating = !quiescedAt || !entriesPaused(store) || payload.source.activeBots > 0 || payload.source.pendingQueue > 0;
  const excluded = readExcluded(store, scopes, bots);
  const summary: ProfileTransferSummary = {
    format: PROFILE_TRANSFER_FORMAT, version: PROFILE_TRANSFER_VERSION, createdAt: payload.exportedAt,
    counts: payload.counts, excluded, sourceOperating: payload.source.operating, packageBytes: 0,
  };
  return { payload, summary };
}

function sealEnvelope(payload: ProfileTransferPayload, cipher: ProfileTransferCipher): string {
  const ciphertext = cipher.encryptText(JSON.stringify(payload));
  return JSON.stringify({
    format: PROFILE_TRANSFER_FORMAT, version: PROFILE_TRANSFER_VERSION,
    algorithm: 'aes-256-gcm', ciphertext,
  });
}

export function exportProfileTransfer(store: Store, options: { cipher: ProfileTransferCipher; unsealText: (value: string) => string; now?: number }): { package: string; summary: ProfileTransferSummary } {
  const { payload, summary } = buildSnapshot(store, options.unsealText, options.now ?? Date.now());
  const packageText = sealEnvelope(payload, options.cipher);
  return { package: packageText, summary: { ...summary, packageBytes: Buffer.byteLength(packageText, 'utf8') } };
}

export function decryptProfileTransfer(packageText: string, cipher: ProfileTransferCipher): ProfileTransferPayload {
  let envelope: z.infer<typeof envelopeSchema>;
  try { envelope = envelopeSchema.parse(JSON.parse(packageText)); }
  catch { throw new ProfileTransferError('TRANSFER_INVALID', 'El paquete de traslado no tiene un formato válido.'); }
  if (envelope.version !== PROFILE_TRANSFER_VERSION) throw new ProfileTransferError('TRANSFER_VERSION_UNSUPPORTED', `La versión del paquete de traslado (${envelope.version}) no es compatible con este destino.`);
  let payload: ProfileTransferPayload;
  try { payload = JSON.parse(cipher.decryptText(envelope.ciphertext)) as ProfileTransferPayload; }
  catch { throw new ProfileTransferError('TRANSFER_TAMPERED', 'La copia de traslado fue alterada o la clave de exportación no coincide.'); }
  if (!payload || payload.format !== PROFILE_TRANSFER_FORMAT || payload.version !== PROFILE_TRANSFER_VERSION || !payload.profile || !Array.isArray(payload.accounts) || !payload.data || !payload.counts || !payload.source) {
    throw new ProfileTransferError('TRANSFER_TAMPERED', 'El contenido autenticado del traslado es inválido.');
  }
  return payload;
}

export async function prepareSourceForTransfer(store: Store, options: { stopEngine: () => void | Promise<void>; now?: number }): Promise<{ quiescedAt: string; token: string; pendingWork: string[] }> {
  const now = options.now ?? Date.now();
  setEntryPause(store, true, { reason: 'Traslado en preparación: entradas bloqueadas', by: 'profile-transfer', now });
  await options.stopEngine();
  const queue = store.get<Array<{ status?: string }>>('activation-queue') ?? [];
  const pendingWork: string[] = [];
  const activeBots = store.liveBots().filter(bot => isActiveRun(bot)).length;
  if (activeBots) pendingWork.push(`${activeBots} ejecuciones activas`);
  const pendingQueue = Array.isArray(queue) ? queue.filter(job => job.status === 'queued' || job.status === 'running').length : 0;
  if (pendingQueue) pendingWork.push(`${pendingQueue} activaciones en cola`);
  const scheduled = store.presets().filter(preset => preset.loopEnabled || preset.afterSale).length;
  if (scheduled) pendingWork.push(`${scheduled} repeticiones o esperas armadas`);
  if (pendingWork.length) throw new ProfileTransferError('SOURCE_PENDING_WORK', `No se puede preparar el traslado con trabajo pendiente: ${pendingWork.join(', ')}.`);
  const marker = { at: new Date(now).toISOString(), token: randomUUID(), activeWork: 0 };
  store.set(TRANSFER_QUIESCENCE_KEY, marker);
  return { quiescedAt: marker.at, token: marker.token, pendingWork };
}

export function resumeSourceAfterRollback(store: Store, options: { resumeEngine?: () => void; now?: number } = {}): { resumed: true; state: ReturnType<typeof entryPauseState> } {
  const state = entryPauseState(store);
  if (state.paused && state.by === 'profile-transfer') {
    setEntryPause(store, false, { by: 'profile-transfer-rollback', now: options.now });
  }
  store.remove(TRANSFER_QUIESCENCE_KEY);
  options.resumeEngine?.();
  return { resumed: true, state: entryPauseState(store) };
}

function assertFreshDestination(store: Store) {
  if (!store.usesProfileIdentity()) migrateProfileIdentity(store);
  const dirty = store.presets().length > 0 || store.bots().length > 0 ||
    Boolean(store.get('credentials') || store.get('credentials-real') || store.get('credentials-testnet')) ||
    Boolean(store.get('telegram-price-alerts')) ||
    (store.get('activation-queue') as unknown[] | undefined)?.length;
  if (dirty) throw new ProfileTransferError('DESTINATION_NOT_EMPTY', 'El destino del traslado debe ser una instalación nueva sin datos operativos.');
}

function destinationCounts(store: Store, payload: ProfileTransferPayload): ProfileTransferCounts {
  const scopes = payload.accounts.map(account => account.ledgerScope);
  const scopeList = scopes.length ? scopes : [''];
  const scopeSql = placeholders(scopeList.length);
  const botIds = payload.data.bots.map(bot => bot.id);
  const botSql = botIds.length ? placeholders(botIds.length) : "''";
  const count = (sql: string, params: Array<string | number>) => countRows(store, sql, params);
  return {
    presets: countRows(store, 'SELECT COUNT(*) AS n FROM robot_presets'),
    bots: count('SELECT COUNT(*) AS n FROM bots b JOIN bot_profiles bp ON bp.bot_id=b.id WHERE bp.profile_id IN (' + scopeSql + ')', scopeList),
    orders: count('SELECT COUNT(*) AS n FROM orders_profile WHERE profile_id IN (' + scopeSql + ')', scopeList),
    fills: count('SELECT COUNT(*) AS n FROM fills_profile WHERE profile_id IN (' + scopeSql + ')', scopeList),
    buyReports: count('SELECT COUNT(*) AS n FROM confirmed_buy_reports_profile WHERE profile_id IN (' + scopeSql + ')', scopeList),
    trades: botIds.length ? count('SELECT COUNT(*) AS n FROM trades WHERE bot_id IN (' + botSql + ')', botIds) : 0,
    events: botIds.length ? count('SELECT COUNT(*) AS n FROM events WHERE bot_id IN (' + botSql + ')', botIds) : 0,
    manualAccounts: count('SELECT COUNT(*) AS n FROM manual_pnl_accounts WHERE scope IN (' + scopeSql + ')', scopeList),
    manualFills: count('SELECT COUNT(*) AS n FROM manual_pnl_fills WHERE scope IN (' + scopeSql + ')', scopeList),
    manualManaged: count('SELECT COUNT(*) AS n FROM manual_pnl_managed_profile WHERE scope IN (' + scopeSql + ')', scopeList),
    manualSegments: count('SELECT COUNT(*) AS n FROM manual_pnl_segments WHERE scope IN (' + scopeSql + ')', scopeList),
    protectionActivity: count('SELECT COUNT(*) AS n FROM protection_activity WHERE profile_id IN (' + scopeSql + ')', scopeList),
    protectionHistory: count('SELECT COUNT(*) AS n FROM protection_history_events WHERE profile_id IN (' + scopeSql + ')', scopeList),
  };
}

function assertCountsMatch(expected: ProfileTransferCounts, actual: ProfileTransferCounts) {
  for (const key of Object.keys(expected) as Array<keyof ProfileTransferCounts>) {
    if (expected[key] !== actual[key]) throw new ProfileTransferError('DESTINATION_COUNTS_MISMATCH', `El traslado no conservó el recuento de ${key} (${expected[key]} esperado, ${actual[key]} obtenido).`);
  }
}

export function importProfileTransfer(
  store: Store,
  packageText: string,
  options: {
    cipher: ProfileTransferCipher;
    sealText: (value: string) => string;
    destinationUids?: Partial<Record<'real' | 'testnet', string>>;
    now?: number;
  },
): { summary: ProfileTransferSummary; credentialVersions: Record<string, number> } {
  const payload = decryptProfileTransfer(packageText, options.cipher);
  if (payload.source.operating || payload.source.activeBots > 0 || payload.source.pendingQueue > 0 || !payload.source.quiescedAt) {
    throw new ProfileTransferError('SOURCE_STILL_OPERATING', 'El origen aún estaba operativo o no confirmó la detención del motor; no se importó la copia.');
  }
  const destinationUids = options.destinationUids ?? {};
  for (const account of payload.accounts) {
    if ((account.environment === 'real' || account.environment === 'testnet') && account.verifiedUid !== null) {
      const destinationUid = destinationUids[account.environment];
      if (!destinationUid) throw new ProfileTransferError('ACCOUNT_MISMATCH', `Falta verificar la cuenta ${account.environment} del destino contra el UID exportado.`);
      let canonicalDestination: string;
      try { canonicalDestination = canonicalUid(destinationUid); }
      catch { throw new ProfileTransferError('ACCOUNT_MISMATCH', `El UID de la cuenta ${account.environment} del destino es inválido.`); }
      if (canonicalDestination !== account.verifiedUid) throw new ProfileTransferError('ACCOUNT_MISMATCH', `La cuenta ${account.environment} del destino no coincide con la cuenta exportada.`);
    }
  }
  assertFreshDestination(store);
  const scopes = payload.accounts.map(account => account.ledgerScope);
  const credentialVersions: Record<string, number> = {};
  const now = options.now ?? Date.now();
  store.transaction(() => {
    const db = store.db;
    db.prepare('DELETE FROM trading_accounts').run();
    db.prepare('DELETE FROM profiles').run();
    db.prepare('INSERT INTO profiles(profile_id,name,created_at) VALUES(?,?,?)').run(payload.profile.profileId, payload.profile.name, payload.profile.createdAt);
    for (const account of payload.accounts) {
      const verifiedUid = account.verifiedUid === null ? null : options.sealText(account.verifiedUid);
      const version = account.credentialVersion + (account.environment === 'demo' || account.verifiedUid === null ? 0 : 1);
      credentialVersions[account.environment] = version;
      db.prepare(`INSERT INTO trading_accounts(account_id,profile_id,environment,ledger_scope,verified_uid_ciphertext,credential_version)
        VALUES(?,?,?,?,?,?)`).run(account.accountId, account.profileId, account.environment, account.ledgerScope, verifiedUid, version);
    }
    const insertPreset = db.prepare('INSERT INTO robot_presets(id,data) VALUES(?,?)');
    for (const preset of payload.data.presets) insertPreset.run(preset.id, JSON.stringify(preset));
    const insertBot = db.prepare('INSERT INTO bots(id,data) VALUES(?,?)');
    for (const bot of payload.data.bots) insertBot.run(bot.id, JSON.stringify(bot));
    const insertBotProfile = db.prepare('INSERT INTO bot_profiles(bot_id,profile_id) VALUES(?,?)');
    for (const row of payload.data.botProfiles) insertBotProfile.run(row.botId, row.profileId);
    for (const row of payload.data.orders) db.prepare('INSERT INTO orders_profile(profile_id,environment,client_id,data) VALUES(?,?,?,?)').run(row.profileId, row.environment, row.clientId, row.data);
    for (const row of payload.data.fills) db.prepare('INSERT INTO fills_profile(profile_id,environment,symbol,trade_id,data) VALUES(?,?,?,?,?)').run(row.profileId, row.environment, row.symbol, row.tradeId, row.data);
    for (const row of payload.data.buyReports) db.prepare('INSERT INTO confirmed_buy_reports_profile(profile_id,environment,client_id,data) VALUES(?,?,?,?)').run(row.profileId, row.environment, row.clientId, row.data);
    for (const row of payload.data.trades) db.prepare('INSERT INTO trades(bot_id,data) VALUES(?,?)').run(row.botId, row.data);
    for (const row of payload.data.events) db.prepare('INSERT INTO events(bot_id,kind,created_at,received_at,activation_id) VALUES(?,?,?,?,?)').run(row.botId, row.kind, row.createdAt, row.receivedAt, row.activationId);
    for (const row of payload.data.manual.accounts) db.prepare('INSERT INTO manual_pnl_accounts(scope,since) VALUES(?,?)').run(row.scope, row.since);
    for (const row of payload.data.manual.fills) db.prepare('INSERT INTO manual_pnl_fills(scope,symbol,trade_id,order_id,time,day,side,segment,data) VALUES(?,?,?,?,?,?,?,?,?)').run(row.scope as TransferValue, row.symbol as TransferValue, row.trade_id as TransferValue, row.order_id as TransferValue, row.time as TransferValue, row.day as TransferValue, row.side as TransferValue, row.segment as TransferValue, row.data as TransferValue);
    for (const row of payload.data.manual.managed) db.prepare('INSERT INTO manual_pnl_managed_profile(scope,environment,symbol,order_id,released_at) VALUES(?,?,?,?,?)').run(row.scope as TransferValue, row.environment as TransferValue, row.symbol as TransferValue, row.order_id as TransferValue, row.released_at as TransferValue);
    for (const row of payload.data.manual.segments) db.prepare('INSERT INTO manual_pnl_segments(scope,segment,started_at,last_activity_at,ended_at,end_reason) VALUES(?,?,?,?,?,?)').run(row.scope as TransferValue, row.segment as TransferValue, row.started_at as TransferValue, row.last_activity_at as TransferValue, row.ended_at as TransferValue, row.end_reason as TransferValue);
    for (const row of payload.data.protection.activity) db.prepare('INSERT INTO protection_activity(data,profile_id) VALUES(?,?)').run(row.data, row.profileId);
    for (const row of payload.data.protection.history) {
      db.prepare(`INSERT INTO protection_history_events(profile_id,environment,symbol,bot_id,seq,at,received_at,day,kind,tier_index,order_id,dedupe_key,data)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.profile_id as TransferValue, row.environment as TransferValue, row.symbol as TransferValue, row.bot_id as TransferValue, row.seq as TransferValue, row.at as TransferValue, row.received_at as TransferValue, row.day as TransferValue, row.kind as TransferValue, row.tier_index as TransferValue, row.order_id as TransferValue, row.dedupe_key as TransferValue, row.data as TransferValue);
    }
    for (const [key, value] of Object.entries(payload.data.settings)) {
      if ((TRANSFER_SAFE_SETTINGS as readonly string[]).includes(key)) store.set(key, value);
    }
    const actual = destinationCounts(store, payload);
    assertCountsMatch(payload.counts, actual);
    setEntryPause(store, true, { reason: 'Ensayo de traslado: motor bloqueado hasta verificar destino', by: 'profile-transfer-import', now });
    store.event(null, 'PROFILE_TRANSFER_IMPORTED', { accounts: payload.accounts.length, bots: payload.counts.bots });
  });
  const summary: ProfileTransferSummary = {
    format: PROFILE_TRANSFER_FORMAT, version: PROFILE_TRANSFER_VERSION, createdAt: payload.exportedAt,
    counts: payload.counts, excluded: {
      credentials: false, telegram: false, proposals: 0, pendingApprovals: 0,
      pendingQueue: 0, pendingAlerts: 0, unattributedBots: 0,
    },
    sourceOperating: false, packageBytes: Buffer.byteLength(packageText, 'utf8'),
  };
  return { summary, credentialVersions };
}

function hasOperatedBeyondCopy(store: Store, payload: ProfileTransferPayload) {
  const counts = destinationCounts(store, payload);
  return counts.bots > payload.counts.bots || counts.orders > payload.counts.orders || counts.fills > payload.counts.fills || counts.trades > payload.counts.trades;
}

export async function rollbackBeforeOperation(options: {
  source: Store;
  destination: Store;
  payload: ProfileTransferPayload;
  stopDestination: () => void | Promise<void>;
  resumeSource?: () => void;
  now?: number;
}): Promise<{ rolledBack: true; destinationLocked: true; sourceResumed: true; destinationStopped: true }> {
  if (hasOperatedBeyondCopy(options.destination, options.payload)) {
    throw new ProfileTransferError('DESTINATION_OPERATED', 'El destino ya registró actividad posterior a la copia; usa la reversión con conciliación.');
  }
  setEntryPause(options.destination, true, { reason: 'Reversión antes de operar: destino bloqueado', by: 'profile-transfer-rollback', now: options.now });
  await options.stopDestination();
  const resumed = resumeSourceAfterRollback(options.source, { resumeEngine: options.resumeSource, now: options.now });
  return { rolledBack: true, destinationLocked: true, sourceResumed: resumed.resumed, destinationStopped: true };
}

export async function rollbackAfterOperation(options: {
  source: Store;
  destination: Store;
  payload: ProfileTransferPayload;
  stopDestination: () => void | Promise<void>;
  verifySourceCredentials: () => boolean | Promise<boolean>;
  resumeSource?: () => void;
  now?: number;
}): Promise<{ rolledBack: true; destinationLocked: true; destinationStopped: true; credentialVerified: true; sourceResumed: true; reconciled: ProfileTransferCounts }> {
  // Never reactivate the origin until the destination is locked and stopped.
  setEntryPause(options.destination, true, { reason: 'Reversión tras operar: destino bloqueado', by: 'profile-transfer-rollback', now: options.now });
  await options.stopDestination();
  let credentials = false;
  try { credentials = await options.verifySourceCredentials(); } catch { credentials = false; }
  if (credentials !== true) throw new ProfileTransferError('SOURCE_CREDENTIALS_INVALID', 'Las credenciales de origen no pudieron verificarse; ambos motores permanecen bloqueados.');
  const scopes = options.payload.accounts.map(account => account.ledgerScope);
  const scopeList = scopes.length ? scopes : [''];
  const scopeSql = placeholders(scopeList.length);
  const destination = options.destination.db;
  const source = options.source.db;
  options.source.transaction(() => {
    // Replace the profile-scoped history with the latest destination state (includes activity after the copy).
    const destinationBots = destination.prepare(`SELECT b.id,b.data,bp.profile_id FROM bots b JOIN bot_profiles bp ON bp.bot_id=b.id WHERE bp.profile_id IN (${scopeSql})`).all(...scopeList) as Array<{ id: string; data: string; profile_id: string }>;
    for (const row of destinationBots) {
      source.prepare('INSERT OR REPLACE INTO bots(id,data) VALUES(?,?)').run(row.id, row.data);
      source.prepare('INSERT OR REPLACE INTO bot_profiles(bot_id,profile_id) VALUES(?,?)').run(row.id, row.profile_id);
    }
    for (const table of ['orders_profile', 'fills_profile', 'confirmed_buy_reports_profile', 'manual_pnl_accounts', 'manual_pnl_fills', 'manual_pnl_managed_profile', 'manual_pnl_segments'] as const) {
      const scopeColumn = table === 'manual_pnl_accounts' || table === 'manual_pnl_fills' || table === 'manual_pnl_managed_profile' || table === 'manual_pnl_segments' ? 'scope' : 'profile_id';
      source.prepare(`DELETE FROM ${table} WHERE ${scopeColumn} IN (${scopeSql})`).run(...scopeList);
      const rows = destination.prepare(`SELECT * FROM ${table} WHERE ${scopeColumn} IN (${scopeSql})`).all(...scopeList) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const columns = Object.keys(row);
        source.prepare(`INSERT OR REPLACE INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...columns.map(column => row[column] as never));
      }
    }
    const botIds = destinationBots.map(row => row.id);
    if (botIds.length) {
      source.prepare(`DELETE FROM trades WHERE bot_id IN (${placeholders(botIds.length)})`).run(...botIds);
      const trades = destination.prepare(`SELECT bot_id,data FROM trades WHERE bot_id IN (${placeholders(botIds.length)})`).all(...botIds) as Array<Record<string, unknown>>;
      for (const row of trades) source.prepare('INSERT OR REPLACE INTO trades(bot_id,data) VALUES(?,?)').run(String(row.bot_id), String(row.data));
      const destinationBotIds = destinationBots.map(row => row.id);
      const events = destination.prepare(`SELECT bot_id,kind,created_at,received_at,activation_id FROM events WHERE bot_id IN (${placeholders(destinationBotIds.length)}) ORDER BY id`).all(...destinationBotIds) as Array<Record<string, unknown>>;
      source.prepare(`DELETE FROM events WHERE bot_id IN (${placeholders(destinationBotIds.length)})`).run(...destinationBotIds);
      for (const row of events) source.prepare('INSERT INTO events(bot_id,kind,created_at,received_at,activation_id) VALUES(?,?,?,?,?)').run(row.bot_id as string, String(row.kind), String(row.created_at), row.received_at as string | null, row.activation_id as string | null);
    }
    // Protection history and activity are replaced within the profile scopes only.
    if (tableExists(options.source, 'protection_activity')) {
      source.prepare(`DELETE FROM protection_activity WHERE profile_id IN (${scopeSql})`).run(...scopeList);
      const rows = destination.prepare(`SELECT data,profile_id FROM protection_activity WHERE profile_id IN (${scopeSql}) ORDER BY id`).all(...scopeList) as Array<{ data: string; profile_id: string | null }>;
      for (const row of rows) source.prepare('INSERT INTO protection_activity(data,profile_id) VALUES(?,?)').run(row.data, row.profile_id);
    }
    if (tableExists(options.source, 'protection_history_events')) {
      source.prepare(`DELETE FROM protection_history_events WHERE profile_id IN (${scopeSql})`).run(...scopeList);
      const rows = destination.prepare(`SELECT profile_id,environment,symbol,bot_id,seq,at,received_at,day,kind,tier_index,order_id,dedupe_key,data FROM protection_history_events WHERE profile_id IN (${scopeSql}) ORDER BY id`).all(...scopeList) as Array<Record<string, unknown>>;
      for (const row of rows) source.prepare(`INSERT INTO protection_history_events(profile_id,environment,symbol,bot_id,seq,at,received_at,day,kind,tier_index,order_id,dedupe_key,data)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.profile_id as string, row.environment as string, row.symbol as string, row.bot_id as string, row.seq as number, row.at as number, row.received_at as number, row.day as string, row.kind as string, row.tier_index as number | null, row.order_id as number | null, row.dedupe_key as string, row.data as string);
    }
    // Never copy the destination activation queue: old or new queued work is not replayed.
    options.source.remove('activation-queue');
  });
  resumeSourceAfterRollback(options.source, { resumeEngine: options.resumeSource, now: options.now });
  return {
    rolledBack: true, destinationLocked: true, destinationStopped: true, credentialVerified: true, sourceResumed: true,
    reconciled: destinationCounts(options.source, options.payload),
  };
}
