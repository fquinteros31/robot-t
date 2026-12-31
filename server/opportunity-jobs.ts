import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import {
  opportunityRequestSchema, rankOpportunities, resultStatus, type OpportunityEstimate, type OpportunityJobState,
  type OpportunityProgress, type OpportunityRequest, type OpportunityResult, type OpportunityStatus,
} from '../shared/opportunities';
import { researchPlan, UTC_DAY } from '../shared/strategies/research-plan';
import type { BacktestWorkQueue } from './backtest-work';
import { contextFromCapture, makeOpportunity, OpportunityEvaluator, preselectContext, type OpportunityContext } from './opportunity-evaluator';
import { OpportunityMarket } from './opportunity-market';
import { opportunityWork, type WorkNotice } from './opportunity-work';
import { liveMarketReader, StrategyLiveMarket } from './strategy-live-market';
import { SnapshotJobError, type SnapshotJobs } from './snapshot-jobs';
import { ResearchFiles, researchSignature, StrategyEvidence, type EvidenceRecord } from './strategy-evidence';
import { StrategyResearch, type ResearchProgress } from './strategy-research';
import type { BackgroundGate } from './trading-priority';

const DETAIL_PAGES = 15;
const CHEAP_PAGES = 2;
const SCAN_DETAIL_BUDGET = 900;
const ESTIMATE_TTL = 10 * 60_000;
const MAX_RECENT_JOBS = 12;
const JOB_FOLDER = ['jobs'];

interface EstimateEntry {
  estimate: OpportunityEstimate;
  request: OpportunityRequest;
  signature: string;
  symbols: string[];
  guide: string[];
  cutAt: number;
}

interface JobRecord {
  id: string;
  requestId: string;
  request: OpportunityRequest;
  signature: string;
  symbols: string[];
  knownSymbols: string[];
  cutAt: number;
  createdAt: number;
  expiresAt: number;
  state: OpportunityJobState;
  partial: boolean;
  cursor: number;
  refreshCursor: number;
  pagesRead: number;
  budgetUsed: number;
  estimate: OpportunityEstimate;
  rows: OpportunityResult[];
  refreshes: OpportunityResult[];
  research?: ResearchProgress;
  reason?: string;
  retryAt?: number;
}

interface Options {
  reportDirectory: string;
  queue: BacktestWorkQueue;
  snapshots: Pick<SnapshotJobs, 'readCapture' | 'catalogSnapshot'>;
  request: typeof fetch;
  gate: BackgroundGate;
  now?: () => number;
  entryBlocked?: () => string | undefined;
}

const isRunning = (state: OpportunityJobState) => state === 'queued' || state === 'running' || state === 'paused';
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Error consultando las oportunidades.';
const uuid = z.uuid();

export class OpportunityJobs {
  private readonly market: OpportunityMarket;
  private readonly files: ResearchFiles;
  private readonly evidence: StrategyEvidence;
  private readonly evaluator: OpportunityEvaluator;
  private readonly research: StrategyResearch;
  private readonly liveMarket:StrategyLiveMarket;
  private readonly now: () => number;
  private readonly estimates = new Map<string, EstimateEntry>();
  private readonly jobs = new Map<string, JobRecord>();
  private loaded?: Promise<void>;
  private active?: {job: JobRecord; controller: AbortController; done: Promise<void>};
  private stopped = false;
  private admission = false;

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    const root = join(options.reportDirectory, 'opportunities-v1');
    this.market = new OpportunityMarket(options.request, options.gate, this.now);
    this.liveMarket=new StrategyLiveMarket(liveMarketReader(this.market),options.queue,this.now);
    this.files = new ResearchFiles(root);
    this.evidence = new StrategyEvidence(this.files);
    this.evaluator = new OpportunityEvaluator(this.evidence, this.now);
    this.research = new StrategyResearch(root, this.market, this.evidence, options.queue);
  }

  private ready() {
    this.loaded ??= this.load();
    return this.loaded;
  }

  private async load() {
    for (const id of await this.files.list(JOB_FOLDER)) {
      const row = await this.files.read<JobRecord>(JOB_FOLDER, id).catch(() => undefined);
      if (!row || row.id !== id || !Array.isArray(row.symbols) || !Array.isArray(row.rows)) continue;
      if (row.expiresAt <= this.now()) {
        await this.files.remove(JOB_FOLDER, id).catch(() => {});
        continue;
      }
      if (isRunning(row.state)) {
        row.state = 'interrupted';
        row.partial = true;
        row.reason = 'El servicio se interrumpió. Puedes continuar la exploración.';
        row.retryAt = undefined;
      }
      this.jobs.set(id, row);
    }
  }

  private persist(job: JobRecord) { return this.files.save(JOB_FOLDER, job.id, job); }

  private async readJob(id: string) {
    await this.ready();
    const job = this.jobs.get(uuid.parse(id));
    if (!job) throw new SnapshotJobError(404, 'OPPORTUNITIES_NOT_FOUND', 'La exploración no está disponible.');
    if (job.expiresAt <= this.now() && this.active?.job !== job) {
      throw new SnapshotJobError(410, 'OPPORTUNITIES_EXPIRED', 'Los resultados de la exploración expiraron.');
    }
    return job;
  }

  async estimate(raw: unknown, signal?: AbortSignal) {
    const request = opportunityRequestSchema.parse(raw);
    const now = this.now();
    for (const [id, row] of this.estimates) if (row.estimate.expiresAt <= now) this.estimates.delete(id);
    let symbols: string[], known: string[];
    if (request.mode === 'snapshot') {
      const snapshot = await this.options.snapshots.readCapture(request.snapshotId);
      symbols = [snapshot.symbol];
      known = symbols;
    } else {
      const catalog = await this.options.snapshots.catalogSnapshot(signal);
      known = catalog.items.filter(item => item.robotCompatible).map(item => item.symbol).sort();
      symbols = request.mode === 'all' ? known : request.symbols;
    }
    const cutAt = Math.floor(now / UTC_DAY) * UTC_DAY;
    const research = request.mode === 'research' ? researchPlan(request.research, cutAt, request.strategyIds, symbols.length) : undefined;
    const totalScan = request.mode === 'snapshot' ? 0 : symbols.length * CHEAP_PAGES + Math.min(symbols.length * DETAIL_PAGES, SCAN_DETAIL_BUDGET) +
      (request.mode === 'research' ? 0 : Math.min(symbols.length, 10) * (DETAIL_PAGES + CHEAP_PAGES));
    const estimate: OpportunityEstimate = {id: randomUUID(), mode: request.mode, symbols: symbols.length,
      pages: totalScan + (research?.pages ?? 0), scanPageBudget: totalScan, estimatedBytes: research?.estimatedBytes ?? 0,
      samples: research?.samples ?? 0, expiresAt: now + ESTIMATE_TTL, research};
    if (this.estimates.size >= 25) this.estimates.delete(this.estimates.keys().next().value!);
    this.estimates.set(estimate.id, {estimate, request, signature: researchSignature(request), symbols, guide: symbols.filter(symbol => known.includes(symbol)), cutAt});
    return estimate;
  }

  async create(raw: unknown) {
    const {requestId, estimateId, ...body} = z.object({requestId: uuid, estimateId: uuid}).loose().parse(raw);
    const request = opportunityRequestSchema.parse(body);
    await this.ready();
    const signature = researchSignature(request);
    const existing = [...this.jobs.values()].find(row => row.requestId === requestId);
    if (existing) {
      if (existing.signature !== signature) throw new SnapshotJobError(409, 'OPPORTUNITIES_CONFLICT', 'El identificador ya pertenece a otra exploración.');
      return this.progress(await this.readJob(existing.id));
    }
    const quote = this.estimates.get(estimateId);
    if (!quote || quote.estimate.expiresAt <= this.now() || quote.signature !== signature) {
      throw new SnapshotJobError(409, 'ESTIMATE_REQUIRED', 'Confirma una estimación vigente para esta exploración.');
    }
    this.assertAvailable();
    this.admission = true;
    try {
      const createdAt = this.now();
      const job: JobRecord = {id: randomUUID(), requestId, request: quote.request, signature,
        symbols: quote.symbols, knownSymbols: quote.guide, cutAt: quote.cutAt, createdAt, expiresAt: createdAt + UTC_DAY,
        state: 'queued', partial: false, cursor: 0, refreshCursor: 0, pagesRead: 0, budgetUsed: 0,
        estimate: quote.estimate, rows: [], refreshes: []};
      const old = [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
      for (const [index, row] of old.entries()) if (index >= MAX_RECENT_JOBS - 1 || row.expiresAt <= createdAt) {
        await this.files.remove(JOB_FOLDER, row.id);
        this.jobs.delete(row.id);
      }
      await this.persist(job);
      this.jobs.set(job.id, job);
      this.estimates.delete(estimateId);
      this.start(job);
      return this.progress(job);
    } finally { this.admission = false; }
  }

  private assertAvailable() {
    if (this.stopped) throw new SnapshotJobError(503, 'OPPORTUNITIES_STOPPING', 'El servicio se está cerrando.');
    if (this.active || this.admission) throw new SnapshotJobError(429, 'OPPORTUNITIES_BUSY', 'Ya hay una exploración activa en este perfil.');
  }

  private start(job: JobRecord) {
    const controller = new AbortController();
    const done = Promise.resolve().then(() => this.run(job, controller.signal)).finally(() => {
      if (this.active?.job === job) this.active = undefined;
    });
    this.active = {job, controller, done};
    void done.catch(() => {});
  }

  private latest(job: JobRecord) {
    const refreshed = new Map(job.refreshes.map(row => [row.symbol, row]));
    return job.rows.map(row => refreshed.get(row.symbol) ?? row);
  }

  progress(job: JobRecord): OpportunityProgress {
    const latest = this.latest(job);
    const now = this.now();
    return {id: job.id, mode: job.request.mode, state: job.state, total: job.symbols.length, processed: job.cursor,
      detailed: latest.filter(row => row.detailed).length, rejected: latest.filter(row => row.status === 'reject').length,
      insufficient: latest.filter(row => row.status === 'insufficient').length, errors: latest.filter(row => row.status === 'error').length,
      partial: job.partial, createdAt: job.createdAt, expiresAt: job.expiresAt, symbol: job.symbols[job.cursor],
      pagesRead: job.pagesRead, pagesEstimated: job.estimate.pages, reason: job.reason, retryAt: job.retryAt, research: job.research,
      current: this.options.entryBlocked?.() ? [] : rankOpportunities(latest, now), observed: rankOpportunities(job.rows)};
  }

  async get(id: string) { return this.progress(await this.readJob(id)); }

  async recent() {
    await this.ready();
    return [...this.jobs.values()].filter(row => row.expiresAt > this.now() || this.active?.job === row)
      .sort((a, b) => b.createdAt - a.createdAt).map(row => this.progress(row));
  }

  async results(id: string, status: OpportunityStatus | undefined, cursor: number, limit: number) {
    const job = await this.readJob(id);
    const now = this.now();
    const entryBlocked = this.options.entryBlocked?.();
    const all = this.latest(job).map(row => {
      if (entryBlocked && row.status === 'candidate') return {...row, status: 'reject' as const, note: entryBlocked};
      const current = resultStatus(row, now);
      return current === row.status ? row : {...row, status: current, note: 'Señal vencida. Actualiza el símbolo.'};
    }).filter(row => !status || row.status === status);
    return {items: all.slice(cursor, cursor + limit), nextCursor: cursor + limit < all.length ? cursor + limit : undefined, total: all.length};
  }

  async detail(id: string, resultId: string) {
    let result = await this.findResult(id, resultId);
    const entryBlocked = this.options.entryBlocked?.();
    if (entryBlocked && result.status === 'candidate') result = {...result, status: 'reject', note: entryBlocked,
      assessments: result.assessments.map(assessment => assessment.status === 'candidate'
        ? {...assessment, status: 'reject', reasons: [...assessment.reasons, entryBlocked]} : assessment)};
    const evidence = await Promise.all(result.assessments.flatMap(row => row.evidenceId ? [this.evidence.read(result.symbol, row.evidenceId)] : []));
    return {result, evidence: evidence.filter(row => !!row)};
  }

  simulate(...args:Parameters<StrategyResearch['simulate']>) { return this.research.simulate(...args); }
  observeLive(...args:Parameters<StrategyLiveMarket['observe']>){return this.liveMarket.observe(...args);}

  private async findResult(id: string, resultId: string) {
    const job = await this.readJob(id);
    const result = [...job.rows, ...job.refreshes].find(row => row.id === uuid.parse(resultId));
    if (!result) throw new SnapshotJobError(404, 'OPPORTUNITY_RESULT_NOT_FOUND', 'No se encontró ese resultado.');
    return result;
  }

  async cancel(id: string) {
    const job = await this.readJob(id);
    if (this.active?.job === job) this.active.controller.abort();
    return this.progress(job);
  }

  async resume(id: string) {
    const job = await this.readJob(id);
    if (job.state !== 'interrupted' && job.state !== 'cancelled' && job.state !== 'failed') {
      throw new SnapshotJobError(409, 'OPPORTUNITIES_RESUME', 'Solo se puede continuar una exploración interrumpida.');
    }
    this.assertAvailable();
    job.state = 'queued';
    job.reason = undefined;
    job.retryAt = undefined;
    this.start(job);
    return this.progress(job);
  }

  async refresh(id: string, resultId: string) {
    const job = await this.readJob(id);
    const result = await this.findResult(id, resultId);
    this.assertAvailable();
    const request = {mode: 'list' as const, symbols: [result.symbol], strategyIds: job.request.strategyIds};
    const estimate = await this.estimate(request);
    return this.create({...request, estimateId: estimate.id, requestId: randomUUID()});
  }

  private async run(job: JobRecord, signal: AbortSignal) {
    const known = new Set(job.knownSymbols);
    const notify: WorkNotice = state => {
      job.state = state ? 'paused' : 'running';
      job.reason = state?.reason;
      job.retryAt = state?.retryAt;
    };
    const work = <T>(action: (signal: AbortSignal) => Promise<T>) =>
      opportunityWork(this.options.queue, this.market, signal, notify, action);
    const pages = (count: number) => { job.pagesRead += count; };
    const failure = (symbol: string, error: unknown): OpportunityResult => ({
      id: randomUUID(), symbol, asOf: this.now(), status: 'error', assessments: [], detailed: false, note: errorText(error),
    });
    notify();
    try {
      for (; job.cursor < job.symbols.length;) {
        signal.throwIfAborted();
        const symbol = job.symbols[job.cursor];
        job.research = undefined;
        let row: OpportunityResult;
        try {
          if (!known.has(symbol)) throw new Error('El par no figura como Spot USDT compatible en el catálogo congelado.');
          if (job.request.mode === 'snapshot') {
            const snapshot = await this.options.snapshots.readCapture(job.request.snapshotId);
            const context = contextFromCapture(snapshot);
            context.entryBlocked = this.options.entryBlocked?.();
            if (/^[A-Z0-9]{1,36}USDT$/.test(symbol)) {
              try { context.marketInfo = await work(active => this.market.filters(symbol, active)); }
              catch { signal.throwIfAborted(); }
            }
            row = await this.evaluator.evaluate(context, job.request.strategyIds);
          } else {
            let studied: EvidenceRecord[] | undefined;
            if (job.request.mode === 'research') {
              const request = job.request;
              const info = await work(active => this.market.filters(symbol, active));
              let studyPages = 0;
              studied = await this.research.run(info, request.strategyIds, request.research, job.cutAt, signal,
                state => {
                  pages(state.pages - studyPages);
                  studyPages = state.pages;
                  job.research = state;
                }, notify);
            }
            const allowDetail = job.budgetUsed + DETAIL_PAGES <= SCAN_DETAIL_BUDGET || job.request.mode === 'research';
            try {
              row = await this.scan(symbol, job, allowDetail, work, pages, false, studied);
            } catch (error) {
              signal.throwIfAborted();
              if (!studied) throw error;
              row = {id: randomUUID(), symbol, asOf: this.now(), status: 'insufficient', detailed: false,
                note: 'La evidencia se guardó. La lectura de la señal actual falló.',
                assessments: studied.map(record => ({strategyId: record.family, status: 'insufficient', fit: null, score: null,
                  evidenceId: record.id, evidenceEnd: record.period.end, configuration: record.candidate ?? undefined, reasons: [errorText(error)]}))};
            }
            if (row.note?.includes('presupuesto')) job.partial = true;
          }
        } catch (error) {
          signal.throwIfAborted();
          row = failure(symbol, error);
        }
        job.rows.push(row);
        job.cursor++;
        await this.persist(job);
      }

      if (job.request.mode === 'all' || job.request.mode === 'list' && job.symbols.length > 1) {
        const provisional = rankOpportunities(job.rows);
        for (; job.refreshCursor < provisional.length;) {
          signal.throwIfAborted();
          const {symbol} = provisional[job.refreshCursor];
          try {
            job.refreshes.push(await this.scan(symbol, job, true, work, pages, true));
          } catch (error) {
            signal.throwIfAborted();
            job.refreshes.push(failure(symbol, error));
            job.partial = true;
          }
          job.refreshCursor++;
          await this.persist(job);
        }
      }
      job.state = 'completed';
      job.research = undefined;
    } catch (error) {
      job.state = signal.aborted ? this.stopped ? 'interrupted' : 'cancelled' : 'failed';
      job.partial = true;
      job.reason = signal.aborted ? this.stopped ? 'El servicio se detuvo.' : 'Exploración cancelada.' : errorText(error);
    } finally {
      job.retryAt = undefined;
      job.expiresAt = this.now() + UTC_DAY;
      await this.persist(job);
    }
  }

  private async scan(symbol: string, job: JobRecord, allowDetail: boolean,
    work: <T>(action: (signal: AbortSignal) => Promise<T>) => Promise<T>, pages: (count: number) => void,
    refreshing = false, studied?: EvidenceRecord[]) {
    const catalog = await work(signal => this.options.snapshots.catalogSnapshot(signal));
    const clock = await work(signal => this.market.time(signal));
    const context: OpportunityContext = {symbol, at: clock.asOf, clockSource: clock.clockSource, catalogStale: catalog.stale,
      entryBlocked: this.options.entryBlocked?.(), costFloorPct: 0, closed: {micro: [], short: [], day: [], week: [], macro: []}};
    for (const scale of ['day', 'short'] as const) {
      context.closed[scale] = (await work(signal => this.market.series(symbol, scale, context.at, signal, pages))).series.bars;
    }
    const skipped = job.request.strategyIds.flatMap(family => {
      const assessment = preselectContext(context, family);
      return assessment ? [assessment] : [];
    });
    if (skipped.length === job.request.strategyIds.length && !studied) return makeOpportunity(context, skipped, false);
    if (!allowDetail) return makeOpportunity(context, job.request.strategyIds.map(strategyId =>
      skipped.find(row => row.strategyId === strategyId) ?? {strategyId, status: 'insufficient', score: null, fit: null,
        reasons: ['Pendiente de actualizar con velas de 15 s.']}), false, 'Exploración parcial por presupuesto de descarga.');
    if (!refreshing && job.request.mode !== 'research') job.budgetUsed += DETAIL_PAGES;
    context.closed.micro = (await work(signal => this.market.series(symbol, 'micro', context.at, signal, pages))).series.bars;
    context.marketInfo = await work(signal => this.market.filters(symbol, signal));
    return this.evaluator.evaluate(context, job.request.strategyIds, skipped, studied);
  }

  async stop() {
    this.stopped = true;
    this.active?.controller.abort();
    await Promise.allSettled([this.active?.done,this.liveMarket.stop()]);
  }
}
