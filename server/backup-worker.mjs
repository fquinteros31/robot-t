import {workerData, parentPort} from 'node:worker_threads';
import {DatabaseSync,backup} from 'node:sqlite';

// Run disk-heavy checks outside the trading event loop.
const {source,temp,cancel}=workerData;
function check(){
  if(Atomics.load(cancel,0))throw new Error('paused');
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
  try{
    copy.exec('PRAGMA journal_mode=DELETE');
    const rows=copy.prepare('PRAGMA quick_check').all();
    if(rows.length!==1||rows[0].quick_check!=='ok')throw new Error('integrity');
    for(const table of ['bots','robot_presets','orders','settings']){
      copy.prepare('SELECT 1 FROM '+table+' LIMIT 1').get();
    }
  }finally{copy.close();}
  check();
  // PASSIVE never waits for other SQLite readers or writers.
  const maintenance=new DatabaseSync(source);
  try{return maintenance.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();}
  finally{maintenance.close();}
}
try{parentPort.postMessage({checkpoint:await run()});}
catch(error){parentPort.postMessage({error:error.message==='paused'?'paused':'failed'});}
