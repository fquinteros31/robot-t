import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { qaFullSteps } from './qa-suite.mjs';

const logDirectory=resolve('.logs'),buildDirectory=resolve('.logs/qa-full-build'),reportPath=resolve(logDirectory,'qa-full-report.json');
const startedAt=new Date().toISOString(),started=Date.now();
const report={startedAt,node:process.version,platform:process.platform,steps:[]};

function runStep(step){
  return new Promise(resolvePromise=>{
    const child=spawn(step.command,step.args,{
      cwd:process.cwd(),env:{...process.env,...step.env},shell:step.shell??false,windowsHide:true,stdio:['ignore','pipe','pipe'],
    });
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    const stepStarted=Date.now();
    child.once('error',error=>resolvePromise({ok:false,durationMs:Date.now()-stepStarted,stdout,stderr:`${stderr}\n${error.message}`.trim()}));
    child.once('close',(code,signal)=>resolvePromise({ok:code===0,durationMs:Date.now()-stepStarted,code,signal,stdout,stderr}));
  });
}

const tail=(text,limit=12000)=>text.length>limit?text.slice(-limit):text;
await mkdir(logDirectory,{recursive:true});
await rm(buildDirectory,{recursive:true,force:true});
let browserVersion;
try{
  const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
  browserVersion=browser.version();
  await browser.close();
  report.browser=browserVersion;
}catch(error){
  report.browserError=error instanceof Error?error.message:String(error);
  report.finishedAt=new Date().toISOString();report.durationMs=Date.now()-started;
  await writeFile(reportPath,JSON.stringify(report,null,2),'utf8');
  console.error(`No se pudo iniciar el navegador para QA completa: ${report.browserError}`);
  process.exit(1);
}

let failed=false;
try{
  for(const step of qaFullSteps()){
    process.stdout.write(`[qa:full] ${step.name}... `);
    const result=await runStep(step);
    // B14.4: keep the step, its test route and the first useful failure visible, plus a synthetic
    // failure note (no account data) in the QA-only failures folder.
    const firstFailure=((result.stderr.trim()||result.stdout.trim()).split(/\r?\n/).map(line=>line.trim()).find(Boolean)??'').slice(0,500);
    const testRoute=step.name.endsWith('-qa.mjs')?`scripts/${step.name}`:null;
    report.steps.push({name:step.name,testRoute,ok:result.ok,durationMs:result.durationMs,code:result.code??null,signal:result.signal??null,firstFailure:result.ok?undefined:firstFailure,stdoutTail:tail(result.stdout),stderrTail:tail(result.stderr)});
    process.stdout.write(`${result.ok?'ok':'FALLÓ'} (${(result.durationMs/1000).toFixed(1)} s)\n`);
    if(!result.ok){
      failed=true;
      const failureDirectory=resolve(logDirectory,'qa-failures');
      await mkdir(failureDirectory,{recursive:true});
      const stamp=new Date().toISOString().replace(/[:.]/g,'-');
      await writeFile(resolve(failureDirectory,`qa-full-${step.name.replace(/[^\w.-]/g,'-')}-${stamp}.json`),JSON.stringify({step:step.name,testRoute,firstFailure,at:new Date().toISOString()},null,2),'utf8');
      console.error(`[qa:full] primer fallo: ${firstFailure||'(sin salida)'}`);
      if(result.stdout.trim())console.error(tail(result.stdout));
      if(result.stderr.trim())console.error(tail(result.stderr));
      break;
    }
  }
}finally{
  report.finishedAt=new Date().toISOString();report.durationMs=Date.now()-started;report.ok=!failed;
  await mkdir(logDirectory,{recursive:true});
  await writeFile(reportPath,JSON.stringify(report,null,2),'utf8');
  await rm(buildDirectory,{recursive:true,force:true});
}
console.log(`[qa:full] ${failed?'FALLÓ':'PASS'}: informe en .logs/qa-full-report.json · Node ${process.version}${browserVersion?` · Chrome ${browserVersion}`:''}`);
process.exit(failed?1:0);
