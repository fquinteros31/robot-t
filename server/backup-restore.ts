import { DatabaseSync } from 'node:sqlite';
import { constants } from 'node:fs';
import { copyFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Vault } from './security';
import { verifyBackupCopy, type BackupVerificationReport } from './backup-verifier';
import { canonicalUid } from './profile-identity';

export const ENCRYPTED_SETTINGS_KEYS = [
  'credentials','credentials-real','credentials-testnet',
  'telegram-price-alerts','telegram-pairing-challenge','credential-rotation-proposals',
] as const;

type StoreLike = {
  get<T = unknown>(key: string): T | undefined;
  db?: DatabaseSync;
};

/** True when any persisted secret would be unrecoverable without the vault key. */
export function hasEncryptedSecrets(store: StoreLike): boolean {
  if (ENCRYPTED_SETTINGS_KEYS.some(key => store.get(key) !== undefined)) return true;
  try {
    if (store.db) {
      const uid = store.db.prepare('SELECT 1 AS present FROM trading_accounts WHERE verified_uid_ciphertext IS NOT NULL LIMIT 1').get();
      if (uid) return true;
    }
  } catch { /* Older stores may not have the identity tables yet. */ }
  return false;
}

export type RestoreRehearsalCode=
  |'ok'
  |'pending-key'
  |'source-missing'
  |'source-equals-destination'
  |'destination-exists'
  |'verification-failed'
  |'copy-failed'
  |'counts-mismatch'
  |'key-incompatible';

export interface RestoreRehearsalReport {
  ok:boolean;
  code:RestoreRehearsalCode;
  message:string;
  source:string;
  destination:string;
  rehearsedAt:string;
  sourceReport?:BackupVerificationReport;
  rehearsalReport?:BackupVerificationReport;
  countsMatch:boolean;
  rehearsalVerified:boolean;
  keyStatus:'verified'|'unavailable'|'incompatible';
}

export interface RestoreRehearsalOptions {
  source:string;
  destination:string;
  /** Substitute key check: resolve true only if the key can open the rehearsal copy. */
  verifyKey?:(rehearsalPath:string)=>Promise<boolean>|boolean;
  /** Test/CLI hook injected after the exclusive copy, before validating the rehearsal copy. */
  afterCopy?:(destination:string)=>Promise<void>|void;
  /** Test hook replacing the physical copy step. */
  copy?:(source:string,destination:string)=>Promise<void>;
  /** Optional JSON marker recorded after a successful rehearsal. */
  recordPath?:string;
}

function samePath(left:string,right:string){
  return process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
}

export async function rehearseRestore(options:RestoreRehearsalOptions):Promise<RestoreRehearsalReport>{
  const source=resolve(options.source);
  const destination=resolve(options.destination);
  const rehearsedAt=new Date().toISOString();
  const base={source,destination,rehearsedAt,countsMatch:false,rehearsalVerified:false,keyStatus:'unavailable' as const};
  const removeDestination=async()=>{
    for(const suffix of ['','-wal','-shm','-journal'])await rm(destination+suffix,{force:true}).catch(()=>{});
  };
  if(samePath(source,destination)){
    return {...base,ok:false,code:'source-equals-destination',message:'La copia de origen y el destino del ensayo son el mismo archivo.'};
  }
  let sourceStat;
  try{sourceStat=await stat(source);}
  catch{return {...base,ok:false,code:'source-missing',message:'La copia de origen del ensayo no existe.'};}
  if(!sourceStat.isFile()){
    return {...base,ok:false,code:'source-missing',message:'La copia de origen del ensayo no es un archivo regular.'};
  }
  try{
    await stat(destination);
    return {...base,ok:false,code:'destination-exists',message:'El destino del ensayo ya existe; no se sobrescribió ningún archivo.'};
  }catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT'){
      return {...base,ok:false,code:'destination-exists',message:'No se pudo comprobar que el destino del ensayo esté libre.'};
    }
  }

  let sourceReport:BackupVerificationReport|undefined;
  try{sourceReport=verifyBackupCopy(source);}
  catch{sourceReport=undefined;}
  if(!sourceReport?.ok){
    return {...base,ok:false,code:'verification-failed',message:'La copia de origen no superó la verificación previa en solo lectura.',sourceReport};
  }

  await mkdir(dirname(destination),{recursive:true});
  try{
    if(options.copy)await options.copy(source,destination);
    else await copyFile(source,destination,constants.COPYFILE_EXCL);
  }catch(error){
    await removeDestination();
    const exists=(error as NodeJS.ErrnoException).code==='EEXIST';
    return {...base,ok:false,code:exists?'destination-exists':'copy-failed',message:exists?'El destino del ensayo ya existe; no se sobrescribió ningún archivo.':`No se pudo copiar la copia de ensayo: ${error instanceof Error?error.message:'error de copia'}`,sourceReport};
  }
  if(options.afterCopy){
    try{await options.afterCopy(destination);}
    catch(error){
      await removeDestination();
      return {...base,ok:false,code:'copy-failed',message:`El ensayo falló después de copiar: ${error instanceof Error?error.message:'error posterior a la copia'}`,sourceReport};
    }
  }

  let rehearsalReport:BackupVerificationReport|undefined;
  try{rehearsalReport=verifyBackupCopy(destination);}
  catch{rehearsalReport=undefined;}
  if(!rehearsalReport?.ok){
    await removeDestination();
    return {...base,ok:false,code:'verification-failed',message:'La copia de ensayo no superó la verificación posterior a la copia.',sourceReport,rehearsalReport};
  }
  const countsMatch=JSON.stringify(sourceReport.counts)===JSON.stringify(rehearsalReport.counts)
    &&sourceReport.configVersion===rehearsalReport.configVersion
    &&sourceReport.typeVersion===rehearsalReport.typeVersion;
  if(!countsMatch){
    await removeDestination();
    return {...base,ok:false,code:'counts-mismatch',message:'Los recuentos de la copia de ensayo no coinciden con la copia de origen.',sourceReport,rehearsalReport,rehearsalVerified:true};
  }

  if(options.verifyKey){
    let verified=false;
    try{verified=await options.verifyKey(destination);}
    catch{verified=false;}
    if(!verified){
      await removeDestination();
      return {...base,ok:false,code:'key-incompatible',message:'La clave disponible no puede abrir los perfiles cifrados de la copia.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'incompatible'};
    }
    const report:RestoreRehearsalReport={...base,ok:true,code:'ok',message:'Copia ensayada, verificada y clave comprobada con el sustituto entregado.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'verified'};
    await recordRehearsal(options.recordPath,report);
    return report;
  }

  const report:RestoreRehearsalReport={...base,ok:true,code:'pending-key',message:'Copia ensayada y verificada; la disponibilidad de la clave queda pendiente de comprobación.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'unavailable'};
  await recordRehearsal(options.recordPath,report);
  return report;
}

async function recordRehearsal(recordPath:string|undefined,report:RestoreRehearsalReport){
  if(!recordPath)return;
  try{
    const target=resolve(recordPath);
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,JSON.stringify({at:report.rehearsedAt,ok:report.ok,code:report.code,keyStatus:report.keyStatus,source:report.source,rehearsalVerified:report.rehearsalVerified},null,2),'utf8');
  }catch{/* The marker is an observable record, never a condition for the rehearsal itself. */}
}

/** Real key check for the CLI: opens the vault without creating a key and decrypts every encrypted profile in the copy. */
export function verifyEncryptedProfiles(rehearsalPath:string,keyDirectory:string,profileId?:string):boolean{
  const vault=new Vault(keyDirectory,{allowCreate:false,profileId});
  const db=new DatabaseSync(rehearsalPath,{readOnly:true});
  try{
    const rows=db.prepare("SELECT value FROM settings WHERE key IN ('credentials','credentials-real','credentials-testnet')").all() as Array<{value:string}>;
    for(const row of rows){
      let encrypted=String(row.value);
      try{
        const parsed:unknown=JSON.parse(encrypted);
        if(typeof parsed==='string')encrypted=parsed;
      }catch{/* A raw stored value is passed through to the vault check below. */}
      const plain=vault.decryptText(encrypted);
      try{
        const credentials=JSON.parse(plain) as {apiKey?:unknown;apiSecret?:unknown;environment?:unknown};
        if(credentials&&typeof credentials==='object'&&'environment' in credentials&&
          (typeof credentials.apiKey!=='string'||typeof credentials.apiSecret!=='string'||!['testnet','real'].includes(String(credentials.environment)))){
          throw new Error('Credenciales cifradas inválidas');
        }
      }catch(error){if(error instanceof SyntaxError){/* Legacy rehearsal fixtures may store a sealed marker text. */}else throw error;}
    }
    const tables=new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>).map(row=>row.name));
    if(tables.has('trading_accounts')){
      for(const row of db.prepare('SELECT verified_uid_ciphertext FROM trading_accounts WHERE verified_uid_ciphertext IS NOT NULL').all() as Array<{verified_uid_ciphertext:string}>){
        canonicalUid(vault.decryptText(row.verified_uid_ciphertext));
      }
    }
    const proposals=db.prepare("SELECT value FROM settings WHERE key='credential-rotation-proposals'").get() as {value:string}|undefined;
    if(proposals){
      const list=JSON.parse(String(proposals.value)) as Array<{candidateCiphertext?:unknown;uidCiphertext?:unknown}>;
      if(Array.isArray(list))for(const proposal of list){
        if(typeof proposal.candidateCiphertext==='string'){
          const credentials=JSON.parse(vault.decryptText(proposal.candidateCiphertext)) as {apiKey?:unknown;apiSecret?:unknown;environment?:unknown};
          if(!credentials||typeof credentials.apiKey!=='string'||typeof credentials.apiSecret!=='string'||!['testnet','real'].includes(String(credentials.environment)))throw new Error('Propuesta de credenciales inválida');
        }
        if(typeof proposal.uidCiphertext==='string')canonicalUid(vault.decryptText(proposal.uidCiphertext));
      }
    }
    const telegram=db.prepare("SELECT key,value FROM settings WHERE key IN ('telegram-price-alerts','telegram-pairing-challenge')").all() as Array<{key:string;value:string}>;
    for(const row of telegram){
      const parsed=JSON.parse(String(row.value)) as {destination?:unknown};
      if(!parsed||typeof parsed!=='object'||typeof parsed.destination!=='string'||!parsed.destination.trim())throw new Error('Destino cifrado de Telegram inválido');
      const destination=JSON.parse(vault.decryptText(parsed.destination)) as {token?:unknown;chatId?:unknown};
      if(!destination||typeof destination.token!=='string'||!/^\d{1,20}:[A-Za-z0-9_-]{20,100}$/.test(destination.token)||typeof destination.chatId!=='string'||!/^-?[1-9]\d{0,18}$/.test(destination.chatId)){
        throw new Error('Destino descifrado de Telegram inválido');
      }
    }
    return true;
  }finally{db.close();}
}
