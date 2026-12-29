import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, get, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
// @ts-expect-error The QA suite is plain Node ESM without declarations.
import { isolatedQaScripts, isolatedQaProblems, qaFullSteps } from '../scripts/qa-suite.mjs';

test('qa:full isolated scripts match the inventory in both directions, with no duplicates or missing files',async()=>{
  const inventory=await readFile('docs/QA_INVENTARIO.md','utf8');
  const isolated=[...inventory.matchAll(/\| `([^`]+)` \| Vigente \(aislado\) \|/g)].map(match=>match[1]);
  assert.ok(isolated.length>=4);
  const scripts:string[]=isolatedQaScripts;
  const existing=(await readdir('scripts')).filter(name=>name.endsWith('-qa.mjs'));
  assert.deepEqual(isolatedQaProblems(isolated,scripts,existing),[]);
  assert.equal(scripts.some(script=>/portfolio/i.test(script)),false);
  const steps:Array<{name:string}>=(qaFullSteps() as Array<{name:string}>);
  assert.deepEqual(steps.slice(0,3).map(step=>step.name),['typecheck','test','build']);
  for(const script of isolated)assert.ok(steps.some(step=>step.name===script));
  const pkg=JSON.parse(await readFile('package.json','utf8'));
  assert.equal(pkg.scripts['qa:full'],'node scripts/qa-full.mjs');
});

test('isolated QA detector fails with an extra entry on either side and with duplicates or missing files',async()=>{
  const inventory=await readFile('docs/QA_INVENTARIO.md','utf8');
  const isolated=[...inventory.matchAll(/\| `([^`]+)` \| Vigente \(aislado\) \|/g)].map(match=>match[1]);
  const scripts:string[]=isolatedQaScripts;
  const existing=(await readdir('scripts')).filter(name=>name.endsWith('-qa.mjs'));

  const inventoryOnly:string[]=isolatedQaProblems([...isolated,'extra-inventario-qa.mjs'],scripts,existing);
  assert.ok(inventoryOnly.some((problem:string)=>problem.includes('extra-inventario-qa.mjs')&&problem.includes('no en ejecutor')),inventoryOnly.join('; '));

  const executorOnly:string[]=isolatedQaProblems(isolated,[...scripts,'extra-ejecutor-qa.mjs'],existing);
  assert.ok(executorOnly.some((problem:string)=>problem.includes('extra-ejecutor-qa.mjs')&&problem.includes('no en inventario')),executorOnly.join('; '));
  assert.ok(executorOnly.some((problem:string)=>problem.includes('Archivo ausente: scripts/extra-ejecutor-qa.mjs')),executorOnly.join('; '));

  const duplicated:string[]=isolatedQaProblems([...isolated,isolated[0]],[...scripts,scripts[0]],existing);
  assert.ok(duplicated.some((problem:string)=>problem.includes('Inventario duplicado')),duplicated.join('; '));
  assert.ok(duplicated.some((problem:string)=>problem.includes('Ejecutor duplicado')),duplicated.join('; '));

  const omitted:string[]=isolatedQaProblems(isolated,scripts.slice(1),existing);
  assert.ok(omitted.some((problem:string)=>problem.includes('no en ejecutor')&&problem.includes(scripts[0])),omitted.join('; '));
});

test('isolated QA scripts do not depend on QA_URL or fixed development ports',async()=>{
  const scripts:string[]=isolatedQaScripts;
  for(const script of scripts){
    const source=await readFile(`scripts/${script}`,'utf8');
    assert.doesNotMatch(source,/process\.env\.QA_URL/,`${script} must not read QA_URL`);
    assert.doesNotMatch(source,/:(3002|3012|4002)\b/,`${script} must not use fixed development ports`);
    assert.doesNotMatch(source,/\.listen\((?!0\b)\d+/,`${script} must listen on port 0`);
  }
});

function runNodeScript(scriptPath:string,extraEnv:Record<string,string>){
  return new Promise<{code:number|null,stdout:string,stderr:string}>((resolvePromise,rejectPromise)=>{
    const child=spawn(process.execPath,[scriptPath],{cwd:process.cwd(),env:{...process.env,...extraEnv},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    const timer=setTimeout(()=>child.kill(),180_000);
    child.once('error',error=>{clearTimeout(timer);rejectPromise(error);});
    child.once('close',code=>{clearTimeout(timer);resolvePromise({code,stdout,stderr});});
  });
}

function getText(port:number){
  return new Promise<{status:number|undefined,body:string}>((resolvePromise,rejectPromise)=>{
    const request=get(`http://127.0.0.1:${port}/`,response=>{
      let body='';response.setEncoding('utf8');
      response.on('data',chunk=>{body+=chunk;});
      response.on('end',()=>resolvePromise({status:response.statusCode,body}));
    });
    request.once('error',rejectPromise);
  });
}

test('isolated QA run with development ports occupied does not use them, even when an intermediate assertion fails',{timeout:240_000},async()=>{
  const ports=[3002,3012,4002];
  const held:{port:number,server:Server,ours:boolean}[]=[];
  for(const port of ports){
    const server=createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/plain'});response.end(`occupied-${port}`);});
    try{
      await new Promise<void>((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',()=>ok());});
      held.push({port,server,ours:true});
    }catch{
      held.push({port,server,ours:false});
    }
  }
  const tempRoot=await mkdtemp(join(tmpdir(),'robot-t-qa-runner-'));
  const failuresDirectory=resolve('.logs/qa-failures');
  const before=new Set<string>(await readdir(failuresDirectory).catch(()=>[]));
  try{
    const dist=join(tempRoot,'dist');
    await mkdir(dist,{recursive:true});
    await writeFile(join(dist,'index.html'),'<!doctype html><title>qa-ephemeral</title><main>qa ephemeral marker</main>','utf8');
    const qaServerUrl=pathToFileURL(resolve('scripts/qa-server.mjs')).href;
    const childScript=join(tempRoot,'child.mjs');
    await writeFile(childScript,[
      "import assert from 'node:assert/strict';",
      `import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from ${JSON.stringify(qaServerUrl)};`,
      'const server=await startQaStaticServer();',
      'let browser,pageForFailure;',
      'try{',
      "  console.log('EPHEMERAL_URL '+server.url);",
      '  browser=await launchQaBrowser();',
      '  const page=await browser.newPage();pageForFailure=page;',
      '  const rejected=[];await installQaExternalGuard(page,server.url,rejected);',
      "  await page.goto(server.url,{waitUntil:'domcontentloaded'});",
      "  assert.match(await page.content(),/qa ephemeral marker/);",
      '  assert.deepEqual(rejected,[]);',
      "  assert.fail('fallo intermedio de prueba');",
      "}catch(error){await captureQaFailure(pageForFailure,{script:'qa-runner-occupied-ports-qa.mjs',error}).catch(()=>{});throw error;}",
      'finally{await browser?.close();await server.close();}',
      '',
    ].join('\n'),'utf8');
    const result=await runNodeScript(childScript,{QA_DIST:dist});
    assert.equal(result.code,1,result.stderr);
    assert.match(result.stderr,/fallo intermedio de prueba/);
    const urlLine=result.stdout.split(/\r?\n/).find(line=>line.startsWith('EPHEMERAL_URL '));
    assert.ok(urlLine,`child must report its ephemeral URL: ${result.stdout}`);
    const ephemeralPort=Number(new URL(urlLine.slice('EPHEMERAL_URL '.length)).port);
    assert.ok(ephemeralPort>0&&!ports.includes(ephemeralPort),`ephemeral port ${ephemeralPort} must not reuse a development port`);
    for(const entry of held){
      const response=await getText(entry.port);
      assert.equal(response.status,200,`port ${entry.port} must still answer after the run`);
      if(entry.ours)assert.equal(response.body,`occupied-${entry.port}`,`port ${entry.port} must still serve its own marker`);
    }
    const created=(await readdir(failuresDirectory)).filter(name=>!before.has(name)&&name.startsWith('qa-runner-occupied-ports-qa-'));
    assert.ok(created.length>=1,'failure capture must be kept when an intermediate assertion fails');
    for(const name of created)await rm(join(failuresDirectory,name),{force:true});
  }finally{
    for(const entry of held)if(entry.ours)await new Promise<void>(ok=>entry.server.close(()=>ok()));
    await rm(tempRoot,{recursive:true,force:true});
  }
});
