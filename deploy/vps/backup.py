"""Online SQLite snapshots. Only the offline age identity can unwrap master keys.

M49: the access DB, each profile DB and each keyring are captured separately,
so a batch can drift when a profile is created or a key rotated mid-capture.
Every attempt records a non-secret manifest (profile ids, keyring versions,
schema versions, counts and a keyring SHA-256 fingerprint — never key
material) and re-reads the live access DB and keyrings afterwards. A drift
retries the whole batch a bounded number of times; exhausting the retries
declares the batch invalid and leaves the previous `last-ok` reference
untouched. `last-ok`/`external-upload.json` are written only after restic
accepts the upload: they prove the upload, never a restore rehearsal.
"""
import hashlib
import json
import os
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

DATA = Path('/var/lib/robot-t')
KEYS = Path('/var/lib/robot-t-keys')
STATE = Path('/var/lib/robot-t-backup')
MAX_CAPTURE_ATTEMPTS = 2


class CoherenceError(RuntimeError):
    """The batch drifted during capture (concurrent alta or rotation)."""


def snapshot(source, dest):
    if source.is_symlink() or not source.is_file():
        raise RuntimeError('Base ausente o insegura')
    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as db, closing(sqlite3.connect(dest)) as out:
        db.backup(out, pages=256, sleep=0.2)
        if out.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
            raise RuntimeError('Copia SQLite inválida')


def keyring_summary(path):
    """Non-secret keyring facts: version numbers, active version, file fingerprint."""
    raw = path.read_bytes()
    try:
        parsed = json.loads(raw.decode('utf-8'))
        versions = sorted({int(entry['version']) for entry in parsed.get('versions', [])})
        active = int(parsed['active']) if isinstance(parsed.get('active'), int) else None
    except Exception as exc:
        raise RuntimeError('Llavero ilegible') from exc
    return {'versions': versions, 'active': active, 'sha256': hashlib.sha256(raw).hexdigest()}


def _int_setting(db, key):
    try:
        row = db.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
    except sqlite3.Error:
        return 0
    if row is None:
        return 0
    try:
        value = json.loads(row[0])
        return int(value) if isinstance(value, (int, float)) else 0
    except Exception:
        return 0


def _count_table(db, table):
    try:
        return int(db.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0])
    except sqlite3.Error:
        return 0


def database_summary(path):
    """Schema versions and row counts of a captured copy (read-only)."""
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        schema = {
            'config': _int_setting(db, 'robot_config_version'),
            'type': _int_setting(db, 'robot_type_version'),
            'profile': _int_setting(db, 'profile_schema_version'),
            'identity': _int_setting(db, 'profile_identity_schema_version'),
        }
        counts = {
            'presets': _count_table(db, 'robot_presets'),
            'bots': _count_table(db, 'bots'),
            'trades': _count_table(db, 'trades'),
            'operations': _count_table(db, 'activation_operations'),
        }
        pending = finished = 0
        try:
            row = db.execute("SELECT value FROM settings WHERE key='activation-queue'").fetchone()
            queue = json.loads(row[0]) if row else []
            if isinstance(queue, list):
                for job in queue:
                    if isinstance(job, dict) and job.get('status') in ('queued', 'running'):
                        pending += 1
                    else:
                        finished += 1
        except Exception:
            pass
        counts['pendingQueue'] = pending
        counts['finishedQueueJobs'] = finished
    return {'schema': schema, 'counts': counts}


def access_profile_ids(access_copy):
    with closing(sqlite3.connect(access_copy.as_uri() + '?mode=ro', uri=True)) as db:
        return [row[0] for row in db.execute(
            "SELECT profile_id FROM profiles WHERE profile_id <> 'personal' ORDER BY profile_id")]


def capture_profile(root, subpath, data_root, keys_root, recipient, entries):
    db = data_root / subpath / 'spot.sqlite'
    key = keys_root / subpath / 'master-keys.json'
    if db.parent.is_symlink() or key.parent.is_symlink() or key.is_symlink() or not key.is_file():
        raise RuntimeError('Falta el llavero o la ruta del perfil no es segura')
    before = keyring_summary(key)
    initial = key.stat()
    snapshot(db, root / subpath / 'spot.sqlite')
    subprocess.run(['/usr/bin/age', '-r', recipient, '-o', str(root / subpath / 'keys.age'), str(key)], check=True)
    after = keyring_summary(key)
    now_stat = key.stat()
    if before['sha256'] != after['sha256'] or initial.st_ino != now_stat.st_ino or initial.st_mtime_ns != now_stat.st_mtime_ns:
        raise CoherenceError('El llavero cambió durante la copia')
    profile_id = 'personal' if str(subpath) == '.' else Path(subpath).name
    summary = database_summary(root / subpath / 'spot.sqlite')
    entry = {
        'profileId': profile_id,
        'keyVersions': after['versions'],
        'schema': summary['schema'],
        'counts': summary['counts'],
        'keyFileSha256': after['sha256'],
    }
    if after['active'] is not None:
        entry['activeKeyVersion'] = after['active']
    entries.append(entry)


def capture_batch(root, data_root, keys_root, recipient):
    """Captures one coherent batch into `root` and writes manifest.json there.

    Returns (manifest, manifest_sha256). Raises CoherenceError when the live
    access DB or a keyring drifted against the captured copies.
    """
    entries = []
    snapshot(data_root / 'access.sqlite', root / 'access.sqlite')
    expected = access_profile_ids(root / 'access.sqlite')
    capture_profile(root, Path('.'), data_root, keys_root, recipient, entries)
    for profile in expected:
        if not profile or not all(c in '0123456789abcdef-' for c in profile):
            raise RuntimeError('Identificador de perfil no válido')
        capture_profile(root, Path('profiles') / profile, data_root, keys_root, recipient, entries)
    live = access_profile_ids(data_root / 'access.sqlite')
    if live != expected:
        raise CoherenceError('El conjunto de perfiles cambió durante la copia')
    manifest = {
        'version': 1,
        'capturedAt': datetime.now(timezone.utc).isoformat(),
        'profiles': entries,
    }
    text = json.dumps(manifest, sort_keys=True, indent=2)
    (root / 'manifest.json').write_text(text, encoding='utf-8')
    return manifest, hashlib.sha256(text.encode('utf-8')).hexdigest()


def capture_with_retries(max_attempts, capture_once):
    """Runs capture_once(attempt) retrying only coherence drift, bounded.

    Non-coherence failures (e.g. ENOSPC, missing DB) fail fast: retrying them
    would not change the outcome and could mask the real cause. When the
    attempts are exhausted the batch is declared invalid (CoherenceError) and
    the caller must not touch the previous good reference.
    """
    attempts = max(1, int(max_attempts))
    for attempt in range(1, attempts + 1):
        try:
            return capture_once(attempt)
        except CoherenceError:
            if attempt >= attempts:
                raise CoherenceError(f'Lote inválido tras {attempts} intento(s): deriva concurrente durante la captura') from None
    raise CoherenceError('Lote inválido')  # unreachable; keeps the contract explicit


def write_upload_receipt(state, manifest, manifest_sha256):
    """Records the external upload. This proves the upload only (M49 point 1)."""
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    receipt = {
        'version': 1,
        'at': datetime.now(timezone.utc).isoformat(),
        'ok': True,
        'code': 'uploaded',
        'profiles': len(manifest.get('profiles', [])),
        'manifestSha256': manifest_sha256,
    }
    (state / 'external-upload.json').write_text(json.dumps(receipt, indent=2), encoding='utf-8')
    marker = state / 'last-ok'
    marker.touch()
    marker.chmod(0o644)


def main():
    recipient = os.environ['AGE_RECIPIENT']
    if not recipient.startswith('age1') or not os.environ['RESTIC_REPOSITORY'].startswith(('s3:', 'b2:', 'rest:https://')):
        raise SystemExit('Configura un repositorio externo y un destinatario age.')
    os.environ['RESTIC_PASSWORD_FILE'] = os.environ['CREDENTIALS_DIRECTORY'] + '/restic-password'
    os.environ['RESTIC_CACHE_DIR'] = '/var/cache/robot-t-restic'
    try:
        attempts = int(os.environ.get('BACKUP_CAPTURE_ATTEMPTS', MAX_CAPTURE_ATTEMPTS))
    except ValueError:
        attempts = MAX_CAPTURE_ATTEMPTS
    attempts = min(3, max(1, attempts))
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)

    def capture_once(attempt):
        with tempfile.TemporaryDirectory(prefix='snapshot-', dir=STATE) as tmp:
            root = Path(tmp)
            manifest, manifest_sha256 = capture_batch(root, DATA, KEYS, recipient)
            subprocess.run(['/usr/bin/restic', 'backup', '--tag', 'robot-t', '--host', 'robot-t', '--quiet', '.'], cwd=root, check=True)
            return manifest, manifest_sha256

    manifest, manifest_sha256 = capture_with_retries(attempts, capture_once)
    # A successful upload is not a restore rehearsal; the receipt says so.
    write_upload_receipt(STATE, manifest, manifest_sha256)


if __name__ == '__main__':
    main()
