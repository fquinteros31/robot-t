// M44: inventario y contrato del límite web/motor. Es diseño verificable por
// pruebas, no despliegue: el modo local conserva el motor incrustado y en modo
// separado una ruta no migrada se bloquea, sin fallback al motor incrustado.

export type VpsRouteAccess = 'public' | 'control' | 'session' | 'approval' | 'approval-real' | 'security';
export type VpsOperationOwner = 'web' | 'private-engine' | 'credential-service' | 'host';
export type VpsOperationMode = 'local' | 'separated';
export type VpsRouteActor = 'anonymous' | 'authenticated-user' | 'control-token-holder';
export type VpsApproval = 'none' | 'session' | 'approval' | 'approval-real' | 'security' | 'control-token';

export type VpsOperationEffect =
  | 'read' | 'network-read' | 'cache-write' | 'download' | 'file-read' | 'file-write' | 'log-write'
  | 'session-write' | 'access-write' | 'persist-config' | 'persist-delete' | 'history-delete' | 'proposal'
  | 'job-enqueue' | 'job-cancel' | 'schedule' | 'order' | 'credential-write' | 'credential-verify'
  | 'alert-send' | 'backup' | 'lifecycle' | 'reconcile';

export type VpsRecoveryProcedure =
  | 'repeat-read' | 'idempotent-repeat' | 'query-by-id' | 'query-state'
  | 'query-proposal-and-version' | 'reconcile-then-query' | 'inspect-host-status';

export type PrivateEngineOperationFamily =
  | 'status' | 'read' | 'entry' | 'bot-control' | 'activation' | 'after-sale' | 'entry-control'
  | 'protection' | 'configuration' | 'policy' | 'credentials' | 'backtest' | 'files' | 'alerts' | 'backup' | 'reconcile' | 'operation';

export type PrivateEngineOperation =
  // Ya implementadas en server/worker-access.ts (comandos actuales).
  | 'engine.status' | 'engine.entry.create' | 'engine.cancel' | 'engine.reconcile' | 'engine.policy.update'
  // Lecturas por familia (M45): posiciones Demo, panel, cola y configuración
  // implementadas; historial/moneda, diagnóstico/ficheros, protección y
  // política en lectura siguen sin soporte en el canal privado.
  | 'engine.read.positions' | 'engine.read.dashboard' | 'engine.read.history' | 'engine.read.configuration'
  | 'engine.read.queue' | 'engine.read.market' | 'engine.read.diagnostics' | 'engine.read.protection'
  | 'engine.read.files' | 'engine.read.policy'
  // Entradas, bots y control de operaciones (M46).
  | 'engine.operation.result'
  | 'engine.entry.preview' | 'engine.demo.event' | 'engine.bot.reprotect' | 'engine.bot.remove-tracking'
  | 'engine.history.delete' | 'engine.activation.prepare' | 'engine.activation.enqueue' | 'engine.activation.cancel'
  | 'engine.operation.close-missing' | 'engine.after-sale.prepare' | 'engine.after-sale.arm' | 'engine.after-sale.cancel'
  | 'engine.entry.state' | 'engine.entry.pause' | 'engine.entry.resume'
  | 'engine.protection.create' | 'engine.protection.pause' | 'engine.protection.resume' | 'engine.protection.update'
  // Configuración, simulaciones, alertas y copias.
  | 'engine.preset.write' | 'engine.config.write' | 'engine.backtest.run' | 'engine.backtest.optimize'
  | 'engine.backtest.cancel' | 'engine.alerts.send' | 'engine.alerts.tick' | 'engine.backup.create'
  // Servicio privado de credenciales (propietario distinto del motor de trading).
  | 'credentials.verify' | 'credentials.propose' | 'credentials.confirm' | 'credentials.cancel'
  | 'credentials.write' | 'credentials.delete';

export interface PrivateEngineOperationInfo {
  operation: PrivateEngineOperation;
  family: PrivateEngineOperationFamily;
  owner: 'private-engine' | 'credential-service';
  /** true solo si hoy existe el comando equivalente en worker-access. */
  implemented: boolean;
  commandType?: string;
}

const engineOp = (operation: PrivateEngineOperation, family: PrivateEngineOperationFamily, commandType?: string): PrivateEngineOperationInfo =>
  ({ operation, family, owner: 'private-engine', implemented: commandType !== undefined, ...(commandType ? { commandType } : {}) });
const credentialOp = (operation: PrivateEngineOperation, commandType?: string): PrivateEngineOperationInfo =>
  ({ operation, family: 'credentials', owner: 'credential-service', implemented: commandType !== undefined, ...(commandType ? { commandType } : {}) });

export const PRIVATE_ENGINE_OPERATIONS: readonly PrivateEngineOperationInfo[] = [
  engineOp('engine.operation.result', 'operation', 'engine.operation.query'),
  engineOp('engine.status', 'status', 'engine.status'),
  engineOp('engine.entry.create', 'entry', 'engine.entry.create'),
  engineOp('engine.cancel', 'bot-control', 'engine.cancel'),
  engineOp('engine.reconcile', 'reconcile', 'engine.reconcile'),
  engineOp('engine.policy.update', 'policy', 'engine.policy.update'),
  engineOp('engine.read.positions', 'read', 'engine.read.positions'), engineOp('engine.read.dashboard', 'read', 'engine.read.dashboard'),
  engineOp('engine.read.history', 'read'), engineOp('engine.read.configuration', 'read', 'engine.read.configuration'),
  engineOp('engine.read.queue', 'read', 'engine.read.queue'), engineOp('engine.read.market', 'read'),
  engineOp('engine.read.diagnostics', 'read'), engineOp('engine.read.protection', 'read'),
  engineOp('engine.read.files', 'files'), engineOp('engine.read.policy', 'policy'),
  engineOp('engine.entry.preview', 'entry'), engineOp('engine.demo.event', 'entry'),
  engineOp('engine.bot.reprotect', 'protection', 'engine.bot.reprotect'), engineOp('engine.bot.remove-tracking', 'bot-control'),
  engineOp('engine.history.delete', 'configuration'),
  // M46 familias 1-2 implementadas (pausa/consulta y activación/cancelación,
  // con journal persistido y consulta por id). Familia 3: venta vinculada
  // (armar/cancelar) y protección (crear/pausar/reanudar/rearmar); la edición
  // de tramos/stop manual (protection.update) sigue pendiente. Reanudación de
  // entradas y preset.write implementados en el canal privado; la rotación
  // de credenciales se sirve con el comando credentials.rotate (journal sin
  // secretos: solo fingerprint y digest).
  engineOp('engine.activation.prepare', 'activation'), engineOp('engine.activation.enqueue', 'activation', 'engine.activation.enqueue'),
  engineOp('engine.activation.cancel', 'activation', 'engine.activation.cancel'), engineOp('engine.operation.close-missing', 'activation', 'engine.activation.close-missing'),
  engineOp('engine.after-sale.prepare', 'after-sale'), engineOp('engine.after-sale.arm', 'after-sale', 'engine.after-sale.arm'),
  engineOp('engine.after-sale.cancel', 'after-sale', 'engine.after-sale.cancel'),
  engineOp('engine.entry.state', 'entry-control', 'engine.entry.state'), engineOp('engine.entry.pause', 'entry-control', 'engine.entry.pause'),
  engineOp('engine.entry.resume', 'entry-control', 'engine.entry.resume'),
  engineOp('engine.protection.create', 'protection', 'engine.protection.create'), engineOp('engine.protection.pause', 'protection', 'engine.protection.pause'),
  engineOp('engine.protection.resume', 'protection', 'engine.protection.resume'), engineOp('engine.protection.update', 'protection'),
  engineOp('engine.preset.write', 'configuration', 'engine.preset.write'), engineOp('engine.config.write', 'configuration'),
  engineOp('engine.backtest.run', 'backtest'), engineOp('engine.backtest.optimize', 'backtest'),
  engineOp('engine.backtest.cancel', 'backtest'),
  engineOp('engine.alerts.send', 'alerts'), engineOp('engine.alerts.tick', 'alerts'),
  engineOp('engine.backup.create', 'backup'),
  credentialOp('credentials.verify'), credentialOp('credentials.propose'), credentialOp('credentials.confirm'),
  credentialOp('credentials.cancel'), credentialOp('credentials.write', 'credentials.rotate'), credentialOp('credentials.delete'),
];

export interface VpsRouteOperation {
  method: string;
  path: string;
  access: VpsRouteAccess;
  actor: VpsRouteActor;
  approval: VpsApproval;
  owner: VpsOperationOwner;
  dataNeeds: readonly string[];
  effects: readonly VpsOperationEffect[];
  recovery: VpsRecoveryProcedure;
  /** Operación del contrato privado objetivo; ausente si el propietario no es privado/credenciales. */
  engineOperation?: PrivateEngineOperation;
  /** true si la ruta ya puede servirse en modo separado (web/host o comando implementado). */
  migrated: boolean;
  maintenance: boolean;
}

export const VPS_APPROVAL_BY_ACCESS: Readonly<Record<VpsRouteAccess, VpsApproval>> = {
  public: 'none', control: 'control-token', session: 'session',
  approval: 'approval', 'approval-real': 'approval-real', security: 'security',
};
export const VPS_ACTOR_BY_ACCESS: Readonly<Record<VpsRouteAccess, VpsRouteActor>> = {
  public: 'anonymous', control: 'control-token-holder', session: 'authenticated-user',
  approval: 'authenticated-user', 'approval-real': 'authenticated-user', security: 'authenticated-user',
};

type Row = readonly [
  method: string, path: string, access: VpsRouteAccess, owner: VpsOperationOwner,
  effects: readonly VpsOperationEffect[], dataNeeds: readonly string[], recovery: VpsRecoveryProcedure,
  engineOperation?: PrivateEngineOperation, migrated?: boolean, maintenance?: boolean,
];

// Una fila por entrada de ROUTE_POLICIES, en el mismo orden. Las rutas web se
// consideran migradas (la web conserva acceso/sesión); las del motor solo si
// la ruta HTTP está cableada en modo separado (server/separated-routes.ts)
// hacia un comando implementado. Cableadas hoy, además de las web: lectura
// de posiciones Demo, configuración (subconjunto de /api/settings), cola de
// activaciones y su operación/recibo y cierre de ausentes, pausa/estado/
// reanudación de entradas, activación/cancelación, espera tras venta,
// protección (crear/pausar/reanudar), reprotección, escritura de un preset
// (crear/editar), bots directos y política de trading. Siguen sin migrar
// (migrated=false, la guarda responde 503 ROUTE_NOT_MIGRATED en separado):
// panel completo (engine.read.dashboard es solo resumen, sin bots), estado
// de presets (faltan resúmenes de ejecución), preparación/propuestas,
// operaciones en lote e importación de presets, detalle de tramos
// (protection.update), credenciales HTTP (prepare/confirm/cancel/test/
// delete no encajan en el único comando credentials.rotate, y su prueba de
// aprobación exacta aún no enlaza con el flujo HTTP), historial, mercado,
// backtests, telegram, sistema/copias, salud completa y mantenimiento.
const row = (input: Row): VpsRouteOperation => {
  const [method, path, access, owner, effects, dataNeeds, recovery, engineOperation, migrated, maintenance] = input;
  return {
    method, path, access, actor: VPS_ACTOR_BY_ACCESS[access], approval: VPS_APPROVAL_BY_ACCESS[access],
    owner, dataNeeds, effects, recovery,
    ...(engineOperation ? { engineOperation } : {}),
    migrated: migrated ?? owner === 'web', maintenance: maintenance ?? false,
  };
};
const web = 'web' as const, priv = 'private-engine' as const, cred = 'credential-service' as const, host = 'host' as const;

export const VPS_ROUTE_OPERATIONS: readonly VpsRouteOperation[] = [
  row(['GET', '/auth/google/start', 'public', web, ['access-write'], ['access-db', 'oidc-config'], 'query-state']),
  row(['GET', '/auth/google/callback', 'public', web, ['session-write'], ['access-db', 'oidc-config', 'authorization-code'], 'query-state']),
  row(['GET', '/api/session', 'session', web, ['read'], ['session'], 'repeat-read']),
  row(['POST', '/api/logout', 'session', web, ['session-write'], ['session'], 'idempotent-repeat']),
  row(['POST', '/api/logout-all', 'session', web, ['session-write'], ['session'], 'idempotent-repeat']),
  row(['GET', '/api/invitations', 'session', web, ['read'], ['access-db', 'session'], 'repeat-read']),
  row(['POST', '/api/invitations', 'approval', web, ['access-write'], ['access-db', 'session', 'actor-proof'], 'query-state']),
  row(['POST', '/api/invitations/:id/revoke', 'approval', web, ['access-write'], ['access-db', 'session', 'actor-proof'], 'query-state']),
  row(['GET', '/api/public-ip', 'session', web, ['network-read'], ['session', 'external-ip-reader'], 'repeat-read']),
  row(['GET', '/api/system', 'session', priv, ['read', 'file-read'], ['operational-db', 'backup-status', 'runtime-health', 'telegram-delivery-report'], 'repeat-read', 'engine.read.diagnostics']),
  row(['POST', '/api/system/backup', 'approval', priv, ['backup'], ['operational-db', 'actor-proof'], 'query-state', 'engine.backup.create']),
  row(['POST', '/api/service/drain', 'control', host, ['lifecycle'], ['control-token', 'lifecycle-state'], 'inspect-host-status', undefined, false, true]),
  row(['POST', '/api/service/resume', 'control', host, ['lifecycle'], ['control-token', 'lifecycle-state'], 'inspect-host-status', undefined, false, true]),
  row(['POST', '/api/service/shutdown', 'control', host, ['lifecycle'], ['control-token', 'lifecycle-state', 'active-work'], 'inspect-host-status', undefined, false, true]),
  row(['GET', '/api/health', 'session', priv, ['read'], ['runtime-health', 'engine-status', 'lifecycle-state'], 'repeat-read', 'engine.status']),
  row(['POST', '/api/diagnostics/client', 'session', web, ['log-write'], ['session', 'client-diagnostics'], 'idempotent-repeat']),
  row(['GET', '/api/bstocks', 'session', web, ['read', 'network-read', 'cache-write'], ['session', 'public-market-cache', 'market-session-config'], 'repeat-read']),
  row(['GET', '/api/settings', 'session', priv, ['read'], ['operational-db', 'credential-status', 'credential-version'], 'repeat-read', 'engine.read.configuration', true]),
  row(['GET', '/api/settings/telegram', 'session', priv, ['read'], ['operational-db', 'vault-capability'], 'repeat-read', 'engine.read.configuration']),
  row(['PUT', '/api/settings/telegram', 'approval', priv, ['persist-config'], ['operational-db', 'vault-capability', 'actor-proof'], 'query-state', 'engine.config.write']),
  row(['DELETE', '/api/settings/telegram', 'approval', priv, ['persist-config'], ['operational-db', 'vault-capability', 'actor-proof'], 'query-state', 'engine.config.write']),
  row(['POST', '/api/settings/telegram/test', 'approval', priv, ['alert-send', 'network-read'], ['operational-db', 'vault-capability', 'actor-proof'], 'query-state', 'engine.alerts.send']),
  row(['POST', '/api/settings/telegram/pair', 'approval', priv, ['alert-send', 'proposal'], ['operational-db', 'vault-capability', 'actor-proof'], 'query-state', 'engine.alerts.send']),
  row(['POST', '/api/settings/telegram/pair/confirm', 'approval', priv, ['persist-config'], ['operational-db', 'vault-capability', 'actor-proof'], 'query-state', 'engine.config.write']),
  row(['PUT', '/api/settings/market-session', 'session', priv, ['persist-config'], ['operational-db'], 'query-state', 'engine.config.write']),
  row(['GET', '/api/stop-protection/profiles', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.protection']),
  row(['PUT', '/api/stop-protection/profiles/:id', 'approval', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.protection.update']),
  row(['GET', '/api/stop-protection/positions', 'session', priv, ['read'], ['operational-db', 'account-adapter'], 'repeat-read', 'engine.read.positions', true]),
  row(['GET', '/api/stop-protection/activity', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.protection']),
  row(['PUT', '/api/stop-protection/activity', 'session', priv, ['persist-config'], ['operational-db'], 'query-state', 'engine.config.write']),
  row(['GET', '/api/stop-protection/history', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.history']),
  row(['GET', '/api/stop-protection/unprotected', 'session', priv, ['network-read', 'read'], ['operational-db', 'account-adapter'], 'repeat-read', 'engine.read.positions']),
  row(['GET', '/api/stop-protection/choices', 'session', priv, ['network-read', 'read'], ['operational-db', 'account-adapter'], 'repeat-read', 'engine.read.positions']),
  row(['GET', '/api/after-sale/sources', 'session', priv, ['network-read', 'read'], ['operational-db', 'account-adapter'], 'repeat-read', 'engine.read.positions']),
  row(['POST', '/api/stop-protection/positions', 'approval-real', priv, ['persist-config', 'schedule'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.protection.create', true]),
  row(['POST', '/api/stop-protection/positions/:id/resume', 'approval-real', priv, ['persist-config'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.protection.resume', true]),
  row(['POST', '/api/stop-protection/positions/:id/pause', 'approval-real', priv, ['persist-config'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.protection.pause', true]),
  row(['POST', '/api/stop-protection/positions/:id/manual-stop', 'approval-real', priv, ['persist-config', 'reconcile'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.protection.update']),
  row(['PUT', '/api/stop-protection/positions/:id/profile', 'approval-real', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.protection.update']),
  row(['POST', '/api/settings/test', 'approval', cred, ['credential-verify', 'network-read'], ['vault-capability', 'account-adapter', 'actor-proof'], 'repeat-read', 'credentials.verify']),
  row(['POST', '/api/settings/binance/prepare', 'approval', cred, ['proposal', 'credential-verify'], ['operational-db', 'vault-capability', 'account-adapter', 'actor-proof'], 'query-proposal-and-version', 'credentials.propose']),
  row(['POST', '/api/settings/binance/confirm', 'approval', cred, ['credential-write'], ['proposal', 'credential-registry', 'actor-proof'], 'query-proposal-and-version', 'credentials.confirm']),
  row(['POST', '/api/settings/binance/cancel', 'approval', cred, ['proposal'], ['proposal', 'actor-proof'], 'query-proposal-and-version', 'credentials.cancel']),
  row(['PUT', '/api/settings', 'approval', cred, ['credential-write', 'network-read'], ['vault-capability', 'account-adapter', 'credential-registry', 'actor-proof'], 'query-state', 'credentials.write']),
  row(['DELETE', '/api/settings', 'approval', cred, ['credential-write'], ['vault-capability', 'credential-registry', 'actor-proof'], 'query-state', 'credentials.delete']),
  row(['POST', '/api/environment', 'session', web, ['session-write'], ['session', 'selected-environment'], 'query-state']),
  row(['GET', '/api/dashboard', 'session', priv, ['read'], ['operational-db', 'account-adapter'], 'repeat-read', 'engine.read.dashboard']),
  row(['GET', '/api/history', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.history']),
  row(['GET', '/api/coin-symbols', 'session', priv, ['read'], ['operational-db', 'history-cache'], 'repeat-read', 'engine.read.history']),
  row(['GET', '/api/coin-stats', 'session', priv, ['read', 'download', 'cache-write'], ['operational-db', 'history-cache', 'market-data'], 'repeat-read', 'engine.read.history']),
  row(['POST', '/api/market-reports', 'session', priv, ['read', 'network-read', 'cache-write', 'file-write'], ['operational-db', 'history-cache', 'market-reports'], 'query-state', 'engine.read.history']),
  row(['GET', '/api/market-reports', 'session', priv, ['file-read'], ['market-reports'], 'repeat-read', 'engine.read.files']),
  row(['GET', '/api/market-reports/:id', 'session', priv, ['file-read'], ['market-reports'], 'repeat-read', 'engine.read.files']),
  row(['DELETE', '/api/market-reports', 'session', priv, ['persist-delete'], ['market-reports'], 'idempotent-repeat', 'engine.read.files']),
  row(['GET', '/api/market-snapshots/catalog', 'session', priv, ['read', 'network-read', 'cache-write'], ['session', 'public-market-catalog', 'market-data'], 'repeat-read', 'engine.read.market']),
  row(['POST', '/api/market-snapshots/jobs', 'session', priv, ['job-enqueue', 'download', 'cache-write'], ['session', 'public-market-catalog', 'market-data', 'job-store', 'profile-scope'], 'query-by-id', 'engine.backtest.optimize']),
  row(['GET', '/api/market-snapshots/jobs/:id', 'session', priv, ['read'], ['session', 'job-store', 'profile-scope'], 'repeat-read', 'engine.backtest.optimize']),
  row(['POST', '/api/market-snapshots/jobs/:id/cancel', 'session', priv, ['job-cancel'], ['session', 'job-store', 'profile-scope'], 'query-by-id', 'engine.backtest.cancel']),
  row(['GET', '/api/market-snapshots/jobs/:id/result', 'session', priv, ['read'], ['session', 'job-store', 'profile-scope'], 'repeat-read', 'engine.backtest.optimize']),
  row(['POST', '/api/market-snapshots/jobs/:id/save', 'session', priv, ['file-write', 'file-read'], ['session', 'job-store', 'market-reports', 'profile-scope'], 'idempotent-repeat', 'engine.read.files']),
  row(['GET', '/api/market-snapshots/files', 'session', priv, ['file-read'], ['session', 'market-reports', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['GET', '/api/market-cases', 'session', priv, ['file-read'], ['session', 'market-reports', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['POST', '/api/market-cases', 'session', priv, ['file-read', 'file-write'], ['session', 'market-reports', 'profile-scope'], 'query-state', 'engine.read.files']),
  row(['POST', '/api/market-cases/:id/follow-up', 'session', priv, ['file-read', 'file-write'], ['session', 'market-reports', 'profile-scope'], 'idempotent-repeat', 'engine.read.files']),
  row(['DELETE', '/api/market-cases/:id', 'session', priv, ['persist-delete'], ['session', 'market-reports', 'profile-scope'], 'idempotent-repeat', 'engine.read.files']),
  row(['POST', '/api/opportunities/estimate', 'session', priv, ['read', 'network-read'], ['session', 'public-market-catalog', 'market-data'], 'repeat-read', 'engine.backtest.optimize']),
  row(['POST', '/api/opportunities/jobs', 'session', priv, ['job-enqueue', 'download', 'file-write'], ['session', 'market-data', 'job-store', 'profile-scope'], 'query-by-id', 'engine.backtest.optimize']),
  row(['GET', '/api/opportunities/jobs', 'session', priv, ['file-read'], ['session', 'job-store', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['GET', '/api/opportunities/jobs/:id', 'session', priv, ['read'], ['session', 'job-store', 'profile-scope'], 'query-state', 'engine.backtest.optimize']),
  row(['GET', '/api/opportunities/jobs/:id/results', 'session', priv, ['read'], ['session', 'job-store', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['GET', '/api/opportunities/jobs/:id/results/:resultId', 'session', priv, ['file-read'], ['session', 'job-store', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['POST', '/api/opportunities/jobs/:id/cancel', 'session', priv, ['job-cancel'], ['session', 'job-store', 'profile-scope'], 'query-by-id', 'engine.backtest.cancel']),
  row(['POST', '/api/opportunities/jobs/:id/resume', 'session', priv, ['job-enqueue'], ['session', 'job-store', 'profile-scope'], 'query-by-id', 'engine.backtest.optimize']),
  row(['POST', '/api/opportunities/jobs/:id/results/:resultId/refresh', 'session', priv, ['job-enqueue', 'network-read'], ['session', 'job-store', 'market-data', 'profile-scope'], 'query-by-id', 'engine.backtest.optimize']),
  row(['GET', '/api/market-strategies/capabilities', 'session', web, ['read'], ['session'], 'repeat-read']),
  row(['POST', '/api/market-strategies/observe', 'session', priv, ['read','network-read'], ['session','market-data','profile-scope'], 'repeat-read', 'engine.read.market']),
  row(['POST', '/api/market-strategies/review', 'session', priv, ['read', 'network-read'], ['session', 'market-data', 'operational-db', 'profile-scope'], 'query-state', 'engine.activation.enqueue']),
  row(['GET', '/api/market-snapshots/files/:id', 'session', priv, ['file-read'], ['session', 'market-reports', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['DELETE', '/api/market-snapshots/files', 'session', priv, ['persist-delete', 'file-write'], ['session', 'market-reports', 'profile-scope'], 'idempotent-repeat', 'engine.read.files']),
  row(['GET', '/api/daily-pnl/robots', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.history']),
  row(['GET', '/api/daily-pnl/manual', 'session', priv, ['read'], ['operational-db', 'manual-pnl-capture'], 'repeat-read', 'engine.read.history']),
  row(['GET', '/api/portfolio', 'session', web, ['read'], ['route-only'], 'repeat-read']),
  row(['GET', '/api/portfolio/prices', 'session', web, ['read'], ['route-only'], 'repeat-read']),
  row(['GET', '/api/symbols', 'session', priv, ['read', 'network-read', 'cache-write'], ['operational-db', 'market-data'], 'repeat-read', 'engine.read.market']),
  row(['GET', '/api/price/:symbol', 'session', priv, ['network-read'], ['account-adapter', 'market-data'], 'repeat-read', 'engine.read.market']),
  row(['GET', '/api/market-minimum/:symbol', 'session', priv, ['download', 'cache-write', 'read'], ['history-cache', 'market-data'], 'repeat-read', 'engine.read.market']),
  row(['POST', '/api/backtest', 'session', priv, ['download', 'cache-write', 'read'], ['history-cache', 'market-data', 'compute'], 'idempotent-repeat', 'engine.backtest.run']),
  row(['POST', '/api/backtest/optimizations', 'session', priv, ['job-enqueue', 'download', 'cache-write'], ['operational-db', 'history-cache', 'compute'], 'query-by-id', 'engine.backtest.optimize']),
  row(['GET', '/api/backtest/optimizations/:id', 'session', priv, ['read'], ['job-store'], 'repeat-read', 'engine.backtest.optimize']),
  row(['GET', '/api/backtest/optimizations/:id/progress', 'session', priv, ['read'], ['job-store'], 'repeat-read', 'engine.backtest.optimize']),
  row(['GET', '/api/backtest/optimizations/:id/files/:kind', 'session', priv, ['file-read'], ['job-store', 'files', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['GET', '/api/backtest/optimizations/:id/coins/:symbol/files/:kind', 'session', priv, ['file-read'], ['job-store', 'files', 'profile-scope'], 'repeat-read', 'engine.read.files']),
  row(['POST', '/api/backtest/optimizations/:id/cancel', 'session', priv, ['job-cancel'], ['job-store'], 'query-by-id', 'engine.backtest.cancel']),
  row(['GET', '/api/activations', 'session', priv, ['read'], ['queue', 'operational-db'], 'repeat-read', 'engine.read.queue', true]),
  row(['GET', '/api/activation-operations', 'session', priv, ['read'], ['operational-db', 'receipts'], 'repeat-read', 'engine.read.queue']),
  row(['GET', '/api/activation-operations/:id', 'session', priv, ['read'], ['receipts'], 'query-by-id', 'engine.operation.result', true]),
  row(['POST', '/api/activation-operations/:id/close-missing', 'session', priv, ['persist-config'], ['receipts', 'operational-db'], 'query-by-id', 'engine.operation.close-missing', true]),
  row(['POST', '/api/after-sale/prepare', 'session', priv, ['proposal', 'read'], ['operational-db', 'proposal', 'account-adapter'], 'query-state', 'engine.after-sale.prepare']),
  row(['POST', '/api/presets/:id/after-sale', 'approval-real', priv, ['schedule'], ['operational-db', 'proposal', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.after-sale.arm', true]),
  row(['POST', '/api/presets/:id/after-sale/cancel', 'session', priv, ['schedule'], ['operational-db'], 'query-state', 'engine.after-sale.cancel', true]),
  row(['POST', '/api/activations/prepare', 'session', priv, ['proposal', 'read'], ['operational-db', 'proposal', 'account-adapter'], 'query-state', 'engine.activation.prepare']),
  row(['POST', '/api/activations', 'approval-real', priv, ['job-enqueue', 'schedule', 'order'], ['operational-db', 'queue', 'proposal', 'account-adapter', 'actor-proof'], 'query-by-id', 'engine.activation.enqueue', true]),
  row(['POST', '/api/activations/:id/cancel', 'approval-real', priv, ['job-cancel'], ['queue', 'actor-proof'], 'query-by-id', 'engine.activation.cancel', true]),
  row(['POST', '/api/presets/:id/play', 'approval-real', priv, ['job-enqueue', 'order'], ['operational-db', 'queue', 'account-adapter', 'actor-proof'], 'query-by-id', 'engine.activation.enqueue']),
  row(['POST', '/api/presets/:id/stop', 'approval-real', priv, ['order'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.cancel']),
  row(['GET', '/api/presets/state', 'session', priv, ['read'], ['operational-db', 'queue'], 'repeat-read', 'engine.read.queue']),
  row(['GET', '/api/presets', 'session', priv, ['read', 'network-read', 'cache-write'], ['operational-db', 'probability-cache', 'market-data'], 'repeat-read', 'engine.read.configuration']),
  row(['POST', '/api/presets/play-many', 'approval-real', priv, ['job-enqueue', 'schedule', 'order'], ['operational-db', 'queue', 'account-adapter', 'actor-proof'], 'query-by-id', 'engine.activation.enqueue']),
  row(['PUT', '/api/presets/capital', 'approval-real', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.preset.write']),
  row(['DELETE', '/api/presets', 'approval-real', priv, ['persist-delete'], ['operational-db', 'queue', 'actor-proof'], 'query-state', 'engine.preset.write']),
  row(['POST', '/api/presets/import/preview', 'session', priv, ['read', 'network-read'], ['operational-db', 'market-data'], 'repeat-read', 'engine.read.configuration']),
  row(['POST', '/api/presets/import', 'approval-real', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.preset.write']),
  row(['PATCH', '/api/presets/:id', 'approval-real', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.preset.write']),
  row(['POST', '/api/presets', 'approval-real', priv, ['persist-config', 'network-read'], ['operational-db', 'market-data', 'actor-proof'], 'query-by-id', 'engine.preset.write', true]),
  row(['PUT', '/api/presets/:id', 'approval-real', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.preset.write', true]),
  row(['DELETE', '/api/presets/:id', 'approval-real', priv, ['persist-delete'], ['operational-db', 'queue', 'actor-proof'], 'query-state', 'engine.preset.write']),
  row(['POST', '/api/bots/preview', 'session', priv, ['network-read', 'read'], ['account-adapter', 'market-data', 'operational-db'], 'repeat-read', 'engine.entry.preview']),
  row(['POST', '/api/bots', 'approval-real', priv, ['order'], ['operational-db', 'account-adapter', 'actor-proof', 'trading-policy'], 'reconcile-then-query', 'engine.entry.create', true]),
  row(['POST', '/api/bots/:id/cancel', 'approval-real', priv, ['order'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.cancel', true]),
  row(['POST', '/api/bots/:id/reprotect', 'approval-real', priv, ['order', 'persist-config'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.bot.reprotect', true]),
  row(['POST', '/api/bots/:id/remove-tracking', 'approval-real', priv, ['persist-config'], ['operational-db', 'account-adapter', 'actor-proof'], 'reconcile-then-query', 'engine.bot.remove-tracking']),
  row(['DELETE', '/api/bots/history/cancelled', 'approval', priv, ['history-delete'], ['operational-db', 'actor-proof'], 'query-state', 'engine.history.delete']),
  row(['DELETE', '/api/bots/:id/history', 'approval', priv, ['history-delete'], ['operational-db', 'actor-proof'], 'query-state', 'engine.history.delete']),
  row(['GET', '/api/events', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.diagnostics']),
  row(['POST', '/api/demo/:id/event', 'session', priv, ['order', 'reconcile'], ['operational-db', 'demo-gateway'], 'reconcile-then-query', 'engine.demo.event']),
  row(['GET', '/api/emergency', 'session', priv, ['read'], ['operational-db', 'queue'], 'repeat-read', 'engine.entry.state', true]),
  row(['POST', '/api/emergency/pause', 'session', priv, ['persist-config'], ['operational-db'], 'query-state', 'engine.entry.pause', true]),
  row(['POST', '/api/emergency/resume', 'approval', priv, ['persist-config', 'schedule'], ['operational-db', 'queue', 'actor-proof'], 'query-state', 'engine.entry.resume', true]),
  row(['GET', '/api/trading-policy', 'session', priv, ['read'], ['operational-db'], 'repeat-read', 'engine.read.policy']),
  row(['PUT', '/api/trading-policy', 'approval', priv, ['persist-config'], ['operational-db', 'actor-proof'], 'query-state', 'engine.policy.update', true]),
  row(['GET', '/api/approvals/:id', 'session', web, ['read'], ['approval-receipts', 'session'], 'repeat-read']),
  row(['POST', '/api/security/lock', 'session', web, ['session-write'], ['session'], 'query-state']),
  row(['GET', '/api/security/passkeys', 'security', web, ['read'], ['access-db', 'session'], 'repeat-read']),
  row(['POST', '/api/security/passkeys/options', 'security', web, ['access-write'], ['access-db', 'session'], 'idempotent-repeat']),
  row(['POST', '/api/security/passkeys', 'security', web, ['access-write'], ['access-db', 'session'], 'query-state']),
  row(['POST', '/api/security/passkeys/:id/revoke', 'security', web, ['access-write'], ['access-db', 'session'], 'query-state']),
  row(['POST', '/api/security/recovery-codes', 'security', web, ['access-write'], ['access-db', 'session'], 'query-state']),
  row(['POST', '/api/security/recovery-codes/redeem', 'security', web, ['session-write', 'access-write'], ['access-db', 'session'], 'query-state']),
  row(['GET', '/{*path}', 'public', web, ['file-read'], ['static-build'], 'repeat-read']),
];

export function vpsRouteKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`;
}

export function vpsRouteOperation(method: string, path: string): VpsRouteOperation | undefined {
  const key = vpsRouteKey(method, path.split('?')[0]);
  return VPS_ROUTE_OPERATIONS.find(entry => vpsRouteKey(entry.method, entry.path) === key);
}

function vpsRoutePattern(path: string): RegExp {
  if (path === '/{*path}') return /^\/(?!api(?:\/|$)).*/;
  const escaped = path
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/:([A-Za-z0-9_]+)/g, '[^/]+');
  return new RegExp(`^${escaped}$`);
}

/**
 * Catálogo por solicitud real: resuelve `:param` como hace `routePolicy`.
 * El orden del catálogo desempata rutas literales frente a parametrizadas
 * (p. ej. PUT /api/presets/capital antes que PUT /api/presets/:id).
 */
export function vpsRouteOperationForRequest(method: string, path: string): VpsRouteOperation | undefined {
  const upper = method.toUpperCase();
  const cleanPath = path.split('?')[0];
  return VPS_ROUTE_OPERATIONS.find(entry => entry.method === upper && vpsRoutePattern(entry.path).test(cleanPath));
}

export interface VpsPeriodicTask {
  id: string;
  owner: VpsOperationOwner;
  interval: string;
  sourceFile: string;
  sourceMarkers: readonly string[];
  effects: readonly VpsOperationEffect[];
  /** Procedimiento cuando el temporizador/tarea falla o se pierde su respuesta. */
  onFailure: string;
  engineOperation?: PrivateEngineOperation;
  /** Nombre del registro `every(...)` en profile-context, si aplica. */
  registrationName?: string;
  /** true si ya corre en el proceso propietario separado (web, motor privado o host). */
  separatedReady: boolean;
}

const task = (input: VpsPeriodicTask): VpsPeriodicTask => input;

export const VPS_PERIODIC_TASKS: readonly VpsPeriodicTask[] = [
  task({ id: 'engine-reconcile', owner: priv, interval: '15 s', sourceFile: 'server/engine.ts', sourceMarkers: ['setInterval(()=>{void this.reconcile();},15_000)'], effects: ['reconcile', 'network-read'], onFailure: 'Sin conciliación no se reanudan entradas a ciegas: revisar el motor y su estado en /api/system; al recuperarse concilia antes de operar.', engineOperation: 'engine.reconcile', separatedReady: true }),
  task({ id: 'engine-scheduled-entries', owner: priv, interval: '1 s', sourceFile: 'server/engine.ts', sourceMarkers: ['setInterval(()=>{this.prepareScheduled();void this.runScheduled();},1000)'], effects: ['schedule', 'order'], onFailure: 'Las entradas programadas vencen su gracia sin enviar orden; revisar bots SCHEDULED y no repetir una compra por una respuesta perdida.', separatedReady: true }),
  task({ id: 'engine-pursuit-protection', owner: priv, interval: '1 s', sourceFile: 'server/engine.ts', sourceMarkers: ['setInterval(()=>{this.runUrgentProtection();void this.runPursuits();},1000)'], effects: ['order', 'reconcile'], onFailure: 'Revisar posiciones y protecciones en Binance/motor antes de rearmar; no duplicar stops tras un fallo de red.', separatedReady: true }),
  task({ id: 'engine-loop-restarts', owner: priv, interval: '1 s', sourceFile: 'server/engine.ts', sourceMarkers: ['setInterval(()=>{void this.runLoopRestarts();},1000)'], effects: ['schedule', 'order'], onFailure: 'Consultar el preset y su última ejecución antes de reanudar la repetición; una respuesta perdida no reinicia otra compra.', separatedReady: true }),
  task({ id: 'engine-stop-protection-poll', owner: priv, interval: '1 s', sourceFile: 'server/engine.ts', sourceMarkers: ['setInterval(()=>this.pollStopProtection(),1000)'], effects: ['order', 'network-read'], onFailure: 'Si no hay precios frescos no se inventan disparos: revisar stream/sondeo y posiciones reales en el adaptador de cuenta.', separatedReady: true }),
  task({ id: 'binance-user-stream-supervision', owner: priv, interval: 'heartbeat 30 s, rotación 23 h, reintento con backoff', sourceFile: 'server/binance.ts', sourceMarkers: ['this.heartbeat=setInterval(()=>{', 'this.rotate=setTimeout(()=>{if(isCurrent())ws.close();},23*60*60*1000)', 'this.timer=setTimeout(connect,delay)'], effects: ['network-read', 'reconcile'], onFailure: 'El adaptador reconecta con backoff y concilia al volver el stream; entre tanto la salud muestra el stream caído y no se asume cierre de posiciones.', separatedReady: true }),
  task({ id: 'protection-prices-stream-supervision', owner: priv, interval: 'heartbeat 55 s, rotación 23 h, reintento con backoff', sourceFile: 'server/protection-prices.ts', sourceMarkers: ['this.heartbeat=setTimeout(()=>socket.terminate(),55_000)', 'this.rotation = setTimeout(() => {rotation=true;socket.close();}, 23 * 60 * 60_000)', 'this.retry=setTimeout(()=>{this.retry=undefined;this.connect();},delay)'], effects: ['network-read'], onFailure: 'Reintenta con backoff; sin precio fresco de esta vía el motor conserva su sondeo y no dispara stops con datos viejos.', separatedReady: true }),
  task({ id: 'runtime-health-sample', owner: web, interval: '10 s', sourceFile: 'server/runtime-health.ts', sourceMarkers: ['this.timer=setInterval(()=>{'], effects: ['log-write'], onFailure: 'Solo diagnóstico del proceso: si el muestreo falla se revisa el registro del proceso; no afecta órdenes ni sesiones.', separatedReady: true }),
  task({ id: 'local-backup-check', owner: priv, interval: '60 s (copia diaria efectiva)', sourceFile: 'server/backups.ts', sourceMarkers: ['this.timer=setInterval(()=>void this.run(false),60_000)'], effects: ['backup'], onFailure: 'Consultar estado de respaldo en /api/system, liberar espacio/permisos y reintentar solo la copia, nunca operaciones de trading.', engineOperation: 'engine.backup.create', separatedReady: false }),
  task({ id: 'backup-priority-guard', owner: priv, interval: '500 ms durante la copia local', sourceFile: 'server/backups.ts', sourceMarkers: ['const guard=setInterval(()=>{'], effects: ['backup'], onFailure: 'Si aparece actividad prioritaria se cancela la copia local en curso y queda diferida; no se toca la base operativa.', engineOperation: 'engine.backup.create', separatedReady: false }),
  task({ id: 'bstocks-refresh', owner: web, interval: '60 s', sourceFile: 'server/profile-context.ts', sourceMarkers: ["every(60_000, 'BSTOCKS_REFRESH_FAILED'"], effects: ['network-read', 'cache-write'], onFailure: 'Se sirve el snapshot público anterior con su antigüedad; repetir la lectura es seguro y no usa credenciales.', engineOperation: 'engine.read.market', registrationName: 'BSTOCKS_REFRESH_FAILED', separatedReady: true }),
  task({ id: 'strategy-live-market-lease', owner: priv, interval: '1 s mientras haya observaciones públicas', sourceFile: 'server/strategy-live-market.ts', sourceMarkers: ['setInterval(()=>this.expire(),1000)'], effects: ['read'], onFailure: 'La observación pública no tiene permiso de compra; si el temporizador falla se liberan las suscripciones al caducar y se vuelve a consultar el par, sin tocar órdenes ni posiciones.', engineOperation: 'engine.read.market', separatedReady: false }),
  task({ id: 'probability-refresh', owner: priv, interval: '15 s', sourceFile: 'server/profile-context.ts', sourceMarkers: ["every(15_000, 'PROBABILITY_REFRESH_FAILED'"], effects: ['network-read', 'cache-write'], onFailure: 'Conservar la probabilidad almacenada y mostrar el error de mercado en la vista; no bloquea la operación del motor.', engineOperation: 'engine.read.configuration', registrationName: 'PROBABILITY_REFRESH_FAILED', separatedReady: false }),
  task({ id: 'telegram-public-ip-check', owner: priv, interval: '60 s', sourceFile: 'server/profile-context.ts', sourceMarkers: ["every(60_000, 'PUBLIC_IP_CHECK_FAILED'"], effects: ['network-read', 'alert-send'], onFailure: 'Registrar el fallo de IP pública y avisar por el canal disponible; no reenviar la misma alerta hasta el siguiente ciclo.', engineOperation: 'engine.alerts.tick', registrationName: 'PUBLIC_IP_CHECK_FAILED', separatedReady: false }),
  task({ id: 'telegram-connection-check', owner: priv, interval: '60 s por entorno (real y testnet)', sourceFile: 'server/profile-context.ts', sourceMarkers: ["every(60_000,'BINANCE_CONNECTION_CHECK_FAILED'"], effects: ['network-read', 'alert-send'], onFailure: 'Avisar salud/conexión con deduplicación; comprobar clave, permisos e IP en Binance antes de atribuir la causa.', engineOperation: 'engine.alerts.tick', registrationName: 'BINANCE_CONNECTION_CHECK_FAILED', separatedReady: false }),
  task({ id: 'telegram-alerts-tick', owner: priv, interval: '60 s', sourceFile: 'server/profile-context.ts', sourceMarkers: ["every(60_000, 'TELEGRAM_ALERT_REFRESH_FAILED'"], effects: ['alert-send', 'network-read'], onFailure: 'Los avisos pendientes quedan para el siguiente tick con deduplicación; nunca marcar entregado sin confirmación del envío.', engineOperation: 'engine.alerts.tick', registrationName: 'TELEGRAM_ALERT_REFRESH_FAILED', separatedReady: false }),
  task({ id: 'after-sale-tick', owner: priv, interval: '1 s', sourceFile: 'server/profile-context.ts', sourceMarkers: ['setInterval(() => afterSaleStarts.tick(), 1000)'], effects: ['schedule', 'order'], onFailure: 'Consultar la espera/recibo afectado antes de rearmar; la venta ya detectada no debe disparar una segunda activación.', engineOperation: 'engine.after-sale.arm', separatedReady: true }),
  task({ id: 'activation-queue-wake', owner: priv, interval: 'al vencimiento del próximo trabajo (timeout)', sourceFile: 'server/activation-queue.ts', sourceMarkers: ['this.wake=setTimeout(()=>this.kick()'], effects: ['schedule', 'order'], onFailure: 'La cola persiste sus trabajos: al recuperarse se reanuda desde el recibo; no encolar de nuevo un robot ya activado.', engineOperation: 'engine.activation.enqueue', separatedReady: true }),
  task({ id: 'engine-instance-lock-heartbeat', owner: priv, interval: '2 s (configurable)', sourceFile: 'server/engine-instance-lock.ts', sourceMarkers: ['const timer = setInterval('], effects: ['lifecycle'], onFailure: 'Si el latido pierde la propiedad (assertOwned), el proceso debe detenerse antes de nuevas órdenes y escalar; nunca continuar como segunda instancia.', engineOperation: 'engine.status', separatedReady: true }),
  task({ id: 'host-backup-timer', owner: host, interval: 'diario 03:20 UTC (systemd)', sourceFile: 'deploy/vps/robot-t-backup.timer', sourceMarkers: ['OnCalendar=*-*-* 03:20:00 UTC'], effects: ['backup', 'file-write'], onFailure: 'Revisar `systemctl status robot-t-backup.timer`, el último snapshot restic y reintentar solo la copia externa.', separatedReady: true }),
  task({ id: 'host-watch-timer', owner: host, interval: 'cada 60 s (systemd)', sourceFile: 'deploy/vps/robot-t-watch.timer', sourceMarkers: ['OnUnitActiveSec=60s'], effects: ['network-read', 'alert-send'], onFailure: 'Si el monitor no envía, el observador externo debe avisar por otro canal; revisar watch.py y sus credenciales sin tocar el motor.', separatedReady: true }),
];

export class VpsOperationBlockedError extends Error {
  readonly name = 'VpsOperationBlockedError';
  constructor(readonly code: 'VPS_OPERATION_NOT_MIGRATED' | 'SEPARATED_ENGINE_UNAVAILABLE' | 'SEPARATED_CREDENTIAL_SERVICE_UNAVAILABLE', message: string) {
    super(message);
  }
}

export interface VpsOperationGuardOptions {
  mode?: VpsOperationMode;
  privateEngineReady?: boolean;
  credentialServiceReady?: boolean;
}

/**
 * Guarda del modo separado: una ruta no migrada se bloquea y, si el proceso
 * privado falla, se bloquea también — nunca se cae al motor incrustado.
 */
export function assertVpsOperationAllowed(entry: VpsRouteOperation, options: VpsOperationGuardOptions = {}): void {
  const mode = options.mode ?? 'local';
  if (mode === 'local') return;
  if (!entry.migrated) {
    throw new VpsOperationBlockedError('VPS_OPERATION_NOT_MIGRATED',
      `Ruta no migrada al modo separado: ${entry.method} ${entry.path} (${entry.owner}).`);
  }
  if (entry.owner === 'private-engine' && options.privateEngineReady === false) {
    throw new VpsOperationBlockedError('SEPARATED_ENGINE_UNAVAILABLE',
      `Motor privado no disponible para ${entry.method} ${entry.path}; prohibido usar el motor incrustado como respaldo.`);
  }
  if (entry.owner === 'credential-service' && options.credentialServiceReady === false) {
    throw new VpsOperationBlockedError('SEPARATED_CREDENTIAL_SERVICE_UNAVAILABLE',
      `Servicio privado de credenciales no disponible para ${entry.method} ${entry.path}; prohibido usar el motor incrustado como respaldo.`);
  }
}

export function isVpsOperationAllowed(entry: VpsRouteOperation, options: VpsOperationGuardOptions = {}): boolean {
  try { assertVpsOperationAllowed(entry, options); return true; }
  catch { return false; }
}
