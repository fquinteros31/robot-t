import type { Express } from 'express';
import { z } from 'zod';
import { runBacktest } from '../backtest';
import type { OptimizationJobs } from '../backtest-optimization';
import type { BacktestHistoryCache } from '../backtest-history-cache';
import { backtestSchema, strategySimulationSchema } from '../backtest-validation';
import type { StrategySimulation } from '../../shared/strategies/simulation';
import type { BacktestWorkQueue } from '../backtest-work';
import type { BackgroundGate } from '../trading-priority';

export interface BacktestRoutesDeps {
  backtestQueue: BacktestWorkQueue;
  optimizationJobs: OptimizationJobs;
  request: typeof fetch;
  historyCache: BacktestHistoryCache;
  backgroundGate: BackgroundGate;
  simulateStrategy(body:z.infer<typeof strategySimulationSchema>,signal:AbortSignal):Promise<StrategySimulation>;
}

export function registerBacktestRoutes(app: Express, deps: BacktestRoutesDeps) {
  const { backtestQueue, optimizationJobs, request, historyCache, backgroundGate } = deps;
  app.post('/api/backtest', async (req, res) => {
    const body=req.body?.config?.marketStrategy||req.body?.mode
      ? strategySimulationSchema.parse(req.body) : backtestSchema.parse(req.body);
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(new DOMException('Cliente desconectado', 'AbortError')); };
    res.on('close', abort);
    try {
      const result = 'mode' in body
        ? await deps.simulateStrategy(body,controller.signal)
        : await backtestQueue.run(controller.signal, signal => runBacktest(body, request, historyCache, backgroundGate.wait, signal));
      if (!res.destroyed && !res.writableEnded) res.json(result);
    } catch (error) {
      if (controller.signal.aborted || error instanceof Error && error.name === 'AbortError') {
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        res.status(503).json({ code: 'BACKTEST_CANCELLED', error: controller.signal.aborted ? 'La prueba fue cancelada porque el cliente se desconectó.' : 'La prueba fue cancelada porque el servicio se está cerrando.' });
        return;
      }
      throw error;
    } finally { res.off('close', abort); }
  });
  app.post('/api/backtest/optimizations', (req, res) => res.status(202).json(optimizationJobs.create(req.body)));
  app.get('/api/backtest/optimizations/:id/progress', (req, res) => res.json(optimizationJobs.progress(z.uuid().parse(req.params.id))));
  app.get('/api/backtest/optimizations/:id', (req, res) => res.json(optimizationJobs.get(z.uuid().parse(req.params.id))));
  app.get('/api/backtest/optimizations/:id/files/:kind', (req, res) => {
    const file = optimizationJobs.acquireFile(z.uuid().parse(req.params.id), z.enum(['results', 'market', 'guide']).parse(req.params.kind));
    res.setHeader('Cache-Control', 'no-store');
    res.once('finish', file.release); res.once('close', file.release);
    res.download(file.path, file.filename);
  });
  app.get('/api/backtest/optimizations/:id/coins/:symbol/files/:kind', (req, res) => {
    const file = optimizationJobs.acquireFile(z.uuid().parse(req.params.id), z.enum(['results', 'market', 'guide']).parse(req.params.kind), z.string().regex(/^[A-Z0-9]+USDT$/).parse(req.params.symbol));
    res.setHeader('Cache-Control', 'no-store');
    res.once('finish', file.release); res.once('close', file.release);
    res.download(file.path, file.filename);
  });
  app.post('/api/backtest/optimizations/:id/cancel', (req, res) => res.json(optimizationJobs.cancel(z.uuid().parse(req.params.id))));
}
