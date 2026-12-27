import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { evaluateProductionReadiness } from '../server/production-config.ts';

const args=process.argv.slice(2),options={};
for(let index=0;index<args.length;index++){
  const arg=args[index];
  if(arg==='--config'||arg==='--evidence'){options[arg.slice(2)]=args[++index];continue;}
  console.error(`Opción desconocida: ${arg}`);process.exit(2);
}
if(!options.config){console.error('Uso: node --import tsx scripts/production-config-check.mjs --config <produccion.json> [--evidence <evidencia-simulada.json>]');process.exit(2);}
try{
  const config=JSON.parse(await readFile(resolve(options.config),'utf8').then(text=>text.replace(/^\uFEFF/,'')));
  const evidence=options.evidence
    ? JSON.parse(await readFile(resolve(options.evidence),'utf8').then(text=>text.replace(/^\uFEFF/,'')))
    : {env:{}};
  const report=evaluateProductionReadiness({config,evidence});
  console.log(JSON.stringify(report,null,2));
  process.exit(report.ok?0:1);
}catch(error){
  console.error(error instanceof Error?error.message:String(error));
  process.exit(1);
}
