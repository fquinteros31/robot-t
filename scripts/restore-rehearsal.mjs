import { rehearseRestore, restoreRehearsalExitCode, verifyEncryptedProfiles } from '../server/backup-restore.ts';

// Offline restore rehearsal. It never starts engines, orders or the service.
// Exit codes (see restoreRehearsalExitCode in server/backup-restore.ts):
// 0 verified (incl. key when --key-dir is given), 2 verified with key pending,
// 3 invalid origin/destination, 4 copy failed verification, 5 wrong key,
// 6 lost custody access, 7 temporary custody unavailability (retry later).
// With a local --key-dir, 6 means no keyring was provided at that path; 7 is
// produced by asynchronous/external custody checks (see rehearseRestore).
const args=process.argv.slice(2);
const positional=[];
const options={};
for(let index=0;index<args.length;index++){
  const arg=args[index];
  if(arg==='--key-dir'||arg==='--record'){
    const value=args[++index];
    if(value===undefined){console.error(JSON.stringify({ok:false,code:'invalid-arguments',message:`Falta el valor de ${arg}.`}));process.exit(3);}
    options[arg==='--key-dir'?'keyDir':'recordPath']=value;
  }else if(arg.startsWith('--')){console.error(JSON.stringify({ok:false,code:'invalid-arguments',message:`Opción no reconocida: ${arg}.`}));process.exit(3);}
  else positional.push(arg);
}
const [source,destination]=positional;
if(!source||!destination||positional.length!==2){
  console.error(JSON.stringify({ok:false,code:'invalid-arguments',message:'Uso: node --import tsx scripts/restore-rehearsal.mjs <copia.sqlite> <destino.sqlite> [--key-dir <carpeta>] [--record <ruta-json>]'}));
  process.exit(3);
}
const report=await rehearseRestore({
  source,destination,recordPath:options.recordPath,
  ...(options.keyDir?{verifyKey:rehearsalPath=>verifyEncryptedProfiles(rehearsalPath,options.keyDir)}:{}),
});
console.log(JSON.stringify(report,null,2));
process.exit(restoreRehearsalExitCode(report));
