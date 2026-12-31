import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { newMarketCaseSchema } from '../../shared/market-case';
import type { MarketCases } from '../market-cases';
import { SnapshotJobError } from '../snapshot-jobs';

export function registerMarketCaseRoutes(app: Express, cases: MarketCases) {
  const handle = (work: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try { await work(req, res); }
      catch (error) {
        if (!(error instanceof SnapshotJobError)) return next(error);
        res.status(error.status).json({code: error.code, error: error.message, requestId: res.getHeader('X-Request-Id')});
      }
    };
  app.get('/api/market-cases', handle(async (req, res) => {
    const {captureId} = z.object({captureId: z.uuid().optional()}).strict().parse(req.query);
    res.json(await cases.list(captureId));
  }));
  app.post('/api/market-cases', handle(async (req, res) => {
    res.status(201).json(await cases.create(newMarketCaseSchema.parse(req.body)));
  }));
  app.post('/api/market-cases/:id/follow-up', handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const {captureId} = z.object({captureId: z.uuid()}).strict().parse(req.body);
    res.json(await cases.followUp(id, captureId));
  }));
  app.delete('/api/market-cases/:id', handle(async (req, res) => {
    await cases.remove(z.uuid().parse(req.params.id));
    res.json({ok: true});
  }));
}
