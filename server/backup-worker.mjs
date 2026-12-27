import {workerData, parentPort} from 'node:worker_threads';
import {DatabaseSync,backup} from 'node:sqlite';

// Run disk-heavy checks outside the trading event loop.
const {source,temp,cancel}=workerData;
const CURRENT_CONFIG=2,CURRENT_TYPE=1;
function check(){
  if(Atomics.load(cancel,0))throw new Error('paused');
}
function verifyLogical(db){
  const problems=[];
  const counts={presets:0,bots:0,trades:0,operations:0,encryptedProfiles:0,waitingRepeats:0,pendingQueue:0};
  const problem=(code,message,table,id)=>problems.push({code,message,...(table?{table}:{}),...(id?{id}:{})});
  const rows=sql=>{try{return db.prepare(sql).all();}catch{problem('missing-table',`No se pudo leer una tabla necesaria al verificar la copia.`);return [];}};
  const parse=(table,id,raw)=>{try{return JSON.parse(String(raw));}catch{problem('invalid-json',`JSON inválido en ${table} (${id}).`,table,id);return undefined;}};
  const presets=rows('SELECT id,data FROM robot_presets');
  const bots=rows('SELECT id,data FROM bots');
  counts.presets=presets.length;
  counts.bots=bots.length;
  const botIds=new Set(bots.map(row=>row.id));
  const presetIds=new Set();
  for(const row of presets){
    const preset=parse('robot_presets',row.id,row.data);
    if(!preset)continue;
    presetIds.add(row.id);
    if(preset.id!==row.id)problem('id-mismatch',`El identificador interno no coincide con la clave en robot_presets (${row.id}).`,'robot_presets',row.id);
    if(preset.afterSale){
      counts.waitingRepeats++;
      if(!botIds.has(preset.afterSale.positionId))problem('orphan-wait',`Espera huérfana en preset ${row.id}.`,'robot_presets',row.id);
    }
  }
  for(const row of bots){
    const bot=parse('bots',row.id,row.data);
    if(bot&&bot.id!==row.id)problem('id-mismatch',`El identificador interno no coincide con la clave en bots (${row.id}).`,'bots',row.id);
  }
  try{counts.trades=Number(db.prepare('SELECT COUNT(*) AS n FROM trades').get().n);}catch{problem('missing-table','Falta la tabla trades en la copia.','trades');}
  let settings=new Map();
  try{settings=new Map(rows('SELECT key,value FROM settings').map(row=>[row.key,row.value]));}catch{/* reported by rows() */}
  const setting=key=>{
    if(!settings.has(key))return undefined;
    try{return JSON.parse(String(settings.get(key)));}catch{problem('invalid-json',`JSON inválido en settings (${key}).`,'settings',key);return undefined;}
  };
  const configVersion=Number(setting('robot_config_version')??0);
  const typeVersion=Number(setting('robot_type_version')??0);
  if(configVersion>CURRENT_CONFIG)problem('future-config-version',`robot_config_version futuro (${configVersion}).`,'settings','robot_config_version');
  if(typeVersion>CURRENT_TYPE)problem('future-type-version',`robot_type_version futuro (${typeVersion}).`,'settings','robot_type_version');
  counts.encryptedProfiles=[...settings.keys()].filter(key=>['credentials','credentials-real','credentials-testnet'].includes(key)).length;
  const queue=setting('activation-queue');
  if(Array.isArray(queue)){
    const ids=new Set(),pendingByPreset=new Map();
    for(const job of queue){
      if(!job||typeof job.id!=='string'||typeof job.presetId!=='string'){problem('invalid-queue-job','Un trabajo de la cola no tiene identificador o robot válido.','settings','activation-queue');continue;}
      if(ids.has(job.id))problem('duplicate-queue-job',`El trabajo de activación ${job.id} aparece duplicado en la cola.`,'settings',job.id);
      ids.add(job.id);
      if(job.status==='queued'||job.status==='running'){
        counts.pendingQueue++;
        if(!presetIds.has(job.presetId))problem('queue-preset-missing',`El trabajo pendiente ${job.id} pertenece a una configuración ausente.`,'settings',job.id);
        if(pendingByPreset.has(job.presetId))problem('duplicate-pending-preset',`El robot ${job.presetId} tiene más de un trabajo pendiente.`,'settings',job.id);
        else pendingByPreset.set(job.presetId,job.id);
      }
    }
  }else if(queue!==undefined)problem('invalid-queue-shape','La cola de activaciones de la copia no es una lista.','settings','activation-queue');
  const operations=rows('SELECT id,digest,receipt FROM activation_operations');
  counts.operations=operations.length;
  const receiptActivations=new Map();
  for(const row of operations){
    const receipt=parse('activation_operations',row.id,row.receipt);
    if(!receipt)continue;
    if(receipt.operationId!==row.id){problem('id-mismatch',`El identificador interno no coincide con la clave en activation_operations (${row.id}).`,'activation_operations',row.id);continue;}
    if(row.digest==='closed'||row.digest==='retired')continue;
    for(const item of receipt.rows??[]){
      if(!item.activationId)continue;
      if(receiptActivations.has(item.activationId)&&receiptActivations.get(item.activationId)!==row.id)problem('duplicate-receipt-activation',`La activación ${item.activationId} aparece en más de un recibo.`,'activation_operations',row.id);
      receiptActivations.set(item.activationId,row.id);
    }
  }
  return {quickCheck:'ok',counts,logicalOk:problems.length===0,problems};
}
async function run(){
  check();
  const db=new DatabaseSync(source,{readOnly:true});
  try{
    // Pin a consistent read snapshot even when the engine is writing to the WAL.
    db.exec('BEGIN');
    db.prepare('SELECT 1 FROM bots LIMIT 1').get();
    await backup(db,temp,{rate:128,progress:check});
  }finally{db.close();}
  check();
  const copy=new DatabaseSync(temp);
  let verification;
  try{
    copy.exec('PRAGMA journal_mode=DELETE');
    const rows=copy.prepare('PRAGMA quick_check').all();
    if(rows.length!==1||rows[0].quick_check!=='ok')throw new Error('integrity');
    for(const table of ['bots','robot_presets','orders','settings']){
      copy.prepare('SELECT 1 FROM '+table+' LIMIT 1').get();
    }
    verification=verifyLogical(copy);
  }finally{copy.close();}
  check();
  // PASSIVE never waits for other SQLite readers or writers.
  const maintenance=new DatabaseSync(source);
  try{
    const checkpoint=maintenance.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
    return {checkpoint,verification};
  }finally{maintenance.close();}
}
try{const result=await run();parentPort.postMessage({checkpoint:result.checkpoint,verification:result.verification});}
catch(error){parentPort.postMessage({error:error.message==='paused'?'paused':'failed'});}
