import { DatabaseSync } from 'node:sqlite';
import { CURRENT_ROBOT_CONFIG_VERSION, CURRENT_ROBOT_TYPE_VERSION } from './store';
import type { RobotPreset } from '../shared/types';

export interface BackupVerificationReport {
  ok:boolean;
  quickCheck:string;
  configVersion:number;
  typeVersion:number;
  counts:{presets:number;bots:number;trades:number;operations:number;encryptedProfiles:number;waitingRepeats:number;pendingQueue:number};
  issues:string[];
}

export function verifyBackupCopy(path:string):BackupVerificationReport{
  const db=new DatabaseSync(path,{readOnly:true});
  const issues:string[]=[];
  try{
    const quickRow=db.prepare('PRAGMA quick_check').get() as {quick_check?:string}|undefined;
    const quickCheck=String(quickRow?.quick_check??'unknown');
    if(quickCheck!=='ok')issues.push(`quick_check devolvió: ${quickCheck}`);

    const readSetting=<T>(key:string):T|undefined=>{
      const row=db.prepare('SELECT value FROM settings WHERE key=?').get(key) as {value?:string}|undefined;
      return row?.value?JSON.parse(row.value) as T:undefined;
    };
    const configVersion=readSetting<number>('robot_config_version')??0;
    const typeVersion=readSetting<number>('robot_type_version')??0;
    if(configVersion>CURRENT_ROBOT_CONFIG_VERSION)issues.push(`robot_config_version futuro (${configVersion})`);
    if(typeVersion>CURRENT_ROBOT_TYPE_VERSION)issues.push(`robot_type_version futuro (${typeVersion})`);

    const countTable=(table:string)=>{
      const row=db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n?:number}|undefined;
      return Number(row?.n??0);
    };
    const presetsRows=db.prepare('SELECT id,data FROM robot_presets').all() as Array<{id:string;data:string}>;
    const botIds=new Set((db.prepare('SELECT id FROM bots').all() as Array<{id:string}>).map(r=>r.id));
    let waitingRepeats=0;
    for(const row of presetsRows){
      try{
        const preset=JSON.parse(row.data) as RobotPreset;
        if(preset.afterSale){
          waitingRepeats++;
          if(!botIds.has(preset.afterSale.positionId))issues.push(`Espera huérfana en preset ${row.id}`);
        }
      }catch{issues.push(`JSON inválido en robot_presets (${row.id})`);}
    }
    for(const row of db.prepare('SELECT id,data FROM bots').all() as Array<{id:string;data:string}>){
      try{JSON.parse(row.data);}catch{issues.push(`JSON inválido en bots (${row.id})`);}
    }
    const encryptedProfiles=(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key IN ('credentials','credentials-real','credentials-testnet')").get() as {n?:number}|undefined)?.n??0;
    const queue=readSetting<Array<{status?:string}>>('activation-queue')??[];
    const pendingQueue=Array.isArray(queue)?queue.filter(j=>j.status==='queued'||j.status==='running').length:0;

    return {
      ok:issues.length===0,
      quickCheck,
      configVersion,
      typeVersion,
      counts:{
        presets:presetsRows.length,
        bots:botIds.size,
        trades:countTable('trades'),
        operations:countTable('activation_operations'),
        encryptedProfiles:Number(encryptedProfiles),
        waitingRepeats,
        pendingQueue,
      },
      issues,
    };
  }finally{db.close();}
}
