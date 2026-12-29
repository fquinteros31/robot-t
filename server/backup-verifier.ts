import { DatabaseSync } from 'node:sqlite';
import { CURRENT_PROFILE_SCHEMA_VERSION, CURRENT_ROBOT_CONFIG_VERSION, CURRENT_ROBOT_TYPE_VERSION } from './store';
import { CREDENTIAL_PROPOSALS_KEY } from './credential-rotation';
import { CURRENT_PROFILE_IDENTITY_VERSION, PROFILE_IDENTITY_SCHEMA_KEY } from './profile-identity';
import { isActiveRun } from '../shared/execution-state';
import { presetIdentity } from '../shared/robot-kind';
import type { ActivationReceipt } from '../shared/activations';
import type { RobotPreset } from '../shared/types';
import { collectEnvelopeVersions, envelopeVersion } from './security';

/**
 * Non-secret inventory of what a restore must be able to open (M47). It records
 * only counts and key-version numbers parsed from envelope headers — never
 * ciphertext bodies, destinations, tokens or decrypted material.
 */
export interface BackupCustodyInventory {
  complete: boolean;
  requiresVaultKey: boolean;
  telegramOnly: boolean;
  profileIds: string[];
  credentials: number;
  telegramEnvelopes: number;
  verifiedUids: number;
  proposalEnvelopes: number;
  /** Key versions referenced by `v2:` envelopes, sorted and de-duplicated. */
  keyVersions: number[];
  /** Envelopes with no version header (pre-v2 legacy values). */
  legacyUnversioned: number;
  /** `ext1:` external envelopes, if a non-exporting custodian was used. */
  externalEnvelopes: number;
}

function emptyCustodyInventory(): BackupCustodyInventory {
  return {
    complete: false, requiresVaultKey: false, telegramOnly: false, profileIds: [],
    credentials: 0, telegramEnvelopes: 0, verifiedUids: 0, proposalEnvelopes: 0,
    keyVersions: [], legacyUnversioned: 0, externalEnvelopes: 0,
  };
}

export interface BackupProblem {
  code:string;
  message:string;
  table?:string;
  id?:string;
}

export interface BackupVerificationReport {
  ok:boolean;
  quickCheck:string;
  configVersion:number;
  typeVersion:number;
  integrity:'ok'|'failed';
  versions:{
    config:number;
    type:number;
    currentConfig:number;
    currentType:number;
    future:boolean;
    legacy:boolean;
  };
  logical:'ok'|'failed'|'unavailable';
  counts:{
    presets:number;
    bots:number;
    trades:number;
    operations:number;
    encryptedProfiles:number;
    waitingRepeats:number;
    pendingQueue:number;
    finishedQueueJobs:number;
    loopStartReservations:number;
    receipts:number;
    acceptedReceipts:number;
  };
  problems:BackupProblem[];
  warnings:BackupProblem[];
  legacy:{
    presetsWithoutRevision:number;
    botsWithDeletedPreset:number;
    finishedJobsBeyondRetention:number;
    expiredReceipts:number;
    legacyCredentials:boolean;
  };
  issues:string[];
  custodyInventory:BackupCustodyInventory;
}

const REQUIRED_TABLES=['settings','bots','robot_presets','trades','activation_operations','orders','fills','events'] as const;
const JSON_SETTING_KEYS=['robot_config_version','robot_type_version','profile_schema_version',PROFILE_IDENTITY_SCHEMA_KEY,'activation-queue','entry-pause','credentials','credentials-real','credentials-testnet','telegram-price-alerts','telegram-pairing-challenge','stop-protection-profiles',CREDENTIAL_PROPOSALS_KEY];
const RETIRED_RECEIPT_MS=30*86_400_000;

function emptyReport(code:string,message:string):BackupVerificationReport{
  return {
    ok:false,quickCheck:'unknown',configVersion:0,typeVersion:0,
    integrity:'failed',
    versions:{config:0,type:0,currentConfig:CURRENT_ROBOT_CONFIG_VERSION,currentType:CURRENT_ROBOT_TYPE_VERSION,future:false,legacy:true},
    logical:'unavailable',
    counts:{presets:0,bots:0,trades:0,operations:0,encryptedProfiles:0,waitingRepeats:0,pendingQueue:0,finishedQueueJobs:0,loopStartReservations:0,receipts:0,acceptedReceipts:0},
    problems:[{code,message}],
    warnings:[],
    legacy:{presetsWithoutRevision:0,botsWithDeletedPreset:0,finishedJobsBeyondRetention:0,expiredReceipts:0,legacyCredentials:false},
    issues:[message],
    custodyInventory:emptyCustodyInventory(),
  };
}

export function verifyBackupCopy(path:string,now:(()=>number)|number=Date.now):BackupVerificationReport{
  const readNow=typeof now==='function'?now():now;
  let db:DatabaseSync;
  try{
    db=new DatabaseSync(path,{readOnly:true});
  }catch{
    return emptyReport('unreadable-copy','La copia no se pudo abrir en modo de solo lectura.');
  }
  const problems:BackupProblem[]=[];
  const warnings:BackupProblem[]=[];
  const problem=(code:string,message:string,extra:Pick<BackupProblem,'table'|'id'>={})=>{problems.push({code,message,...extra});};
  const warning=(code:string,message:string,extra:Pick<BackupProblem,'table'|'id'>={})=>{warnings.push({code,message,...extra});};
  try{
    let quickCheck='unknown';
    try{
      const rows=db.prepare('PRAGMA quick_check').all() as Array<{quick_check?:string}>;
      quickCheck=rows.map(row=>String(row.quick_check??'unknown')).join(', ')||'unknown';
      if(quickCheck!=='ok')problem('quick-check-failed',`quick_check devolvió: ${quickCheck}`,{table:'sqlite'});
    }catch{
      problem('quick-check-failed','quick_check no se pudo ejecutar sobre la copia.',{table:'sqlite'});
    }
    try{
      const violations=db.prepare('PRAGMA foreign_key_check').all();
      if(violations.length)problem('foreign-key-violation',`foreign_key_check devolvió ${violations.length} violación(es).`,{table:'sqlite'});
    }catch{/* Tables without keys simply return no rows in supported schemas. */}

    const tables=new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{name:string}>).map(row=>row.name));
    const missingTables=REQUIRED_TABLES.filter(table=>!tables.has(table));
    for(const table of missingTables)problem('missing-table',`Falta la tabla ${table} en la copia.`,{table});

    const readRows=(sql:string)=>tables.has(sql.includes('robot_presets')?'robot_presets':sql.includes('activation_operations')?'activation_operations':sql.includes('FROM bots')?'bots':sql.includes('FROM trades')?'trades':sql.includes('FROM orders')?'orders':sql.includes('FROM fills')?'fills':sql.includes('FROM settings')?'settings':'')?db.prepare(sql).all() as Array<Record<string,unknown>>:[];
    const countTable=(table:string)=>{
      if(!tables.has(table))return 0;
      try{return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n?:number}|undefined)?.n??0);}catch{return 0;}
    };
    const parseJson=(table:string,id:string,raw:unknown)=>{
      try{return {ok:true as const,value:JSON.parse(String(raw)) as unknown};}
      catch{problem('invalid-json',`JSON inválido en ${table} (${id}).`,{table,id});return {ok:false as const,value:undefined};}
    };

    const settings=new Map<string,string>();
    for(const row of readRows('SELECT key,value FROM settings'))settings.set(String(row.key),String(row.value));
    const readSetting=(key:string)=>{
      const raw=settings.get(key);
      if(raw===undefined)return undefined;
      const parsed=parseJson('settings',key,raw);
      return parsed.ok?parsed.value:undefined;
    };
    for(const key of JSON_SETTING_KEYS){
      if(settings.has(key))readSetting(key);
    }
    const asNumber=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:0;
    const configVersion=asNumber(readSetting('robot_config_version'));
    const typeVersion=asNumber(readSetting('robot_type_version'));
    const profileVersion=asNumber(readSetting('profile_schema_version'));
    const identityVersion=asNumber(readSetting(PROFILE_IDENTITY_SCHEMA_KEY));
    const future=configVersion>CURRENT_ROBOT_CONFIG_VERSION||typeVersion>CURRENT_ROBOT_TYPE_VERSION||profileVersion>CURRENT_PROFILE_SCHEMA_VERSION||identityVersion>CURRENT_PROFILE_IDENTITY_VERSION;
    if(configVersion>CURRENT_ROBOT_CONFIG_VERSION)problem('future-config-version',`robot_config_version futuro (${configVersion}).`,{table:'settings',id:'robot_config_version'});
    if(typeVersion>CURRENT_ROBOT_TYPE_VERSION)problem('future-type-version',`robot_type_version futuro (${typeVersion}).`,{table:'settings',id:'robot_type_version'});
    if(profileVersion>CURRENT_PROFILE_SCHEMA_VERSION)problem('future-profile-version',`profile_schema_version futuro (${profileVersion}).`,{table:'settings',id:'profile_schema_version'});
    if(identityVersion>CURRENT_PROFILE_IDENTITY_VERSION)problem('future-identity-version',`profile_identity_schema_version futuro (${identityVersion}).`,{table:'settings',id:PROFILE_IDENTITY_SCHEMA_KEY});
    const legacyVersions=configVersion<CURRENT_ROBOT_CONFIG_VERSION||typeVersion<CURRENT_ROBOT_TYPE_VERSION;
    if(legacyVersions)warning('legacy-schema-version',`La copia usa una versión anterior (${configVersion}/${typeVersion}); se migrará al abrirla.`);

    // P01/P02: when the profile identity schema is active, validate its accounts,
    // verified UID ciphertext contract and short-lived credential proposals.
    if(identityVersion>=CURRENT_PROFILE_IDENTITY_VERSION){
      if(profileVersion<CURRENT_PROFILE_SCHEMA_VERSION)problem('identity-without-b04',`La copia tiene identidad de perfiles sin la migración B04 (${profileVersion}).`,{table:'settings',id:'profile_schema_version'});
      const identityTables=['profiles','trading_accounts'] as const;
      for(const table of identityTables)if(!tables.has(table))problem('missing-table',`Falta la tabla ${table} en la copia.`,{table});
      const profileIds=new Set<string>();
      if(tables.has('profiles')){
        for(const row of db.prepare('SELECT profile_id,name,created_at FROM profiles').all() as Array<Record<string,unknown>>){
          const id=typeof row.profile_id==='string'?row.profile_id:'';
          if(!id||profileIds.has(id))problem('invalid-profile',`El perfil ${id||'(vacío)'} no tiene identificador único.`,{table:'profiles',id:id||undefined});
          else profileIds.add(id);
          if(typeof row.name!=='string'||!row.name.trim())problem('invalid-profile',`El perfil ${id||'(vacío)'} no tiene nombre.`,{table:'profiles',id:id||undefined});
          if(typeof row.created_at!=='string'||!row.created_at.trim())problem('invalid-profile',`El perfil ${id||'(vacío)'} no tiene fecha de creación.`,{table:'profiles',id:id||undefined});
        }
      }
      if(tables.has('trading_accounts')){
        const accountIds=new Set<string>(),scopes=new Set<string>(),environments=new Set<string>();
        for(const row of db.prepare('SELECT account_id,profile_id,environment,ledger_scope,verified_uid_ciphertext,credential_version FROM trading_accounts').all() as Array<Record<string,unknown>>){
          const accountId=typeof row.account_id==='string'?row.account_id:'';
          if(!accountId||accountIds.has(accountId))problem('invalid-trading-account',`La cuenta ${accountId||'(vacía)'} no tiene identificador único.`,{table:'trading_accounts',id:accountId||undefined});
          else accountIds.add(accountId);
          const profileId=typeof row.profile_id==='string'?row.profile_id:'';
          if(!profileIds.has(profileId))problem('orphan-trading-account',`La cuenta ${accountId||'(vacía)'} referencia un perfil ausente.`,{table:'trading_accounts',id:accountId||undefined});
          const environment=typeof row.environment==='string'?row.environment:'';
          if(!['demo','testnet','real'].includes(environment))problem('invalid-trading-account',`La cuenta ${accountId||'(vacía)'} tiene un entorno inválido.`,{table:'trading_accounts',id:accountId||undefined});
          const envKey=`${profileId}|${environment}`;
          if(environments.has(envKey))problem('duplicate-trading-environment',`El perfil ${profileId||'(vacío)'} tiene más de una cuenta ${environment}.`,{table:'trading_accounts',id:accountId||undefined});
          else environments.add(envKey);
          const scope=typeof row.ledger_scope==='string'?row.ledger_scope:'';
          if(!scope||scopes.has(scope))problem('invalid-ledger-scope',`La cuenta ${accountId||'(vacía)'} no tiene un ámbito histórico único.`,{table:'trading_accounts',id:accountId||undefined});
          else scopes.add(scope);
          const version=Number(row.credential_version);
          if(!Number.isInteger(version)||version<0)problem('invalid-credential-version',`La cuenta ${accountId||'(vacía)'} tiene una versión de credencial inválida.`,{table:'trading_accounts',id:accountId||undefined});
          if(row.verified_uid_ciphertext!==null&&row.verified_uid_ciphertext!==undefined&&(typeof row.verified_uid_ciphertext!=='string'||!row.verified_uid_ciphertext.trim())){
            problem('invalid-verified-uid',`La cuenta ${accountId||'(vacía)'} conserva un vínculo UID vacío.`,{table:'trading_accounts',id:accountId||undefined});
          }
        }
      }
      const proposalsValue=readSetting(CREDENTIAL_PROPOSALS_KEY);
      if(proposalsValue!==undefined){
        if(!Array.isArray(proposalsValue))problem('invalid-credential-proposals','Las propuestas de credenciales no son una lista.',{table:'settings',id:CREDENTIAL_PROPOSALS_KEY});
        else{
          const proposalIds=new Set<string>();
          for(const raw of proposalsValue as Array<Record<string,unknown>>){
            const id=typeof raw?.proposalId==='string'?raw.proposalId:'';
            if(!id||proposalIds.has(id))problem('invalid-credential-proposal',`La propuesta ${id||'(vacía)'} no tiene identificador único.`,{table:'settings',id:CREDENTIAL_PROPOSALS_KEY});
            else proposalIds.add(id);
            if(typeof raw?.profileId!=='string'||!profileIds.has(raw.profileId))problem('invalid-credential-proposal',`La propuesta ${id||'(vacía)'} referencia un perfil ausente.`,{table:'settings',id:CREDENTIAL_PROPOSALS_KEY});
            if(typeof raw?.candidateCiphertext!=='string'||!raw.candidateCiphertext.trim())problem('invalid-credential-proposal',`La propuesta ${id||'(vacía)'} no conserva la candidata cifrada.`,{table:'settings',id:CREDENTIAL_PROPOSALS_KEY});
            if(typeof raw?.uidCiphertext!=='string'||!raw.uidCiphertext.trim())problem('invalid-credential-proposal',`La propuesta ${id||'(vacía)'} no conserva la identidad cifrada.`,{table:'settings',id:CREDENTIAL_PROPOSALS_KEY});
            if(typeof raw?.expiresAt!=='number'||!Number.isFinite(raw.expiresAt)||raw.expiresAt<=0)problem('invalid-credential-proposal',`La propuesta ${id||'(vacía)'} no tiene vencimiento válido.`,{table:'settings',id:CREDENTIAL_PROPOSALS_KEY});
          }
        }
      }
    }

    const encryptedProfiles=[...settings.keys()].filter(key=>['credentials','credentials-real','credentials-testnet'].includes(key)).length;
    const legacyCredentials=settings.has('credentials');
    if(legacyCredentials)warning('legacy-credentials-key','La copia conserva la clave heredada de credenciales; se migrará al abrirla.',{table:'settings',id:'credentials'});

    const presetRows=readRows('SELECT id,data FROM robot_presets') as Array<{id:string;data:string}>;
    const botRows=readRows('SELECT id,data FROM bots') as Array<{id:string;data:string}>;
    const botIds=new Set(botRows.map(row=>row.id));
    const presets=new Map<string,RobotPreset>();
    const identities=new Map<string,string>();
    let waitingRepeats=0;
    let presetsWithoutRevision=0;
    for(const row of presetRows){
      const parsed=parseJson('robot_presets',row.id,row.data);
      if(!parsed.ok)continue;
      const preset=parsed.value as RobotPreset;
      presets.set(row.id,preset);
      if(!preset||typeof preset!=='object'||(preset as {id?:unknown}).id!==row.id){
        problem('id-mismatch',`El identificador interno no coincide con la clave en robot_presets (${row.id}).`,{table:'robot_presets',id:row.id});
        continue;
      }
      if(typeof preset.revision!=='number')presetsWithoutRevision++;
      try{
        const identity=presetIdentity(preset.config);
        const previous=identities.get(identity);
        if(previous&&previous!==row.id)problem('duplicate-preset-identity',`La identidad ${identity} aparece en más de un robot (${previous} y ${row.id}).`,{table:'robot_presets',id:row.id});
        else identities.set(identity,row.id);
      }catch{
        problem('invalid-preset-shape',`La configuración del robot ${row.id} no tiene una forma válida.`,{table:'robot_presets',id:row.id});
      }
      if(preset.afterSale){
        waitingRepeats++;
        const positionId=preset.afterSale.positionId;
        if(!positionId||!botIds.has(positionId)){
          problem('orphan-wait',`Espera huérfana en preset ${row.id}: falta la posición vinculada.`,{table:'robot_presets',id:row.id});
        }
      }
      if(preset.afterSaleExternal){
        const external=preset.afterSaleExternal as {buyOrderId?:unknown;exitOrderId?:unknown};
        const validId=(value:unknown)=>Number.isInteger(value)&&(value as number)>0;
        if(!validId(external.buyOrderId)||!validId(external.exitOrderId)){
          problem('invalid-external-source',`La venta observada del robot ${row.id} no tiene identificadores válidos.`,{table:'robot_presets',id:row.id});
        }
      }
      if(preset.afterSalePositionId&&!botIds.has(preset.afterSalePositionId)){
        warning('missing-after-sale-source',`El robot ${row.id} conserva una compra manual vinculada que ya no está en la copia.`,{table:'robot_presets',id:row.id});
      }
    }
    if(presetsWithoutRevision)warning('legacy-preset-without-revision',`${presetsWithoutRevision} configuración(es) heredada(s) sin revisión explícita.`);

    const bots=new Map<string,Record<string,unknown>>();
    let botsWithDeletedPreset=0;
    const entryOrderOwners=new Map<string,string>();
    const exitOrderOwners=new Map<string,string>();
    for(const row of botRows){
      const parsed=parseJson('bots',row.id,row.data);
      if(!parsed.ok)continue;
      const bot=parsed.value as Record<string,unknown>&{id?:string;presetId?:string;environment?:string;config?:{symbol?:string};entryOrder?:{orderId?:number};exitOrder?:{orderId?:number}};
      bots.set(row.id,bot);
      if(!bot||typeof bot!=='object'||bot.id!==row.id){
        problem('id-mismatch',`El identificador interno no coincide con la clave en bots (${row.id}).`,{table:'bots',id:row.id});
        continue;
      }
      const scope=`${bot.environment??''}|${bot.config?.symbol??''}`;
      if(bot.entryOrder?.orderId!==undefined){
        const key=`${scope}|${bot.entryOrder.orderId}`;
        const previous=entryOrderOwners.get(key);
        if(previous&&previous!==row.id)problem('duplicate-entry-order',`La orden de entrada ${bot.entryOrder.orderId} aparece en más de una posición.`,{table:'bots',id:row.id});
        else entryOrderOwners.set(key,row.id);
      }
      if(bot.exitOrder?.orderId!==undefined){
        const key=`${scope}|${bot.exitOrder.orderId}`;
        const previous=exitOrderOwners.get(key);
        if(previous&&previous!==row.id)problem('duplicate-exit-order',`La orden de salida ${bot.exitOrder.orderId} aparece en más de una posición.`,{table:'bots',id:row.id});
        else exitOrderOwners.set(key,row.id);
      }
      if(bot.presetId&&!presets.has(bot.presetId)){
        botsWithDeletedPreset++;
        try{
          if(isActiveRun(bot as never))warning('active-bot-without-preset',`La ejecución activa ${row.id} conserva una configuración eliminada o ausente.`,{table:'bots',id:row.id});
        }catch{/* Shape problems are already reported as invalid JSON above. */}
      }
    }
    if(botsWithDeletedPreset)warning('deleted-preset-history',`${botsWithDeletedPreset} ejecución(es) histórica(s) conservan una configuración eliminada legalmente.`);

    for(const row of readRows('SELECT bot_id,data FROM trades') as Array<{bot_id:string;data:string}>){
      const parsed=parseJson('trades',row.bot_id,row.data);
      if(!parsed.ok)continue;
      const trade=parsed.value as {id?:string};
      if(!trade||trade.id!==row.bot_id)problem('id-mismatch',`El identificador interno no coincide con la clave en trades (${row.bot_id}).`,{table:'trades',id:row.bot_id});
      else if(!botIds.has(row.bot_id))problem('orphan-trade',`El resultado ${row.bot_id} no tiene su ejecución en la copia.`,{table:'trades',id:row.bot_id});
    }

    const orderOwners=new Set<string>();
    for(const row of readRows('SELECT environment,client_id,data FROM orders') as Array<{environment:string;client_id:string;data:string}>){
      const id=`${row.environment}|${row.client_id}`;
      if(orderOwners.has(id))problem('duplicate-order',`La orden ${row.client_id} aparece duplicada en ${row.environment}.`,{table:'orders',id});
      orderOwners.add(id);
      const parsed=parseJson('orders',id,row.data);
      if(!parsed.ok)continue;
      const order=parsed.value as {clientOrderId?:string};
      if(!order||order.clientOrderId!==row.client_id)problem('id-mismatch',`El identificador interno no coincide con la clave en orders (${id}).`,{table:'orders',id});
    }
    for(const row of readRows('SELECT environment,symbol,trade_id,data FROM fills') as Array<{environment:string;symbol:string;trade_id:number;data:string}>){
      const id=`${row.environment}|${row.symbol}|${row.trade_id}`;
      const parsed=parseJson('fills',id,row.data);
      if(!parsed.ok)continue;
      const fill=parsed.value as {id?:number;orderId?:number};
      if(!fill||Number(fill.id)!==Number(row.trade_id)||typeof fill.orderId!=='number'){
        problem('id-mismatch',`La ejecución interna no coincide con la clave en fills (${id}).`,{table:'fills',id});
      }
    }

    const queueValue=readSetting('activation-queue');
    const queue=Array.isArray(queueValue)?queueValue as Array<Record<string,unknown>>:[];
    if(queueValue!==undefined&&!Array.isArray(queueValue))problem('invalid-queue-shape','La cola de activaciones de la copia no es una lista.',{table:'settings',id:'activation-queue'});
    const queueIds=new Set<string>();
    const pendingByPreset=new Map<string,string>();
    let pendingQueue=0;
    let finishedQueueJobs=0;
    for(const job of queue){
      const jobId=typeof job.id==='string'?job.id:'';
      if(!jobId||typeof job.presetId!=='string'){
        problem('invalid-queue-job','Un trabajo de la cola no tiene identificador o robot válido.',{table:'settings',id:'activation-queue'});
        continue;
      }
      if(queueIds.has(jobId))problem('duplicate-queue-job',`El trabajo de activación ${jobId} aparece duplicado en la cola.`,{table:'settings',id:jobId});
      queueIds.add(jobId);
      const pending=job.status==='queued'||job.status==='running';
      if(pending){
        pendingQueue++;
        if(!presets.has(job.presetId))problem('queue-preset-missing',`El trabajo pendiente ${jobId} pertenece a una configuración ausente.`,{table:'settings',id:jobId});
        const previous=pendingByPreset.get(job.presetId);
        if(previous)problem('duplicate-pending-preset',`El robot ${job.presetId} tiene más de un trabajo pendiente (${previous} y ${jobId}).`,{table:'settings',id:jobId});
        else pendingByPreset.set(job.presetId,jobId);
      }else finishedQueueJobs++;
    }
    const finishedJobsBeyondRetention=Math.max(0,finishedQueueJobs-50);
    if(finishedJobsBeyondRetention)warning('finished-jobs-beyond-retention',`La cola conserva ${finishedJobsBeyondRetention} trabajo(s) terminado(s) por sobre la retención breve.`);

    let loopStartReservations=0;
    for(const preset of presets.values()){
      if(!preset.loopStartingActivationId)continue;
      loopStartReservations++;
      if(botIds.has(preset.loopStartingActivationId)||queueIds.has(preset.loopStartingActivationId))continue;
      warning('stale-loop-start-reservation',`La reserva de primer ciclo ${preset.loopStartingActivationId} ya no tiene trabajo ni ejecución en la copia.`,{table:'robot_presets',id:preset.id});
    }

    const operationRows=readRows('SELECT id,digest,receipt FROM activation_operations') as Array<{id:string;digest:string;receipt:string}>;
    const receiptActivations=new Map<string,string>();
    let acceptedReceipts=0;
    let expiredReceipts=0;
    for(const row of operationRows){
      const parsed=parseJson('activation_operations',row.id,row.receipt);
      if(!parsed.ok)continue;
      const receipt=parsed.value as ActivationReceipt&{createdAt?:string};
      if(!receipt||receipt.operationId!==row.id){
        problem('id-mismatch',`El identificador interno no coincide con la clave en activation_operations (${row.id}).`,{table:'activation_operations',id:row.id});
        continue;
      }
      if(row.digest==='closed'||row.digest==='retired')continue;
      const createdAt=Date.parse(receipt.createdAt??'');
      if(Number.isFinite(createdAt)&&readNow-createdAt>RETIRED_RECEIPT_MS){
        expiredReceipts++;
        warning('receipt-expired',`El recibo ${row.id} venció su retención y se retirará en la próxima activación.`,{table:'activation_operations',id:row.id});
      }
      for(const item of receipt.rows??[]){
        if(!item.activationId)continue;
        const previous=receiptActivations.get(item.activationId);
        if(previous&&previous!==row.id)problem('duplicate-receipt-activation',`La activación ${item.activationId} aparece en más de un recibo.`,{table:'activation_operations',id:row.id});
        else receiptActivations.set(item.activationId,row.id);
        if(item.state==='checking'){
          warning('receipt-checking-interrupted',`El recibo ${row.id} quedó en preparación interrumpida antes de aceptar su activación.`,{table:'activation_operations',id:row.id});
          continue;
        }
        acceptedReceipts++;
        const preset=presets.get(item.presetId);
        const known=queueIds.has(item.activationId)||botIds.has(item.activationId)||preset?.afterSale?.activationId===item.activationId;
        if(!known)warning('receipt-job-retired',`El recibo ${row.id} aceptó la activación ${item.activationId}, cuyo trabajo breve ya salió de la retención.`,{table:'activation_operations',id:row.id});
        if(item.state==='waitingSale'&&preset&&preset.afterSale?.activationId!==item.activationId&&!botIds.has(item.activationId)){
          warning('receipt-wait-cleared',`El recibo ${row.id} esperaba una venta que ya no figura como espera del robot.`,{table:'activation_operations',id:row.id});
        }
      }
    }
    if(expiredReceipts&&!warnings.some(item=>item.code==='receipt-expired'))warning('receipt-expired',`${expiredReceipts} recibo(s) vencieron su retención.`);

    // Custody inventory (M47): envelope headers and material kinds only.
    const custodyInventory:BackupCustodyInventory={...emptyCustodyInventory(),complete:true};
    try{
      const encryptedValues:string[]=[];
      const collect=(value:unknown)=>{
        if(typeof value==='string'&&value.trim())encryptedValues.push(value);
      };
      for(const key of ['credentials','credentials-real','credentials-testnet']){
        const parsed=readSetting(key);
        collect(parsed);
        if(typeof parsed==='string'&&parsed.trim())custodyInventory.credentials++;
      }
      for(const key of ['telegram-price-alerts','telegram-pairing-challenge']){
        const parsed=readSetting(key) as {destination?:unknown}|undefined;
        if(parsed&&typeof parsed==='object'&&typeof parsed.destination==='string'&&parsed.destination.trim()){
          custodyInventory.telegramEnvelopes++;
          collect(parsed.destination);
        }
      }
      const custodyProposals=readSetting(CREDENTIAL_PROPOSALS_KEY);
      if(Array.isArray(custodyProposals)){
        for(const proposal of custodyProposals as Array<Record<string,unknown>>){
          for(const field of ['candidateCiphertext','uidCiphertext']){
            const sealed=proposal?.[field];
            if(typeof sealed==='string'&&sealed.trim()){custodyInventory.proposalEnvelopes++;collect(sealed);}
          }
        }
      }
      if(tables.has('trading_accounts')){
        try{
          for(const row of db.prepare('SELECT verified_uid_ciphertext FROM trading_accounts WHERE verified_uid_ciphertext IS NOT NULL').all() as Array<{verified_uid_ciphertext:unknown}>){
            if(typeof row.verified_uid_ciphertext==='string'&&row.verified_uid_ciphertext.trim()){
              custodyInventory.verifiedUids++;
              collect(row.verified_uid_ciphertext);
            }
          }
        }catch{/* The identity block above already reports schema problems. */}
      }
      if(tables.has('profiles')){
        try{
          custodyInventory.profileIds=(db.prepare('SELECT profile_id FROM profiles').all() as Array<{profile_id:unknown}>)
            .map(row=>row.profile_id).filter((id):id is string=>typeof id==='string'&&!!id.trim());
        }catch{/* Profile shape problems are reported by the identity block. */}
      }
      custodyInventory.keyVersions=collectEnvelopeVersions(encryptedValues);
      custodyInventory.externalEnvelopes=encryptedValues.filter(value=>value.startsWith('ext1:')).length;
      custodyInventory.legacyUnversioned=encryptedValues.filter(value=>envelopeVersion(value)===undefined&&!value.startsWith('ext1:')).length;
      custodyInventory.requiresVaultKey=encryptedValues.length>0;
      custodyInventory.telegramOnly=custodyInventory.credentials===0&&custodyInventory.telegramEnvelopes>0;
    }catch{/* Inventory is advisory; verification problems above remain authoritative. */}

    const logicalUnavailable=missingTables.length>0;
    return {
      ok:problems.length===0&&quickCheck==='ok',
      quickCheck,
      configVersion,typeVersion,
      integrity:quickCheck==='ok'?'ok':'failed',
      versions:{config:configVersion,type:typeVersion,currentConfig:CURRENT_ROBOT_CONFIG_VERSION,currentType:CURRENT_ROBOT_TYPE_VERSION,future,legacy:legacyVersions},
      logical:logicalUnavailable?'unavailable':problems.length?'failed':'ok',
      counts:{
        presets:presetRows.length,bots:botIds.size,trades:countTable('trades'),operations:countTable('activation_operations'),
        encryptedProfiles,waitingRepeats,pendingQueue,finishedQueueJobs,loopStartReservations,
        receipts:operationRows.length,acceptedReceipts,
      },
      problems,warnings,
      legacy:{presetsWithoutRevision,botsWithDeletedPreset,finishedJobsBeyondRetention,expiredReceipts,legacyCredentials},
      issues:problems.map(item=>item.message),
      custodyInventory,
    };
  }catch{
    return emptyReport('unreadable-copy','La copia no se pudo verificar en modo de solo lectura.');
  }finally{db.close();}
}

/**
 * Batch manifest recorded at capture time (M49 point 2). The external backup
 * captures `access.sqlite`, then each profile's `spot.sqlite` and encrypted
 * keyring separately, so the copies can drift apart when a profile is created
 * or a key rotated mid-capture. The manifest pins, per profile, only
 * non-secret facts: referenced key versions, the active version, schema
 * versions and row counts of the captured copies. It never contains key
 * material, routes or credentials.
 */
export interface BackupBatchManifestEntry {
  profileId: string;
  keyVersions: number[];
  activeKeyVersion?: number;
  schema?: { config?: number; type?: number; profile?: number; identity?: number };
  counts?: { presets?: number; bots?: number; trades?: number; pendingQueue?: number; finishedQueueJobs?: number };
}

export interface BackupBatchManifest {
  version: 1;
  capturedAt: string;
  profiles: BackupBatchManifestEntry[];
}

export interface BatchManifestComparison {
  ok: boolean;
  problems: Array<{ code: string; message: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function manifestEntry(value: unknown): BackupBatchManifestEntry | undefined {
  if (!isRecord(value) || typeof value.profileId !== 'string' || !value.profileId) return undefined;
  if (!Array.isArray(value.keyVersions) || !value.keyVersions.every(version => Number.isInteger(version) && (version as number) > 0)) return undefined;
  const entry: BackupBatchManifestEntry = { profileId: value.profileId, keyVersions: [...new Set(value.keyVersions as number[])].sort((a, b) => a - b) };
  if (Number.isInteger(value.activeKeyVersion) && (value.activeKeyVersion as number) > 0) entry.activeKeyVersion = value.activeKeyVersion as number;
  if (isRecord(value.schema)) {
    const schema: NonNullable<BackupBatchManifestEntry['schema']> = {};
    for (const key of ['config', 'type', 'profile', 'identity'] as const) {
      if (Number.isInteger(value.schema[key])) schema[key] = value.schema[key] as number;
    }
    if (Object.keys(schema).length) entry.schema = schema;
  }
  if (isRecord(value.counts)) {
    const counts: NonNullable<BackupBatchManifestEntry['counts']> = {};
    for (const key of ['presets', 'bots', 'trades', 'pendingQueue', 'finishedQueueJobs'] as const) {
      if (Number.isInteger(value.counts[key]) && (value.counts[key] as number) >= 0) counts[key] = value.counts[key] as number;
    }
    if (Object.keys(counts).length) entry.counts = counts;
  }
  return entry;
}

/** Parses an untrusted manifest document; returns undefined when the shape is not a batch manifest. */
export function parseBackupBatchManifest(value: unknown): BackupBatchManifest | undefined {
  if (!isRecord(value) || value.version !== 1 || typeof value.capturedAt !== 'string' || !Array.isArray(value.profiles)) return undefined;
  const profiles = value.profiles.flatMap(entry => {
    const parsed = manifestEntry(entry);
    return parsed ? [parsed] : [];
  });
  if (profiles.length !== value.profiles.length || !profiles.length) return undefined;
  return { version: 1, capturedAt: value.capturedAt, profiles };
}

/**
 * Checks one verified copy against its capture manifest. Every key version
 * the copy actually references must be present in the manifest entry, the
 * recorded schema versions must match, and recorded counts must match the
 * copy — otherwise the batch was captured incoherently (concurrent profile
 * creation or key rotation) and must not be treated as the good reference.
 */
export function compareBatchManifest(manifest: unknown, report: BackupVerificationReport): BatchManifestComparison {
  const parsed = parseBackupBatchManifest(manifest);
  if (!parsed) return { ok: false, problems: [{ code: 'manifest-invalid', message: 'El manifiesto del lote no tiene la forma esperada.' }] };
  const inventory = report.custodyInventory;
  const candidateIds = inventory.profileIds;
  let entry: BackupBatchManifestEntry | undefined;
  if (candidateIds.length === 1) entry = parsed.profiles.find(item => item.profileId === candidateIds[0]);
  if (!entry) entry = parsed.profiles.find(item => candidateIds.includes(item.profileId));
  if (!entry && parsed.profiles.length === 1 && candidateIds.length <= 1) entry = parsed.profiles[0];
  if (!entry) {
    return { ok: false, problems: [{ code: 'manifest-profile-missing', message: 'El manifiesto del lote no contiene el perfil de esta copia.' }] };
  }
  const problems: Array<{ code: string; message: string }> = [];
  for (const version of inventory.keyVersions) {
    if (!entry.keyVersions.includes(version)) {
      problems.push({ code: 'manifest-key-version-missing', message: `La versión de clave ${version} referenciada por la copia no consta en el manifiesto del lote.` });
    }
  }
  if (entry.activeKeyVersion !== undefined && !entry.keyVersions.includes(entry.activeKeyVersion)) {
    problems.push({ code: 'manifest-active-key-missing', message: 'La versión activa registrada no consta entre las versiones del manifiesto.' });
  }
  if (entry.schema?.config !== undefined && entry.schema.config !== report.configVersion) {
    problems.push({ code: 'manifest-schema-mismatch', message: 'La versión de configuración del manifiesto no coincide con la copia.' });
  }
  if (entry.schema?.type !== undefined && entry.schema.type !== report.typeVersion) {
    problems.push({ code: 'manifest-schema-mismatch', message: 'La versión de tipos del manifiesto no coincide con la copia.' });
  }
  if (entry.counts) {
    const expected: Record<string, number> = {
      presets: report.counts.presets, bots: report.counts.bots, trades: report.counts.trades,
      pendingQueue: report.counts.pendingQueue, finishedQueueJobs: report.counts.finishedQueueJobs,
    };
    for (const [key, actual] of Object.entries(expected)) {
      const recorded = entry.counts[key as keyof NonNullable<BackupBatchManifestEntry['counts']>];
      if (recorded !== undefined && recorded !== actual) {
        problems.push({ code: 'manifest-counts-mismatch', message: `El recuento ${key} del manifiesto (${recorded}) no coincide con la copia (${actual}).` });
      }
    }
  }
  return { ok: problems.length === 0, problems };
}
