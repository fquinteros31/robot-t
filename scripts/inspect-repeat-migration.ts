import { DatabaseSync } from 'node:sqlite';
const db=new DatabaseSync('data/spot.sqlite',{readOnly:true});
try{
  const read=(table:string)=>db.prepare(`SELECT data FROM ${table}`).all().map(row=>JSON.parse(String(row.data)));
  const presets=read('robot_presets'),runs=read('bots'),repeats=presets.filter(p=>p.config.loop);
  const version=db.prepare('SELECT value FROM settings WHERE key=?').get('robot_type_version');
  console.log(JSON.stringify({typeVersion:version?JSON.parse(String(version.value)):undefined,totalPresets:presets.length,repetitionPresets:repeats.length,normalPresets:presets.length-repeats.length,repetitionIdentitiesValid:repeats.every(p=>p.identity.endsWith('|REPETICION')),runs:runs.length,repetitionRuns:runs.filter(b=>b.config.loop).length,repetitionRunsMigrated:runs.filter(b=>b.config.loop).every(b=>b.loopSessionId&&Number.isInteger(b.loopBuyCount))}));
}finally{db.close();}
