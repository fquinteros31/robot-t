import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { revokeRestoredAccessSessions } from '../server/auth.ts';
import { verifyEncryptedProfiles } from '../server/backup-restore.ts';
import { Binance } from '../server/binance.ts';
import { entriesPaused, setEntryPause } from '../server/entry-pause.ts';
import { canonicalUid } from '../server/profile-identity.ts';
import { prepareSourceForTransfer, exportProfileTransfer, decryptProfileTransfer, importProfileTransfer } from '../server/profile-transfer.ts';
import { Vault } from '../server/security.ts';
import { checkSpotAccess } from '../server/spot-access.ts';
import { Store } from '../server/store.ts';
import { VPS_DATA, VPS_KEYS } from '../server/vps.ts';

process.umask(0o077);
const [operation,...args]=process.argv.slice(2);
class OperatorError extends Error {}
const refuse=message=>{throw new OperatorError(message);};
function transport(key){
  if(key.length!==32)refuse('Clave de traslado inválida.');
  return new Vault('',{scope:'profile-transfer-v1',allowCreate:false,keyProvider:{
    load:()=>({active:1,versions:[{version:1,key,createdAt:new Date(0).toISOString()}]}),
    save:()=>refuse('No se permite rotar la clave de traslado.'),
  }});
}
function privatePath(path,dir=false){
  const stat=lstatSync(path);
  if(!(dir?stat.isDirectory():stat.isFile())||stat.uid!==process.getuid()||(stat.mode&0o077))refuse('Revisa el propietario y los permisos de los archivos privados.');
  return path;
}
async function exportFromPc(directory,bundle,keyPath){
  const source=join(directory,'spot.sqlite');
  if(!lstatSync(source).isFile()||existsSync(bundle)||existsSync(keyPath))refuse('Revisa las rutas de origen y destino.');
  const store=new Store(source);
  try{
    if(!store.usesProfileIdentity()||!entriesPaused(store))refuse('Primero migra la identidad y pausa las entradas en el panel.');
    if(store.get('credentials'))refuse('Migra las credenciales antiguas antes de trasladar el perfil.');
    const vault=new Vault(directory,{allowCreate:false});
    await prepareSourceForTransfer(store,{stopEngine:()=>{}});
    const key=randomBytes(32);
    const cipher=transport(key);
    const result=exportProfileTransfer(store,{cipher,unsealText:value=>vault.decryptText(value)});
    const payload=decryptProfileTransfer(result.package,cipher);
    const excluded=result.summary.excluded;
    if(excluded.unattributedBots||excluded.proposals||excluded.pendingApprovals||result.summary.sourceOperating)refuse('Resuelve primero los robots sin atribuir, las aprobaciones o las operaciones pendientes.');
    for(const {environment,credentialVersion,verifiedUid,ledgerScope} of payload.accounts){
      if(environment==='demo'||verifiedUid)continue;
      const history=[payload.data.bots,payload.data.orders,payload.data.fills,payload.data.buyReports]
        .some(rows=>rows.some(row=>row.environment===environment))||
        Object.values(payload.data.manual).some(rows=>rows.some(row=>row.scope===ledgerScope));
      if(history||credentialVersion||store.get('credentials-'+environment))refuse('Vuelve a verificar la identidad en el PC.');
    }
    writeFileSync(keyPath,key,{flag:'wx',mode:0o600});
    writeFileSync(bundle,result.package,{flag:'wx',mode:0o600});
    console.log('Origen pausado. Traslada la clave por separado.',result.summary.counts);
  }finally{store.close();}
}
async function importToVps(bundle,keyPath,credentialsPath){
  const target=join(VPS_DATA,'spot.sqlite');
  if(['','-wal','-shm','-journal'].some(suffix=>existsSync(target+suffix))||existsSync(join(VPS_DATA,'access.sqlite')))refuse('Solo se importa antes del primer arranque en un destino vacío.');
  const cipher=transport(readFileSync(privatePath(keyPath)));
  const text=readFileSync(privatePath(bundle),'utf8');
  const payload=decryptProfileTransfer(text,cipher);
  const field=z.string().regex(/^[A-Za-z0-9]{16,256}$/);
  const keys=z.object({apiKey:field,apiSecret:field}).strict().optional();
  const input=z.object({real:keys,testnet:keys}).strict().parse(JSON.parse(readFileSync(privatePath(credentialsPath),'utf8')));
  const destinationUids={};
  for(const {environment,verifiedUid} of payload.accounts){
    if(environment==='demo'||!verifiedUid)continue;
    if(!['real','testnet'].includes(environment)||!input[environment])refuse('Faltan datos para verificar la cuenta de destino.');
    const gateway=new Binance({...input[environment],environment},undefined,undefined,{keyPolicy:'vps-real-strict'});
    destinationUids[environment]=canonicalUid((await checkSpotAccess(gateway)).uid);
  }
  const temp=mkdtempSync(join(VPS_DATA,'.import-'));
  const path=join(temp,'spot.sqlite');
  const store=new Store(path);
  try{
    const vault=new Vault(VPS_KEYS);
    const result=importProfileTransfer(store,text,{cipher,destinationUids,sealText:value=>vault.encryptText(value)});
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');
    if(Object.values(store.db.prepare('PRAGMA quick_check').get())[0]!=='ok')refuse('Revisa la integridad del destino.');
    console.log('Conteos de importación',result.summary.counts);
  }finally{store.close();}
  linkSync(path,target);
  unlinkSync(path);
  rmdirSync(temp);
  console.log('Perfil importado y pausado. Vuelve a vincular Binance y Telegram desde el panel.');
}
function prepareRestore(){
  const access=privatePath(join(VPS_DATA,'access.sqlite'));
  const {profiles,revoked}=revokeRestoredAccessSessions(access);
  const db=new DatabaseSync(access,{readOnly:true});
  try{
    for(const {profile_id:id} of db.prepare('SELECT profile_id FROM profiles').all()){
      if(id!=='personal'&&!/^[a-f0-9-]{36}$/.test(id))refuse('Identificador inválido.');
      const sub=id==='personal'?'':join('profiles',id);
      const keys=privatePath(join(VPS_KEYS,sub),true);
      privatePath(join(keys,'master-keys.json'));
      const file=privatePath(join(VPS_DATA,sub,'spot.sqlite'));
      verifyEncryptedProfiles(file,keys,id==='personal'?undefined:id);
      const store=new Store(file);
      try{
        if(!store.usesProfileIdentity()||Object.values(store.db.prepare('PRAGMA quick_check').get())[0]!=='ok')refuse('La copia requiere revisión.');
        store.remove('vps-live-policy');
        setEntryPause(store,true,{by:'restore',reason:'Restauración pendiente de conciliación.'});
      }finally{store.close();}
    }
  }finally{db.close();}
  console.log('Sesiones revocadas y entradas pausadas. Concilia las posiciones antes de iniciar.',{profiles,revoked});
}
const port=createServer(socket=>socket.destroy());
try{
  if(args.pop()!=='--offline')refuse('Detén el servicio y usa --offline.');
  await new Promise((resolve,reject)=>port.once('error',reject).listen(4002,'127.0.0.1',resolve));
  if(operation==='export'&&args.length===3)await exportFromPc(...args);
  else{
    if(process.platform!=='linux'||!process.getuid?.())refuse('Se requiere el usuario del servicio Linux.');
    privatePath(VPS_DATA,true);
    privatePath(VPS_KEYS,true);
    if(operation==='import'&&args.length===3)await importToVps(...args);
    else if(operation==='prepare-restore'&&!args.length)prepareRestore();
    else refuse('Consulta el uso en docs/PLAN_VPS.md.');
  }
}catch(error){
  console.error(error instanceof OperatorError?error.message:'Traslado detenido. Revisa el modo offline, las rutas privadas, las cuentas y los permisos.',error?.code??'');
  process.exitCode=1;
}finally{port.close();}
