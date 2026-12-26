import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, access, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
async function exists(path:string){try{await access(path);return true;}catch{return false;}}
async function release(root:string,asset:string,label:string){
  const dir=resolve(root,label);
  await mkdir(resolve(dir,'assets'),{recursive:true});
  const html=`<!doctype html><script type="module" src="/assets/${asset}"></script><link rel="stylesheet" href="/assets/${asset.replace('.js','.css')}">`;
  await writeFile(resolve(dir,'index.html'),html);
  await writeFile(resolve(dir,'assets',asset),`console.log(${JSON.stringify(label)});`);
  await writeFile(resolve(dir,'assets',asset.replace('.js','.css')),`.${label}{color:red}`);
  await writeFile(resolve(dir,'release-manifest.json'),JSON.stringify({builtAt:'2026-10-10T10:00:00.000Z',nodeVersion:'v22',indexHash:hash(html),assets:[`assets/${asset}`,`assets/${asset.replace('.js','.css')}`]}));
  return dir;
}

test('stable release activation, rollback and commit preserve the complete previous UI',async()=>{
  // @ts-expect-error The release helper is plain Node ESM.
  const releaseTools=await import('../scripts/stable-release.mjs');
  const root=await mkdtemp(resolve('.logs','release-test-'));
  try{
    const dist=await release(root,'app-11111111.js','dist'),candidate=await release(root,'app-22222222.js','candidate');
    const snapshot=resolve(root,'previous'),metadata=resolve(root,'previous.json');
    const checked=await releaseTools.validateRelease(dist);assert.ok(checked.indexHash);
    await releaseTools.prepareRelease({dist,snapshot,metadata});
    assert.equal(await readFile(resolve(snapshot,'index.html'),'utf8'),await readFile(resolve(dist,'index.html'),'utf8'));
    await releaseTools.activateRelease({candidate,dist});
    assert.match(await readFile(resolve(dist,'index.html'),'utf8'),/app-22222222/);
    assert.equal(await exists(resolve(dist,'assets','app-22222222.js')),true);
    await releaseTools.rollbackRelease({dist,snapshot,metadata});
    assert.match(await readFile(resolve(dist,'index.html'),'utf8'),/app-11111111/);
    assert.equal(await exists(resolve(dist,'assets','app-11111111.js')),true);
    assert.equal(await exists(resolve(dist,'assets','app-22222222.js')),false,'new assets must not mix with restored UI');
    assert.equal(await exists(snapshot),false);
    await releaseTools.prepareRelease({dist,snapshot,metadata});
    await releaseTools.activateRelease({candidate,dist});
    await releaseTools.commitRelease({snapshot,metadata});
    assert.equal(await exists(snapshot),false);
    assert.match(await readFile(resolve(dist,'index.html'),'utf8'),/app-22222222/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('stable release validation rejects missing assets or stale manifest and restores an absent UI as absent',async()=>{
  // @ts-expect-error The release helper is plain Node ESM.
  const releaseTools=await import('../scripts/stable-release.mjs');
  const root=await mkdtemp(resolve('.logs','release-check-'));
  try{
    const dist=await release(root,'app-11111111.js','dist'),candidate=await release(root,'app-22222222.js','candidate');
    await rm(resolve(candidate,'assets','app-22222222.js'));
    await assert.rejects(()=>releaseTools.validateRelease(candidate),/Falta el recurso/);
    assert.equal(await exists(resolve(dist,'assets','app-11111111.js')),true);
    await assert.rejects(()=>releaseTools.activateRelease({candidate,dist}),/Falta el recurso/);
    assert.equal(await exists(resolve(dist,'assets','app-22222222.js')),false);
    const broken=await release(root,'app-33333333.js','broken');
    await writeFile(resolve(broken,'index.html'),'<!doctype html><script src="/assets/app-33333333.js"></script>');
    await assert.rejects(()=>releaseTools.validateRelease(broken,{requireManifest:true}),/manifiesto/i);
    const absent=resolve(root,'absent'),snapshot=resolve(root,'prev-absent'),metadata=resolve(root,'prev-absent.json');
    await releaseTools.prepareRelease({dist:absent,snapshot,metadata});
    await releaseTools.activateRelease({candidate:dist,dist:absent});
    assert.equal(await exists(absent),true);
    await releaseTools.rollbackRelease({dist:absent,snapshot,metadata});
    assert.equal(await exists(absent),false);
  }finally{await rm(root,{recursive:true,force:true});}
});
