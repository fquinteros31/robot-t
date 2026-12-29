"""Host-level operational alerts only. Does not access profile databases or trading credentials.

M49 point 4: the operational channel (WATCH_OPERATIONAL_CHAT_ID, falling back
to WATCH_CHAT_ID) is separate from per-profile personal Telegram alerts.
Notifications are deduplicated per incident: an alert fires once after its
consecutive-sample limit, and a recovery is delivered only after two normal
samples *and* a real successful delivery. When the provider fails, `sent`
stays unchanged and the retry time is kept. Only a successful delivery
records `lastAlertDeliveredAt` (and the optional sanitized alert receipt the
panel state can read as "último aviso entregado").
"""
import json
import os
import shutil
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

# Consecutive differing samples required before delivering: alerts use their
# per-incident limit, recoveries always require 2 normal samples.
RECOVERY_SAMPLES = 2
RETRY_DELAY_SEC = 300

LABELS = {
    'panel': 'Panel HTTPS o perfil no disponible',
    'cpu': 'CPU ocupada más del 90 %',
    'ram': 'RAM disponible inferior al 15 %',
    'disk': 'Disco libre inferior al 20 %',
    'backup': 'Sin copia externa confirmada en 30 horas',
    'heartbeat': 'Sin señal externa (heartbeat)',
}
LIMITS = {'panel': 2, 'cpu': 5, 'ram': 3, 'disk': 2, 'backup': 2, 'heartbeat': 3}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def send(url, payload=None):
    try:
        if urlparse(url).scheme != 'https':
            return False
        body = json.dumps(payload).encode() if payload else None
        req = urllib.request.Request(url, data=body, headers={'Content-Type': 'application/json'})
        client = urllib.request.build_opener(NoRedirect, urllib.request.ProxyHandler({}))
        with client.open(req, timeout=7) as response:
            if payload:
                return json.load(response).get('ok') is True
            return response.status == 204
    except Exception:
        return False


def cpu():
    line = Path('/proc/stat').read_text().splitlines()[0]
    values = list(map(int, line.split()[1:9]))
    return sum(values), values[3] + values[4]


def host_checks(panel_ok, cpu_busy, ram_low, disk_low, backup_stale=None, heartbeat_ok=None):
    """Pure incident table: check name -> is-bad. None means 'not checked'."""
    checks = {
        LABELS['panel']: not panel_ok,
        LABELS['cpu']: cpu_busy,
        LABELS['ram']: ram_low,
        LABELS['disk']: disk_low,
    }
    limits = {label: LIMITS[key] for key, label in LABELS.items() if key in ('panel', 'cpu', 'ram', 'disk')}
    if backup_stale is not None:
        checks[LABELS['backup']] = backup_stale
        limits[LABELS['backup']] = LIMITS['backup']
    if heartbeat_ok is not None:
        checks[LABELS['heartbeat']] = not heartbeat_ok
        limits[LABELS['heartbeat']] = LIMITS['heartbeat']
    return checks, limits


def plan_changes(items, bad_by_label, limits):
    """Deduplication by incident. Returns (changes, next_items) without delivery IO.

    A label only appears in `changes` after its consecutive-sample limit;
    while the delivered state matches reality the counter resets, so a
    recovered-before-alerted incident never emits a spurious recovery.
    """
    next_items = {label: dict(item) for label, item in items.items()
                  if isinstance(item, dict) and label in LABELS.values()}
    changes = []
    for label, bad in bad_by_label.items():
        item = next_items.setdefault(label, {'sent': False, 'count': 0})
        sent = bool(item.get('sent', False))
        count = int(item.get('count', 0))
        item['count'] = count + 1 if bad != sent else 0
        item['sent'] = sent
        needed = limits.get(label, 2) if bad else RECOVERY_SAMPLES
        if item['count'] >= needed:
            changes.append((label, bad))
    return changes, next_items


def apply_delivery(state, items, changes, ok, now):
    """Applies a delivery outcome. Recovery/alert state moves only on real success."""
    if ok:
        for label, bad in changes:
            items[label] = {'sent': bad, 'count': 0, 'deliveredAt': now}
        state['lastAlertDeliveredAt'] = now
        state['retry'] = 0
    else:
        state['retry'] = now + RETRY_DELAY_SEC
    state['items'] = items
    return state


def write_alert_receipt(path, labels, now):
    """Sanitized receipt for the panel: when delivered, which incidents. No chat/token."""
    receipt = {
        'version': 1,
        'at': datetime.fromtimestamp(now, timezone.utc).isoformat(),
        'ok': True,
        'code': 'delivered',
        'incidents': [label for label, _bad in labels],
    }
    target = Path(path)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = target.with_suffix('.tmp')
    tmp.write_text(json.dumps(receipt, indent=2), encoding='utf-8')
    tmp.replace(target)


def main():
    state_path = Path('/var/lib/robot-t-watch/state.json')
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    now = time.time()
    total, idle = cpu()
    old_total, old_idle = state.get('cpu', [total, idle])
    state['cpu'] = [total, idle]
    ram = {row.split(':')[0]: int(row.split()[1]) for row in Path('/proc/meminfo').read_text().splitlines() if row.startswith(('MemTotal:', 'MemAvailable:'))}
    disk = shutil.disk_usage('/var/lib')
    panel_ok = send(os.environ['WATCH_ORIGIN'].rstrip('/') + '/healthz')
    cpu_busy = total > old_total and (idle - old_idle) < 0.1 * (total - old_total)
    backup_stale = None
    if os.environ.get('WATCH_BACKUP') == '1':
        marker = Path('/var/lib/robot-t-backup/last-ok')
        backup_stale = not marker.exists() or now - marker.stat().st_mtime > 30 * 3600
    heartbeat_url = os.environ.get('HEARTBEAT_URL') or ''
    heartbeat_ok = send(heartbeat_url) if heartbeat_url else None
    bad_by_label, limits = host_checks(
        panel_ok, cpu_busy,
        ram['MemAvailable'] < 0.15 * ram['MemTotal'],
        disk.free < 0.2 * disk.total,
        backup_stale=backup_stale, heartbeat_ok=heartbeat_ok)
    items = state.get('items') or {}
    # Backward-compatible: pre-M49 state stored incidents at the top level.
    if not items and any(isinstance(state.get(label), dict) for label in LABELS.values()):
        items = {label: state[label] for label in LABELS.values() if isinstance(state.get(label), dict)}
    changes, items = plan_changes(items, bad_by_label, limits)
    if changes and now >= state.get('retry', 0):
        text = 'VPS · robot-t (operativo)\n' + '\n'.join(('⚠️ ' if bad else '✅ Resuelto · ') + label for label, bad in changes)
        chat_id = os.environ.get('WATCH_OPERATIONAL_CHAT_ID') or os.environ['WATCH_CHAT_ID']
        ok = send('https://api.telegram.org/bot' + os.environ['WATCH_BOT_TOKEN'] + '/sendMessage',
                  {'chat_id': chat_id, 'text': text})
        apply_delivery(state, items, changes, ok, now)
        if ok and os.environ.get('WATCH_ALERT_RECEIPT_PATH'):
            write_alert_receipt(os.environ['WATCH_ALERT_RECEIPT_PATH'], changes, now)
    else:
        state['items'] = items
    state_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = state_path.with_suffix('.tmp')
    tmp.write_text(json.dumps(state))
    tmp.replace(state_path)


if __name__ == '__main__':
    main()
