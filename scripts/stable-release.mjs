import { createHash } from 'node:crypto';
import { access, cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

async function exists(path){try{await access(path);return true;}catch{return false;}}
const inside=(root,target)=>{const rel=relative(resolve(root),resolve(target));return rel!==''&&!rel.startsWith('..')&&!rel.includes(`..${sep}`)&&!resolve(target).startsWith(resolve(root)+sep+'..');};

export async function validateRelease(buildPath,{requireManifest=false}={}){
  const root=resolve(buildPath),indexPath=join(root,'index.html');
  if(!await exists(indexPath))throw new Error(`Falta index.html en ${buildPath}`);
  const html=await readFile(indexPath,'utf8'),assets=new Set();
  for(const match of html.matchAll(/(?:src|href)=["']\/(assets\/[^"'?#]+)/g)){
    const asset=match[1],assetPath=join(root,...asset.split('/'));
    if(!inside(root,assetPath)||!await exists(assetPath))throw new Error(`Falta el recurso ${asset} en ${buildPath}`);
    assets.add(asset);
  }
  const sorted=[...assets].sort(),indexHash=createHash('sha256').update(html).digest('hex'),manifestPath=join(root,'release-manifest.json');
  if(await exists(manifestPath)||requireManifest){
    if(!await exists(manifestPath))throw new Error(`Falta release-manifest.json en ${buildPath}`);
    let manifest;
    try{manifest=JSON.parse((await readFile(manifestPath,'utf8')).replace(/^\uFEFF/,''));}catch{throw new Error(`El manifiesto de la versión no es JSON válido en ${buildPath}`);}
    if(manifest?.indexHash!==indexHash||!Array.isArray(manifest.assets)||JSON.stringify([...manifest.assets].sort())!==JSON.stringify(sorted))throw new Error(`El manifiesto de la versión no coincide con index.html en ${buildPath}`);
  }
  return {indexHash,assets:sorted};
}

export async function prepareRelease({dist,snapshot,metadata}){
  dist=resolve(dist);snapshot=resolve(snapshot);metadata=resolve(metadata);
  await mkdir(dirname(snapshot),{recursive:true});await mkdir(dirname(metadata),{recursive:true});
  await rm(snapshot,{recursive:true,force:true});await rm(metadata,{force:true});
  const existed=await exists(dist);
  if(existed)await cp(dist,snapshot,{recursive:true,force:true});
  const target=metadata+'.tmp';await writeFile(target,JSON.stringify({existed,createdAt:new Date().toISOString()}),'utf8');await rename(target,metadata);
  return {existed};
}

export async function activateRelease({candidate,dist}){
  candidate=resolve(candidate);dist=resolve(dist);
  const checked=await validateRelease(candidate);
  await mkdir(dist,{recursive:true});
  for(const entry of await readdir(candidate)){
    if(entry==='index.html'||entry==='release-manifest.json')continue;
    await cp(join(candidate,entry),join(dist,entry),{recursive:true,force:true});
  }
  if(await exists(join(dist,'index.html')))await cp(join(dist,'index.html'),join(dist,'index.html.prev'),{force:true});
  for(const name of ['release-manifest.json','index.html']){
    const source=join(candidate,name);
    if(!await exists(source)){if(name==='release-manifest.json')continue;throw new Error(`Falta ${name} en ${candidate}`);}
    const target=join(dist,name);
    await cp(source,target+'.next',{force:true});await rename(target+'.next',target);
  }
  return checked;
}

export async function rollbackRelease({dist,snapshot,metadata}){
  dist=resolve(dist);snapshot=resolve(snapshot);metadata=resolve(metadata);
  if(!await exists(metadata))throw new Error('No existe la copia previa de la versión; no se modificó la carpeta actual.');
  const info=JSON.parse(await readFile(metadata,'utf8'));
  if(info.existed){
    if(!await exists(join(snapshot,'index.html')))throw new Error('La copia previa de la versión está incompleta; revisa .logs/stable-previous antes de continuar.');
    await rm(dist,{recursive:true,force:true});await mkdir(dirname(dist),{recursive:true});await cp(snapshot,dist,{recursive:true,force:true});
  }else await rm(dist,{recursive:true,force:true});
  await rm(snapshot,{recursive:true,force:true});await rm(metadata,{force:true});
  return {restored:Boolean(info.existed)};
}

export async function commitRelease({snapshot,metadata}){
  await rm(resolve(snapshot),{recursive:true,force:true});await rm(resolve(metadata),{force:true});
}

const isMain=process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(isMain){
  const [command,...argv]=process.argv.slice(2),options={};
  for(let index=0;index<argv.length;index++){
    const arg=argv[index];
    if(!arg.startsWith('--'))continue;
    const key=arg.slice(2),next=argv[index+1];
    if(next===undefined||next.startsWith('--')){options[key]=true;continue;}
    options[key]=next;index++;
  }
  try{
    let result;
    if(command==='check')result=await validateRelease(options.build,{requireManifest:Boolean(options['require-manifest'])});
    else if(command==='prepare')result=await prepareRelease({dist:options.dist,snapshot:options.snapshot,metadata:options.metadata});
    else if(command==='activate')result=await activateRelease({candidate:options.candidate,dist:options.dist});
    else if(command==='rollback')result=await rollbackRelease({dist:options.dist,snapshot:options.snapshot,metadata:options.metadata});
    else if(command==='commit')result=await commitRelease({snapshot:options.snapshot,metadata:options.metadata});
    else throw new Error(`Comando de versión desconocido: ${command??''}`);
    console.log(JSON.stringify(result??{ok:true}));
  }catch(error){
    console.error(error instanceof Error?error.message:String(error));
    process.exit(1);
  }
}
