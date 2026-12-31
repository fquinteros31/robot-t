import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  snapshotDeleteRequestSchema,
  snapshotEmptyBodySchema,
  snapshotFilesQuerySchema,
} from '../../shared/snapshot-api';
import { SnapshotJobError, type SnapshotJobs } from '../snapshot-jobs';
import type { MarketCases } from '../market-cases';

export interface MarketSnapshotRoutesDeps {
  snapshotJobs: SnapshotJobs;
  marketCases: MarketCases;
}

function requestIdOf(res: Response): unknown {
  return res.getHeader('X-Request-Id');
}

function emptyQuery(req: Request): void {
  snapshotEmptyBodySchema.parse(req.query);
}

function emptyBody(req: Request): void {
  snapshotEmptyBodySchema.parse(req.body ?? {});
}

export function registerMarketSnapshotRoutes(app: Express, deps: MarketSnapshotRoutesDeps): void {
  const { snapshotJobs } = deps;
  const handle = (work: (req: Request, res: Response) => Promise<void> | void) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        await work(req, res);
      } catch (error) {
        if (error instanceof SnapshotJobError) {
          if (res.destroyed || res.writableEnded || res.headersSent) return;
          res.status(error.status).json({
            code: error.code,
            error: error.message,
            requestId: requestIdOf(res),
          });
          return;
        }
        next(error);
      }
    };

  app.get('/api/market-snapshots/catalog', handle(async (req, res) => {
    emptyQuery(req);
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', abort);
    try {
      const catalog = await snapshotJobs.catalogSnapshot(controller.signal);
      if (!res.destroyed && !res.writableEnded) res.json(catalog);
    } catch (error) {
      if (controller.signal.aborted) {
        if (!res.destroyed && !res.writableEnded) {
          res.status(503).json({
            code: 'REQUEST_CANCELLED',
            error: 'La consulta del catálogo fue cancelada porque el cliente se desconectó.',
            requestId: requestIdOf(res),
          });
        }
        return;
      }
      throw error;
    } finally {
      res.off('close', abort);
    }
  }));

  app.post('/api/market-snapshots/jobs', handle((req, res) => {
    const job = snapshotJobs.create(req.body);
    res.status(202).json(job);
  }));

  app.get('/api/market-snapshots/jobs/:id', handle((req, res) => {
    emptyQuery(req);
    const id = z.uuid().parse(req.params.id);
    res.json(snapshotJobs.get(id));
  }));

  app.post('/api/market-snapshots/jobs/:id/cancel', handle((req, res) => {
    emptyQuery(req);
    emptyBody(req);
    const id = z.uuid().parse(req.params.id);
    res.json(snapshotJobs.cancel(id));
  }));

  app.get('/api/market-snapshots/jobs/:id/result', handle((req, res) => {
    emptyQuery(req);
    const id = z.uuid().parse(req.params.id);
    res.json(snapshotJobs.result(id));
  }));

  app.post('/api/market-snapshots/jobs/:id/save', handle(async (req, res) => {
    emptyQuery(req);
    emptyBody(req);
    const id = z.uuid().parse(req.params.id);
    res.json(await snapshotJobs.save(id));
  }));

  app.get('/api/market-snapshots/files', handle(async (req, res) => {
    const query = snapshotFilesQuerySchema.parse(req.query);
    res.json(await snapshotJobs.listFiles(query));
  }));

  app.get('/api/market-snapshots/files/:id', handle(async (req, res) => {
    emptyQuery(req);
    const id = z.uuid().parse(req.params.id);
    res.json(await snapshotJobs.readFile(id));
  }));

  app.delete('/api/market-snapshots/files', handle(async (req, res) => {
    emptyQuery(req);
    const body = snapshotDeleteRequestSchema.extend({caseIds: z.array(z.uuid()).max(5000).default([])}).parse(req.body);
    res.json(await deps.marketCases.deleteCaptures(body.ids, body.caseIds));
  }));
}
