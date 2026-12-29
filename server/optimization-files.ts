import { lstat, mkdtemp, open, readdir, readFile, rmdir, stat, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { OptimizationJob, OptimizationResult } from '../shared/backtest-optimization';
import { optimizationMarkdownRows, optimizationExportBasename } from '../shared/optimization-export';
import { emptyOptimizationFilters } from '../shared/optimization-results';
import { diagnostics } from './diagnostics';

type Kind='results'|'market'|'guide';
export const OPTIMIZATION_FILES_PREFIX='spot-optimization-';
export const OPTIMIZATION_FILES_MARKER='.spot-optimization-owner';
const OWNER=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface OwnerMarker {version:1;directory:string;owner:string;files:string[];}

async function readMarker(directory:string):Promise<OwnerMarker|undefined>{
  try{
    const markerPath=join(directory,OPTIMIZATION_FILES_MARKER);
    const info=await lstat(markerPath);
    if(!info.isFile()||info.isSymbolicLink()||info.size>64*1024)return undefined;
    const data=JSON.parse(await readFile(markerPath,'utf8')) as Partial<OwnerMarker>;
    if(data.version!==1||data.directory!==basename(directory)||typeof data.owner!=='string'||!OWNER.test(data.owner)||!Array.isArray(data.files))return undefined;
    if(!data.files.every(name=>typeof name==='string'&&name.length>0&&name!==OPTIMIZATION_FILES_MARKER&&name!=='.'&&name!=='..'&&!name.includes('/')&&!name.includes('\\')&&!name.includes('\0')))return undefined;
    return data as OwnerMarker;
  }catch{return undefined;}
}

export interface PinnedOptimizationFile {path:string;filename:string;release:()=>void;}

export function sanitizedCleanupId(directory:string){
  const suffix=basename(directory).replace(OPTIMIZATION_FILES_PREFIX,'');
  if(/^[A-Za-z0-9_-]{1,64}$/.test(suffix))return suffix;
  return createHash('sha256').update(directory).digest('hex').slice(0,16);
}

export class OptimizationFiles {
  readonly manifest:NonNullable<OptimizationJob['exportFiles']>=[];
  readonly cleanupId:string;
  private paths=new Map<Kind,{path:string;filename:string}>();
  private pins=0;
  private retiring=false;
  private removePromise?:Promise<void>;
  private pinWaiters=new Set<()=>void>();
  private constructor(private directory:string,private owner:string){this.cleanupId=sanitizedCleanupId(directory);}
  get pinnedDownloads(){return this.pins;}
  get isRetiring(){return this.retiring;}
  private notifyPins(){if(this.pins>0)return;const waiters=[...this.pinWaiters];this.pinWaiters.clear();for(const resolve of waiters)resolve();}
  private async saveMarker(exclusive=false){
    const marker:OwnerMarker={version:1,directory:basename(this.directory),owner:this.owner,files:[...this.paths.values()].map(file=>file.filename)};
    const handle=await open(join(this.directory,OPTIMIZATION_FILES_MARKER),exclusive?'wx':'w',0o600);
    try{await handle.writeFile(JSON.stringify(marker),'utf8');}finally{await handle.close();}
  }
  static async create(result:OptimizationResult,job:OptimizationJob,signal:AbortSignal,parentDirectory=tmpdir(),waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{}){
    signal.throwIfAborted();
    await waitForBackground(signal);
    signal.throwIfAborted();
    const directory=await mkdtemp(join(parentDirectory,OPTIMIZATION_FILES_PREFIX));
    const files=new OptimizationFiles(directory,randomUUID());
    let marked=false;
    try{
      await files.saveMarker(true);marked=true;
      signal.throwIfAborted();
      const base=optimizationExportBasename(result);
      const view={filters:emptyOptimizationFilters(),sort:{column:'rank' as const,direction:1 as const}};
      await files.write('guide',`${base}.md`,optimizationMarkdownRows(result,result.candidates,view,job),signal,waitForBackground);
      signal.throwIfAborted();return files;
    }catch(error){
      if(marked)await files.remove().catch(removeError=>diagnostics.log('warn','OPTIMIZATION_CLEANUP_FAILED',{cleanupId:files.cleanupId,attempts:1},removeError));
      else{await unlink(join(directory,OPTIMIZATION_FILES_MARKER)).catch(()=>{});await rmdir(directory).catch(()=>{});}
      throw error;
    }
  }
  private async write(kind:Kind,filename:string,rows:Iterable<string>,signal:AbortSignal,waitForBackground:(signal?:AbortSignal)=>Promise<void>){
    await waitForBackground(signal);signal.throwIfAborted();
    const path=join(this.directory,filename);this.paths.set(kind,{path,filename});
    // Publish the filename in the ownership marker before creating it so an
    // interrupted write can still be recognized and cleaned safely.
    await this.saveMarker();
    const file=await open(path,'wx',0o600);
    try{
      let buffer='';
      for(const row of rows){signal.throwIfAborted();buffer+=row;if(buffer.length>=64*1024){await waitForBackground(signal);signal.throwIfAborted();await file.writeFile(buffer,'utf8');buffer='';}}
      if(buffer)await file.writeFile(buffer,'utf8');
    }finally{await file.close();}
    this.manifest.push({kind,filename,bytes:(await stat(path)).size});
  }
  file(kind:Kind){const file=this.paths.get(kind);if(!file||this.retiring)throw new Error('Archivo no disponible');return file;}
  // A download admitted through acquire() keeps its path readable until
  // release(); remove() waits for every pin and rejects new admissions.
  acquire(kind:Kind):PinnedOptimizationFile{
    const file=this.paths.get(kind);if(!file||this.retiring)throw new Error('Archivo no disponible');
    this.pins++;
    let released=false;
    return {...file,release:()=>{if(released)return;released=true;this.pins=Math.max(0,this.pins-1);this.notifyPins();}};
  }
  remove():Promise<void>{
    if(this.removePromise)return this.removePromise;
    this.retiring=true;
    this.removePromise=(async()=>{
      while(this.pins>0)await new Promise<void>(resolve=>this.pinWaiters.add(resolve));
      const marker=await readMarker(this.directory);
      if(!marker){
        const missing=await lstat(this.directory).then(()=>false,error=>error.code==='ENOENT');
        if(missing)return;
      }
      if(!marker||marker.owner!==this.owner||marker.directory!==basename(this.directory))throw new Error('No se puede limpiar este directorio de reporte: la marca de propietario no pertenece a esta búsqueda.');
      // Only known files in this privately created directory; no recursive deletion.
      for(const {path} of this.paths.values())await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await unlink(join(this.directory,OPTIMIZATION_FILES_MARKER)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      await rmdir(this.directory).catch(error=>{if(error.code!=='ENOENT')throw error;});
    })();
    // A failed removal may be retried by the bounded maintenance cycle.
    this.removePromise.catch(()=>{this.removePromise=undefined;});
    return this.removePromise;
  }
  static async cleanupOrphans(parentDirectory=tmpdir(),{maxAgeMs=24*60*60*1000,now=Date.now}:{maxAgeMs?:number;now?:()=>number}={}){
    let entries;try{entries=await readdir(parentDirectory,{withFileTypes:true});}catch{return;}
    for(const entry of entries){
      if(!entry.isDirectory()||!entry.name.startsWith(OPTIMIZATION_FILES_PREFIX))continue;
      const directory=join(parentDirectory,entry.name);
      try{
        const info=await lstat(directory);
        if(!info.isDirectory()||info.isSymbolicLink())continue;
        if(now()-info.mtimeMs<maxAgeMs)continue;
        const marker=await readMarker(directory);
        if(!marker||marker.directory!==entry.name)continue;
        let owned=true;
        for(const name of marker.files){
          const file=join(directory,name),fileInfo=await lstat(file).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
          if(fileInfo&&(!fileInfo.isFile()||fileInfo.isSymbolicLink())){owned=false;break;}
        }
        if(!owned)continue;
        // Only marker-listed regular files are removed; unrecognized entries
        // are never touched and keep the (now markerless) directory in place.
        for(const name of marker.files)await unlink(join(directory,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
        await unlink(join(directory,OPTIMIZATION_FILES_MARKER)).catch(error=>{if(error.code!=='ENOENT')throw error;});
        await rmdir(directory).catch(()=>{});
      }catch{/* Another process or an unexpected entry keeps the directory untouched. */}
    }
  }
}
