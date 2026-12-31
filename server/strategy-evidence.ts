import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EvidenceRecord } from '../shared/strategies/evidence';
export type { EvidenceRecord } from '../shared/strategies/evidence';

const SYMBOL = /^[A-Z0-9]{1,36}USDT$/;
const FILE = /^[0-9a-f-]{36}\.json$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

export function researchSignature(value: unknown) {
  const ordered = JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
  return createHash('sha256').update(ordered).digest('hex');
}

export class ResearchFiles {
  constructor(readonly root: string) {}

  private async folder(parts: string[], create: boolean) {
    let directory = this.root;
    for (const part of ['', ...parts]) {
      if (part) directory = join(directory, part);
      try {
        if (create) await mkdir(directory, {recursive: true});
        const info = await lstat(directory);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('La carpeta de investigación no es válida.');
      } catch (error) {
        if (!create && missing(error)) return;
        throw error;
      }
    }
    return directory;
  }

  async read<T>(parts: string[], id: string): Promise<T | undefined> {
    if (!FILE.test(id + '.json')) throw new Error('Identificador de investigación inválido.');
    const directory = await this.folder(parts, false);
    if (!directory) return;
    const file = join(directory, id + '.json');
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024) return;
      return JSON.parse(await readFile(file, 'utf8')) as T;
    } catch (error) { if (!missing(error)) throw error; }
  }

  async list(parts: string[]) {
    const directory = await this.folder(parts, false);
    if (!directory) return [];
    return (await readdir(directory, {withFileTypes: true})).filter(row => row.isFile() && FILE.test(row.name)).map(row => row.name.slice(0, -5));
  }

  async save(parts: string[], id: string, payload: unknown) {
    if (!FILE.test(id + '.json')) throw new Error('Identificador de investigación inválido.');
    const directory = (await this.folder(parts, true))!;
    const content = JSON.stringify(payload);
    if (Buffer.byteLength(content) > 16 * 1024 * 1024) throw new Error('El registro supera el límite de tamaño.');
    const temp = join(directory, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temp, content, {flag: 'wx', mode: 0o600});
      await rename(temp, join(directory, id + '.json'));
    } finally { await unlink(temp).catch(() => {}); }
  }

  async remove(parts: string[], id: string) {
    if (!FILE.test(id + '.json')) throw new Error('Identificador de investigación inválido.');
    const directory = await this.folder(parts, false);
    if (directory) await unlink(join(directory, id + '.json')).catch(error => {if (!missing(error)) throw error;});
  }
}

export class StrategyEvidence {
  constructor(private readonly files: ResearchFiles) {}

  private parts(symbol: string) {
    if (!SYMBOL.test(symbol)) throw new Error('El símbolo es incompatible con evidencia de robots Spot USDT.');
    return ['evidence', symbol];
  }

  async list(symbol: string) {
    return (await Promise.all((await this.files.list(this.parts(symbol))).map(async id => {
      const value = await this.read(symbol, id).catch(() => undefined);
      return value?.id === id && value.symbol === symbol && Number.isFinite(value.createdAt) ? value : undefined;
    }))).filter((row): row is EvidenceRecord => !!row)
      .sort((a, b) => b.period.end - a.period.end || b.createdAt - a.createdAt);
  }

  read(symbol: string, id: string) { return this.files.read<EvidenceRecord>(this.parts(symbol), id); }

  save(record: EvidenceRecord) { return this.files.save(this.parts(record.symbol), record.id, record); }
}
