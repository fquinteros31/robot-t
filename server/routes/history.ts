import type { Express } from 'express';
import { z } from 'zod';
import type { Environment } from '../../shared/types';
import { readCoinStats } from '../coin-stats';
import { readDailyRobotPnl, type createHistoryReader } from '../history';
import type { Runtime } from '../runtime';
import type { Store } from '../store';

export interface HistoryRoutesDeps {
  store: Store;
  readHistory: ReturnType<typeof createHistoryReader>;
  profileFor: Runtime['profileFor'];
  manualCapture: Runtime['manualCapture'];
  manualDailyPnl: Runtime['manualDailyPnl'];
  environmentSchema: z.ZodType<Environment>;
  protectionSymbol: z.ZodType<string, string>;
}

export function registerHistoryRoutes(app: Express, deps: HistoryRoutesDeps) {
  const { store, readHistory, profileFor, manualCapture, manualDailyPnl, environmentSchema, protectionSymbol } = deps;
  app.get('/api/history', (req, res) => {
    const query = z.object({ environment: z.enum(['all', 'demo', 'testnet', 'real']), result: z.enum(['all', 'completed', 'cancelled', 'missed', 'error']),
      symbol: z.string().max(40).default(''), day: z.iso.date().optional(), size: z.coerce.number().int().min(1).max(100).default(25),
      cursor: z.string().min(1).max(100).optional(), overviewRevision: z.coerce.number().int().nonnegative().optional() }).parse(req.query);
    const { size, cursor, overviewRevision, ...filter } = query;
    res.json(readHistory(filter, size, cursor, overviewRevision));
  });
  app.get('/api/coin-symbols', (req, res) => {
    const environment = environmentSchema.parse(req.query.environment);
    const capture = manualCapture(environment);
    const symbols = new Set([...store.historySymbols(environment, profileFor(environment)), ...(capture ? store.manualPnl.symbols(capture.scope) : [])]);
    res.json([...symbols].filter(symbol => /^[A-Z0-9]+USDT$/.test(symbol)).sort());
  });
  app.get('/api/coin-stats', (req, res) => {
    const query = z.object({
      environment: environmentSchema, symbol: z.string().max(40).pipe(protectionSymbol),
      from: z.iso.date(), to: z.iso.date(),
      origin: z.enum(['both', 'robot', 'manual']).default('both'), page: z.coerce.number().int().positive().default(1),
    }).refine(q => q.from <= q.to && q.from >= '0100-01-01' && q.to < '9999-12-31', 'Selecciona un intervalo de fechas válido').parse(req.query);
    res.json(readCoinStats(store, query, manualCapture(query.environment), profileFor(query.environment)));
  });
  app.get('/api/daily-pnl/robots', (req, res) => {
    const { environment, day } = z.object({ environment: environmentSchema, day: z.iso.date() }).parse(req.query);
    res.json(readDailyRobotPnl(store, environment, day, profileFor(environment)));
  });
  app.get('/api/daily-pnl/manual', (req, res) => {
    const { environment, day } = z.object({ environment: environmentSchema, day: z.iso.date() }).parse(req.query);
    res.json(manualDailyPnl(environment, day) ?? null);
  });
}
