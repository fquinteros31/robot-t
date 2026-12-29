import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Vault, type VaultKeyProvider } from './security';
import { compareBatchManifest, verifyBackupCopy, type BackupVerificationReport } from './backup-verifier';
import { canonicalUid } from './profile-identity';
import { Store } from './store';
import { entriesPaused, setEntryPause, type EntryPauseState } from './entry-pause';
import {
  isExternalVaultError,
  openVaultWithExternalCustody,
  type FakeExternalVaultProvider,
} from './external-vault';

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
  |'key-incompatible'
  |'key-access-lost'
  |'manifest-mismatch';

/**
 * How a restore key check ended (M47). These are deliberately separate:
 * a temporary provider outage may succeed on retry, a wrong key never opens
 * this material, and lost access means the custodian no longer holds (or no
 * longer grants) the referenced version. A report must never claim external
 * access survives an outage without evidence from the check itself.
 */
export type RestoreKeyAccessKind=
  |'verified'
  |'temporary-unavailable'
  |'wrong-key'
  |'access-lost'
  |'not-required'
  |'unknown';

export type RestoreKeyStatus='verified'|'unavailable'|'incompatible'|'access-lost';

export interface RestoreKeyCheckResult {
  verified:boolean;
  kind?:RestoreKeyAccessKind;
  /** Non-secret custody reference examined, when the caller supplies one. */
  reference?:string;
}

export type RestoreCustodyKind='local-file'|'external'|'unknown';

/** Who custodies the vault/external access a restore depends on. No credentials. */
export interface RestoreCustody {
  kind:RestoreCustodyKind;
  /** Human description of the custodian, e.g. the operator's provider account. */
  custodian:string;
  /** Opaque non-secret external reference, when applicable. */
  reference?:string;
}

export interface RestoreRequirements {
  source:string;
  databaseCopy:{required:true;verified:boolean};
  requiresVaultKey:boolean;
  telegramOnly:boolean;
  keyVersions:number[];
  legacyUnversioned:number;
  externalEnvelopes:number;
  profileIds:string[];
  encrypted:{credentials:number;telegram:number;verifiedUids:number;proposalEnvelopes:number};
  custody:RestoreCustody;
  operationsRequired:string[];
  reconciliationRequired:boolean;
  sourceReport:BackupVerificationReport;
}

export function classifyRestoreKeyError(error:unknown):RestoreKeyAccessKind{
  if(isExternalVaultError(error)){
    if(error.kind==='temporary-unavailable')return 'temporary-unavailable';
    if(error.kind==='wrong-key')return 'wrong-key';
    return 'access-lost';
  }
  // A custodied keyring that exists but does not open the material is a wrong
  // key; a keyring that does not exist at all means custody was never provided
  // to this installation, which is lost access, not a wrong key.
  if(error instanceof Error&&error.message.startsWith('Falta la clave de cifrado'))return 'access-lost';
  return 'wrong-key';
}

/**
 * Process exit codes for the offline restore rehearsal CLI
 * (scripts/restore-rehearsal.mjs). Wrong key (5) stays distinct from lost
 * custody (6) and from a retryable temporary outage (7); the latter two are
 * reported from the classified access kind, never from provider payloads.
 */
export const RESTORE_REHEARSAL_EXIT_CODES={
  ok:0,
  pendingKey:2,
  invalidOriginOrDestination:3,
  verificationOrCopyFailed:4,
  wrongKey:5,
  accessLost:6,
  temporaryUnavailable:7,
} as const;

export function restoreRehearsalExitCode(report:{code:string;accessKind?:RestoreKeyAccessKind}):number{
  if(report.code==='key-access-lost'||report.code==='key-missing'||report.accessKind==='access-lost')return RESTORE_REHEARSAL_EXIT_CODES.accessLost;
  if(report.code==='key-unavailable'||report.accessKind==='temporary-unavailable')return RESTORE_REHEARSAL_EXIT_CODES.temporaryUnavailable;
  switch(report.code){
    case 'ok':return RESTORE_REHEARSAL_EXIT_CODES.ok;
    case 'pending-key':return RESTORE_REHEARSAL_EXIT_CODES.pendingKey;
    case 'source-missing':
    case 'source-equals-destination':
    case 'destination-exists':
    case 'invalid-arguments':return RESTORE_REHEARSAL_EXIT_CODES.invalidOriginOrDestination;
    case 'key-incompatible':return RESTORE_REHEARSAL_EXIT_CODES.wrongKey;
    default:return RESTORE_REHEARSAL_EXIT_CODES.verificationOrCopyFailed;
  }
}

function normalizeKeyCheck(result:boolean|RestoreKeyCheckResult):{verified:boolean;kind:RestoreKeyAccessKind}{
  if(typeof result==='boolean')return result?{verified:true,kind:'verified'}:{verified:false,kind:'wrong-key'};
  if(result.verified)return {verified:true,kind:result.kind==='not-required'?'not-required':'verified'};
  const kind=result.kind??'wrong-key';
  return {verified:false,kind:kind==='verified'?'wrong-key':kind};
}

function reconciliationFor(report:BackupVerificationReport|undefined):'not-required'|'pending'{
  if(!report)return 'pending';
  const {counts}=report;
  return counts.bots>0||counts.pendingQueue>0||counts.waitingRepeats>0||counts.operations>0?'pending':'not-required';
}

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
  keyStatus:RestoreKeyStatus;
  accessKind:RestoreKeyAccessKind;
  /** Entries stay blocked until access and reconciliation are both confirmed. */
  entriesBlocked:boolean;
  reconciliation:'not-required'|'pending'|'unconfirmed';
  custody?:RestoreCustody;
  /** Wall-clock duration of the rehearsal attempt, measured by the wrapper. */
  durationMs?:number;
  /**
   * Rows present in the source copy but missing from the rehearsal copy
   * (source minus rehearsal, floored at 0). Null when either report is absent.
   * Synthetic fixtures record this as the observed data loss (M49).
   */
  dataLossObserved?:{presets:number;bots:number;trades:number;operations:number}|null;
}

export interface RestoreRehearsalOptions {
  source:string;
  destination:string;
  /**
   * Key check: resolve true (or a verified result) only if the key/provider can
   * open the rehearsal copy. Return/throw a temporary-unavailable result for a
   * retryable outage and an access-lost result when custody is gone; any other
   * failure is reported as a wrong/incompatible key. Messages stay static so no
   * provider payload or secret can leak through the report.
   */
  verifyKey?:(rehearsalPath:string)=>Promise<boolean|RestoreKeyCheckResult>|boolean|RestoreKeyCheckResult;
  /** Custody description recorded in the report inventory (no credentials). */
  custody?:RestoreCustody;
  /** Test/CLI hook injected after the exclusive copy, before validating the rehearsal copy. */
  afterCopy?:(destination:string)=>Promise<void>|void;
  /** Test hook replacing the physical copy step. */
  copy?:(source:string,destination:string)=>Promise<void>;
  /** Optional JSON marker recorded after a successful rehearsal. */
  recordPath?:string;
  /**
   * Capture batch manifest (M49 point 2). When supplied, the source copy must
   * match it (key versions, schema, counts) before any destination is created;
   * a mismatch reports `manifest-mismatch` and creates nothing.
   */
  manifest?:unknown;
}

function samePath(left:string,right:string){
  return process.platform==='win32'?left.toLowerCase()===right.toLowerCase():left===right;
}

async function rehearseRestoreInner(options:RestoreRehearsalOptions):Promise<RestoreRehearsalReport>{
  const source=resolve(options.source);
  const destination=resolve(options.destination);
  const rehearsedAt=new Date().toISOString();
  const base={source,destination,rehearsedAt,countsMatch:false,rehearsalVerified:false,keyStatus:'unavailable' as RestoreKeyStatus,accessKind:'unknown' as RestoreKeyAccessKind,entriesBlocked:true,reconciliation:'unconfirmed' as const,...(options.custody?{custody:options.custody}:{})};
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
  if(options.manifest!==undefined){
    const comparison=compareBatchManifest(options.manifest,sourceReport);
    if(!comparison.ok){
      return {...base,ok:false,code:'manifest-mismatch',message:'La copia no coincide con el manifiesto del lote de captura; el lote se declara incoherente y no se crea ningún destino.',sourceReport};
    }
  }

  await mkdir(dirname(destination),{recursive:true});
  try{
    if(options.copy)await options.copy(source,destination);
    else{
      // Online backup API (M49 Caso, WAL activo): a plain file copy would lose
      // committed rows still only in the source `-wal`. The destination is
      // first created exclusively (`wx`, never overwriting), then filled via
      // the SQLite backup API from a read-only source handle.
      await writeFile(destination,'',{flag:'wx'});
      const sourceDb=new DatabaseSync(source,{readOnly:true});
      try{await sqliteBackup(sourceDb,destination);}finally{sourceDb.close();}
    }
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
    let outcome:{verified:boolean;kind:RestoreKeyAccessKind};
    try{outcome=normalizeKeyCheck(await options.verifyKey(destination));}
    catch(error){outcome={verified:false,kind:classifyRestoreKeyError(error)};}
    const reconciliation=reconciliationFor(rehearsalReport);
    if(outcome.kind==='temporary-unavailable'){
      const report:RestoreRehearsalReport={...base,ok:true,code:'pending-key',message:'Copia ensayada y verificada; la custodia no respondió temporalmente, reintenta la comprobación de clave cuando vuelva a estar disponible. No se afirma que el acceso se conserve durante la indisponibilidad.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'unavailable',accessKind:'temporary-unavailable',entriesBlocked:true,reconciliation:'unconfirmed'};
      return report;
    }
    if(!outcome.verified){
      await removeDestination();
      if(outcome.kind==='access-lost'){
        return {...base,ok:false,code:'key-access-lost',message:'El acceso a la custodia referenciada se perdió o fue denegado; la copia no puede abrirse con la referencia indicada.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'access-lost',accessKind:'access-lost',entriesBlocked:true,reconciliation:'unconfirmed'};
      }
      return {...base,ok:false,code:'key-incompatible',message:'La clave disponible no puede abrir los perfiles cifrados de la copia.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'incompatible',accessKind:'wrong-key',entriesBlocked:true,reconciliation:'unconfirmed'};
    }
    const report:RestoreRehearsalReport={...base,ok:true,code:'ok',message:'Copia ensayada, verificada y clave comprobada con el sustituto entregado.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'verified',accessKind:outcome.kind,entriesBlocked:reconciliation==='pending',reconciliation};
    return report;
  }

  const keyRequired=sourceReport.custodyInventory.requiresVaultKey;
  const report:RestoreRehearsalReport={...base,ok:true,code:'pending-key',message:'Copia ensayada y verificada; la disponibilidad de la clave queda pendiente de comprobación.',sourceReport,rehearsalReport,countsMatch:true,rehearsalVerified:true,keyStatus:'unavailable',accessKind:keyRequired?'unknown':'not-required',entriesBlocked:keyRequired||reconciliationFor(rehearsalReport)==='pending',reconciliation:keyRequired?'unconfirmed':reconciliationFor(rehearsalReport)};
  return report;
}

/**
 * Public rehearsal entry point (M49 point 1). Every attempt that reaches the
 * copy/verification stage records a separate sanitized receipt — success or
 * failure — so a correct upload with a defective restore reads as
 * "Restauración pendiente o fallida", never as proven. Pre-flight refusals
 * (same path, occupied destination, missing source) record nothing: no
 * restore was attempted. Receipts contain no credentials and no private
 * routes: date, version, result, key status, profile count, counts, duration
 * and observed data loss only.
 */
export async function rehearseRestore(options:RestoreRehearsalOptions):Promise<RestoreRehearsalReport>{
  const startedAt=Date.now();
  const inner=await rehearseRestoreInner(options);
  const sourceCounts=inner.sourceReport?.counts;
  const rehearsalCounts=inner.rehearsalReport?.counts;
  const dataLossObserved=sourceCounts&&rehearsalCounts?{
    presets:Math.max(0,sourceCounts.presets-rehearsalCounts.presets),
    bots:Math.max(0,sourceCounts.bots-rehearsalCounts.bots),
    trades:Math.max(0,sourceCounts.trades-rehearsalCounts.trades),
    operations:Math.max(0,sourceCounts.operations-rehearsalCounts.operations),
  }:null;
  const report:RestoreRehearsalReport={...inner,durationMs:Math.max(0,Date.now()-startedAt),dataLossObserved};
  const preflight=['source-equals-destination','destination-exists','source-missing'].includes(report.code);
  if(!preflight)await recordRehearsal(options.recordPath,report);
  return report;
}

async function recordRehearsal(recordPath:string|undefined,report:RestoreRehearsalReport){
  if(!recordPath)return;
  try{
    const target=resolve(recordPath);
    await mkdir(dirname(target),{recursive:true});
    // Sanitized receipt v2 (M49 point 1): no source/destination routes, no
    // custody reference, no secret material. Dates, versions, result, key
    // status, profile count, counts, duration and observed loss only.
    const counts=report.rehearsalReport?.counts??report.sourceReport?.counts;
    const profileCount=report.sourceReport?.custodyInventory.profileIds.length??report.rehearsalReport?.custodyInventory.profileIds.length;
    await writeFile(target,JSON.stringify({
      version:2,
      at:report.rehearsedAt,
      ok:report.ok,
      code:report.code,
      keyStatus:report.keyStatus,
      accessKind:report.accessKind,
      entriesBlocked:report.entriesBlocked,
      reconciliation:report.reconciliation,
      rehearsalVerified:report.rehearsalVerified,
      ...(profileCount!==undefined?{profileCount}:{}),
      ...(report.sourceReport?{configVersion:report.sourceReport.configVersion,typeVersion:report.sourceReport.typeVersion}:{}),
      ...(counts?{counts:{presets:counts.presets,bots:counts.bots,trades:counts.trades,operations:counts.operations,pendingQueue:counts.pendingQueue,finishedQueueJobs:counts.finishedQueueJobs,waitingRepeats:counts.waitingRepeats}}:{}),
      ...(report.durationMs!==undefined?{durationMs:report.durationMs}:{}),
      dataLossObserved:report.dataLossObserved??null,
    },null,2),'utf8');
  }catch{/* The marker is an observable record, never a condition for the rehearsal itself. */}
}

/**
 * Opens every encrypted profile in a copy with an already-opened vault.
 * Decrypted values stay in this function scope and are never returned,
 * logged or written anywhere.
 */
export function verifyEncryptedProfilesWithVault(rehearsalPath:string,vault:Pick<Vault,'decryptText'>):boolean{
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

/** Real key check for the CLI: opens the vault without creating a key and decrypts every encrypted profile in the copy. */
export function verifyEncryptedProfiles(rehearsalPath:string,keyDirectory:string,profileId?:string):boolean{
  const vault=new Vault(keyDirectory,{allowCreate:false,profileId});
  return verifyEncryptedProfilesWithVault(rehearsalPath,vault);
}

/**
 * Guarded vault opening for an existing store: when encrypted secrets are
 * present a missing key is an error, never a freshly invented empty key.
 * This is the safe replacement for opening a Telegram vault with
 * `allowCreate: true` on an installation that already holds sealed material.
 */
export function openVaultGuardedForStore(store:StoreLike,keyDirectory:string,options:{profileId?:string;keyProvider?:VaultKeyProvider}={}):Vault{
  return new Vault(keyDirectory,{allowCreate:!hasEncryptedSecrets(store),profileId:options.profileId,keyProvider:options.keyProvider});
}

/**
 * External-custody key check: opens the vault asynchronously (outside the
 * order cycle) and classifies the outcome without leaking provider detail.
 */
export async function verifyEncryptedProfilesWithCustody(
  rehearsalPath:string,
  openVault:()=>Promise<Pick<Vault,'decryptText'>>,
):Promise<RestoreKeyCheckResult>{
  try{
    const vault=await openVault();
    verifyEncryptedProfilesWithVault(rehearsalPath,vault);
    return {verified:true,kind:'verified'};
  }catch(error){
    return {verified:false,kind:classifyRestoreKeyError(error)};
  }
}

function sanitizedCustody(custody:RestoreCustody|undefined, fallbackKind:RestoreCustodyKind):RestoreCustody{
  if(!custody)return {
    kind:fallbackKind,
    custodian:fallbackKind==='external'
      ?'Cuenta del proveedor externo del operador (custodia fuera de la instalación)'
      :fallbackKind==='local-file'
        ?'Archivo local de claves custodiado por el usuario del sistema operativo'
        :'No consta un custodio externo; la instalación debe aportar la clave del vault',
  };
  const reference=custody.reference?.trim();
  if(reference&&(/[\s\u0000-\u001f\u007f]/.test(reference)||reference.length>200||/[A-Za-z0-9_-]{64,}/.test(reference))){
    throw new Error('La referencia de custodia no es un identificador válido para el inventario');
  }
  return {kind:custody.kind,custodian:custody.custodian.trim()||'Custodio no especificado',...(reference?{reference}:{})};
}

/** Inventories what a restore of `source` needs and who custodies external access. */
export function restoreRequirements(source:string,custody?:RestoreCustody):RestoreRequirements{
  const resolved=resolve(source);
  const sourceReport=verifyBackupCopy(resolved);
  const inventory=sourceReport.custodyInventory;
  const operationsRequired=['verify-database-copy'];
  if(inventory.requiresVaultKey)operationsRequired.push('open-vault-envelopes');
  if(inventory.telegramEnvelopes>0)operationsRequired.push('verify-telegram-destination');
  if(inventory.verifiedUids>0||inventory.proposalEnvelopes>0)operationsRequired.push('verify-profile-identity');
  if(inventory.externalEnvelopes>0)operationsRequired.push('open-external-envelopes');
  if(inventory.legacyUnversioned>0)operationsRequired.push('read-legacy-envelopes');
  return {
    source:resolved,
    databaseCopy:{required:true,verified:sourceReport.ok},
    requiresVaultKey:inventory.requiresVaultKey,
    telegramOnly:inventory.telegramOnly,
    keyVersions:[...inventory.keyVersions],
    legacyUnversioned:inventory.legacyUnversioned,
    externalEnvelopes:inventory.externalEnvelopes,
    profileIds:[...inventory.profileIds],
    encrypted:{credentials:inventory.credentials,telegram:inventory.telegramEnvelopes,verifiedUids:inventory.verifiedUids,proposalEnvelopes:inventory.proposalEnvelopes},
    custody:sanitizedCustody(custody,'unknown'),
    operationsRequired,
    reconciliationRequired:reconciliationFor(sourceReport)==='pending',
    sourceReport,
  };
}

export type EmptyInstallationRestoreCode=RestoreRehearsalCode|'key-missing'|'key-unavailable';

export interface EmptyInstallationRestoreOptions {
  source:string;
  /** Destination database path inside the empty installation; must not exist yet. */
  destination:string;
  custody?:RestoreCustody;
  /** Local-file custody check (never creates a key). */
  keyDirectory?:string;
  /** External fake/real custody check; takes precedence over `keyDirectory`. */
  externalProvider?:FakeExternalVaultProvider;
  profileId?:string;
  verifyKey?:RestoreRehearsalOptions['verifyKey'];
  /** Capture batch manifest; a mismatch aborts before any destination is created. */
  manifest?:unknown;
  /** Injected clock (ms) used for the entry-pause record. */
  now?:number;
}

export interface EmptyInstallationRestoreReport {
  ok:boolean;
  code:EmptyInstallationRestoreCode;
  message:string;
  source:string;
  destination:string;
  restoredAt:string;
  rehearsal:RestoreRehearsalReport;
  requirements:RestoreRequirements;
  accessKind:RestoreKeyAccessKind;
  keyStatus:RestoreKeyStatus;
  entriesBlocked:boolean;
  entryPauseApplied:boolean;
  reconciliation:'not-required'|'pending'|'unconfirmed';
}

/**
 * Restores a verified copy into an empty installation. The destination copy is
 * kept only when it verified; entries are then paused in the restored store
 * until both the key/access kind and an explicit reconciliation confirm
 * admission (see {@link admitRestoredEntries}). When the copy needs a vault
 * key and none was supplied, nothing is invented: the report is `key-missing`,
 * the verified copy stays for a later retry with the custodied key, and
 * entries remain blocked. Previous backups are never modified.
 */
export async function restoreIntoEmptyInstallation(options:EmptyInstallationRestoreOptions):Promise<EmptyInstallationRestoreReport>{
  const source=resolve(options.source);
  const destination=resolve(options.destination);
  const restoredAt=new Date(options.now??Date.now()).toISOString();
  const requirements=restoreRequirements(source,options.custody);
  const profileId=options.profileId??(requirements.profileIds.length===1?requirements.profileIds[0]:undefined);
  let keyProvided=false;
  let verifyKey=options.verifyKey;
  if(!verifyKey&&options.externalProvider){
    const provider=options.externalProvider;
    const custodyProfileId=profileId??'personal';
    keyProvided=true;
    verifyKey=rehearsalPath=>verifyEncryptedProfilesWithCustody(rehearsalPath,()=>openVaultWithExternalCustody(provider,{profileId:custodyProfileId,allowCreate:false}));
  }else if(!verifyKey&&options.keyDirectory){
    const keyDirectory=options.keyDirectory;
    keyProvided=true;
    verifyKey=rehearsalPath=>verifyEncryptedProfiles(rehearsalPath,keyDirectory,profileId);
  }else if(verifyKey){
    keyProvided=true;
  }
  const rehearsal=await rehearseRestore({
    source,destination,
    ...(verifyKey?{verifyKey}:{}),
    ...(options.custody?{custody:options.custody}:{}),
    ...(options.manifest!==undefined?{manifest:options.manifest}:{}),
  });
  let entryPauseApplied=false;
  let destinationPresent=false;
  try{await stat(destination);destinationPresent=true;}catch{destinationPresent=false;}
  if(destinationPresent&&(rehearsal.code==='ok'||rehearsal.code==='pending-key')){
    try{
      const store=new Store(destination);
      try{
        setEntryPause(store,true,{
          reason:rehearsal.accessKind==='verified'||rehearsal.accessKind==='not-required'
            ?'Restauración pendiente de conciliación: entradas bloqueadas'
            :'Restauración sin clave verificada: entradas bloqueadas hasta confirmar clave y conciliación',
          by:'backup-restore',
          now:options.now,
        });
        entryPauseApplied=true;
      }finally{store.close();}
    }catch{entryPauseApplied=false;}
  }
  const keySatisfied=!requirements.requiresVaultKey
    ||rehearsal.accessKind==='verified'
    ||rehearsal.accessKind==='not-required';
  const reconciliation:EmptyInstallationRestoreReport['reconciliation']=!destinationPresent||!keySatisfied
    ?'unconfirmed'
    :requirements.reconciliationRequired?'pending':'not-required';
  let code:EmptyInstallationRestoreCode;
  let message:string;
  if(rehearsal.code==='key-incompatible'||rehearsal.code==='key-access-lost'||rehearsal.code==='verification-failed'||rehearsal.code==='counts-mismatch'||rehearsal.code==='manifest-mismatch'||rehearsal.code==='copy-failed'||rehearsal.code==='source-missing'||rehearsal.code==='source-equals-destination'||rehearsal.code==='destination-exists'){
    code=rehearsal.code;
    message=rehearsal.message;
  }else if(requirements.requiresVaultKey&&!keyProvided){
    code='key-missing';
    message='La copia necesita la clave del vault y no se aportó ninguna custodia; no se creó una clave nueva. La copia verificada queda en el destino con las entradas bloqueadas hasta aportar la clave custodiada.';
  }else if(rehearsal.accessKind==='temporary-unavailable'){
    code='key-unavailable';
    message='La custodia externa no respondió temporalmente; reintenta la comprobación de acceso. No se afirma que el acceso se conserve durante la indisponibilidad.';
  }else if(rehearsal.accessKind==='access-lost'){
    code='key-access-lost';
    message='El acceso a la custodia referenciada se perdió o fue denegado.';
  }else{
    code=rehearsal.code;
    message=rehearsal.message;
  }
  const ok=rehearsal.ok&&destinationPresent&&keySatisfied&&!(!requirements.requiresVaultKey&&rehearsal.code==='pending-key'&&keyProvided&&rehearsal.accessKind!=='verified'&&rehearsal.accessKind!=='not-required');
  return {
    ok,code,message,source,destination,restoredAt,rehearsal,requirements,
    accessKind:rehearsal.accessKind,keyStatus:rehearsal.keyStatus,
    entriesBlocked:true,entryPauseApplied,reconciliation,
  };
}

/**
 * Lifts the restore entry pause only when access is confirmed and the
 * operator confirms reconciliation happened. Anything else keeps entries
 * blocked; this never silently resumes trading on a restored installation.
 */
export function admitRestoredEntries(store:Store,options:{accessKind:RestoreKeyAccessKind;reconciliationConfirmed:boolean;by?:string;now?:number}):EntryPauseState{
  if(options.accessKind!=='verified'&&options.accessKind!=='not-required'){
    throw new Error('No se admiten entradas tras una restauración sin confirmar la clave o el acceso externo');
  }
  if(!options.reconciliationConfirmed){
    throw new Error('No se admiten entradas tras una restauración sin confirmar la conciliación');
  }
  return setEntryPause(store,false,{by:options.by??'backup-restore',now:options.now});
}

export function restoredEntriesBlocked(store:Pick<Store,'get'>):boolean{
  return entriesPaused(store);
}

/**
 * Injected access-copy rehearsal with the same shape as
 * `rehearseAccessRestore` in `server/auth.ts`. It is injected (type-only
 * coupling) so this module never starts the web service to rehearse a copy.
 */
export type AccessRehearsalFn=(options:{source:string;destination:string;now?:number})=>Promise<{ok:boolean;code:string;revoked?:number}>;

export interface IsolatedRecoveryOptions extends Omit<EmptyInstallationRestoreOptions,'source'|'destination'> {
  source: string;
  /** Spot database destination inside the new, empty installation; must not exist. */
  destination: string;
  /**
   * Attestation that the order-network is disabled on the recovery host
   * (e.g. rehearsal unit with `PrivateNetwork=true`). Code cannot prove OS
   * isolation, so the caller must attest it explicitly; without it nothing
   * is created.
   */
  orderNetworkDisabled: boolean;
  /** Attestation that automatic start is stopped (no enabled unit/boot start). */
  autoStartStopped: boolean;
  /** Optional access-database copy to rehearse with session revocation. */
  access?: { source: string; destination: string };
  rehearseAccessRestore?: AccessRehearsalFn;
}

export type IsolatedRecoveryCode = EmptyInstallationRestoreCode | 'preflight-not-attested' | 'access-failed' | 'access-not-checked';

export interface IsolatedRecoveryReport {
  ok: boolean;
  code: IsolatedRecoveryCode;
  message: string;
  source: string;
  destination: string;
  rehearsal?: RestoreRehearsalReport;
  access?: { ok: boolean; code: string; revoked?: number };
  checks: {
    logicalOk: boolean;
    manifestOk: boolean | 'not-checked';
    keyStatus: RestoreKeyStatus;
    queuePending: number;
    queueFinished: number;
    historyTrades: number;
    historyBots: number;
    telegramEnvelopes: number;
    sessionsRevoked: number | 'not-checked';
    entriesPaused: boolean | 'not-checked';
  };
  durationMs: number;
  dataLossObserved: RestoreRehearsalReport['dataLossObserved'];
}

/**
 * Prepares a recovery in a brand-new installation (M49 point 3): order
 * network disabled and automatic start stopped must be attested first;
 * then the spot copy is restored exclusively (never overwriting), logical
 * integrity, manifest/key correspondence, queue and history counts are
 * checked, Telegram envelope counts recorded, entry pause verified in the
 * restored store, and — when an access copy is supplied — sessions revoked
 * in that copy. Any partial failure removes the destinations created here
 * and always leaves the sources untouched; pre-existing files are never
 * overwritten (exclusive creation throughout).
 */
export async function prepareIsolatedRecovery(options: IsolatedRecoveryOptions): Promise<IsolatedRecoveryReport> {
  const startedAt = Date.now();
  const source = resolve(options.source);
  const destination = resolve(options.destination);
  const emptyChecks: IsolatedRecoveryReport['checks'] = {
    logicalOk: false, manifestOk: 'not-checked', keyStatus: 'unavailable',
    queuePending: 0, queueFinished: 0, historyTrades: 0, historyBots: 0,
    telegramEnvelopes: 0, sessionsRevoked: 'not-checked', entriesPaused: 'not-checked',
  };
  if (!options.orderNetworkDisabled || !options.autoStartStopped) {
    return {
      ok: false, code: 'preflight-not-attested',
      message: 'La recuperación exige attestación explícita de red de órdenes deshabilitada y arranque automático detenido; no se creó ningún destino.',
      source, destination, checks: emptyChecks, durationMs: Math.max(0, Date.now() - startedAt), dataLossObserved: null,
    };
  }
  if (options.access && !options.rehearseAccessRestore) {
    return {
      ok: false, code: 'access-not-checked',
      message: 'Se aportó una copia de acceso sin la función de ensayo que revoca sesiones; no se creó ningún destino.',
      source, destination, checks: emptyChecks, durationMs: Math.max(0, Date.now() - startedAt), dataLossObserved: null,
    };
  }
  const restored = await restoreIntoEmptyInstallation({
    source, destination,
    ...(options.custody ? { custody: options.custody } : {}),
    ...(options.keyDirectory ? { keyDirectory: options.keyDirectory } : {}),
    ...(options.externalProvider ? { externalProvider: options.externalProvider } : {}),
    ...(options.profileId ? { profileId: options.profileId } : {}),
    ...(options.verifyKey ? { verifyKey: options.verifyKey } : {}),
    ...(options.manifest !== undefined ? { manifest: options.manifest } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const rehearsalReport = restored.rehearsal.rehearsalReport;
  const checks: IsolatedRecoveryReport['checks'] = {
    logicalOk: rehearsalReport?.ok === true,
    manifestOk: options.manifest === undefined ? 'not-checked' : restored.rehearsal.code !== 'manifest-mismatch',
    keyStatus: restored.keyStatus,
    queuePending: rehearsalReport?.counts.pendingQueue ?? 0,
    queueFinished: rehearsalReport?.counts.finishedQueueJobs ?? 0,
    historyTrades: rehearsalReport?.counts.trades ?? 0,
    historyBots: rehearsalReport?.counts.bots ?? 0,
    telegramEnvelopes: restored.requirements.encrypted.telegram,
    sessionsRevoked: 'not-checked',
    entriesPaused: 'not-checked',
  };
  const removeDestination = async () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) await rm(destination + suffix, { force: true }).catch(() => {});
  };
  let access: IsolatedRecoveryReport['access'];
  let accessOk = true;
  if (options.access && options.rehearseAccessRestore) {
    const accessReport = await options.rehearseAccessRestore({
      source: options.access.source, destination: options.access.destination,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    access = { ok: accessReport.ok, code: accessReport.code, ...(accessReport.revoked !== undefined ? { revoked: accessReport.revoked } : {}) };
    accessOk = accessReport.ok;
    checks.sessionsRevoked = accessReport.ok ? (accessReport.revoked ?? 0) : 'not-checked';
    if (!accessOk) await removeDestination();
  }
  if (restored.ok && accessOk) {
    try {
      const store = new Store(destination);
      try { checks.entriesPaused = entriesPaused(store); } finally { store.close(); }
    } catch { checks.entriesPaused = 'not-checked'; }
  }
  const pausedOk = checks.entriesPaused === true;
  const ok = restored.ok && accessOk && pausedOk;
  let code: IsolatedRecoveryCode;
  let message: string;
  if (!accessOk) {
    code = 'access-failed';
    message = 'La copia de acceso no superó el ensayo de recuperación (sesiones no revocadas); el destino parcial se retiró y el origen quedó intacto.';
  } else if (!restored.ok) {
    code = restored.code;
    message = restored.message;
  } else if (!pausedOk) {
    code = 'access-failed';
    message = 'No se pudo confirmar la pausa de entradas en la copia restaurada; no se declara la recuperación preparada.';
    await removeDestination();
  } else {
    code = restored.code;
    message = 'Recuperación preparada en destino nuevo y vacío: integridad lógica, claves, cola, historial y Telegram comprobados; sesiones revocadas cuando se aportó acceso; entradas pausadas hasta conciliar.';
  }
  return {
    ok, code, message, source, destination,
    rehearsal: restored.rehearsal,
    ...(access ? { access } : {}),
    checks,
    durationMs: Math.max(0, Date.now() - startedAt),
    dataLossObserved: restored.rehearsal.dataLossObserved ?? null,
  };
}
