import type { Express } from 'express';
import { z } from 'zod';
import type { AfterSaleStarts } from '../after-sale';
import type { ActivationQueue } from '../activation-queue';
import { requireLegacyActivationAllowed, requirePresetConfirmation, type ActivationProposals } from '../activation-service';
import { deletePresetGroup } from '../preset-groups';
import { buildImportPreview, importPresetsAtomic, patchPresetQuickAtomic, updateBulkCapitalAtomic } from '../preset-service';
import { diagnosticFields } from '../diagnostics';
import { savePresetConfiguration } from '../preset-state';
import { configSchema } from '../rules';
import type { Runtime } from '../runtime';
import { PresetConflictError, type Store } from '../store';
import { isActiveRun } from '../../shared/execution-state';
import { blocksPresetDeletion } from '../../shared/presets';
import { newestRunFirst, presetIdentity } from '../../shared/robot-kind';
import type { Bot, BotConfig, Environment, RobotPreset } from '../../shared/types';

export interface PresetRoutesDeps {
  store: Store;
  storedConfig: (config: BotConfig) => BotConfig;
  validatePresets: (rows: { environment: Environment; config: BotConfig; afterSalePositionId?: string | null; afterSaleExternal?: unknown; manualSaleDraft?: boolean }[]) => Promise<string[]>;
  assertPresetAvailable: (id: string) => void;
  queuedPresetIds: () => Set<string>;
  busyPresetIds: () => Set<string>;
  afterSaleStarts: AfterSaleStarts;
  activationQueue: ActivationQueue;
  proposals: ActivationProposals;
  playPreset: (preset: RobotPreset) => Promise<Bot>;
  waitsForSale: (preset: RobotPreset) => boolean;
  runtime: Runtime;
  trackCancel: (pending: Promise<Bot>, details: { botId: string; presetId?: string; environment: Environment; symbol: string }) => void;
}

const environmentSchema = z.enum(['demo', 'testnet', 'real']);
const presetSchema = z.object({ revision: z.number().int().nonnegative().optional(), sortOrder: z.number().int().min(-999999999).max(999999999), environment: environmentSchema, config: configSchema, afterSalePositionId: z.uuid().nullable().optional(), afterSaleExternal: z.object({ buyOrderId: z.number().int().positive(), exitOrderId: z.number().int().positive(), acceptExistingQuantity: z.boolean().optional() }).strict().nullable().optional() }).strict();
const expectedImportSchema = z.array(z.object({ id: z.uuid().optional(), revision: z.number().int().nonnegative().optional(), rowNumber: z.number().int().min(2).optional() }).strict()).max(500).optional();

export function registerPresetRoutes(app: Express, deps: PresetRoutesDeps) {
  const { store, storedConfig, validatePresets, assertPresetAvailable, queuedPresetIds, busyPresetIds, afterSaleStarts, activationQueue, proposals, playPreset, waitsForSale, runtime, trackCancel } = deps;
  app.post('/api/presets/:id/play', async (req, res) => {
    const current = store.preset(z.uuid().parse(req.params.id));
    assertPresetAvailable(current.id);
    requireLegacyActivationAllowed(current);
    const preset = afterSaleStarts.prepareStart(current);
    if (waitsForSale(preset)) { res.status(202).json(await afterSaleStarts.armConfigured(preset.id)); return; }
    res.status(201).json(await playPreset(preset));
  });
  app.post('/api/presets/:id/stop', async (req, res) => {
    const id = z.uuid().parse(req.params.id); const preset = store.preset(id);
    if (preset.afterSale) { afterSaleStarts.cancel(id); res.json({ ok: true }); return; }
    const active = store.liveBots().filter(b => b.presetId === id && isActiveRun(b)).sort(newestRunFirst)[0];
    if (!preset.loopEnabled && !active) throw new Error('Este robot no tiene una ejecución activa');
    if (active) diagnosticFields({ presetId: id, botId: active.id, executionId: active.id, environment: active.environment, symbol: active.config.symbol, phase: 'cancel' });
    if (preset.loopEnabled || preset.loopStartingActivationId) store.updatePresetState(id, current => ({ ...current, loopEnabled: false, loopStartingActivationId: undefined, loopRetryAt: undefined, loopRetryCount: undefined, loopError: undefined }), 'ROBOT_LOOP_STOPPED_BY_USER');
    if (!active) { res.json({ ok: true }); return; }
    const engine = runtime.botEngine(active.id); const requested = engine.requestStop(active.id);
    trackCancel(engine.cancel(active.id), { botId: active.id, presetId: id, environment: active.environment, symbol: active.config.symbol });
    res.status(202).json({ ok: true, pending: !requested.tradingDisabled, bot: requested });
  });
  app.post('/api/presets/play-many', async (req, res) => { const ids = z.object({ ids: z.array(z.uuid()).min(1).max(500) }).strict().parse(req.body).ids; for (const id of ids) { assertPresetAvailable(id); requireLegacyActivationAllowed(store.preset(id)); } const results = []; for (const id of ids) { try { const preset = afterSaleStarts.prepareStart(store.preset(id)); if (waitsForSale(preset)) await afterSaleStarts.armConfigured(id); else await playPreset(preset); results.push({ id, ok: true }); } catch (e) { results.push({ id, ok: false, error: e instanceof Error ? e.message : 'No se pudo activar' }); } } res.json({ activated: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results }); });
  app.put('/api/presets/capital', async (req, res) => {
    const body = z.object({ capital: z.number().finite().positive().max(1_000_000_000), expected: z.array(z.object({ id: z.uuid(), revision: z.number().int().nonnegative() }).strict()).min(1).max(500) }).strict().parse(req.body);
    const scope = z.enum(['scheduled', 'immediate', 'repeat']).optional().parse(req.query.scope);
    const result = await updateBulkCapitalAtomic(store, { capital: body.capital, scope, expected: body.expected, busyPresetIds, validateMarkets: validatePresets });
    res.json(result);
  });
  app.delete('/api/presets', async (req, res) => { const scope = z.enum(['scheduled', 'immediate', 'repeat']).parse(req.query.scope); const body = z.object({ expected: z.array(z.object({ id: z.uuid(), revision: z.number().int().nonnegative() }).strict()).min(1).max(500) }).strict().parse(req.body ?? {}); res.json({ deleted: deletePresetGroup(store, scope, new Set([...queuedPresetIds(), ...busyPresetIds()]), body.expected) }); });
  app.post('/api/presets/import/preview', (req, res) => {
    const parsed = z.object({ presets: z.array(presetSchema).min(1).max(500) }).strict().parse(req.body).presets;
    if(parsed.some(row=>row.config.marketStrategy))throw new Error('El importador clásico no admite familias de estrategia.');
    const rows = parsed.map(({ revision: _rev, ...row }) => ({ ...row, config: storedConfig(row.config) }));
    const jsonBytes = Buffer.byteLength(JSON.stringify({ presets: parsed }), 'utf8');
    res.json(buildImportPreview(store, rows, { queuedPresetIds: queuedPresetIds(), busyPresetIds: busyPresetIds(), jsonBytes }));
  });
  app.post('/api/presets/import', async (req, res) => {
    const body = z.object({ presets: z.array(presetSchema).min(1).max(500), expected: expectedImportSchema }).strict().parse(req.body);
    if(body.presets.some(row=>row.config.marketStrategy))throw new Error('El importador clásico no admite familias de estrategia.');
    const rows = body.presets.map(({ revision: _rev, ...row }) => ({ ...row, config: storedConfig(row.config) }));
    const jsonBytes = Buffer.byteLength(JSON.stringify(req.body), 'utf8');
    const result = await importPresetsAtomic(store, rows, {
      expected: body.expected,
      queuedPresetIds,
      busyPresetIds,
      validateSelection: preset => afterSaleStarts.validateSelection(preset),
      validateMarkets: validatePresets,
      jsonBytes,
    });
    res.json(result);
  });
  app.patch('/api/presets/:id', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const body = z.object({
      revision: z.number().int().nonnegative(),
      sortOrder: z.number().int().min(-999999999).max(999999999).optional(),
      capital: z.number().finite().positive().max(1_000_000_000).optional(),
    }).strict().refine(v => v.sortOrder !== undefined || v.capital !== undefined, 'Indica número o monto a actualizar').parse(req.body);
    const saved = await patchPresetQuickAtomic(store, id, body, { assertAvailable: assertPresetAvailable, validateMarkets: validatePresets });
    activationQueue.updatePresetSnapshot(saved);
    if (saved.afterSale) store.updatePresetState(id, current => current.afterSale ? { ...current, afterSale: { ...current.afterSale, config: { ...structuredClone(saved.config), scheduledLocal: undefined } } } : current, 'REPEAT_AFTER_SALE_CONFIGURATION_UPDATED');
    res.json(saved);
  });
  app.post('/api/presets', async (req, res) => { const body = z.object({ id: z.uuid(), preset: presetSchema }).strict().parse(req.body); const { revision: _revision, ...rest } = body.preset; const normalized = { ...rest, config: storedConfig(rest.config) }; const identity = presetIdentity(normalized.config); if (store.presets().some(p => p.id === body.id || presetIdentity(p.config) === identity)) throw new PresetConflictError(`Ya existe el robot ${identity}`); const now = new Date().toISOString(); const preset: RobotPreset = { id: body.id, identity, revision: 0, ...normalized, createdAt: now, updatedAt: now }; afterSaleStarts.validateSelection(preset); const deferred = await validatePresets([{ ...preset, manualSaleDraft: req.query.manualSaleDraft === 'true' }]); const saved = store.createPreset(preset); res.status(201).json({ ...saved, validationDeferred: deferred.length > 0 }); });
  app.put('/api/presets/:id', async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const rawRevision = typeof req.body === 'object' && req.body !== null ? (req.body as { revision?: unknown }).revision : undefined;
    if (rawRevision === undefined) {
      res.status(400).json({ code: 'PRESET_REVISION_REQUIRED', error: 'Falta la revisión de la configuración del robot. Recarga el robot e inténtalo de nuevo.' });
      return;
    }
    const revision = z.number().int().nonnegative().safeParse(rawRevision);
    if (!revision.success) {
      res.status(400).json({ code: 'VALIDATION_ERROR', error: 'La revisión de la configuración debe ser un entero no negativo. Recarga el robot e inténtalo de nuevo.' });
      return;
    }
    const expectedRevision = revision.data;
    const parsed = presetSchema.parse(req.body);
    const { revision: _revision, ...rest } = parsed;
    const body = { ...rest, config: storedConfig(rest.config) };
    assertPresetAvailable(id);
    const current = store.preset(id);
    const assertRevision = (fresh: RobotPreset) => {
      if (expectedRevision !== (fresh.revision ?? 0)) throw new PresetConflictError('La configuración del robot cambió mientras se editaba. Recarga el robot e inténtalo de nuevo.');
    };
    assertRevision(current);
    if (body.config.symbol !== current.config.symbol) throw new Error('La moneda no se puede cambiar después de crear el robot');
    if (Boolean(body.config.loop) !== Boolean(current.config.loop)) throw new Error('El tipo de robot queda fijo; crea otro robot para cambiar de tipo');
    const identity = presetIdentity(body.config);
    if (store.presets().some(p => p.id !== id && presetIdentity(p.config) === identity)) throw new PresetConflictError(`Ya existe el robot ${identity}`);
    const hasAfterSalePositionId = typeof req.body === 'object' && req.body !== null && Object.prototype.hasOwnProperty.call(req.body, 'afterSalePositionId');
    const hasAfterSaleExternal = typeof req.body === 'object' && req.body !== null && Object.prototype.hasOwnProperty.call(req.body, 'afterSaleExternal');
    const preset: RobotPreset = { ...current, ...body, identity, updatedAt: new Date().toISOString() };
    if ((hasAfterSalePositionId && preset.afterSalePositionId !== current.afterSalePositionId) || (hasAfterSaleExternal && JSON.stringify(preset.afterSaleExternal) !== JSON.stringify(current.afterSaleExternal)) || preset.environment !== current.environment) afterSaleStarts.validateSelection(preset);
    const deferred = await validatePresets([{ ...preset, manualSaleDraft: req.query.manualSaleDraft === 'true' }]);
    assertPresetAvailable(id);
    const latest = store.preset(id);
    assertRevision(latest);
    if (latest.environment !== body.environment && activationQueue.pending(id)) throw new Error('Cancela la activación en cola antes de cambiar su entorno');
    const waitingActivationId = z.uuid().optional().parse(req.query.waitingActivationId);
    const proposalId = z.uuid().optional().parse(req.query.proposalId);
    if (waitingActivationId) {
      const fresh = store.preset(id);
      requirePresetConfirmation(fresh, z.string().optional().parse(req.query.confirmedVersion));
      if (fresh.environment === 'real' || proposalId) {
        proposals.consume(proposalId, { kind: 'updateWaiting', presetId: fresh.id, waitingActivationId, environment: fresh.environment, revision: fresh.revision ?? 0, updatedAt: fresh.updatedAt, config: body.config });
      }
    }
    if (waitingActivationId && activationQueue.list().some(job => job.id === waitingActivationId)) throw new Error('La venta ya activó la repetición. Revisa la activación en la cola.');
    const saved = savePresetConfiguration(store, preset, waitingActivationId ? 'REPEAT_AFTER_SALE_CONFIGURATION_UPDATED' : undefined, waitingActivationId, { expectedRevision, hasAfterSalePositionId, hasAfterSaleExternal });
    activationQueue.updatePresetSnapshot(saved);
    res.json({ ...saved, validationDeferred: deferred.length > 0 });
  });
  app.delete('/api/presets/:id', async (req, res) => { const id = z.uuid().parse(req.params.id); assertPresetAvailable(id); if (activationQueue.pending(id)) throw new Error('Cancela la activación en cola antes de eliminar este robot'); if (store.preset(id).afterSale || store.preset(id).loopEnabled || store.liveBots().some(b => b.presetId === id && blocksPresetDeletion(b))) throw new Error('Detén la ejecución antes de eliminar esta configuración'); store.deletePreset(id); res.json({ ok: true }); });
}
