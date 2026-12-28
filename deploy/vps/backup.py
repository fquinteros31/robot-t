"""Online SQLite snapshots. Only the offline age identity can unwrap master keys."""
import os
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from pathlib import Path

DATA = Path('/var/lib/robot-t')
KEYS = Path('/var/lib/robot-t-keys')
STATE = Path('/var/lib/robot-t-backup')
recipient = os.environ['AGE_RECIPIENT']
if not recipient.startswith('age1') or not os.environ['RESTIC_REPOSITORY'].startswith(('s3:', 'b2:', 'rest:https://')):
    raise SystemExit('Configura un repositorio externo y un destinatario age.')
os.environ['RESTIC_PASSWORD_FILE'] = os.environ['CREDENTIALS_DIRECTORY'] + '/restic-password'
os.environ['RESTIC_CACHE_DIR'] = '/var/cache/robot-t-restic'

def snapshot(source, dest):
    if source.is_symlink() or not source.is_file():
        raise RuntimeError('Base ausente o insegura')
    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(source.as_uri()+'?mode=ro', uri=True)) as db, closing(sqlite3.connect(dest)) as out:
        db.backup(out, pages=256, sleep=0.2)
        if out.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
            raise RuntimeError('Copia SQLite inválida')

def capture(root, subpath):
    db = DATA/subpath/'spot.sqlite'
    key = KEYS/subpath/'master-keys.json'
    if db.parent.is_symlink() or key.parent.is_symlink() or key.is_symlink() or not key.is_file():
        raise RuntimeError('Falta el llavero o la ruta del perfil no es segura')
    initial = key.stat()
    snapshot(db, root/subpath/'spot.sqlite')
    subprocess.run(['/usr/bin/age','-r',recipient,'-o',str(root/subpath/'keys.age'),str(key)],check=True)
    if initial.st_ino != key.stat().st_ino or initial.st_mtime_ns != key.stat().st_mtime_ns:
        raise RuntimeError('El llavero cambió durante la copia')

with tempfile.TemporaryDirectory(prefix='snapshot-',dir=STATE) as tmp:
    root=Path(tmp)
    snapshot(DATA/'access.sqlite',root/'access.sqlite')
    capture(root,Path('.'))
    with closing(sqlite3.connect(root/'access.sqlite')) as access:
        for (profile,) in access.execute("SELECT profile_id FROM profiles WHERE profile_id <> 'personal'"):
            if not profile or not all(c in '0123456789abcdef-' for c in profile):
                raise RuntimeError('Identificador de perfil no válido')
            capture(root,Path('profiles')/profile)
    subprocess.run(['/usr/bin/restic','backup','--tag','robot-t','--host','robot-t','--quiet','.'],cwd=root,check=True)
# A successful upload is not a restore rehearsal.
marker=STATE/'last-ok'
marker.touch()
marker.chmod(0o644)
