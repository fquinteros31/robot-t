import type { Express, NextFunction, Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ENGINE_COMMAND_PURPOSE,
  ENGINE_UNAVAILABLE_MESSAGE,
  EngineCommandError,
  type EngineScope,
  type VerifiedEngineActor,
} from './worker-access';
import { CachedEngineReader, type EngineReadOutcome, type EngineSendClient } from './engine-read';
import { configSchema } from './rules';
import { retryDeadline } from './activation-deadline';
import { normalizeSymbol } from '../shared/symbol';
import { decodeEmergencyPublicState } from '../shared/emergency';
import { MAX_POLICY_USDT } from './trading-policy';
import { vpsRouteOperationForRequest } from '../shared/vps-operations';
import type { BotConfig, Environment } from '../shared/types';
import type { EngineConfigurationPresetView, EngineConfigurationRead } from './worker-access';

/**
 * Modo web separado (M44/M45/M46): las rutas migradas del catálogo
 * `shared/vps-operations.ts` se resuelven solo por el cliente privado tipado;
 * las no migradas se bloquean fail-closed y ningún fallo del canal cae al
 * Store/Runtime incrustado. El modo local no registra nada de esto.
 */
export interface SeparatedActor {
  userId: string;
  sessionId?: string;
  profileId: string;
}

export interface SeparatedRoutesDeps {
  client?: EngineSendClient;
  resolveScope(environment: Environment): EngineScope;
  actorFor(req: Request): SeparatedActor;
  defaultEnvironment(): Environment;
  selectedEnvironment(value: unknown): Environment;
  executionConfig(config: BotConfig): BotConfig;
}

class SeparatedHttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const STATUS_BY_CODE: Record<string, number> = {
  ENGINE_UNAVAILABLE: 503,
  TOO_MANY_PENDING_CALLS: 503,
  ENGINE_PROTOCOL_ERROR: 502,
  ENGINE_ERROR: 502,
  INVALID_CURSOR: 400,
  INVALID_COMMAND: 400,
  VERSION_CONFLICT: 409,
  OPERATION_CONFLICT: 409,
  COMMAND_CONFLICT: 409,
  COMMAND_FAILED: 409,
  APPROVAL_REQUIRED: 403,
  UNAUTHORIZED: 403,
  OUT_OF_SCOPE: 403,
  UNSUPPORTED_COMMAND: 403,
  ENGINE_COMMAND_FAILED: 403,
};

function requestIdOf(res: Response): unknown {
  return res.getHeader('X-Request-Id');
}

function respondEngineError(res: Response, error: unknown): void {
  const requestId = requestIdOf(res);
  if (error instanceof SeparatedHttpError) {
    res.status(error.status).json({ code: error.code, error: error.message, requestId });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({
      code: 'VALIDATION_ERROR',
      error: error.issues.map(issue => issue.message).join('\n'),
      requestId,
    });
    return;
  }
  if (error instanceof EngineCommandError) {
    const status = STATUS_BY_CODE[error.code] ?? (/CONFLICT/.test(error.code) ? 409 : 502);
    res.status(status).json({ code: error.code, error: error.message, requestId });
    return;
  }
  // Canal caído, timeout u otro fallo de transporte: nunca un handler local.
  res.status(503).json({ code: 'ENGINE_UNAVAILABLE', error: ENGINE_UNAVAILABLE_MESSAGE, requestId });
}

function recordOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una respuesta inválida.', 502);
  }
  return value as Record<string, unknown>;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * Guarda del modo separado. Se registra después de la autenticación de la
 * API (sesión/CSRF/contexto): una sesión inválida nunca llega aquí ni al
 * cliente privado. Bloquea las rutas no migradas del catálogo antes de
 * tocar datos operativos; las migradas siguen su curso (aprobación y
 * drenaje incluidos) hasta el handler separado.
 */
export function separatedModeGuard(deps: { client?: EngineSendClient }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const entry = vpsRouteOperationForRequest(req.method, `${req.baseUrl}${req.path}`);
    if (!entry || entry.owner === 'web') return next();
    if (!entry.migrated) {
      res.status(503).json({
        code: 'ROUTE_NOT_MIGRATED',
        error: `Ruta no migrada al modo separado: ${entry.method} ${entry.path}.`,
        ...(entry.engineOperation ? { operation: entry.engineOperation } : {}),
        requestId: requestIdOf(res),
      });
      return;
    }
    if (!deps.client) {
      res.status(503).json({ code: 'ENGINE_UNAVAILABLE', error: ENGINE_UNAVAILABLE_MESSAGE, requestId: requestIdOf(res) });
      return;
    }
    next();
  };
}

const environmentSchema = z.enum(['demo', 'testnet', 'real']);
const positionExitSchema = z.object({
  existingExitId: z.number().int().positive().optional(),
  initialStop: z.string().regex(/^\d+(?:\.\d+)?$/).max(30).optional(),
  initialStopPercent: z.number().gt(-100).max(10000).optional(),
  acceptExistingQuantity: z.boolean().optional(),
  replaceExistingExit: z.boolean().optional(),
});
const exitFields = (input: {
  existingExitId?: number; initialStop?: string; initialStopPercent?: number;
  acceptExistingQuantity?: boolean; replaceExistingExit?: boolean;
}) => ({
  ...(input.existingExitId !== undefined ? { existingExitId: input.existingExitId } : {}),
  ...(input.initialStop !== undefined ? { initialStop: input.initialStop } : {}),
  ...(input.initialStopPercent !== undefined ? { initialStopPercent: input.initialStopPercent } : {}),
  ...(input.acceptExistingQuantity !== undefined ? { acceptExistingQuantity: input.acceptExistingQuantity } : {}),
  ...(input.replaceExistingExit !== undefined ? { replaceExistingExit: input.replaceExistingExit } : {}),
});
const presetWriteSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  sortOrder: z.number().int().min(-999999999).max(999999999),
  environment: environmentSchema,
  config: configSchema,
  afterSalePositionId: z.uuid().nullable().optional(),
  afterSaleExternal: z.object({
    buyOrderId: z.number().int().positive(),
    exitOrderId: z.number().int().positive(),
    acceptExistingQuantity: z.boolean().optional(),
  }).strict().nullable().optional(),
}).strict();

interface EntryStateResult {
  operationId?: string;
  state?: string;
  paused: boolean;
  version: number;
  reason?: string;
  at?: string;
  queuedActivations?: number;
  openEntries?: number;
  operation?: unknown;
}

function emergencyResponse(state: EntryStateResult, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const decoded = decodeEmergencyPublicState({
    paused: state.paused,
    reason: state.reason,
    at: state.at,
    openEntries: state.openEntries,
    queuedActivations: state.queuedActivations,
  });
  if (!decoded) throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió un estado de pausa inválido.', 502);
  return { ...decoded, version: state.version, ...extra };
}

export function registerEarlySeparatedRoutes(app: Express, deps: SeparatedRoutesDeps): void {
  registerSeparatedRoutes(app, deps, 'early');
}

export function registerLateSeparatedRoutes(app: Express, deps: SeparatedRoutesDeps): void {
  registerSeparatedRoutes(app, deps, 'late');
}

function registerSeparatedRoutes(app: Express, deps: SeparatedRoutesDeps, phase: 'early' | 'late'): void {
  const reader = deps.client
    ? new CachedEngineReader(deps.client, environment => deps.resolveScope(environment ?? deps.defaultEnvironment()))
    : undefined;
  const send = async (command: unknown): Promise<unknown> => {
    if (!deps.client) throw new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503);
    return deps.client.send(command);
  };
  const verifiedActor = (req: Request): VerifiedEngineActor => {
    const actor = deps.actorFor(req);
    return { userId: actor.userId, ...(actor.sessionId ? { sessionId: actor.sessionId } : {}), verified: true };
  };
  const plainActor = (req: Request): { userId: string; sessionId?: string } => {
    const actor = deps.actorFor(req);
    return { userId: actor.userId, ...(actor.sessionId ? { sessionId: actor.sessionId } : {}) };
  };
  const requireReader = (): CachedEngineReader => {
    if (!reader) throw new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503);
    return reader;
  };
  const staleFields = (outcome: EngineReadOutcome<unknown>): Record<string, unknown> =>
    outcome.stale ? { stale: true, fetchedAt: outcome.fetchedAt, ...(outcome.error ? { engineError: outcome.error } : {}) } : {};
  const uncertainHandled = (res: Response, result: unknown): boolean => {
    if (!result || typeof result !== 'object') return false;
    const record = result as Record<string, unknown>;
    if (record.state !== 'uncertain') return false;
    res.status(503).json({
      code: typeof record.code === 'string' ? record.code : 'UNCERTAIN_EFFECT',
      error: 'El motor no confirmó el resultado de la operación; consulta la operación por su id antes de repetirla.',
      operationId: record.operationId,
      ...(typeof record.recovery === 'string' ? { recovery: record.recovery } : {}),
      requestId: requestIdOf(res),
    });
    return true;
  };
  const handle = (handler: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      try { await handler(req, res); }
      catch (error) { if (!res.headersSent) respondEngineError(res, error); }
    };
  const queryEnvironment = (req: Request): Environment => deps.selectedEnvironment(req.query.environment);
  const bodyEnvironment = (req: Request, body: unknown): Environment => {
    const value = body && typeof body === 'object' ? (body as { environment?: unknown }).environment : undefined;
    return environmentSchema.safeParse(value).success
      ? environmentSchema.parse(value)
      : queryEnvironment(req);
  };
  const approvalIdOf = (body: unknown): string | undefined => {
    const value = body && typeof body === 'object' ? (body as { approvalId?: unknown }).approvalId : undefined;
    return typeof value === 'string' && z.uuid().safeParse(value).success ? value : undefined;
  };

  const entryState = async (req: Request, env: Environment, operationId?: string): Promise<EntryStateResult> => {
    const result = recordOf(await send({
      type: 'engine.entry.state',
      scope: deps.resolveScope(env),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.entryState,
      ...(operationId ? { operationId } : {}),
    }));
    if (typeof result.paused !== 'boolean' || typeof result.version !== 'number' || !Number.isInteger(result.version)) {
      throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió un estado de pausa inválido.', 502);
    }
    return {
      ...(typeof result.operationId === 'string' ? { operationId: result.operationId } : {}),
      ...(typeof result.state === 'string' ? { state: result.state } : {}),
      paused: result.paused,
      version: result.version,
      ...(textOf(result.reason) ? { reason: textOf(result.reason) } : {}),
      ...(textOf(result.at) ? { at: textOf(result.at) } : {}),
      ...(typeof result.queuedActivations === 'number' ? { queuedActivations: result.queuedActivations } : {}),
      ...(typeof result.openEntries === 'number' ? { openEntries: result.openEntries } : {}),
      ...(result.operation !== undefined ? { operation: result.operation } : {}),
    };
  };

  async function readAll<T extends { nextCursor: string | null; total: number }>(
    readPage: (cursor?: string) => Promise<EngineReadOutcome<T>>,
  ): Promise<{ pages: T[]; stale: boolean; fetchedAt?: string }> {
    const pages: T[] = [];
    let cursor: string | undefined;
    let stale = false;
    let fetchedAt: string | undefined;
    for (let page = 0; page < 100; page++) {
      const outcome = await readPage(cursor);
      if (outcome.stale) stale = true;
      fetchedAt ??= outcome.fetchedAt;
      pages.push(outcome.data);
      if (!outcome.data.nextCursor) return { pages, stale, fetchedAt };
      cursor = outcome.data.nextCursor;
    }
    throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La lectura paginada del motor no termina dentro del límite.', 502);
  }

  const configurationFresh = async (req: Request, env: Environment): Promise<{ presets: EngineConfigurationPresetView[]; settings: EngineConfigurationRead['settings'] }> => {
    const scope = deps.resolveScope(env);
    const actor = verifiedActor(req);
    const presets: EngineConfigurationPresetView[] = [];
    let settings: EngineConfigurationRead['settings'] | undefined;
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const outcome = await requireReader().readConfiguration({ actor, scope, limit: 100, ...(cursor ? { cursor } : {}) });
      if (outcome.stale) throw new EngineCommandError('ENGINE_UNAVAILABLE', ENGINE_UNAVAILABLE_MESSAGE, 503);
      settings ??= outcome.data.settings;
      presets.push(...outcome.data.presets);
      if (!outcome.data.nextCursor) return { presets, settings: settings! };
      cursor = outcome.data.nextCursor;
    }
    throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'La lectura paginada del motor no termina dentro del límite.', 502);
  };

  const presetsById = async (req: Request, preferred: Environment, wantedIds: readonly string[] = []): Promise<Map<string, EngineConfigurationPresetView>> => {
    const byId = new Map<string, EngineConfigurationPresetView>();
    const envs = [...new Set<Environment>([preferred, 'demo', 'testnet', 'real'])];
    for (const env of envs) {
      const { presets } = await configurationFresh(req, env);
      for (const preset of presets) if (!byId.has(preset.id)) byId.set(preset.id, preset);
      // Un solo ámbito por petición si ya están todos los robots pedidos.
      if (wantedIds.length && wantedIds.every(id => byId.has(id))) break;
    }
    return byId;
  };

  const findPreset = async (req: Request, presetId: string, preferred: Environment): Promise<EngineConfigurationPresetView | undefined> =>
    (await presetsById(req, preferred, [presetId])).get(presetId);

  if (phase === 'early') {
    // Estado y control de la pausa de entradas, y política de trading. Se
    // registran tras el middleware de aprobación y antes de los handlers
    // locales equivalentes: en separado nunca llegan a ejecutarse.
    app.get('/api/emergency', handle(async (req, res) => {
      const query = z.object({ operationId: z.uuid().optional() }).strict().parse(req.query);
      const state = await entryState(req, deps.defaultEnvironment(), query.operationId);
      res.json(emergencyResponse(state, state.operation !== undefined ? { operation: state.operation } : {}));
    }));

    const pauseOrResume = (paused: boolean) => handle(async (req, res) => {
      const body = z.object({
        reason: z.string().max(300).optional(),
        operationId: z.uuid().optional(),
        expectedVersion: z.number().int().nonnegative().optional(),
        approvalId: z.uuid().optional(),
      }).strict().parse(req.body ?? {});
      const env = deps.defaultEnvironment();
      const scope = deps.resolveScope(env);
      const before = await entryState(req, env);
      const operationId = body.operationId ?? randomUUID();
      const result = recordOf(await send(paused ? {
        type: 'engine.entry.pause', scope, actor: verifiedActor(req),
        purpose: ENGINE_COMMAND_PURPOSE.entryPause, operationId,
        expectedVersion: body.expectedVersion ?? before.version,
        ...(body.reason ? { reason: body.reason } : {}),
      } : {
        type: 'engine.entry.resume', scope, actor: verifiedActor(req),
        purpose: ENGINE_COMMAND_PURPOSE.entryResume, operationId,
        expectedVersion: body.expectedVersion ?? before.version,
        ...(approvalIdOf(body) ? { approvalId: approvalIdOf(body) } : {}),
      }));
      if (uncertainHandled(res, result)) return;
      if (result.paused !== paused || typeof result.version !== 'number') {
        throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió un resultado de pausa inválido.', 502);
      }
      res.json(emergencyResponse({
        paused, version: result.version,
        ...(textOf(result.reason) ? { reason: textOf(result.reason) } : {}),
        ...(textOf(result.at) ? { at: textOf(result.at) } : {}),
        openEntries: before.openEntries, queuedActivations: before.queuedActivations,
      }, { operationId, ...(!paused ? { queueResumed: true } : {}) }));
    });
    app.post('/api/emergency/pause', pauseOrResume(true));
    app.post('/api/emergency/resume', pauseOrResume(false));

    app.put('/api/trading-policy', handle(async (req, res) => {
      const body = z.object({
        maxOrderUsdt: z.number().finite().positive().max(MAX_POLICY_USDT),
        maxExposureUsdt: z.number().finite().positive().max(MAX_POLICY_USDT),
      }).strict().parse(req.body);
      const result = recordOf(await send({
        type: 'engine.policy.update',
        scope: deps.resolveScope(deps.defaultEnvironment()),
        actor: plainActor(req),
        maxOrderUsdt: body.maxOrderUsdt,
        maxExposureUsdt: body.maxExposureUsdt,
        confirmedByPasskey: true,
      }));
      if (typeof result.maxOrderUsdt !== 'number' || typeof result.maxExposureUsdt !== 'number') {
        throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió una política inválida.', 502);
      }
      res.json(result);
    }));
    return;
  }

  // Fase tardía: tras sesión/CSRF/contexto, aprobación y drenaje.
  app.get('/api/settings', handle(async (req, res) => {
    const env = queryEnvironment(req);
    const outcome = await requireReader().readConfiguration({ actor: verifiedActor(req), scope: deps.resolveScope(env), limit: 1 });
    const settings = outcome.data.settings;
    res.json({
      environment: settings.environment,
      configured: settings.configured,
      availableModes: settings.availableModes,
      profiles: settings.profiles.map(profile => ({
        environment: profile.environment,
        configured: profile.configured,
        activeBots: profile.activeBots,
        apiKey: profile.configured ? '••••••••' : null,
        selectionVersion: null,
      })),
      ...staleFields(outcome),
    });
  }));

  app.get('/api/stop-protection/positions', handle(async (req, res) => {
    const query = z.object({ view: z.literal('versioned').optional(), since: z.string().min(1).max(256).optional() }).strict()
      .refine(q => q.view !== undefined || q.since === undefined, 'since requiere view=versioned').parse(req.query);
    const scope = deps.resolveScope('demo');
    const actor = verifiedActor(req);
    const { pages, stale, fetchedAt } = await readAll(async cursor => {
      const outcome = await requireReader().readPositions({ actor, scope, limit: 100, ...(cursor ? { cursor } : {}) });
      return outcome;
    });
    const positions = pages.flatMap(page => page.positions);
    const staleExtra = stale ? { stale: true, ...(fetchedAt ? { fetchedAt } : {}) } : {};
    if (query.view === undefined) {
      if (stale) {
        res.setHeader('X-Engine-Stale', 'true');
        if (fetchedAt) res.setHeader('X-Engine-Fetched-At', fetchedAt);
      }
      res.json(positions);
      return;
    }
    const version = createHash('sha256').update(JSON.stringify({ scope, positions })).digest('hex');
    if (query.since === version) {
      res.json({ version, ...staleExtra });
      return;
    }
    res.json({ version, positions, ...staleExtra });
  }));

  app.get('/api/activations', handle(async (req, res) => {
    const env = queryEnvironment(req);
    const { pages, stale, fetchedAt } = await readAll(async cursor =>
      requireReader().readQueue({ actor: verifiedActor(req), scope: deps.resolveScope(env), limit: 100, ...(cursor ? { cursor } : {}) }));
    if (stale) {
      res.setHeader('X-Engine-Stale', 'true');
      if (fetchedAt) res.setHeader('X-Engine-Fetched-At', fetchedAt);
    }
    res.json(pages.flatMap(page => page.jobs));
  }));

  app.post('/api/bots', handle(async (req, res) => {
    const body = z.object({ requestId: z.uuid(), config: configSchema, environment: environmentSchema }).strict().parse(req.body);
    if (body.environment === 'real') {
      throw new SeparatedHttpError(409, 'REAL_CONFIRMATION_REQUIRED', 'Para crear y activar un robot real, guarda primero su configuración y confirma desde la tabla de robots.');
    }
    const result = recordOf(await send({
      type: 'engine.entry.create',
      scope: deps.resolveScope(body.environment),
      actor: plainActor(req),
      requestId: body.requestId,
      config: deps.executionConfig(body.config),
    }));
    res.status(201).json(result);
  }));

  app.post('/api/bots/:id/cancel', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const result = recordOf(await send({
      type: 'engine.cancel',
      scope: deps.resolveScope(bodyEnvironment(req, req.body)),
      actor: plainActor(req),
      botId: id,
    }));
    res.status(202).json(result);
  }));

  app.post('/api/bots/:id/reprotect', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const body = z.object({ operationId: z.uuid().optional(), approvalId: z.uuid().optional() }).strict().parse(req.body ?? {});
    const operationId = body.operationId ?? randomUUID();
    const result = recordOf(await send({
      type: 'engine.bot.reprotect',
      scope: deps.resolveScope(bodyEnvironment(req, body)),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.botReprotect,
      operationId, botId: id,
      ...(approvalIdOf(body) ? { approvalId: approvalIdOf(body) } : {}),
    }));
    if (uncertainHandled(res, result)) return;
    res.json({ ...result, id });
  }));

  app.post('/api/activations', handle(async (req, res) => {
    const body = z.object({
      ids: z.array(z.uuid()).min(1).max(500),
      operationId: z.uuid().optional(),
      proposalId: z.uuid().optional(),
      confirmedReal: z.record(z.uuid(), z.string()).optional(),
      retryNow: z.literal(true).optional(),
      maxStartTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),
      approvalId: z.uuid().optional(),
    }).strict().parse(req.body);
    if (body.retryNow) {
      throw new SeparatedHttpError(503, 'SEPARATED_RETRY_UNSUPPORTED', 'Reintentar ahora no está migrado al modo separado; consulta el recibo por su id antes de repetir.');
    }
    let startDeadlineAt: string | undefined;
    try { startDeadlineAt = retryDeadline(body.maxStartTime); }
    catch (error) { throw new SeparatedHttpError(400, 'VALIDATION_ERROR', error instanceof Error ? error.message : 'Hora máxima inválida'); }
    const byId = await presetsById(req, deps.defaultEnvironment(), body.ids);
    const presets = [...new Set(body.ids)].map(id => byId.get(id));
    if (presets.some(preset => !preset)) {
      throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'Configuración de robot no encontrada.');
    }
    const found = presets as EngineConfigurationPresetView[];
    for (const preset of found) {
      const confirmed = body.confirmedReal?.[preset.id];
      if (preset.environment === 'real' && confirmed !== preset.updatedAt) {
        throw new SeparatedHttpError(409, 'REAL_CONFIRMATION_REQUIRED', 'Revisa la cuenta y la configuración actualizada antes de confirmar la activación real.');
      }
      if (preset.environment !== 'real' && confirmed !== undefined) {
        throw new SeparatedHttpError(409, 'REAL_CONFIRMATION_REQUIRED', 'Revisa la cuenta y la configuración actualizada antes de confirmar la activación real.');
      }
    }
    const environments = [...new Set(found.map(preset => preset.environment))];
    if (environments.length !== 1) {
      throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'La activación separada admite robots de un solo entorno por solicitud.');
    }
    const operationId = body.operationId ?? randomUUID();
    const result = recordOf(await send({
      type: 'engine.activation.enqueue',
      scope: deps.resolveScope(environments[0]),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.activationEnqueue,
      operationId,
      presetIds: body.ids,
      expectedRevisions: Object.fromEntries(found.map(preset => [preset.id, preset.revision ?? 0])),
      ...(startDeadlineAt ? { startDeadlineAt } : {}),
      ...(approvalIdOf(body) ? { approvalId: approvalIdOf(body) } : {}),
    }));
    if (uncertainHandled(res, result)) return;
    if (body.operationId && result.receipt !== undefined) {
      res.status(202).json(result.receipt);
      return;
    }
    res.status(202).json(Array.isArray(result.jobs) ? result.jobs : result);
  }));

  app.post('/api/activations/:id/cancel', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const body = z.object({ operationId: z.uuid().optional(), environment: environmentSchema.optional() }).strict().parse(req.body ?? {});
    const operationId = body.operationId ?? randomUUID();
    const result = recordOf(await send({
      type: 'engine.activation.cancel',
      scope: deps.resolveScope(bodyEnvironment(req, body)),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.activationCancel,
      operationId, activationId: id, expectedStatus: 'queued',
    }));
    if (uncertainHandled(res, result)) return;
    res.json(recordOf(result.job));
  }));

  app.get('/api/activation-operations/:id', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const result = recordOf(await send({
      type: 'engine.operation.query',
      scope: deps.resolveScope(queryEnvironment(req)),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.operationQuery,
      operationId: id,
    }));
    if (result.state === 'not-found') {
      res.status(404).json({ code: 'ACTIVATION_OPERATION_NOT_FOUND', error: 'La solicitud todavía no figura en el servicio.', requestId: requestIdOf(res) });
      return;
    }
    res.json(result.receipt !== undefined && result.receipt !== null && typeof result.receipt === 'object' ? result.receipt : result);
  }));

  app.post('/api/activation-operations/:id/close-missing', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const result = recordOf(await send({
      type: 'engine.activation.close-missing',
      scope: deps.resolveScope(queryEnvironment(req)),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.activationCloseMissing,
      operationId: id,
    }));
    if (uncertainHandled(res, result)) return;
    res.json(result.receipt !== undefined ? result.receipt : result);
  }));

  app.post('/api/presets/:id/after-sale', handle(async (req, res) => {
    const presetId = z.uuid().parse(req.params.id);
    const body = z.object({
      positionId: z.uuid(), confirmedVersion: z.string().optional(),
      proposalId: z.uuid().optional(), operationId: z.uuid().optional(),
    }).strict().parse(req.body);
    const preset = await findPreset(req, presetId, deps.defaultEnvironment());
    if (!preset) throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'Configuración de robot no encontrada.');
    if (preset.environment === 'real') {
      throw new SeparatedHttpError(503, 'SEPARATED_REAL_APPROVAL_PENDING', 'La espera tras venta en Real exige el puente de aprobación exacta del contenido, aún no migrado al modo separado.');
    }
    const operationId = body.operationId ?? randomUUID();
    const result = recordOf(await send({
      type: 'engine.after-sale.arm',
      scope: deps.resolveScope(preset.environment),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.afterSaleArm,
      operationId, presetId, positionId: body.positionId,
      expectedRevision: preset.revision ?? 0,
    }));
    if (uncertainHandled(res, result)) return;
    res.status(202).json(result);
  }));

  app.post('/api/presets/:id/after-sale/cancel', handle(async (req, res) => {
    const presetId = z.uuid().parse(req.params.id);
    const body = z.object({ operationId: z.uuid().optional(), environment: environmentSchema.optional() }).strict().parse(req.body ?? {});
    const preset = await findPreset(req, presetId, body.environment ?? deps.defaultEnvironment());
    if (!preset) throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'Configuración de robot no encontrada.');
    const result = recordOf(await send({
      type: 'engine.after-sale.cancel',
      scope: deps.resolveScope(preset.environment),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.afterSaleCancel,
      operationId: body.operationId ?? randomUUID(), presetId,
      expectedRevision: preset.revision ?? 0,
    }));
    if (uncertainHandled(res, result)) return;
    res.json(result);
  }));

  const protectionCreateSchema = positionExitSchema.extend({
    environment: environmentSchema,
    symbol: z.string().transform(normalizeSymbol).pipe(z.string().regex(/^[A-Z0-9]{2,20}USDT$/)),
    buyOrderId: z.number().int().positive(),
    profileId: z.uuid(),
    repeatPresetId: z.uuid().optional(),
    confirmedRepeatVersion: z.string().optional(),
    proposalId: z.uuid().optional(),
    operationId: z.uuid().optional(),
    approvalId: z.uuid().optional(),
  }).strict();
  app.post('/api/stop-protection/positions', handle(async (req, res) => {
    const body = protectionCreateSchema.parse(req.body);
    let expectedRepeatRevision: number | undefined;
    if (body.repeatPresetId) {
      const repeat = await findPreset(req, body.repeatPresetId, body.environment);
      if (!repeat) throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'Configuración de robot no encontrada.');
      if (repeat.environment !== body.environment) {
        throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'El robot de repetición pertenece a otro entorno.');
      }
      if (repeat.environment === 'real' && body.confirmedRepeatVersion !== repeat.updatedAt) {
        throw new SeparatedHttpError(409, 'REAL_CONFIRMATION_REQUIRED', 'Revisa la cuenta y la configuración actualizada antes de confirmar la activación real.');
      }
      expectedRepeatRevision = repeat.revision ?? 0;
    }
    const operationId = body.operationId ?? randomUUID();
    const result = recordOf(await send({
      type: 'engine.protection.create',
      scope: deps.resolveScope(body.environment),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.protectionCreate,
      operationId, symbol: body.symbol, buyOrderId: body.buyOrderId, profileId: body.profileId,
      ...(body.repeatPresetId ? { repeatPresetId: body.repeatPresetId, expectedRepeatRevision } : {}),
      ...(approvalIdOf(body) ? { approvalId: approvalIdOf(body) } : {}),
      ...exitFields(body),
    }));
    if (uncertainHandled(res, result)) return;
    res.status(201).json({ ...result, id: result.botId });
  }));

  app.post('/api/stop-protection/positions/:id/resume', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const body = positionExitSchema.extend({
      profileId: z.uuid().optional(), environment: environmentSchema.optional(),
      operationId: z.uuid().optional(), approvalId: z.uuid().optional(),
    }).strict().parse(req.body ?? {});
    const operationId = body.operationId ?? randomUUID();
    const result = recordOf(await send({
      type: 'engine.protection.resume',
      scope: deps.resolveScope(bodyEnvironment(req, body)),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.protectionResume,
      operationId, botId: id,
      ...(body.profileId ? { profileId: body.profileId } : {}),
      ...(approvalIdOf(body) ? { approvalId: approvalIdOf(body) } : {}),
      ...exitFields(body),
    }));
    if (uncertainHandled(res, result)) return;
    res.json({ ...result, id });
  }));

  app.post('/api/stop-protection/positions/:id/pause', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const body = z.object({ operationId: z.uuid().optional(), environment: environmentSchema.optional() }).strict().parse(req.body ?? {});
    const result = recordOf(await send({
      type: 'engine.protection.pause',
      scope: deps.resolveScope(bodyEnvironment(req, body)),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.protectionPause,
      operationId: body.operationId ?? randomUUID(), botId: id,
    }));
    if (uncertainHandled(res, result)) return;
    res.json({ ...result, id });
  }));

  const mappedPresetWrite = (result: Record<string, unknown>, fallback: {
    id: string; sortOrder: number; environment: Environment; config: BotConfig; createdAt?: string;
  }): Record<string, unknown> => {
    if (typeof result.revision !== 'number' || typeof result.updatedAt !== 'string') {
      throw new EngineCommandError('ENGINE_PROTOCOL_ERROR', 'El motor devolvió un resultado de configuración inválido.', 502);
    }
    return {
      id: fallback.id,
      revision: result.revision,
      updatedAt: result.updatedAt,
      environment: typeof result.environment === 'string' ? result.environment : fallback.environment,
      sortOrder: fallback.sortOrder,
      config: fallback.config,
      createdAt: fallback.createdAt ?? result.updatedAt,
      validationDeferred: false,
    };
  };

  app.post('/api/presets', handle(async (req, res) => {
    const body = z.object({ id: z.uuid(), operationId: z.uuid().optional(), preset: presetWriteSchema }).strict().parse(req.body);
    if (body.preset.afterSalePositionId || body.preset.afterSaleExternal || req.query.manualSaleDraft === 'true') {
      throw new SeparatedHttpError(503, 'SEPARATED_PRESET_FIELDS_UNSUPPORTED', 'El borrador con venta vinculada no está migrado al modo separado.');
    }
    const result = recordOf(await send({
      type: 'engine.preset.write',
      scope: deps.resolveScope(body.preset.environment),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.presetWrite,
      operationId: body.operationId ?? randomUUID(), presetId: body.id,
      expectedRevision: 0, config: body.preset.config, sortOrder: body.preset.sortOrder,
    }));
    if (uncertainHandled(res, result)) return;
    res.status(201).json(mappedPresetWrite(result, {
      id: body.id, sortOrder: body.preset.sortOrder, environment: body.preset.environment, config: body.preset.config,
    }));
  }));

  app.put('/api/presets/:id', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const rawRevision = req.body && typeof req.body === 'object' ? (req.body as { revision?: unknown }).revision : undefined;
    if (rawRevision === undefined) {
      throw new SeparatedHttpError(400, 'PRESET_REVISION_REQUIRED', 'Falta la revisión de la configuración del robot. Recarga el robot e inténtalo de nuevo.');
    }
    const revisionParsed = z.number().int().nonnegative().safeParse(rawRevision);
    if (!revisionParsed.success) {
      throw new SeparatedHttpError(400, 'VALIDATION_ERROR', 'La revisión de la configuración debe ser un entero no negativo. Recarga el robot e inténtalo de nuevo.');
    }
    const body = presetWriteSchema.parse(req.body);
    if (req.query.waitingActivationId !== undefined || body.afterSaleExternal || body.afterSalePositionId) {
      throw new SeparatedHttpError(503, 'SEPARATED_PRESET_FIELDS_UNSUPPORTED', 'Editar la vinculación tras venta de un robot no está migrado al modo separado.');
    }
    const current = await findPreset(req, id, body.environment);
    if (!current) throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'Configuración de robot no encontrada.');
    if (current.environment !== body.environment) {
      throw new SeparatedHttpError(409, 'COMMAND_FAILED', 'El cambio de entorno de un robot guardado no está migrado al modo separado.');
    }
    if (body.config.symbol !== current.config.symbol) {
      throw new SeparatedHttpError(400, 'VALIDATION_ERROR', 'La moneda no se puede cambiar después de crear el robot');
    }
    if (Boolean(body.config.loop) !== Boolean(current.config.loop)) {
      throw new SeparatedHttpError(400, 'VALIDATION_ERROR', 'El tipo de robot queda fijo; crea otro robot para cambiar de tipo');
    }
    const operationId = (req.body as { operationId?: unknown }).operationId;
    const result = recordOf(await send({
      type: 'engine.preset.write',
      scope: deps.resolveScope(body.environment),
      actor: verifiedActor(req),
      purpose: ENGINE_COMMAND_PURPOSE.presetWrite,
      operationId: typeof operationId === 'string' && z.uuid().safeParse(operationId).success ? operationId : randomUUID(),
      presetId: id, expectedRevision: revisionParsed.data, config: body.config, sortOrder: body.sortOrder,
    }));
    if (uncertainHandled(res, result)) return;
    res.json(mappedPresetWrite(result, {
      id, sortOrder: body.sortOrder, environment: body.environment, config: body.config, createdAt: current.createdAt,
    }));
  }));
}
