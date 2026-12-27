import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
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
});
