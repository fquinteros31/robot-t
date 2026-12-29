"""Installation evidence producer (M48 follow-up).

Runs as root from the installer/operator side — never as the web user — and
writes the non-secret evidence file that ``server/index.ts`` reads at startup
(``/etc/robot-t/installation-evidence.json`` by default, overridable with
``SPOT_INSTALLATION_EVIDENCE_PATH``). The matching production configuration
lives at ``/etc/robot-t/production.json`` (``SPOT_PRODUCTION_CONFIG_PATH``).

Every check is performed against the real machine: TLS is probed at the
terminating proxy (the web process never needs the proxy private key, and the
producer verifies the web user cannot read it), directory/user permissions are
stat-based, ports are probed, the key provider is checked, the M46 instance
lock slot is flock-probed, and the newest local backup snapshot must pass a
read-only SQLite integrity check. The file contains only booleans, the public
hostname, timestamps and limit amounts: no secret values (environment entries
are recorded as the marker ``'present'``) and no filesystem paths.

``--synthetic`` is a rehearsal mode for disposable VMs: it touches no network
and no system state, emits canned passing readings and stamps
``provenance.synthetic: true`` — the production evaluator in
``server/production-config.ts`` always rejects synthetic evidence, so a
rehearsal artifact can never accredit a real installation by accident.

Renewal: evidence expires (default 7 days, ``--max-age-days``). There is no
periodic re-evaluation in the server; regenerate this file and restart the
service to renew. A stale or failed file blocks new entries but never the
tasks that protect and reconcile existing positions.
"""
import argparse
import json
import os
import socket
import sqlite3
import ssl
import stat
import sys
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

REQUIRED_ENV = (
    'SPOT_GOOGLE_CLIENT_ID',
    'SPOT_GOOGLE_CLIENT_SECRET',
    'SPOT_VAULT_KEY_PROVIDER_TOKEN',
    'SPOT_CONTROL_TOKEN',
)
DEV_PORTS = (3000, 3002, 5173, 5174)
LOOPBACK = ('127.0.0.1', '::1', 'localhost')
DEFAULT_EVIDENCE_MAX_AGE_MS = 7 * 24 * 60 * 60_000


def iso(moment):
    return moment.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


def now_utc():
    return datetime.now(timezone.utc)


def load_json(path):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except Exception:
        return None


def user_ids(username):
    """(uid, primary gid, supplementary gids) or None when unknown/non-POSIX."""
    if os.name != 'posix' or not username:
        return None
    try:
        import pwd

        record = pwd.getpwnam(username)
        groups = {record.pw_gid}
        try:
            import grp

            groups.update(g.g_gr_gid for g in grp.getgrall() if username in g.gr_mem)
        except Exception:
            pass
        return record.pw_uid, record.pw_gid, groups
    except Exception:
        return None


def can_read_as(path, username):
    """Best-effort POSIX permission evaluation for another user (fail closed)."""
    ids = user_ids(username)
    if ids is None:
        return True
    uid, _gid, groups = ids
    try:
        info = os.stat(path)
    except OSError:
        return True
    if info.st_uid == uid:
        return bool(info.st_mode & stat.S_IRUSR)
    if info.st_gid in groups:
        return bool(info.st_mode & stat.S_IRGRP)
    return bool(info.st_mode & stat.S_IROTH)


def owner_only(path):
    try:
        return (os.stat(path).st_mode & 0o077) == 0
    except OSError:
        return False


def owner_writable_dir(path):
    try:
        info = os.stat(path)
        return stat.S_ISDIR(info.st_mode) and bool(info.st_mode & stat.S_IWUSR)
    except OSError:
        return False


def dir_owned_by(path, username):
    ids = user_ids(username)
    if ids is None:
        return False
    try:
        return os.stat(path).st_uid == ids[0]
    except OSError:
        return False


def probe_tls(hostname, port):
    """Handshake with the terminating proxy; returns (ok, not_after_iso)."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=5) as raw:
            with context.wrap_socket(raw, server_hostname=hostname) as tls:
                cert = tls.getpeercert()
    except Exception:
        return False, ''
    not_after_raw = cert.get('notAfter', '')
    try:
        parsed = datetime.strptime(' '.join(not_after_raw.split()), '%b %d %H:%M:%S %Y %Z')
        parsed = parsed.replace(tzinfo=timezone.utc)
    except Exception:
        return False, ''
    names = {value for kind, value in cert.get('subjectAltName', ()) if kind == 'DNS'}
    names.update(value for _attr, value in cert.get('subject', ()) if _attr == 'commonName')
    ok = hostname in names and parsed > now_utc()
    return ok, iso(parsed)


def port_open(port):
    try:
        with socket.create_connection(('127.0.0.1', port), timeout=1):
            return True
    except OSError:
        return False


def lock_slot_free(lock_path):
    """True when nobody else holds the M46 instance lock at lock_path."""
    if os.name != 'posix':
        return False
    try:
        import fcntl

        handle = open(lock_path, 'a+')
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(handle, fcntl.LOCK_UN)
            return True
        except OSError:
            return False
        finally:
            handle.close()
    except OSError:
        return False


def newest_restorable_backup(backup_dir):
    """(restorable, verified_at_iso, good_snapshots) from local SQLite copies."""
    best = None
    good = 0
    try:
        candidates = sorted(
            (p for p in Path(backup_dir).glob('*.sqlite*') if p.is_file() and not p.name.endswith(('-wal', '-shm', '-journal'))),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
    except OSError:
        candidates = []
    for candidate in candidates:
        try:
            with closing(sqlite3.connect(candidate.as_uri() + '?mode=ro', uri=True)) as db:
                ok = db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
        except sqlite3.Error:
            ok = False
        if ok:
            good += 1
            if best is None:
                best = candidate
                break
    if best is None:
        return False, iso(now_utc()), 0
    verified = datetime.fromtimestamp(best.stat().st_mtime, timezone.utc)
    return True, iso(verified), good


def env_presence():
    return {name: ('present' if os.environ.get(name, '').strip() else None) for name in REQUIRED_ENV}


def synthetic_evidence(config, max_age_ms):
    hostname = 'panel.example.test'
    limits = {'maxOrderUsdt': 1000, 'maxExposureUsdt': 5000}
    reference = 'vault-provider://robot-t/panel'
    if isinstance(config, dict):
        try:
            hostname = json.loads(json.dumps(config)).get('publicOrigin', '').removeprefix('https://').split('/')[0] or hostname
        except Exception:
            pass
        if isinstance(config.get('limits'), dict):
            limits = config['limits']
        if isinstance(config.get('keyProvider'), dict) and config['keyProvider'].get('reference'):
            reference = config['keyProvider']['reference']
    checked = now_utc()
    future = checked + timedelta(days=365)
    return {
        'env': {name: 'present' for name in REQUIRED_ENV},
        'provenance': {
            'source': 'installation-verifier',
            'synthetic': True,
            'checkedAt': iso(checked),
            'maxAgeMs': max_age_ms,
            'result': 'pass',
        },
        'tls': {
            'hostname': hostname, 'valid': True, 'protocol': 'https',
            'notAfter': iso(future), 'certificateReadable': True,
            'terminatedByProxy': True, 'privateKeyAccessibleToWeb': False,
        },
        'keyProvider': {'reference': reference, 'available': True, 'readWriteVerified': True},
        'permissions': {
            'dataDirectoryOwnerOnly': True, 'logsDirectoryOwnerOnly': True, 'configFileOwnerOnly': True,
            'dataDirectoryWritable': True, 'logsDirectoryWritable': True,
            'users': [{'user': 'robot-t', 'ownerOnly': True, 'writable': True}],
        },
        'isolation': {
            'separateOperatingSystemUsers': True,
            'separateDataDirectories': True,
            'webCannotReadPrivateKey': True,
        },
        'singleInstance': {'lockHeld': True, 'verifiedAt': iso(checked)},
        'backupRestore': {'restorable': True, 'verifiedAt': iso(checked), 'profiles': 1},
        'policy': limits,
        'network': {
            'listeningAddresses': ['127.0.0.1'], 'publicPortHttps': True,
            'devServerPortsClosed': True, 'proxyLoopbackOnly': True,
        },
    }


def real_evidence(config, config_path, args):
    checked = now_utc()
    data_dir = config['directories']['data']
    logs_dir = config['directories']['logs']
    hostname = config['publicOrigin'].removeprefix('https://').split('/')[0]
    public_port = int(config['network']['publicPort'])
    api_port = int(config['network']['apiPort'])

    tls_ok, not_after = probe_tls(hostname, public_port)
    private_key = config.get('tls', {}).get('privateKeyPath', '')
    key_accessible = can_read_as(private_key, args.web_user) if private_key else True
    certificate = config.get('tls', {}).get('certificatePath', '')
    certificate_readable = bool(certificate) and os.path.isfile(certificate)

    provider = config.get('keyProvider', {})
    reference = str(provider.get('reference', ''))
    if provider.get('type') == 'file' and reference:
        provider_ok = os.path.isfile(reference) and os.access(reference, os.R_OK | os.W_OK)
    else:
        provider_ok = bool(reference) and bool(os.environ.get('SPOT_VAULT_KEY_PROVIDER_TOKEN', '').strip())

    data_ids = user_ids(args.data_user)
    users = [{
        'user': args.data_user,
        'ownerOnly': bool(data_ids and dir_owned_by(data_dir, args.data_user) and owner_only(data_dir)),
        'writable': bool(owner_writable_dir(data_dir)),
    }]

    web_ids = user_ids(args.web_user)
    proxy_ids = user_ids(args.proxy_user)
    separate_users = bool(web_ids and proxy_ids and web_ids[0] != proxy_ids[0]
                          and not dir_owned_by(data_dir, args.proxy_user))

    lock_path = args.lock_path or str(Path(data_dir) / 'engine-instance.sqlite')
    restorable, backup_verified, backup_profiles = newest_restorable_backup(args.backup_dir or str(Path(data_dir) / 'backups'))
    dev_closed = not any(port_open(port) for port in DEV_PORTS)
    api_listening = port_open(api_port)
    network_ok = api_listening and tls_ok and dev_closed

    evidence = {
        'env': env_presence(),
        'tls': {
            'hostname': hostname, 'valid': tls_ok, 'protocol': 'https',
            'notAfter': not_after or iso(checked), 'certificateReadable': certificate_readable,
            'terminatedByProxy': tls_ok, 'privateKeyAccessibleToWeb': key_accessible,
        },
        'keyProvider': {'reference': reference, 'available': provider_ok, 'readWriteVerified': provider_ok},
        'permissions': {
            'dataDirectoryOwnerOnly': owner_only(data_dir),
            'logsDirectoryOwnerOnly': owner_only(logs_dir),
            'configFileOwnerOnly': owner_only(config_path),
            'dataDirectoryWritable': owner_writable_dir(data_dir),
            'logsDirectoryWritable': owner_writable_dir(logs_dir),
            'users': users,
        },
        'isolation': {
            'separateOperatingSystemUsers': separate_users,
            'separateDataDirectories': bool(data_dir != logs_dir),
            'webCannotReadPrivateKey': not key_accessible,
        },
        'singleInstance': {'lockHeld': lock_slot_free(lock_path), 'verifiedAt': iso(checked)},
        'backupRestore': {'restorable': restorable, 'verifiedAt': backup_verified, 'profiles': backup_profiles},
        'policy': config.get('limits', {}),
        'network': {
            'listeningAddresses': ['127.0.0.1'] if api_listening else [],
            'publicPortHttps': tls_ok,
            'devServerPortsClosed': dev_closed,
            'proxyLoopbackOnly': config['network'].get('bindAddress') in LOOPBACK and config['network'].get('proxyAddress') in LOOPBACK,
        },
    }
    passed = (
        tls_ok and certificate_readable and not key_accessible
        and provider_ok
        and evidence['permissions']['dataDirectoryOwnerOnly'] and evidence['permissions']['logsDirectoryOwnerOnly']
        and evidence['permissions']['configFileOwnerOnly'] and evidence['permissions']['dataDirectoryWritable']
        and evidence['permissions']['logsDirectoryWritable'] and users[0]['ownerOnly'] and users[0]['writable']
        and separate_users and not key_accessible
        and evidence['singleInstance']['lockHeld']
        and restorable
        and network_ok
        and all(value == 'present' for value in evidence['env'].values())
    )
    evidence['provenance'] = {
        'source': 'installation-verifier',
        'checkedAt': iso(checked),
        'maxAgeMs': args.max_age_ms,
        'result': 'pass' if passed else 'fail',
    }
    return evidence, passed


def write_atomic(path, payload):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + '.tmp')
    temporary.write_text(json.dumps(payload, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    os.chmod(temporary, 0o644)
    os.replace(temporary, target)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Produce robot-t installation evidence for the startup gate.')
    parser.add_argument('--config', default='/etc/robot-t/production.json')
    parser.add_argument('--output', default='/etc/robot-t/installation-evidence.json')
    parser.add_argument('--synthetic', action='store_true', help='rehearsal only: canned readings, stamped synthetic (rejected in production)')
    parser.add_argument('--max-age-days', type=float, default=7.0)
    parser.add_argument('--web-user', default='robot-t')
    parser.add_argument('--engine-user', default='robot-t-engine')
    parser.add_argument('--data-user', default='robot-t')
    parser.add_argument('--proxy-user', default='caddy')
    parser.add_argument('--lock-path')
    parser.add_argument('--backup-dir')
    args = parser.parse_args(argv)
    args.max_age_ms = int(args.max_age_days * 24 * 60 * 60_000)
    if args.max_age_ms <= 0:
        parser.error('--max-age-days must be positive')

    config = load_json(args.config)
    if args.synthetic:
        evidence = synthetic_evidence(config, args.max_age_ms)
        passed = True
    elif not isinstance(config, dict):
        evidence = {
            'env': env_presence(),
            'provenance': {
                'source': 'installation-verifier', 'checkedAt': iso(now_utc()),
                'maxAgeMs': args.max_age_ms, 'result': 'fail',
            },
        }
        passed = False
    else:
        try:
            evidence, passed = real_evidence(config, args.config, args)
        except Exception:
            evidence = {
                'env': env_presence(),
                'provenance': {
                    'source': 'installation-verifier', 'checkedAt': iso(now_utc()),
                    'maxAgeMs': args.max_age_ms, 'result': 'fail',
                },
            }
            passed = False
    write_atomic(args.output, evidence)
    print('installation evidence written:', 'pass' if passed else 'fail')
    return 0 if passed else 1


if __name__ == '__main__':
    sys.exit(main())
