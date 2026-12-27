import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runSimulatedTransferRehearsal } from '../server/profile-transfer-rehearsal.ts';

const args=process.argv.slice(2);
let output=resolve('.logs/profile-transfer-rehearsal.json');
for(let index=0;index<args.length;index++){
  const arg=args[index];
  if(arg==='--out'){output=resolve(args[++index]??'');continue;}
  if(arg.startsWith('--')){console.error(`Opción desconocida: ${arg}`);process.exit(2);}
}
try{
  const report=await runSimulatedTransferRehearsal();
  await mkdir(dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify(report,null,2)+'\n','utf8');
  console.log(JSON.stringify({ok:report.ok,steps:report.steps.map(step=>step.ok),rejections:report.rejections.map(item=>({case:item.case,rejected:item.rejected,code:item.code})),rollbacks:report.rollbacks,report:output}));
  process.exit(report.ok?0:1);
}catch(error){
  console.error(error instanceof Error?error.message:String(error));
  process.exit(1);
}
