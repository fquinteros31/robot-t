import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { link, lstat, mkdir, open, readFile, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { join } from 'node:path';
import { decodeSnapshotV2, MAX_SNAPSHOT_BYTES, type SnapshotV2 } from '../shared/market-snapshot';
import { snapshotFileName } from '../shared/snapshot-export';
import { snapshotCounts, snapshotQuality, type SnapshotCounts, type SnapshotQuality } from '../shared/snapshot-summary';

export { MAX_SNAPSHOT_BYTES };
export const DEFAULT_SNAPSHOT_LIST_LIMIT = 20;
export const MAX_SNAPSHOT_LIST_LIMIT = 100;

const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SNAPSHOT_FILE_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/i;

export type SnapshotLibraryErrorCode =
  | 'INVALID_ID'
  | 'INVALID_QUERY'
  | 'INVALID_CURSOR'
  | 'INVALID_PATH'
  | 'INVALID_SNAPSHOT'
  | 'CORRUPT'
  | 'TOO_LARGE'
  | 'CONFLICT'
  | 'IO';

/** Error recuperable: la UI puede avisar, seguir con otros archivos o borrar solo el ID dañado. */
export class SnapshotLibraryError extends Error {
  readonly recoverable = true;
  constructor(readonly code: SnapshotLibraryErrorCode, message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'SnapshotLibraryError';
  }
}

export function isSnapshotId(value: unknown): value is string {
  return typeof value === 'string' && SNAPSHOT_ID_PATTERN.test(value);
}

export function snapshotLibraryFileName(id: string): string {
  if (!isSnapshotId(id)) throw new SnapshotLibraryError('INVALID_ID', 'Identificador de captura inválido.');
  return `${id}.json`;
}

export interface SnapshotFileMetadata {
  id: string;
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  asOf: number;
  generatedAt: number;
  quality: SnapshotQuality;
  counts: SnapshotCounts;
  fileName: string;
}

export interface SnapshotCorruptMetadata {
  id: string;
  symbol: null;
  baseAsset: null;
  quoteAsset: null;
  asOf: null;
  generatedAt: null;
  quality: 'corrupt';
  counts: null;
  fileName: string;
}

export type SnapshotLibraryEntry = SnapshotFileMetadata | SnapshotCorruptMetadata;

export interface SnapshotListOptions {
  cursor?: string;
  limit?: number;
  symbol?: string;
}

export interface SnapshotListPage {
  items: SnapshotLibraryEntry[];
  nextCursor?: string;
  total: number;
}

export interface SnapshotRemoveResult {
  deleted: string[];
  missing: string[];
  failed: string[];
}

interface CacheEntry {
  stamp: string;
  sortAt: number;
  entry: SnapshotLibraryEntry;
}

interface IndexedEntry {
  sortAt: number;
  entry: SnapshotLibraryEntry;
}

interface CursorPayload {
  at: number;
  id: string;
}

const publishLocks = new Map<string, Promise<void>>();

async function withPublishLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = publishLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => gate);
  publishLocks.set(key, tail);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (publishLocks.get(key) === tail) publishLocks.delete(key);
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isMissingError(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function isAbortError(error: unknown): boolean {
  return (error as {name?: string} | undefined)?.name === 'AbortError';
}

function isRegularFile(info: Stats): boolean {
  return info.isFile() && !info.isSymbolicLink();
}

function assertDirectory(info: Stats): void {
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new SnapshotLibraryError('INVALID_PATH', 'La carpeta de capturas no es válida.');
  }
}

async function removeEmptyDirectory(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch (error) {
    if (!isMissingError(error) && !['ENOTEMPTY', 'EEXIST'].includes(errorCode(error) ?? '')) throw error;
  }
}

function stampFor(info: Stats): string {
  return `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
}

function metadataFor(snapshot: SnapshotV2): SnapshotFileMetadata {
  const fileName = `${snapshot.id}.json`;
  return {
    id: snapshot.id,
    symbol: snapshot.symbol,
    baseAsset: snapshot.baseAsset,
    quoteAsset: snapshot.quoteAsset,
    asOf: snapshot.asOf,
    generatedAt: snapshot.generatedAt,
    quality: snapshotQuality(snapshot),
    counts: snapshotCounts(snapshot),
    fileName,
  };
}

function canonicalSymbolFilter(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  const trimmed = input.trim().toUpperCase();
  if (!trimmed) return undefined;
  if (trimmed.includes('/')) return trimmed.replaceAll('/', '');
  return trimmed.endsWith('USDT') ? trimmed : `${trimmed}USDT`;
}

function corruptMetadata(id: string, fileName: string): SnapshotCorruptMetadata {
  return {
    id,
    symbol: null,
    baseAsset: null,
    quoteAsset: null,
    asOf: null,
    generatedAt: null,
    quality: 'corrupt',
    counts: null,
    fileName,
  };
}

function encodeCursor(sortAt: number, id: string): string {
  const payload: CursorPayload = {at: sortAt, id};
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): CursorPayload {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error();
    const keys = Object.keys(raw);
    if (keys.length !== 2 || !keys.includes('at') || !keys.includes('id')) throw new Error();
    if (typeof raw.at !== 'number' || !Number.isFinite(raw.at) || !isSnapshotId(raw.id)) throw new Error();
    return {at: raw.at, id: raw.id};
  } catch (error) {
    if (error instanceof SnapshotLibraryError) throw error;
    throw new SnapshotLibraryError('INVALID_CURSOR', 'El cursor de la biblioteca no es válido.');
  }
}

function compareDescending(a: IndexedEntry, b: IndexedEntry): number {
  if (a.sortAt !== b.sortAt) return b.sortAt - a.sortAt;
  if (a.entry.id === b.entry.id) return 0;
  return a.entry.id < b.entry.id ? 1 : -1;
}

export class SnapshotLibrary {
  private readonly root: string;
  private readonly legacyRoot: string;
  private readonly legacyFolder: string;
  private readonly folder: string;
  private readonly directories: string[];
  private readonly cache = new Map<string, CacheEntry>();

  /**
   * `root` es el reportDirectory ya aislado por perfil en producción.
   * Si se entrega `profile`, se añade un
   * subdirectorio opaco por perfil para raíces compartidas.
   */
  constructor(root: string, profile?: string) {
    this.root = root;
    this.legacyRoot = join(root, 'v2');
    const scope = profile === undefined ? undefined : createHash('sha256').update(profile).digest('hex').slice(0, 24);
    this.folder = scope ? join(root, scope) : root;
    this.legacyFolder = scope ? join(this.legacyRoot, scope) : this.legacyRoot;
    this.directories = scope ? [root, this.folder] : [root];
  }

  /** Ruta lógica de la carpeta de capturas, útil para diagnóstico y pruebas. */
  get directory(): string {
    return this.folder;
  }

  private async ready(create: boolean): Promise<boolean> {
    for (const directory of this.directories) {
      if (create) {
        try {
          await mkdir(directory, {recursive: true});
        } catch (error) {
          if (errorCode(error) === 'EEXIST' || errorCode(error) === 'ENOTDIR') {
            throw new SnapshotLibraryError('INVALID_PATH', 'La carpeta de capturas no es válida.');
          }
          throw new SnapshotLibraryError('IO', 'No se pudo preparar la carpeta de capturas.', error);
        }
      }
      let info: Stats;
      try {
        info = await lstat(directory);
      } catch (error) {
        if (isMissingError(error)) return false;
        throw new SnapshotLibraryError('IO', 'No se pudo abrir la carpeta de capturas.', error);
      }
      assertDirectory(info);
      if (directory === this.root) await this.migrateLegacyFiles();
    }
    return true;
  }

  private async migrateLegacyFiles(): Promise<void> {
    try {
      const legacy = await lstat(this.legacyRoot).catch(error => {
        if (!isMissingError(error)) throw error;
        return undefined;
      });
      if (!legacy) return;
      assertDirectory(legacy);
      await withPublishLock(this.legacyRoot, async () => {
        const folder = await lstat(this.legacyFolder).catch(error => {
          if (!isMissingError(error)) throw error;
          return undefined;
        });
        if (!folder) return;
        assertDirectory(folder);
        const entries = await readdir(this.legacyFolder, {withFileTypes: true});
        for (const entry of entries) {
          if (!entry.isFile() || !SNAPSHOT_FILE_PATTERN.test(entry.name)) continue;
          await mkdir(this.folder, {recursive: true});
          assertDirectory(await lstat(this.folder));
          const oldPath = join(this.legacyFolder, entry.name);
          const newPath = join(this.folder, entry.name);
          // Publica sin sobrescribir y permite reanudar si se interrumpe antes de retirar el enlace anterior.
          const oldInfo = await lstat(oldPath);
          if (!isRegularFile(oldInfo)) continue;
          try {
            await link(oldPath, newPath);
          } catch (error) {
            if (errorCode(error) !== 'EEXIST') throw error;
            const newInfo = await lstat(newPath);
            if (!isRegularFile(newInfo) || !oldInfo.ino || newInfo.ino !== oldInfo.ino || newInfo.dev !== oldInfo.dev) {
              throw new SnapshotLibraryError('CONFLICT', 'Hay dos capturas con el mismo identificador en la migración.');
            }
          }
          await unlink(oldPath);
        }
        await removeEmptyDirectory(this.legacyFolder);
        if (this.legacyFolder !== this.legacyRoot) await removeEmptyDirectory(this.legacyRoot);
      });
    } catch (error) {
      if (error instanceof SnapshotLibraryError) throw error;
      throw new SnapshotLibraryError('IO', 'No se pudieron mover las capturas a la carpeta de informes.', error);
    }
  }

  private validateSnapshot(snapshot: SnapshotV2): SnapshotV2 {
    let decoded: SnapshotV2 | null;
    try {
      decoded = decodeSnapshotV2(snapshot, {maxBytes: MAX_SNAPSHOT_BYTES});
    } catch (error) {
      throw new SnapshotLibraryError('INVALID_SNAPSHOT', 'La captura no es válida.', error);
    }
    if (!decoded) throw new SnapshotLibraryError('INVALID_SNAPSHOT', 'La captura no es válida.');
    return decoded;
  }

  private async readFileSnapshot(fileName: string, id: string): Promise<SnapshotV2> {
    const target = join(this.folder, fileName);
    let info: Stats;
    try {
      info = await lstat(target);
    } catch (error) {
      if (isMissingError(error)) {
        throw new SnapshotLibraryError('CORRUPT', 'No se pudo abrir la captura guardada.', error);
      }
      throw new SnapshotLibraryError('IO', 'No se pudo abrir la captura guardada.', error);
    }
    if (!isRegularFile(info)) {
      throw new SnapshotLibraryError('INVALID_PATH', 'La captura guardada no es un archivo regular válido.');
    }
    if (info.size > MAX_SNAPSHOT_BYTES) {
      throw new SnapshotLibraryError('TOO_LARGE', 'La captura guardada supera el tamaño máximo permitido.');
    }
    try {
      const raw = await readFile(target, 'utf8');
      const snapshot = decodeSnapshotV2(raw, {maxBytes: MAX_SNAPSHOT_BYTES});
      if (!snapshot || snapshot.id !== id) {
        throw new SnapshotLibraryError('CORRUPT', 'No se pudo abrir la captura guardada.');
      }
      metadataFor(snapshot);
      return snapshot;
    } catch (error) {
      if (error instanceof SnapshotLibraryError) throw error;
      throw new SnapshotLibraryError('CORRUPT', 'No se pudo abrir la captura guardada.', error);
    }
  }

  private async inspectEntry(id: string, fileName: string, info: Stats): Promise<SnapshotLibraryEntry> {
    if (info.size > MAX_SNAPSHOT_BYTES) return corruptMetadata(id, fileName);
    try {
      const raw = await readFile(join(this.folder, fileName), 'utf8');
      const snapshot = decodeSnapshotV2(raw, {maxBytes: MAX_SNAPSHOT_BYTES});
      if (!snapshot || snapshot.id !== id) return corruptMetadata(id, fileName);
      return metadataFor(snapshot);
    } catch {
      return corruptMetadata(id, fileName);
    }
  }

  private async reconcile(): Promise<void> {
    const exists = await this.ready(false);
    if (!exists) {
      this.cache.clear();
      return;
    }
    let names;
    try {
      names = await readdir(this.folder, {withFileTypes: true});
    } catch (error) {
      if (isMissingError(error)) {
        this.cache.clear();
        return;
      }
      throw new SnapshotLibraryError('IO', 'No se pudo leer la carpeta de capturas.', error);
    }
    const seen = new Set<string>();
    for (const dirent of names) {
      const match = SNAPSHOT_FILE_PATTERN.exec(dirent.name);
      if (!match) continue;
      const id = match[1];
      const fileName = dirent.name;
      seen.add(fileName);
      let info: Stats;
      try {
        info = await lstat(join(this.folder, fileName));
      } catch (error) {
        if (isMissingError(error)) continue;
        throw new SnapshotLibraryError('IO', 'No se pudo revisar la carpeta de capturas.', error);
      }
      if (!isRegularFile(info)) {
        this.cache.delete(fileName);
        continue;
      }
      const stamp = stampFor(info);
      const cached = this.cache.get(fileName);
      if (cached && cached.stamp === stamp) continue;
      const entry = await this.inspectEntry(id, fileName, info);
      // A damaged file has no readable generatedAt; keep it after valid captures in a stable order.
      const sortAt = entry.generatedAt ?? 0;
      this.cache.set(fileName, {stamp, sortAt, entry});
    }
    for (const key of [...this.cache.keys()]) {
      if (!seen.has(key)) this.cache.delete(key);
    }
  }

  /** Alias explícito para la acción «Actualizar» de la biblioteca. */
  async refresh(): Promise<void> {
    await this.reconcile();
  }

  async save(snapshot: SnapshotV2, signal?: AbortSignal): Promise<SnapshotFileMetadata> {
    signal?.throwIfAborted();
    const validated = this.validateSnapshot(snapshot);
    if (!isSnapshotId(validated.id)) {
      throw new SnapshotLibraryError('INVALID_ID', 'Identificador de captura inválido.');
    }
    const id = validated.id;
    const fileName = `${id}.json`;
    const payload = JSON.stringify(validated);
    signal?.throwIfAborted();
    await this.ready(true);
    const target = join(this.folder, fileName);
    return withPublishLock(target, async () => {
      signal?.throwIfAborted();
      let exists = false;
      try {
        const existingInfo = await lstat(target);
        exists = true;
        if (!isRegularFile(existingInfo)) {
          throw new SnapshotLibraryError('INVALID_PATH', 'Ya existe un archivo no válido con ese identificador.');
        }
      } catch (error) {
        if (!isMissingError(error)) throw error;
      }
      if (exists) {
        let previous: SnapshotV2;
        try {
          previous = await this.readFileSnapshot(fileName, id);
        } catch (error) {
          if (error instanceof SnapshotLibraryError &&
              (error.code === 'CORRUPT' || error.code === 'TOO_LARGE' || error.code === 'INVALID_SNAPSHOT')) {
            throw new SnapshotLibraryError(
              'CONFLICT',
              'Ya existe una captura con ese identificador y no se puede verificar su contenido.',
              error,
            );
          }
          throw error;
        }
        if (!isDeepStrictEqual(previous, validated)) {
          throw new SnapshotLibraryError('CONFLICT', 'Ya existe una captura diferente con ese identificador.');
        }
        const metadata = metadataFor(previous);
        try {
          const info = await lstat(target);
          this.cache.set(fileName, {stamp: stampFor(info), sortAt: previous.generatedAt, entry: metadata});
        } catch {
          this.cache.delete(fileName);
        }
        return metadata;
      }

      const temporary = join(this.folder, `.${id}.${randomUUID()}.tmp`);
      try {
        const handle = await open(temporary, 'wx', 0o600);
        try {
          await handle.writeFile(payload, 'utf8');
          await handle.sync().catch(() => {});
        } finally {
          await handle.close();
        }
        signal?.throwIfAborted();
        await rename(temporary, target);
      } catch (error) {
        await unlink(temporary).catch(() => {});
        if (error instanceof SnapshotLibraryError) throw error;
        if (isAbortError(error) || signal?.aborted) throw error;
        throw new SnapshotLibraryError('IO', 'No se pudo guardar la captura en la biblioteca.', error);
      } finally {
        await unlink(temporary).catch(() => {});
      }
      const metadata = metadataFor(validated);
      try {
        const info = await lstat(target);
        this.cache.set(fileName, {stamp: stampFor(info), sortAt: validated.generatedAt, entry: metadata});
      } catch {
        this.cache.delete(fileName);
      }
      return metadata;
    });
  }

  async read(id: string): Promise<SnapshotV2 | undefined> {
    if (!isSnapshotId(id)) {
      throw new SnapshotLibraryError('INVALID_ID', 'Identificador de captura inválido.');
    }
    const exists = await this.ready(false);
    if (!exists) return undefined;
    const fileName = `${id}.json`;
    let info: Stats;
    try {
      info = await lstat(join(this.folder, fileName));
    } catch (error) {
      if (isMissingError(error)) return undefined;
      throw new SnapshotLibraryError('IO', 'No se pudo abrir la captura guardada.', error);
    }
    if (!isRegularFile(info)) {
      throw new SnapshotLibraryError('INVALID_PATH', 'La captura guardada no es un archivo regular válido.');
    }
    if (info.size > MAX_SNAPSHOT_BYTES) {
      throw new SnapshotLibraryError('TOO_LARGE', 'La captura guardada supera el tamaño máximo permitido.');
    }
    return this.readFileSnapshot(fileName, id);
  }

  async list(options: SnapshotListOptions = {}): Promise<SnapshotListPage> {
    const limit = options.limit ?? DEFAULT_SNAPSHOT_LIST_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SNAPSHOT_LIST_LIMIT) {
      throw new SnapshotLibraryError('INVALID_QUERY', 'El límite debe estar entre 1 y 100.');
    }
    const cursor = options.cursor === undefined ? undefined : decodeCursor(options.cursor);
    const symbolFilter = canonicalSymbolFilter(options.symbol);
    await this.reconcile();
    const all: IndexedEntry[] = [];
    for (const value of this.cache.values()) {
      const entry = value.entry;
      if (symbolFilter) {
        if (entry.symbol === null || entry.symbol.toUpperCase() !== symbolFilter) continue;
      }
      all.push({sortAt: value.sortAt, entry});
    }
    all.sort(compareDescending);
    const total = all.length;
    let start = 0;
    if (cursor) {
      const index = all.findIndex(item =>
        item.sortAt < cursor.at || (item.sortAt === cursor.at && item.entry.id < cursor.id),
      );
      start = index === -1 ? all.length : index;
    }
    const page = all.slice(start, start + limit);
    const hasMore = start + limit < all.length;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.sortAt, last.entry.id) : undefined;
    return nextCursor === undefined
      ? {items: page.map(item => item.entry), total}
      : {items: page.map(item => item.entry), nextCursor, total};
  }

  async remove(ids: readonly string[]): Promise<SnapshotRemoveResult> {
    const deleted: string[] = [];
    const missing: string[] = [];
    const failed: string[] = [];
    const exists = await this.ready(false);
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (!isSnapshotId(id)) {
        failed.push(id);
        continue;
      }
      if (!exists) {
        missing.push(id);
        continue;
      }
      const fileName = `${id}.json`;
      const target = join(this.folder, fileName);
      let info: Stats;
      try {
        info = await lstat(target);
      } catch (error) {
        if (isMissingError(error)) {
          missing.push(id);
          this.cache.delete(fileName);
        } else {
          failed.push(id);
        }
        continue;
      }
      if (!isRegularFile(info)) {
        failed.push(id);
        continue;
      }
      try {
        await unlink(target);
        deleted.push(id);
        this.cache.delete(fileName);
      } catch (error) {
        if (isMissingError(error)) missing.push(id);
        else failed.push(id);
        this.cache.delete(fileName);
      }
    }
    return {deleted, missing, failed};
  }
}

export { snapshotFileName, snapshotBaseName } from '../shared/snapshot-export';
