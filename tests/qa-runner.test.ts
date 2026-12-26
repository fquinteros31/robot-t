import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
// @ts-expect-error The QA suite is plain Node ESM without declarations.
import { isolatedQaScripts, qaFullSteps } from '../scripts/qa-suite.mjs';

test('qa:full includes every current isolated browser script and skips legacy suites',async()=>{
  const inventory=await readFile('docs/QA_INVENTARIO.md','utf8');
  const isolated=[...inventory.matchAll(/\| `([^`]+)` \| Vigente \(aislado\) \|/g)].map(match=>match[1]);
  assert.ok(isolated.length>=4);
  const scripts:string[]=isolatedQaScripts;
  for(const script of isolated)assert.ok(scripts.includes(script),`missing ${script}`);
  assert.equal(scripts.some(script=>/portfolio/i.test(script)),false);
  const steps:Array<{name:string}>=(qaFullSteps() as Array<{name:string}>);
  assert.deepEqual(steps.slice(0,3).map(step=>step.name),['typecheck','test','build']);
  for(const script of isolated)assert.ok(steps.some(step=>step.name===script));
  const pkg=JSON.parse(await readFile('package.json','utf8'));
  assert.equal(pkg.scripts['qa:full'],'node scripts/qa-full.mjs');
});
