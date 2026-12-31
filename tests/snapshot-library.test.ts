import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bar, Scale, Series, SnapshotV2, SourceInterval } from '../shared/market-snapshot';
import { SCALE_KEYS, bounds } from '../shared/market-bars';
import {
  DEFAULT_SNAPSHOT_LIST_LIMIT,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_LIST_LIMIT,
  SnapshotLibrary,
  SnapshotLibraryError,
  isSnapshotId,
  snapshotLibraryFileName,
} from '../server/snapshot-library';

const AS_OF = Date.UTC(2026, 4, 31, 14, 2, 37);

function sourceFor(key: Scale): SourceInterval {
  if (key === 'micro') return '1s';
  if (key === 'short') return '1m';
  if (key === 'day') return '5m';
  if (key === 'week') return '1h';
  return '4h';
}

function tinySnapshot(
  id: string,
  options: {
    symbol?: string;
    baseAsset?: string;
    quoteAsset?: string;
    generatedAt?: number;
  } = {},
): SnapshotV2 {
  const series = {} as Record<Scale, Series>;
  for (const key of SCALE_KEYS) {
    const range = bounds(key, AS_OF);
    series[key] = {
      key,
      stepMs: range.stepMs,
      source: sourceFor(key),
      from: range.from,
      toExclusive: range.toExclusive,
      expected: range.expected,
      status: 'unavailable',
      gaps: [{from: range.from, toExclusive: range.toExclusive, reason: 'unavailable'}],
      bars: [],
    };
  }
  return {
    version: 2,
    id,
    source: 'binance-spot-public',
    symbol: options.symbol ?? 'FFUSDT',
    baseAsset: options.baseAsset ?? 'FF',
    quoteAsset: options.quoteAsset ?? 'USDT',
    asOf: AS_OF,
    generatedAt: AS_OF + (options.generatedAt ?? 1_000),
    clockSource: 'exchange',
    catalogAt: AS_OF - 60_000,
    series,
    warnings: [],
  };
}

function makeBar(time: number, index: number): Bar {
  const open = 100 + (index % 7);
  const close = open + 1;
  return {
    t: time,
    o: String(open),
    h: String(close + 1),
    l: String(open - 1),
    c: String(close),
    baseVolume: '1.5',
    quoteVolume: '150.25',
    trades: 3,
    takerBuyBase: '0.5',
    takerBuyQuote: '40.5',
  };
}

function fullSnapshot(id: string): SnapshotV2 {
  const series = {} as Record<Scale, Series>;
  for (const key of SCALE_KEYS) {
    const range = bounds(key, AS_OF);
    const bars = Array.from({length: range.expected}, (_, index) =>
      makeBar(range.from + index * range.stepMs, index));
    series[key] = {
      key,
      stepMs: range.stepMs,
      source: sourceFor(key),
      from: range.from,
      toExclusive: range.toExclusive,
      expected: range.expected,
      status: 'complete',
      gaps: [],
      bars,
    };
  }
  return {
    version: 2,
    id,
    source: 'binance-spot-public',
    symbol: 'FFUSDT',
    baseAsset: 'FF',
    quoteAsset: 'USDT',
    asOf: AS_OF,
    generatedAt: AS_OF + 2_000,
    clockSource: 'exchange',
    catalogAt: AS_OF - 60_000,
    series,
    warnings: [{code: 'PARTIAL_WARNING', message: 'Aviso público'}],
  };
}

async function assertLibraryError(
  promise: Promise<unknown>,
  code: SnapshotLibraryError['code'],
): Promise<SnapshotLibraryError> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof SnapshotLibraryError, `expected SnapshotLibraryError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.recoverable, true);
  return error;
}

test('A09 save, reopen after restart, idempotent save, conflict and safe failure preserve original capture', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-library-'));
  try {
    const library = new SnapshotLibrary(root);
    assert.equal(library.directory, root);
    const id = '10000000-0000-4000-8000-000000000001';
    const snapshot = tinySnapshot(id, {generatedAt: 10_000});
    const metadata = await library.save(snapshot);

    assert.deepEqual(metadata, {
      id,
      symbol: 'FFUSDT',
      baseAsset: 'FF',
      quoteAsset: 'USDT',
      asOf: AS_OF,
      generatedAt: AS_OF + 10_000,
      quality: 'unavailable',
      counts: {
        micro: {bars: 0, expected: 960, gaps: 1, status: 'unavailable'},
        short: {bars: 0, expected: 720, gaps: 1, status: 'unavailable'},
        day: {bars: 0, expected: 288, gaps: 1, status: 'unavailable'},
        week: {bars: 0, expected: 168, gaps: 1, status: 'unavailable'},
        macro: {bars: 0, expected: 366, gaps: 1, status: 'unavailable'},
      },
      fileName: `${id}.json`,
    });
    assert.equal(snapshotLibraryFileName(id), `${id}.json`);
    assert.equal(isSnapshotId(id), true);
    assert.equal(isSnapshotId('../fuera'), false);
    assert.throws(() => snapshotLibraryFileName('../fuera'), (error: unknown) =>
      error instanceof SnapshotLibraryError && error.code === 'INVALID_ID');

    assert.deepEqual(await readdir(root), [`${id}.json`]);
    assert.deepEqual(await library.read(id), snapshot);

    // Idempotent save of the exact same capture returns the same metadata and keeps the file untouched.
    const before = await readFile(join(root, `${id}.json`), 'utf8');
    const second = await library.save(JSON.parse(JSON.stringify(snapshot)) as SnapshotV2);
    assert.deepEqual(second, metadata);
    assert.equal(await readFile(join(root, `${id}.json`), 'utf8'), before);
    assert.deepEqual(await readdir(root), [`${id}.json`]);

    // Same ID with different content is a conflict; the original capture is not overwritten.
    const different = {...snapshot, warnings: [{code: 'OTRO', message: 'contenido distinto'}]};
    await assertLibraryError(library.save(different), 'CONFLICT');
    assert.equal(await readFile(join(root, `${id}.json`), 'utf8'), before);
    assert.deepEqual(await library.read(id), snapshot);

    // Full data and original cutoff survive a simulated restart (new instance with empty index).
    const fullId = '10000000-0000-4000-8000-000000000002';
    const full = fullSnapshot(fullId);
    const fullMetadata = await library.save(full);
    assert.equal(fullMetadata.quality, 'complete');
    assert.equal(fullMetadata.counts.macro.bars, 366);
    const restarted = new SnapshotLibrary(root);
    assert.deepEqual(await restarted.read(fullId), full);
    const page = await restarted.list();
    assert.equal(page.items.length, 2);
    assert.deepEqual(page.items.find(item => item.id === fullId), fullMetadata);
    assert.deepEqual(await restarted.read(id), snapshot);

    // Temporary object stays available for download when saving fails at disk/carpeta level.
    const rootIsFile = join(root, 'archivo-no-carpeta');
    await writeFile(rootIsFile, 'no es una carpeta');
    const failing = new SnapshotLibrary(rootIsFile);
    await assertLibraryError(failing.save(tinySnapshot('10000000-0000-4000-8000-000000000003')), 'INVALID_PATH');
    assert.equal(snapshot.version, 2);
    assert.equal(snapshot.id, id);

    // Cancellation before publishing leaves no canonical file nor temporary file.
    const abortId = '10000000-0000-4000-8000-000000000004';
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(library.save(tinySnapshot(abortId), controller.signal), (error: unknown) =>
      (error as {name?: string}).name === 'AbortError' || /abort/i.test(String(error)));
    assert.equal((await library.list()).items.some(item => item.id === abortId), false);
    assert.deepEqual((await readdir(root)).filter(name => name.includes('.tmp')), []);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('moves saved captures from v2 on first access and retains their original bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-library-migrate-'));
  try {
    const snapshot = tinySnapshot('11000000-0000-4000-8000-000000000001');
    const fileName = snapshotLibraryFileName(snapshot.id);
    const raw = JSON.stringify(snapshot, null, 2);
    await mkdir(join(root, 'v2'));
    await writeFile(join(root, 'v2', fileName), raw);
    const library = new SnapshotLibrary(root);
    const [result, page] = await Promise.all([library.read(snapshot.id), library.list()]);
    assert.deepEqual(result, snapshot);
    assert.equal(page.items[0].id, snapshot.id);
    assert.deepEqual(await readdir(root), [fileName]);
    assert.equal(await readFile(join(root, fileName), 'utf8'), raw);
    assert.deepEqual(await new SnapshotLibrary(root).read(snapshot.id), snapshot);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('library list paginates with cursor, filters by symbol and sorts generatedAt + id descending with a regenerable index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-library-list-'));
  try {
    const library = new SnapshotLibrary(root);
    const a = tinySnapshot('20000000-0000-4000-8000-000000000001', {generatedAt: 100});
    const b = tinySnapshot('20000000-0000-4000-8000-000000000002', {generatedAt: 200});
    const c = tinySnapshot('20000000-0000-4000-8000-000000000003', {generatedAt: 200});
    const d = tinySnapshot('20000000-0000-4000-8000-000000000004', {generatedAt: 300});
    const e = tinySnapshot('20000000-0000-4000-8000-000000000005', {
      symbol: 'BTCUSDT',
      baseAsset: 'BTC',
      quoteAsset: 'USDT',
      generatedAt: 400,
    });
    for (const snapshot of [a, b, c, d, e]) await library.save(snapshot);

    const expectedOrder = [e.id, d.id, c.id, b.id, a.id];
    const all = await library.list();
    assert.equal(all.total, 5);
    assert.equal(all.nextCursor, undefined);
    assert.deepEqual(all.items.map(item => item.id), expectedOrder);
    assert.equal(DEFAULT_SNAPSHOT_LIST_LIMIT, 20);
    assert.equal(MAX_SNAPSHOT_LIST_LIMIT, 100);

    // Follow cursor pages of two and collect the same order without duplicates.
    const collected: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await library.list({limit: 2, ...(cursor ? {cursor} : {})});
      pages++;
      assert.equal(page.total, 5);
      collected.push(...page.items.map(item => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(pages, 3);
    assert.deepEqual(collected, expectedOrder);

    const ff = await library.list({symbol: 'ffusdt'});
    assert.equal(ff.total, 4);
    assert.deepEqual(ff.items.map(item => item.id), [d.id, c.id, b.id, a.id]);
    const btc = await library.list({symbol: 'BTCUSDT'});
    assert.equal(btc.total, 1);
    assert.deepEqual(btc.items.map(item => item.id), [e.id]);
    const none = await library.list({symbol: 'NOEXISTEUSDT'});
    assert.deepEqual(none, {items: [], total: 0});

    await assertLibraryError(library.list({limit: 0}), 'INVALID_QUERY');
    await assertLibraryError(library.list({limit: 101}), 'INVALID_QUERY');
    await assertLibraryError(library.list({limit: 1.5}), 'INVALID_QUERY');
    await assertLibraryError(library.list({limit: 2, cursor: 'no-es-un-cursor'}), 'INVALID_CURSOR');

    // External changes are reconciled: removed files disappear, new files appear, modified files are re-read.
    await unlink(join(library.directory, `${a.id}.json`));
    const f = tinySnapshot('20000000-0000-4000-8000-000000000006', {generatedAt: 500});
    await writeFile(join(library.directory, `${f.id}.json`), JSON.stringify(f));
    await writeFile(join(library.directory, `${b.id}.json`), '{"dañado":true}');
    const refreshed = await library.list();
    assert.equal(refreshed.total, 5);
    assert.deepEqual(refreshed.items.map(item => item.id), [f.id, e.id, d.id, c.id, b.id]);
    const damaged = refreshed.items.find(item => item.id === b.id);
    assert.equal(damaged?.quality, 'corrupt');
    assert.equal(damaged?.symbol, null);
    assert.equal(damaged?.counts, null);
    assert.equal(damaged?.fileName, `${b.id}.json`);
    assert.equal(refreshed.items.some(item => item.id === a.id), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('A10 two profiles, foreign files, traversal attempts and new captures survive selective deletion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-library-profiles-'));
  try {
    const profileA = new SnapshotLibrary(root, 'perfil-a');
    const profileB = new SnapshotLibrary(root, 'perfil-b');
    assert.notEqual(profileA.directory, profileB.directory);
    assert.match(profileA.directory.slice(root.length), /^[\\/][0-9a-f]{24}$/);
    assert.equal(profileA.directory.includes('perfil-a'), false);
    assert.equal(profileB.directory.includes('perfil-b'), false);

    const idA = '30000000-0000-4000-8000-000000000001';
    const idB = '30000000-0000-4000-8000-000000000002';
    await profileA.save(tinySnapshot(idA, {generatedAt: 100}));
    await profileB.save(tinySnapshot(idB, {generatedAt: 100}));

    assert.deepEqual((await profileA.list()).items.map(item => item.id), [idA]);
    assert.deepEqual((await profileB.list()).items.map(item => item.id), [idB]);
    assert.equal(await profileA.read(idB), undefined);
    const crossDelete = await profileA.remove([idB]);
    assert.deepEqual(crossDelete, {deleted: [], missing: [idB], failed: []});
    assert.deepEqual(await profileB.read(idB), tinySnapshot(idB, {generatedAt: 100}));

    // Foreign files and traversal-like names never become captures and are never deleted.
    const foreignNote = join(profileA.directory, 'notas.txt');
    const foreignJson = join(profileA.directory, 'otro.json');
    const outside = join(root, 'fuera.json');
    await writeFile(foreignNote, 'nota ajena');
    await writeFile(foreignJson, 'json ajeno');
    await writeFile(outside, 'fuera de alcance');
    assert.deepEqual((await profileA.list()).items.map(item => item.id), [idA]);
    const invalid = await profileA.remove(['../fuera.json', '..\\fuera.json', 'otro.json', 'no-es-uuid', '']);
    assert.deepEqual(invalid.deleted, []);
    assert.deepEqual(invalid.missing, []);
    assert.deepEqual(invalid.failed, ['../fuera.json', '..\\fuera.json', 'otro.json', 'no-es-uuid', '']);
    assert.equal(await readFile(foreignNote, 'utf8'), 'nota ajena');
    assert.equal(await readFile(foreignJson, 'utf8'), 'json ajeno');
    assert.equal(await readFile(outside, 'utf8'), 'fuera de alcance');
    await assertLibraryError(profileA.read('../fuera.json'), 'INVALID_ID');
    await assertLibraryError(profileA.read('malformado'), 'INVALID_ID');

    // Freeze confirmed IDs, create a new capture afterwards; only confirmed IDs are removed.
    const confirmed = (await profileA.list()).items.map(item => item.id);
    const newId = '30000000-0000-4000-8000-000000000003';
    await profileA.save(tinySnapshot(newId, {generatedAt: 200}));
    const removed = await profileA.remove([...confirmed, '30000000-0000-4000-8000-000000000099']);
    assert.deepEqual(removed, {
      deleted: [idA],
      missing: ['30000000-0000-4000-8000-000000000099'],
      failed: [],
    });
    assert.equal(await profileA.read(idA), undefined);
    assert.deepEqual(await profileA.read(newId), tinySnapshot(newId, {generatedAt: 200}));
    assert.equal(await readFile(foreignNote, 'utf8'), 'nota ajena');
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('A10 damaged and oversized files are recoverable, list shows corrupt markers, and only selected IDs are deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-library-corrupt-'));
  try {
    const library = new SnapshotLibrary(root);
    const validId = '40000000-0000-4000-8000-000000000001';
    const corruptId = '40000000-0000-4000-8000-000000000002';
    const oversizedId = '40000000-0000-4000-8000-000000000003';
    await library.save(tinySnapshot(validId));

    await mkdir(library.directory, {recursive: true});
    await writeFile(join(library.directory, `${corruptId}.json`), '{"version":2,"id":"roto"');
    const oversizedPath = join(library.directory, `${oversizedId}.json`);
    await writeFile(oversizedPath, '');
    await truncate(oversizedPath, MAX_SNAPSHOT_BYTES + 1);

    const page = await library.list();
    assert.equal(page.total, 3);
    assert.equal(page.items.find(item => item.id === validId)?.quality, 'unavailable');
    assert.equal(page.items.find(item => item.id === corruptId)?.quality, 'corrupt');
    assert.equal(page.items.find(item => item.id === oversizedId)?.quality, 'corrupt');
    assert.equal(page.items.find(item => item.id === corruptId)?.fileName, `${corruptId}.json`);

    const corruptError = await assertLibraryError(library.read(corruptId), 'CORRUPT');
    assert.match(corruptError.message, /No se pudo abrir/);
    await assertLibraryError(library.read(oversizedId), 'TOO_LARGE');

    // Saving with the same ID never overwrites or repairs a damaged file.
    const damagedBefore = await readFile(join(library.directory, `${corruptId}.json`), 'utf8');
    await assertLibraryError(library.save(tinySnapshot(corruptId)), 'CONFLICT');
    assert.equal(await readFile(join(library.directory, `${corruptId}.json`), 'utf8'), damagedBefore);

    // Selective deletion removes the corrupt ID while keeping the valid capture.
    const result = await library.remove([corruptId, validId, 'inexistente', '40000000-0000-4000-8000-000000000099']);
    assert.deepEqual(result.deleted, [corruptId, validId]);
    assert.deepEqual(result.missing, ['40000000-0000-4000-8000-000000000099']);
    assert.deepEqual(result.failed, ['inexistente']);
    assert.equal(await library.read(validId), undefined);

    const oversizedDelete = await library.remove([oversizedId]);
    assert.deepEqual(oversizedDelete, {deleted: [oversizedId], missing: [], failed: []});
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('A10 symlinks and redirected directories are rejected and never followed or deleted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-library-links-'));
  try {
    const library = new SnapshotLibrary(root);
    await mkdir(library.directory, {recursive: true});
    const outside = join(root, 'outside.json');
    await writeFile(outside, 'contenido fuera');
    const linkId = '50000000-0000-4000-8000-000000000001';
    let fileSymlink = true;
    try {
      await symlink(outside, join(library.directory, `${linkId}.json`), 'file');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || code === 'UNKNOWN') fileSymlink = false;
      else throw error;
    }
    if (fileSymlink) {
      assert.deepEqual((await library.list()).items, []);
      await assertLibraryError(library.read(linkId), 'INVALID_PATH');
      const removed = await library.remove([linkId]);
      assert.deepEqual(removed, {deleted: [], missing: [], failed: [linkId]});
      assert.equal(await readFile(outside, 'utf8'), 'contenido fuera');
    }

    const redirectedRoot = await mkdtemp(join(tmpdir(), 'snapshot-library-redirect-'));
    try {
      const outsideDir = join(redirectedRoot, 'destino');
      await mkdir(outsideDir);
      await writeFile(join(outsideDir, 'archivo.txt'), 'intacto');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      let dirLink = true;
      try {
        await symlink(outsideDir, join(redirectedRoot, 'v2'), linkType);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EPERM' || code === 'EACCES' || code === 'ENOSYS' || code === 'UNKNOWN') dirLink = false;
        else throw error;
      }
      if (dirLink) {
        const redirected = new SnapshotLibrary(redirectedRoot);
        await assertLibraryError(redirected.list(), 'INVALID_PATH');
        await assertLibraryError(redirected.save(tinySnapshot('50000000-0000-4000-8000-000000000002')), 'INVALID_PATH');
        await assertLibraryError(redirected.remove(['50000000-0000-4000-8000-000000000002']), 'INVALID_PATH');
        assert.equal(await readFile(join(outsideDir, 'archivo.txt'), 'utf8'), 'intacto');
      }
    } finally {
      await rm(redirectedRoot, {recursive: true, force: true});
    }
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
