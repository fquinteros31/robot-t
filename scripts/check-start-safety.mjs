import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
const file='data/spot.sqlite';
if(!existsSync(file)){console.log(JSON.stringify({externalActiveBots:0,demoActiveBots:0,storedCredentialProfiles:[]}));process.exit(0);}
const db=new DatabaseSync(file,{readOnly:true});
try{
  const bots=db.prepare('SELECT data FROM bots').all().map(r=>JSON.parse(r.data));
  const active=bots.filter(b=>!['COMPLETED','CANCELLED','SCHEDULE_MISSED'].includes(b.status));
  console.log(JSON.stringify({externalActiveBots:active.filter(b=>b.environment!=='demo').length,demoActiveBots:active.filter(b=>b.environment==='demo').length,externalStates:active.filter(b=>b.environment!=='demo').map(b=>({environment:b.environment,status:b.status,tradingDisabled:b.tradingDisabled})),storedCredentialProfiles:db.prepare("SELECT key FROM settings WHERE key LIKE 'credentials%'").all().map(r=>r.key)}));
}finally{db.close();}
