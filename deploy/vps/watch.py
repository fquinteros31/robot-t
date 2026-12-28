"""Host-level alerts only. Does not access profile databases or trading credentials."""
import json
import os
import shutil
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

client=urllib.request.build_opener(NoRedirect,urllib.request.ProxyHandler({}))
def send(url,payload=None):
    try:
        if urlparse(url).scheme!='https':
            return False
        body=json.dumps(payload).encode() if payload else None
        req=urllib.request.Request(url,data=body,headers={'Content-Type':'application/json'})
        with client.open(req,timeout=7) as response:
            if payload:
                return json.load(response).get('ok') is True
            return response.status==204
    except Exception:
        return False

def cpu():
    line=Path('/proc/stat').read_text().splitlines()[0]
    values=list(map(int,line.split()[1:9]))
    return sum(values),values[3]+values[4]

state=Path('/var/lib/robot-t-watch/state.json')
data=json.loads(state.read_text()) if state.exists() else {}
now=time.time()
total,idle=cpu()
old_total,old_idle=data.get('cpu',[total,idle])
data['cpu']=[total,idle]
ram={row.split(':')[0]:int(row.split()[1]) for row in Path('/proc/meminfo').read_text().splitlines() if row.startswith(('MemTotal:', 'MemAvailable:'))}
disk=shutil.disk_usage('/var/lib')
checks={
    'Panel HTTPS o perfil no disponible':(not send(os.environ['WATCH_ORIGIN'].rstrip('/')+'/healthz'),2),
    'CPU ocupada más del 90 %':(total>old_total and (idle-old_idle)<0.1*(total-old_total),5),
    'RAM disponible inferior al 15 %':(ram['MemAvailable']<0.15*ram['MemTotal'],3),
    'Disco libre inferior al 20 %':(disk.free<0.2*disk.total,2),
}
if os.environ.get('WATCH_BACKUP')=='1':
    marker=Path('/var/lib/robot-t-backup/last-ok')
    checks['Sin copia externa confirmada en 30 horas']=(not marker.exists() or now-marker.stat().st_mtime>30*3600,2)
changes=[]
for label,(bad,limit) in checks.items():
    item=data.setdefault(label,{'sent':False,'count':0})
    item['count']=item['count']+1 if bad!=item['sent'] else 0
    if item['count']>=(limit if bad else 2):
        changes.append((label,bad))
if changes and now>=data.get('retry',0):
    text='VPS · robot-t\n'+'\n'.join(('⚠️ ' if bad else '✅ Resuelto · ')+label for label,bad in changes)
    ok=send('https://api.telegram.org/bot'+os.environ['WATCH_BOT_TOKEN']+'/sendMessage',
            {'chat_id':os.environ['WATCH_CHAT_ID'],'text':text})
    if ok:
        for label,bad in changes:
            data[label]={'sent':bad,'count':0}
    data['retry']=0 if ok else now+300
tmp=state.with_suffix('.tmp')
tmp.write_text(json.dumps(data))
tmp.replace(state)
if os.environ.get('HEARTBEAT_URL'):
    send(os.environ['HEARTBEAT_URL'])
