import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { marketCaseListSchema, marketCaseSchema, type MarketCase, type NewMarketCase } from '../shared/market-case';
import { caseOutcomes, featuresAtDecision } from '../shared/market-features';
import type { SnapshotV2 } from '../shared/market-snapshot';
import { SnapshotJobError, type SnapshotJobs } from './snapshot-jobs';

const MAX_CASE_BYTES = 16 * 1024 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

export class MarketCases {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly folder: string;
  private readonly file: string;

  constructor(private readonly root: string, private readonly snapshots: SnapshotJobs) {
    this.folder = join(root, 'cases');
    this.file = join(this.folder, 'cases.json');
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = this.tail.then(action);
    this.tail = result.catch(() => {});
    return result;
  }

  private async ready(create: boolean) {
    for (const directory of [this.root, this.folder]) {
      try {
        if (create) await mkdir(directory, {recursive: true});
        const info = await lstat(directory);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('La carpeta de casos no es válida.');
      } catch (error) {
        if (!create && missing(error)) return false;
        throw error;
      }
    }
    return true;
  }

  private async read(): Promise<MarketCase[]> {
    if (!await this.ready(false)) return [];
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_CASE_BYTES) throw new Error();
      return marketCaseListSchema.parse(JSON.parse(await readFile(this.file, 'utf8')));
    } catch (error) {
      if (missing(error)) return [];
      throw new SnapshotJobError(422, 'CASES_UNREADABLE', 'No se pudo leer el archivo de casos guardados.');
    }
  }

  private async publish(cases: MarketCase[]) {
    const payload = JSON.stringify(cases);
    if (Buffer.byteLength(payload) > MAX_CASE_BYTES) throw new SnapshotJobError(413, 'CASE_LIBRARY_FULL', 'El archivo de casos alcanzó su tamaño máximo.');
    await this.ready(true);
    const temporary = join(this.folder, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temporary, payload, {flag: 'wx', mode: 0o600});
      await rename(temporary, this.file);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async list(captureId?: string) {
    const rows = await this.read();
    return captureId ? rows.filter(item => item.captureIds.includes(captureId)) : rows;
  }

  create(input: NewMarketCase) {
    return this.exclusive(async () => {
      const {snapshot} = await this.snapshots.readFile(input.captureId);
      const series = snapshot.series[input.scale];
      const first = series.bars.find(bar => bar.t === input.startAt);
      const last = series.bars.find(bar => bar.t + series.stepMs === input.decisionAt);
      if (!first || !last || first.t > last.t || input.decisionAt > snapshot.asOf) {
        throw new SnapshotJobError(400, 'CASE_INTERVAL', 'Elige un tramo entre velas observadas de la misma escala.');
      }
      const item = marketCaseSchema.parse({
        ...input, id: randomUUID(), version: 1, createdAt: Date.now(), source: snapshot.source, symbol: snapshot.symbol,
        decisionPrice: last.c, captureIds: [snapshot.id],
        featuresAtDecision: featuresAtDecision(snapshot, input.decisionAt, input.startAt, input.entryCostPct, input.exitCostPct),
        outcome: caseOutcomes([snapshot], input.decisionAt, Number(last.c), input.targetPct, input.stopPct),
      });
      const rows = await this.read();
      await this.publish([item, ...rows]);
      return item;
    });
  }

  followUp(id: string, captureId: string) {
    return this.exclusive(async () => {
      const rows = await this.read();
      const item = rows.find(row => row.id === id);
      if (!item) throw new SnapshotJobError(404, 'CASE_NOT_FOUND', 'El caso no existe.');
      if (item.captureIds.includes(captureId)) return item;
      const {snapshot} = await this.snapshots.readFile(captureId);
      if (snapshot.symbol !== item.symbol || snapshot.source !== item.source ||
          !Object.values(snapshot.series).some(series => series.bars.some(bar => bar.t >= item.decisionAt && bar.t < item.decisionAt + 3_600_000))) {
        throw new SnapshotJobError(422, 'CASE_CAPTURE_MISMATCH', 'La captura debe cubrir parte de la hora posterior a la decisión, para el mismo par y fuente.');
      }
      const sources: SnapshotV2[] = [];
      for (const oldId of item.captureIds) {
        try { sources.push((await this.snapshots.readFile(oldId)).snapshot); }
        catch (error) {
          if (!(error instanceof SnapshotJobError) || ![404, 422].includes(error.status)) throw error;
        }
      }
      const fresh = caseOutcomes([...sources, snapshot], item.decisionAt, Number(item.decisionPrice), item.targetPct, item.stopPct);
      item.outcome = item.outcome.map((previous, index) => {
        const candidate = fresh[index];
        if (previous.status !== 'observed') return previous.status === 'unavailable' && candidate.status === 'pending' ? previous : candidate;
        return candidate.status === 'observed' && candidate.stepMs < previous.stepMs ? candidate : previous;
      });
      item.captureIds.push(captureId);
      await this.publish(rows);
      return item;
    });
  }

  remove(id: string) {
    return this.exclusive(async () => {
      const rows = await this.read();
      const kept = rows.filter(item => item.id !== id);
      if (kept.length !== rows.length) await this.publish(kept);
    });
  }

  deleteCaptures(ids: string[], caseIds: string[]) {
    return this.exclusive(async () => {
      // Read before deleting captures when the user has requested linked case removal.
      const rows = caseIds.length ? await this.read() : undefined;
      const result = await this.snapshots.deleteFiles({ids});
      if (!rows) return result;
      const removed = new Set([...result.deleted, ...result.missing]);
      const selected = new Set(caseIds);
      const kept = rows.filter(item => !selected.has(item.id) || !item.captureIds.some(id => removed.has(id)));
      if (kept.length === rows.length) return result;
      try {
        await this.publish(kept);
        return result;
      } catch {
        return {...result, caseWarning: 'La captura se eliminó, pero se conservaron sus casos. Puedes eliminarlos desde Casos guardados.'};
      }
    });
  }
}
