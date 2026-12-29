import type { Store } from './store';
import type { Runtime } from './runtime';
import { protectedPositions, stopProtectionPositionView } from './preset-state';
import { decodeActivationJobs } from '../shared/activations';
import {
  ENGINE_READ_MAX_PAGE,
  EngineCommandError,
  type EngineCommand,
  type EngineCommandHandlers,
  type EngineScope,
} from './worker-access';

/**
 * M45 read handlers, executed inside the private engine process (the owner of
 * the operational store/runtime). They never accept SQL, paths, URLs or secret
 * selectors: inputs are only the typed page (limit/cursor) from the command,
 * and the account/credential version always comes from the server scope.
 */

type ReadCommand<T extends EngineCommand['type']> = Extract<EngineCommand, { type: T }>;

const DEFAULT_PAGE_SIZE = 50;

export function paginateById<T extends { id: string }>(rows: readonly T[], cursor: string | undefined, limit: number | undefined): { page: T[]; nextCursor: string | null; total: number } {
  const size = Math.min(limit ?? DEFAULT_PAGE_SIZE, ENGINE_READ_MAX_PAGE);
  let start = 0;
  if (cursor !== undefined) {
    const index = rows.findIndex(row => row.id === cursor);
    if (index < 0) throw new EngineCommandError('INVALID_CURSOR', 'El cursor de paginación no corresponde a esta lista.', 400);
    start = index + 1;
  }
  const page = rows.slice(start, start + size);
  return { page, nextCursor: start + page.length < rows.length ? page[page.length - 1].id : null, total: rows.length };
}

const newestFirst = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
  b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);

export function createEngineReadHandlers(deps: { store: Store; runtime: Runtime; scope: EngineScope; now?: () => number }): Pick<EngineCommandHandlers, 'readPositions' | 'readDashboard' | 'readQueue' | 'readConfiguration'> {
  const { store, runtime, scope } = deps;
  const now = deps.now ?? Date.now;
  const meta = (command: ReadCommand<'engine.read.positions'> | ReadCommand<'engine.read.dashboard'> | ReadCommand<'engine.read.queue'> | ReadCommand<'engine.read.configuration'>) => ({
    correlationId: command.correlationId,
    purpose: command.purpose,
    scope,
    actorUserId: command.actor.userId,
    generatedAt: new Date(now()).toISOString(),
  });
  const byScopePresetOrder = (a: { sortOrder: number; id: string }, b: { sortOrder: number; id: string }) =>
    a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);

  return {
    readPositions: (command: ReadCommand<'engine.read.positions'>) => {
      if (scope.environment !== 'demo') {
        throw new EngineCommandError('UNSUPPORTED_COMMAND', 'La lectura de posiciones de M45 solo está disponible en Demo.', 403);
      }
      const rows = protectedPositions(store, environment => runtime.profileFor(environment))
        .filter(bot => bot.environment === 'demo')
        .sort(newestFirst);
      const { page, nextCursor, total } = paginateById(rows, command.cursor, command.limit);
      return { ...meta(command), positions: page.map(bot => stopProtectionPositionView(bot)), nextCursor, total };
    },

    readDashboard: (command: ReadCommand<'engine.read.dashboard'>) => {
      const engine = runtime.get(scope.environment);
      const visible = (bot: { id: string; environment: typeof scope.environment }) =>
        store.profileVisible(bot.id, runtime.profileFor(bot.environment));
      const rows = [...store.activeBots(), ...store.dashboardPositions()].filter(visible);
      const dash = engine.dashboardSnapshot(rows);
      // Summary only: the bots array stays inside the engine process.
      return {
        ...meta(command),
        environment: dash.environment,
        connected: dash.connected,
        stream: dash.stream,
        ...(dash.error ? { error: dash.error.slice(0, 500) } : {}),
        ...(dash.balanceError ? { balanceError: dash.balanceError.slice(0, 500) } : {}),
        ...(dash.balanceUpdatedAt ? { balanceUpdatedAt: dash.balanceUpdatedAt } : {}),
        ...(dash.balancePending ? { balancePending: true } : {}),
        ...(dash.usdtTotal !== undefined ? { usdtTotal: dash.usdtTotal } : {}),
        ...(dash.usdtLocked !== undefined ? { usdtLocked: dash.usdtLocked } : {}),
        reserved: dash.reserved,
        invested: dash.invested,
        ...(dash.available !== undefined ? { available: dash.available } : {}),
        openPnl: dash.openPnl,
        openPnlPercent: dash.openPnlPercent,
        ...(dash.openPositionsCount !== undefined ? { openPositionsCount: dash.openPositionsCount } : {}),
        ...(dash.openPositionsUnpriced !== undefined ? { openPositionsUnpriced: dash.openPositionsUnpriced } : {}),
        ...(dash.openPositionsStale !== undefined ? { openPositionsStale: dash.openPositionsStale } : {}),
        utilization: dash.utilization,
        botsRevision: store.botRevision(),
      };
    },

    readQueue: (command: ReadCommand<'engine.read.queue'>) => {
      // The web process keeps an in-memory ActivationQueue cache; the owner
      // process reads the persisted rows and strips the embedded preset.
      const stored = store.get<unknown>('activation-queue') ?? [];
      const jobs = decodeActivationJobs(stored);
      if (!jobs) throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La cola persistida del motor no es válida.', 502);
      const rows = jobs
        .filter(job => job.environment === scope.environment)
        .map(job => ({ ...job, ...(job.error ? { error: job.error.slice(0, 500) } : {}) }))
        .sort(newestFirst);
      const { page, nextCursor, total } = paginateById(rows, command.cursor, command.limit);
      return { ...meta(command), jobs: page, nextCursor, total };
    },

    readConfiguration: (command: ReadCommand<'engine.read.configuration'>) => {
      const settings = runtime.settings();
      const presets = store.presets()
        .filter(preset => preset.environment === scope.environment)
        .sort(byScopePresetOrder);
      const { page, nextCursor, total } = paginateById(presets, command.cursor, command.limit);
      return {
        ...meta(command),
        settings: {
          environment: settings.environment,
          configured: settings.configured,
          availableModes: settings.availableModes,
          // Masked key markers and selection hashes never leave the engine.
          profiles: settings.profiles.map(profile => ({
            environment: profile.environment,
            configured: profile.configured,
            activeBots: profile.activeBots,
          })),
        },
        presets: page.map(preset => ({
          id: preset.id,
          environment: preset.environment,
          ...(preset.revision !== undefined ? { revision: preset.revision } : {}),
          sortOrder: preset.sortOrder,
          createdAt: preset.createdAt,
          updatedAt: preset.updatedAt,
          ...(preset.loopEnabled ? { loopEnabled: true } : {}),
          waitingForSale: !!preset.afterSale,
          config: structuredClone(preset.config),
        })),
        nextCursor,
        total,
      };
    },
  };
}
