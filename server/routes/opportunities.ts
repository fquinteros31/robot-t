import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { opportunityStatusSchema } from '../../shared/opportunities';
import type { OpportunityJobs } from '../opportunity-jobs';
import { SnapshotJobError } from '../snapshot-jobs';

export function registerOpportunityRoutes(app: Express, jobs: OpportunityJobs) {
  const handle = (work: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try { await work(req, res); }
      catch (error) {
        if (res.destroyed || res.headersSent) return;
        if (!(error instanceof SnapshotJobError)) return next(error);
        res.status(error.status).json({code: error.code, error: error.message, requestId: res.getHeader('X-Request-Id')});
      }
    };
  const empty = (req: Request) => z.object({}).strict().parse(req.body ?? {});
  app.post('/api/opportunities/estimate', handle(async (req, res) => {
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', cancel);
    try {
      const estimate = await jobs.estimate(req.body, controller.signal);
      if (!res.destroyed) res.json(estimate);
    } finally { res.off('close', cancel); }
  }));
  app.post('/api/opportunities/jobs', handle(async (req, res) => { res.status(202).json(await jobs.create(req.body)); }));
  app.get('/api/opportunities/jobs', handle(async (_req, res) => { res.json(await jobs.recent()); }));
  app.get('/api/opportunities/jobs/:id', handle(async (req, res) => { res.json(await jobs.get(z.uuid().parse(req.params.id))); }));
  app.get('/api/opportunities/jobs/:id/results', handle(async (req, res) => {
    const query = z.object({status: opportunityStatusSchema.optional(), cursor: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(30)}).strict().parse(req.query);
    res.json(await jobs.results(z.uuid().parse(req.params.id), query.status, query.cursor, query.limit));
  }));
  app.get('/api/opportunities/jobs/:id/results/:resultId', handle(async (req, res) => {
    res.json(await jobs.detail(z.uuid().parse(req.params.id), z.uuid().parse(req.params.resultId)));
  }));
  app.post('/api/opportunities/jobs/:id/cancel', handle(async (req, res) => {
    empty(req); res.json(await jobs.cancel(z.uuid().parse(req.params.id)));
  }));
  app.post('/api/opportunities/jobs/:id/resume', handle(async (req, res) => {
    empty(req); res.status(202).json(await jobs.resume(z.uuid().parse(req.params.id)));
  }));
  app.post('/api/opportunities/jobs/:id/results/:resultId/refresh', handle(async (req, res) => {
    empty(req); res.status(202).json(await jobs.refresh(z.uuid().parse(req.params.id), z.uuid().parse(req.params.resultId)));
  }));
}
