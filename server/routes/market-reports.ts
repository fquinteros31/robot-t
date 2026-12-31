import type { Express } from 'express';
import { z } from 'zod';
import type { GeneratedReport, ReportScope } from '../../shared/market-report';
import { DEFAULT_LEVELS } from '../../shared/market-analysis';
import { normalizeSymbol } from '../../shared/symbol';
import type { BacktestWorkQueue } from '../backtest-work';
import { buildMarketReport, MarketReportLibrary, reportId, type ReportDependencies } from '../market-reports';
import type { Runtime } from '../runtime';

const environment = z.enum(['market', 'demo', 'testnet', 'real']);
const requestSchema = z.object({
  symbol: z.string().max(48).transform(value => normalizeSymbol(value.replaceAll('/', '').replace(/\s/g, '')))
    .pipe(z.string().regex(/^[A-Z0-9]{1,36}USDT$/, 'Escribe una moneda o un par USDT válido.')),
  environment,
  days: z.union([z.literal(1), z.literal(3), z.literal(7)]),
  cutoff: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Selecciona la fecha y hora de Chile.').optional(),
  costPerSide: z.number().min(0).max(5),
  targetPct: z.number().min(0.01).max(100).default(DEFAULT_LEVELS.targetPct),
  stopPct: z.number().min(0.01).max(99.99).default(DEFAULT_LEVELS.stopPct),
  seconds: z.boolean(),
  save: z.boolean(),
}).strict();

interface Dependencies extends ReportDependencies {
  backtestQueue: BacktestWorkQueue;
  profileFor: Runtime['profileFor'];
  reportDirectory: string;
}

export function registerMarketReports(app: Express, deps: Dependencies) {
  function profile(scope: ReportScope) {
    return scope === 'market' ? undefined : deps.profileFor(scope);
  }
  function library(scope: ReportScope) {
    return new MarketReportLibrary(deps.reportDirectory, scope, profile(scope));
  }
  app.post('/api/market-reports', async (req, res) => {
    const input = requestSchema.parse(req.body);
    const account = profile(input.environment);
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      const result = await deps.backtestQueue.run(controller.signal, async signal => {
        const report = await buildMarketReport(input, account, deps, signal);
        signal.throwIfAborted();
        if (account !== profile(input.environment)) throw new Error('Cambió la cuenta durante el análisis. Genera el informe de nuevo.');
        const response: GeneratedReport = {report};
        if (input.save) {
          try { response.file = await library(input.environment).save(report, signal); }
          catch {
            signal.throwIfAborted();
            response.saveError = 'Falló el guardado local. Descarga el informe antes de salir.';
          }
        }
        return response;
      });
      if (!res.destroyed) res.json(result);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      res.off('close', cancel);
    }
  });
  app.get('/api/market-reports', async (req, res) => {
    const scope = environment.parse(req.query.environment);
    res.json(await library(scope).list());
  });
  app.get('/api/market-reports/:id', async (req, res) => {
    const scope = environment.parse(req.query.environment);
    const file = await library(scope).read(reportId.parse(req.params.id));
    if (!file) return res.status(404).json({code: 'REPORT_NOT_FOUND', error: 'Este informe ya no está disponible.'});
    res.json(file);
  });
  app.delete('/api/market-reports', async (req, res) => {
    const body = z.object({environment, ids: z.array(reportId).min(1).max(1000)}).strict().parse(req.body);
    await library(body.environment).remove(body.ids);
    res.json({ok: true});
  });
}
