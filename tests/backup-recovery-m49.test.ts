import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Store } from '../server/store';
import { Vault } from '../server/security';
import { Backups, summarizeBackupMarks } from '../server/backups';
import { compareBatchManifest, verifyBackupCopy } from '../server/backup-verifier';
import { prepareIsolatedRecovery, rehearseRestore, verifyEncryptedProfiles } from '../server/backup-restore';
import { entriesPaused } from '../server/entry-pause';
import { decodePublicSystemStatus } from '../shared/system-status-contract';
import { deriveAttention } from '../shared/status-summary';

const execFileAsync = promisify(execFile);
const PY = process.platform === 'win32' ? 'python' : 'python3';
const seedConfig = { symbol: 'BTCUSDT', capitalMode: 'amount' as const, capital: 50, reservePercent: 0, entryTrailingPercent: 1, activationMode: 'none' as const, activationValue: 0, exitMode: 'trailing' as const, exitPercent: 1, sellPercent: 100, partialConfirmed: false };

function seedCopy(path: string, opts: { encrypted?: string; telegramDestination?: string; queued?: boolean } = {}) {
  const store = new Store(path);
  const now = new Date().toISOString();
  const presetId = randomUUID(), botId = randomUUID();
  store.savePreset({ id: presetId, sortOrder: 1, environment: 'demo', revision: 0, createdAt: now, updatedAt: now, config: seedConfig });
  store.save({ id: botId, presetId, environment: 'demo', config: seedConfig, status: 'COMPLETED', capitalReserved: '50', entryClientId: 'buy-seed', exitClientId: 'sell-seed', entrySubmitted: true, exitSubmitted: true, tradingDisabled: true, buyCost: '50', realizedPnl: '1', realizedPercent: '2', createdAt: now, updatedAt: now, finishedAt: now,
    entryOrder: { symbol: 'BTCUSDT', orderId: 301, clientOrderId: 'buy-seed', side: 'BUY', type: 'STOP_LOSS', status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '50' },
    exitOrder: { symbol: 'BTCUSDT', orderId: 302, clientOrderId: 'sell-seed', side: 'SELL', type: 'STOP_LOSS', status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '51' } });
  if (opts.queued) store.set('activation-queue', [{ id: 'job-queued', presetId, symbol: 'BTCUSDT', environment: 'demo', status: 'queued', createdAt: now, preset: { id: presetId, config: seedConfig } }]);
  if (opts.encrypted !== undefined) store.set('credentials-real', opts.encrypted);
  if (opts.telegramDestination !== undefined) store.set('telegram-price-alerts', { stepPercent: 3, revision: randomUUID(), levelsId: randomUUID(), destination: opts.telegramDestination });
  store.close();
  return { presetId, botId };
}

async function writePythonDriver(dir: string, name: string, code: string) {
  const path = join(dir, name);
  await writeFile(path, code, 'utf8');
  return path;
}
async function runPython(driver: string, args: string[]) {
  const { stdout } = await execFileAsync(PY, [driver, ...args], { timeout: 60_000 });
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
}
const backupPy = join(process.cwd(), 'deploy', 'vps', 'backup.py');
const watchPy = join(process.cwd(), 'deploy', 'vps', 'watch.py');

test('M49 point 1: four marks stay distinct; good upload + defective rehearsal is pending-or-failed', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const upload = { at: '2026-12-29T03:20:00.000Z', ok: true };
  const verified = { file: 'spot-auto-1.sqlite', at: '2026-12-29T03:00:00.000Z', integrityOk: true, logicalOk: true, problems: [] };

  const proven = summarizeBackupMarks({
    verification: verified, externalUpload: upload,
    rehearsal: { at: '2026-12-20T00:00:00.000Z', ok: true, code: 'ok', keyStatus: 'verified' },
    lastAlert: { at: '2026-12-28T00:00:00.000Z', ok: true }, now,
  });
  assert.equal(proven.localVerifiedOk, true);
  assert.equal(proven.externalUploadOk, true);
  assert.equal(proven.rehearsalProven, true);
  assert.equal(proven.rehearsalLabel, 'Restauración probada');
  assert.equal(proven.lastAlertDeliveredAt, '2026-12-28T00:00:00.000Z');

  for (const rehearsal of [
    { at: '2026-12-28T00:00:00.000Z', ok: false, code: 'verification-failed', keyStatus: 'unavailable' },
    { at: '2026-12-28T00:00:00.000Z', ok: true, code: 'pending-key', keyStatus: 'unavailable' },
    { at: '2026-12-28T00:00:00.000Z', ok: true, code: 'ok', keyStatus: 'unavailable' },
    { at: '2026-10-01T00:00:00.000Z', ok: true, code: 'ok', keyStatus: 'verified' },
    undefined,
  ]) {
    const marks = summarizeBackupMarks({ verification: verified, externalUpload: upload, rehearsal, now });
    assert.equal(marks.externalUploadOk, true, 'the upload itself is still correct');
    assert.equal(marks.rehearsalProven, false);
    assert.equal(marks.rehearsalStatus, 'pending-or-failed');
    assert.equal(marks.rehearsalLabel, 'Restauración pendiente o fallida');
  }
  const noAlert = summarizeBackupMarks({ verification: verified, externalUpload: upload, lastAlert: { at: '2026-12-28T00:00:00.000Z', ok: false }, now });
  assert.equal(noAlert.lastAlertDeliveredAt, undefined, 'an undelivered alert is never presented as delivered');
});

test('M49 point 1: server status separates local verified, external upload, rehearsal and alert; last-ok only proves upload', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-m49-marks-'));
  const prior = process.env.ROBOT_T_BACKUP_STATE_DIR;
  try {
    await mkdir(join(dir, 'backups'), { recursive: true });
    await writeFile(join(dir, 'spot.sqlite'), 'db');
    const latest = 'spot-auto-1798000000000.sqlite';
    await writeFile(join(dir, 'backups', latest), 'copy');
    const now = 1798000000000;
    await writeFile(join(dir, 'backups', 'last-verification.json'), JSON.stringify({ file: latest, at: new Date(now - 3600_000).toISOString(), integrityOk: true, logicalOk: true, problems: [] }));
    await writeFile(join(dir, 'backups', 'external-upload.json'), JSON.stringify({ version: 1, at: new Date(now - 1800_000).toISOString(), ok: true, code: 'uploaded', profiles: 2, manifestSha256: 'x'.repeat(64) }));
    await writeFile(join(dir, 'backups', 'last-alert.json'), JSON.stringify({ version: 1, at: new Date(now - 900_000).toISOString(), ok: true, code: 'delivered', incidents: ['Disco libre inferior al 20 %'] }));
    await writeFile(join(dir, 'backups', 'restore-rehearsal.json'), JSON.stringify({ version: 2, at: new Date(now - 600_000).toISOString(), ok: false, code: 'verification-failed', keyStatus: 'unavailable', profileCount: 2, durationMs: 42 }));
    const service = new Backups(dir, () => true, () => now);
    const status = await service.status({ fresh: true });
    assert.equal(status.backupMarks.localVerifiedOk, true);
    assert.ok(status.backupMarks.localVerifiedAt);
    assert.equal(status.backupMarks.externalUploadOk, true);
    assert.equal(status.backupMarks.rehearsalStatus, 'pending-or-failed', 'Caso: correct upload, defective restore');
    assert.equal(status.backupMarks.rehearsalLabel, 'Restauración pendiente o fallida');
    assert.equal(status.rehearsal?.profileCount, 2);
    assert.equal(status.rehearsal?.durationMs, 42);
    assert.equal(status.backupMarks.lastAlertDeliveredAt, new Date(now - 900_000).toISOString());

    // Legacy marker fallback: mtime of last-ok in the external state dir proves upload only.
    const stateDir = join(dir, 'state');
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'last-ok'), '');
    await rm(join(dir, 'backups', 'external-upload.json'));
    process.env.ROBOT_T_BACKUP_STATE_DIR = stateDir;
    const viaMarker = await service.status({ fresh: true });
    assert.equal(viaMarker.backupMarks.externalUploadOk, true);
    assert.ok(viaMarker.backupMarks.externalUploadAt);
    assert.equal(viaMarker.backupMarks.rehearsalLabel, 'Restauración pendiente o fallida');
  } finally {
    if (prior === undefined) delete process.env.ROBOT_T_BACKUP_STATE_DIR; else process.env.ROBOT_T_BACKUP_STATE_DIR = prior;
    await rm(dir, { recursive: true, force: true });
  }
});

test('M49 point 1/3 Caso: defective rehearsal records a sanitized receipt; WAL-active source rehearses with zero observed loss', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-m49-wal-'));
  try {
    const source = join(dir, 'live.sqlite');
    const live = new Store(source);
    live.set('sample', 'wal-value');
    try {
      const destination = join(dir, 'restored.sqlite');
      const recordPath = join(dir, 'restore-rehearsal.json');
      const report = await rehearseRestore({ source, destination, recordPath });
      assert.equal(report.ok, true);
      assert.equal(report.dataLossObserved?.trades, 0);
      assert.equal(typeof report.durationMs, 'number');
      const receipt = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>;
      assert.equal(receipt.version, 2);
      assert.equal(receipt.code, 'pending-key');
      assert.equal(JSON.stringify(receipt).includes(dir), false, 'receipt carries no private routes');
      assert.equal(JSON.stringify(receipt).includes('live.sqlite'), false);
      const restored = new Store(destination);
      try { assert.equal(restored.get('sample'), 'wal-value', 'committed WAL rows survive the rehearsal copy'); } finally { restored.close(); }

      const defectiveDest = join(dir, 'defective.sqlite');
      const defectiveRecord = join(dir, 'defective.json');
      const defective = await rehearseRestore({ source, destination: defectiveDest, recordPath: defectiveRecord, afterCopy: async () => { await writeFile(defectiveDest, 'garbage'); } });
      assert.equal(defective.ok, false);
      assert.equal(defective.code, 'verification-failed');
      const defectiveReceipt = JSON.parse(await readFile(defectiveRecord, 'utf8')) as Record<string, unknown>;
      assert.equal(defectiveReceipt.ok, false, 'a defective restore is recorded, not silently dropped');
      assert.equal(defectiveReceipt.code, 'verification-failed');
      assert.equal(JSON.stringify(defectiveReceipt).includes(dir), false);
      await assert.rejects(stat(defectiveDest));
    } finally { live.close(); }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('M49 point 2: batch manifest pins key versions, schema and counts; mismatch aborts before creating any destination', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-m49-manifest-'));
  try {
    const keyDir = join(dir, 'vault');
    const vault = new Vault(keyDir);
    const source = join(dir, 'source.sqlite');
    seedCopy(source, { encrypted: vault.encryptText(JSON.stringify({ environment: 'real', apiKey: 'A'.repeat(32), apiSecret: 'B'.repeat(32) })) });
    const report = verifyBackupCopy(source);
    assert.equal(report.ok, true);
    const profileId = report.custodyInventory.profileIds[0] ?? 'personal';
    const manifest = {
      version: 1, capturedAt: '2026-12-29T03:20:00.000Z',
      profiles: [{
        profileId, keyVersions: report.custodyInventory.keyVersions,
        schema: { config: report.configVersion, type: report.typeVersion },
        counts: { presets: report.counts.presets, bots: report.counts.bots, trades: report.counts.trades },
      }],
    };
    assert.deepEqual(report.custodyInventory.keyVersions, [1]);
    assert.equal(compareBatchManifest(manifest, report).ok, true);

    const badCounts = structuredClone(manifest);
    badCounts.profiles[0].counts.trades += 1;
    const countsComparison = compareBatchManifest(badCounts, report);
    assert.equal(countsComparison.ok, false);
    assert.ok(countsComparison.problems.some(p => p.code === 'manifest-counts-mismatch'));

    const badKeys = structuredClone(manifest);
    badKeys.profiles[0].keyVersions = [99];
    assert.ok(compareBatchManifest(badKeys, report).problems.some(p => p.code === 'manifest-key-version-missing'));

    const mismatchDest = join(dir, 'mismatch.sqlite');
    const mismatch = await rehearseRestore({ source, destination: mismatchDest, manifest: badCounts });
    assert.equal(mismatch.code, 'manifest-mismatch');
    await assert.rejects(stat(mismatchDest), 'an incoherent batch creates nothing');

    const okDest = join(dir, 'ok.sqlite');
    const ok = await rehearseRestore({ source, destination: okDest, manifest, verifyKey: path => verifyEncryptedProfiles(path, keyDir) });
    assert.equal(ok.ok, true);
    assert.equal(ok.code, 'ok');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('M49 point 3: isolated recovery requires attestation, never overwrites, revokes sessions, pauses entries and leaves source intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-m49-recovery-'));
  try {
    const keyDir = join(dir, 'vault-a');
    const wrongKeyDir = join(dir, 'vault-b');
    const vault = new Vault(keyDir);
    new Vault(wrongKeyDir);
    const token = '123456789:' + 'I'.repeat(35);
    const source = join(dir, 'source.sqlite');
    seedCopy(source, {
      encrypted: vault.encryptText(JSON.stringify({ environment: 'real', apiKey: 'A'.repeat(32), apiSecret: 'B'.repeat(32) })),
      telegramDestination: vault.encryptText(JSON.stringify({ token, chatId: '-1001234' })),
      queued: true,
    });
    const sourceBefore = await readFile(source);

    const dest0 = join(dir, 'empty', 'no-attest.sqlite');
    const noAttest = await prepareIsolatedRecovery({ source, destination: dest0, keyDirectory: keyDir, orderNetworkDisabled: false, autoStartStopped: true });
    assert.equal(noAttest.ok, false);
    assert.equal(noAttest.code, 'preflight-not-attested');
    await assert.rejects(stat(dest0));

    const dest = join(dir, 'empty', 'recovered.sqlite');
    const accessDest = join(dir, 'empty', 'access.sqlite');
    const prepared = await prepareIsolatedRecovery({
      source, destination: dest, keyDirectory: keyDir,
      orderNetworkDisabled: true, autoStartStopped: true,
      access: { source: join(dir, 'access-source.sqlite'), destination: accessDest },
      rehearseAccessRestore: async opts => { await writeFile(opts.destination, 'access-copy'); return { ok: true, code: 'ok', revoked: 2 }; },
    });
    assert.equal(prepared.ok, true, prepared.message);
    assert.equal(prepared.checks.logicalOk, true);
    assert.equal(prepared.checks.keyStatus, 'verified');
    assert.equal(prepared.checks.queuePending, 1);
    assert.equal(prepared.checks.historyTrades, 1);
    assert.equal(prepared.checks.historyBots, 1);
    assert.equal(prepared.checks.telegramEnvelopes, 1);
    assert.equal(prepared.checks.sessionsRevoked, 2);
    assert.equal(prepared.checks.entriesPaused, true);
    assert.equal(prepared.dataLossObserved?.trades, 0);
    const store = new Store(dest);
    try { assert.equal(entriesPaused(store), true); } finally { store.close(); }
    assert.deepEqual(await readFile(source), sourceBefore, 'source is never modified');

    const occupied = await prepareIsolatedRecovery({ source, destination: dest, keyDirectory: keyDir, orderNetworkDisabled: true, autoStartStopped: true });
    assert.equal(occupied.code, 'destination-exists');
    assert.deepEqual(await readFile(source), sourceBefore);

    const wrongDest = join(dir, 'empty', 'wrong.sqlite');
    const wrong = await prepareIsolatedRecovery({ source, destination: wrongDest, keyDirectory: wrongKeyDir, orderNetworkDisabled: true, autoStartStopped: true });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.code, 'key-incompatible');
    await assert.rejects(stat(wrongDest), 'partial recovery destination is removed');

    const failedAccessDest = join(dir, 'empty', 'access-failed.sqlite');
    const accessFailed = await prepareIsolatedRecovery({
      source, destination: failedAccessDest, keyDirectory: keyDir,
      orderNetworkDisabled: true, autoStartStopped: true,
      access: { source: join(dir, 'access-source.sqlite'), destination: join(dir, 'empty', 'access2.sqlite') },
      rehearseAccessRestore: async () => ({ ok: false, code: 'verification-failed' }),
    });
    assert.equal(accessFailed.ok, false);
    assert.equal(accessFailed.code, 'access-failed');
    await assert.rejects(stat(failedAccessDest), 'partial failure leaves no spot destination behind');
    assert.deepEqual(await readFile(source), sourceBefore, 'partial failure leaves the origin intact');

    const enospcDest = join(dir, 'empty', 'enospc.sqlite');
    const { rehearseRestore: rehearse } = await import('../server/backup-restore');
    const noSpace = await rehearse({ source, destination: enospcDest, copy: async (_s: string, d: string) => { await writeFile(d, 'partial'); throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); } });
    assert.equal(noSpace.code, 'copy-failed');
    assert.equal(noSpace.dataLossObserved, null);
    await assert.rejects(stat(enospcDest));
    assert.deepEqual(await readFile(source), sourceBefore);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('M49 point 2/4 python: bounded recapture, keyring summary without secrets, WAL snapshot and coherent batch manifest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-m49-py-'));
  try {
    const driver = await writePythonDriver(dir, 'backup_driver.py', `
import importlib.util, json, sqlite3, subprocess, sys, tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location('backupmod', sys.argv[2])
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
scenario = sys.argv[1]
base = Path(tempfile.mkdtemp())
if scenario == 'retries':
    calls = {'n': 0}
    def flaky(attempt):
        calls['n'] += 1
        if calls['n'] < 3: raise mod.CoherenceError('drift')
        return 'ok'
    ok_result = mod.capture_with_retries(3, flaky)
    calls2 = {'n': 0}
    def always(attempt):
        calls2['n'] += 1
        raise mod.CoherenceError('drift')
    try:
        mod.capture_with_retries(2, always); err = 'none'
    except mod.CoherenceError: err = 'coherence'
    calls3 = {'n': 0}
    def nospace(attempt):
        calls3['n'] += 1
        raise OSError(28, 'No space left on device')
    try:
        mod.capture_with_retries(3, nospace); err3 = 'none'
    except OSError: err3 = 'enospc'
    print(json.dumps({'ok': ok_result, 'calls': calls['n'], 'err': err, 'calls2': calls2['n'], 'err3': err3, 'calls3': calls3['n']}))
elif scenario == 'keyring':
    p = base / 'master-keys.json'
    p.write_text(json.dumps({'format': 1, 'active': 2, 'versions': [{'version': 2, 'key': 'SECRETKEY2', 'createdAt': 'x'}, {'version': 1, 'key': 'SECRETKEY1', 'createdAt': 'y'}]}))
    s = mod.keyring_summary(p)
    print(json.dumps({'versions': s['versions'], 'active': s['active'], 'shaLen': len(s['sha256']), 'leaks': 'SECRETKEY' in json.dumps(s)}))
elif scenario == 'wal':
    src = base / 'wal.sqlite'
    db = sqlite3.connect(src)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('CREATE TABLE t(x)')
    db.execute('INSERT INTO t VALUES (42)')
    db.commit()
    dest = base / 'copy.sqlite'
    mod.snapshot(src, dest)
    rows = sqlite3.connect(dest).execute('SELECT x FROM t').fetchall()
    db.close()
    print(json.dumps({'rows': rows}))
elif scenario == 'batch':
    data = base / 'data'; keys = base / 'keys'
    prof = '123e4567-e89b-12d3-a456-426614174000'
    newprof = '123e4567-e89b-12d3-a456-426614174001'
    def make_spot(path):
        path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(path)
        db.executescript("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE robot_presets(id TEXT, data TEXT); CREATE TABLE bots(id TEXT, data TEXT); CREATE TABLE trades(bot_id TEXT, data TEXT); CREATE TABLE activation_operations(id TEXT, digest TEXT, receipt TEXT); INSERT INTO settings VALUES('robot_config_version','2'),('robot_type_version','1');")
        db.commit(); db.close()
    access = data / 'access.sqlite'; access.parent.mkdir(parents=True, exist_ok=True)
    adb = sqlite3.connect(access); adb.execute('CREATE TABLE profiles(profile_id TEXT)'); adb.execute('INSERT INTO profiles VALUES (?)', (prof,)); adb.commit(); adb.close()
    make_spot(data / 'spot.sqlite'); make_spot(data / 'profiles' / prof / 'spot.sqlite')
    keyring = json.dumps({'format': 1, 'active': 1, 'versions': [{'version': 1, 'key': 'SECRET', 'createdAt': 'x'}]})
    for sub in ('.', 'profiles/' + prof):
        kp = keys / sub / 'master-keys.json'; kp.parent.mkdir(parents=True, exist_ok=True); kp.write_text(keyring)
    drift = {'done': False}
    real_run = subprocess.run
    def fake_run(cmd, **kw):
        out = Path(cmd[cmd.index('-o') + 1]); srcf = Path(cmd[-1])
        if not drift['done']:
            drift['done'] = True
            db2 = sqlite3.connect(data / 'access.sqlite'); db2.execute('INSERT INTO profiles VALUES (?)', (newprof,)); db2.commit(); db2.close()
            make_spot(data / 'profiles' / newprof / 'spot.sqlite')
            kp = keys / 'profiles' / newprof / 'master-keys.json'; kp.parent.mkdir(parents=True, exist_ok=True); kp.write_text(keyring)
        out.parent.mkdir(parents=True, exist_ok=True); out.write_bytes(srcf.read_bytes())
        return subprocess.CompletedProcess(cmd, 0)
    mod.subprocess.run = fake_run
    state = base / 'state'; state.mkdir()
    attempts = {'n': 0}
    def once(attempt):
        attempts['n'] = attempt
        root = Path(tempfile.mkdtemp(dir=base))
        return mod.capture_batch(root, data, keys, 'age1fake')
    manifest, sha = mod.capture_with_retries(2, once)
    mod.write_upload_receipt(state, manifest, sha)
    receipt = json.loads((state / 'external-upload.json').read_text())
    print(json.dumps({'attempts': attempts['n'], 'profiles': sorted(e['profileId'] for e in manifest['profiles']), 'receiptProfiles': receipt['profiles'], 'hasLastOk': (state / 'last-ok').exists(), 'shaLen': len(sha), 'leaks': 'SECRET' in json.dumps(manifest)}))
`);
    const retries = await runPython(driver, ['retries', backupPy]);
    assert.deepEqual(
      { ok: retries.ok, calls: retries.calls, err: retries.err, calls2: retries.calls2, err3: retries.err3, calls3: retries.calls3 },
      { ok: 'ok', calls: 3, err: 'coherence', calls2: 2, err3: 'enospc', calls3: 1 },
      'coherence drift retries bounded; ENOSPC fails fast without retries');
    const keyring = await runPython(driver, ['keyring', backupPy]);
    assert.deepEqual(keyring, { versions: [1, 2], active: 2, shaLen: 64, leaks: false });
    const wal = await runPython(driver, ['wal', backupPy]);
    assert.deepEqual(wal, { rows: [[42]] }, 'online snapshot includes uncheckpointed WAL rows');
    const batch = await runPython(driver, ['batch', backupPy]);
    assert.equal(batch.attempts, 2, 'concurrent profile creation forces one bounded recapture');
    assert.deepEqual(batch.profiles, ['123e4567-e89b-12d3-a456-426614174000', '123e4567-e89b-12d3-a456-426614174001', 'personal']);
    assert.equal(batch.receiptProfiles, 3);
    assert.equal(batch.hasLastOk, true);
    assert.equal(batch.shaLen, 64);
    assert.equal(batch.leaks, false, 'manifest never contains key material');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('M49 point 4 python: watch deduplicates per incident, delivers recovery only after real success, keeps retries on provider failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spot-m49-watch-'));
  try {
    const driver = await writePythonDriver(dir, 'watch_driver.py', `
import importlib.util, json, sys, tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location('watchmod', sys.argv[2])
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
def sample(items, disk_low, panel_ok=True, backup_stale=None, heartbeat_ok=None):
    bad, limits = mod.host_checks(panel_ok, False, False, disk_low, backup_stale=backup_stale, heartbeat_ok=heartbeat_ok)
    return mod.plan_changes(items, bad, limits)
events = []
items = {}
state = {}
now = 1000.0
c, items = sample(items, True); events.append({'changes': c})
c, items = sample(items, True); events.append({'changes': c})
state = mod.apply_delivery(state, items, c, False, now)
failedState = {'sent': items[mod.LABELS['disk']]['sent'], 'retry': state.get('retry'), 'lastAlert': state.get('lastAlertDeliveredAt')}
items = state['items']
c, items = sample(items, True); events.append({'changes': c})
state = mod.apply_delivery(state, items, c, True, now + 600)
items = state['items']
deliveredState = {'sent': items[mod.LABELS['disk']]['sent'], 'lastAlert': state.get('lastAlertDeliveredAt')}
for _ in range(3):
    c, items = sample(items, True); events.append({'changes': c})
c, items = sample(items, False); events.append({'changes': c})
c, items = sample(items, False); events.append({'changes': c})
state = mod.apply_delivery(state, items, c, True, now + 1200)
items = state['items']
recoveredState = {'sent': items[mod.LABELS['disk']]['sent']}
fresh = {}
c, fresh = sample(fresh, True)
c, fresh = sample(fresh, False)
c, fresh = sample(fresh, False)
neverAlerted = {'changes': c}
bad1, lim1 = mod.host_checks(False, False, False, False, backup_stale=True, heartbeat_ok=False)
receipt_path = str(Path(tempfile.mkdtemp()) / 'last-alert.json')
mod.write_alert_receipt(receipt_path, [(mod.LABELS['disk'], True)], now)
receipt = json.loads(Path(receipt_path).read_text())
print(json.dumps({'events': events, 'failed': failedState, 'delivered': deliveredState, 'recovered': recoveredState, 'neverAlerted': neverAlerted, 'labels': sorted(bad1.keys()), 'limits': lim1, 'receipt': receipt}))
`);
    const out = await runPython(driver, ['watch', watchPy]) as {
      events: Array<{ changes: Array<[string, boolean]> }>;
      failed: Record<string, unknown>; delivered: Record<string, unknown>; recovered: Record<string, unknown>;
      neverAlerted: { changes: unknown[] }; labels: string[]; limits: Record<string, number>; receipt: Record<string, unknown>;
    };
    const disk = 'Disco libre inferior al 20 %';
    assert.deepEqual(out.events[0].changes, [], 'first bad sample does not alert yet');
    assert.deepEqual(out.events[1].changes, [[disk, true]]);
    assert.equal(out.failed.sent, false, 'provider failure does not mark the incident delivered');
    assert.equal(out.failed.retry, 1300, 'retry is kept (+300s)');
    assert.equal(out.failed.lastAlert, null, 'no delivered-alert timestamp on failure');
    assert.deepEqual(out.events[2].changes, [[disk, true]], 'the alert is retried after the delay');
    assert.equal(out.delivered.sent, true);
    assert.equal(out.delivered.lastAlert, 1600);
    assert.deepEqual(out.events[3].changes, [], 'deduplication: no duplicate alert while the incident persists');
    assert.deepEqual(out.events[4].changes, []);
    assert.deepEqual(out.events[5].changes, []);
    assert.deepEqual(out.events[6].changes, [], 'one normal sample is not enough for recovery');
    assert.deepEqual(out.events[7].changes, [[disk, false]], 'recovery delivered only after two normal samples');
    assert.equal(out.recovered.sent, false);
    assert.deepEqual(out.neverAlerted.changes, [], 'no spurious recovery when the alert was never delivered');
    assert.ok(out.labels.includes('Sin copia externa confirmada en 30 horas'));
    assert.ok(out.labels.includes('Sin señal externa (heartbeat)'));
    assert.ok(out.labels.includes('Panel HTTPS o perfil no disponible'));
    assert.equal(out.limits['Sin copia externa confirmada en 30 horas'], 2);
    assert.equal(out.receipt.ok, true);
    assert.deepEqual(out.receipt.incidents, [disk]);
    assert.equal(JSON.stringify(out.receipt).includes('chat'), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('M49 seguimiento: /api/system storage.backupMarks survives the public decoder and drives the attention incident', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  // Exactly what server/backups.ts puts into storage for /api/system.
  const marks = summarizeBackupMarks({
    verification: { file: 'spot-auto-1798000000000.sqlite', at: '2026-12-29T03:00:00.000Z', integrityOk: true, logicalOk: true, problems: [] },
    externalUpload: { at: '2026-12-29T03:20:00.000Z', ok: true },
    rehearsal: { at: '2026-12-28T00:00:00.000Z', ok: false, code: 'verification-failed', keyStatus: 'unavailable' },
    lastAlert: { at: '2026-12-29T04:00:00.000Z', ok: true },
    now,
  });
  const payload = {
    mode: 'development', uptimeSeconds: 60, environment: 'demo', stream: 'Prueba local', denied: [],
    priority: { paused: false }, eventLoop: { maxMs: 1, p99Ms: 1, utilization: 1 },
    installation: { status: 'accredited', admitted: true, policyPending: false },
    storage: {
      running: false, deferred: false, count: 1, databaseBytes: 10, walBytes: 0, freeBytes: 1024 ** 3,
      backupMarks: marks, rehearsal: { source: '/ruta/privada/no-pasa.sqlite' },
    },
  };
  const decoded = decodePublicSystemStatus(payload);
  assert.ok(decoded);
  assert.equal(decoded.installation?.status, 'accredited', 'M48 installation state is preserved alongside the marks');
  assert.deepEqual(decoded.storage.backupMarks, {
    localVerifiedAt: '2026-12-29T03:00:00.000Z', localVerifiedOk: true,
    externalUploadAt: '2026-12-29T03:20:00.000Z', externalUploadOk: true,
    rehearsedAt: '2026-12-28T00:00:00.000Z', rehearsalProven: false,
    rehearsalStatus: 'pending-or-failed', rehearsalLabel: 'Restauración pendiente o fallida',
    lastAlertDeliveredAt: '2026-12-29T04:00:00.000Z',
  });
  assert.equal(JSON.stringify(decoded.storage.backupMarks).includes('/ruta/'), false);
  const attention = deriveAttention({ installation: decoded.installation, backupMarks: decoded.storage.backupMarks });
  const item = attention.find(entry => entry.key === 'restore-rehearsal-pending');
  assert.ok(item, 'the UI attention list shows the Caso incidence from the decoded marks');
  assert.equal(item.title, 'Restauración pendiente o fallida');
  assert.match(item.impact, /subió correctamente/);
});
