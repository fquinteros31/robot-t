import { mkdtemp, open, stat, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OptimizationJob, OptimizationResult } from '../shared/backtest-optimization';
import { optimizationMarkdownRows, optimizationExportBasename } from '../shared/optimization-export';
import { emptyOptimizationFilters } from '../shared/optimization-results';

type Kind='results'|'market'|'guide';
export class OptimizationFiles {
  readonly manifest:NonNullable<OptimizationJob['exportFiles']>=[];
  private paths=new Map<Kind,{path:string;filename:string}>();
  private constructor(private directory:string){}
  static async create(result:OptimizationResult,job:OptimizationJob,signal:AbortSignal,parentDirectory=tmpdir(),waitForBackground:(signal?:AbortSignal)=>Promise<void>=async()=>{}){
    signal.throwIfAborted();
    await waitForBackground(signal);
    const files=new OptimizationFiles(await mkdtemp(join(parentDirectory,'spot-optimization-')));
    const base=optimizationExportBasename(result);
    const view={filters:emptyOptimizationFilters(),sort:{column:'rank' as const,direction:1 as const}};
    try{
      await files.write('guide',`${base}.md`,optimizationMarkdownRows(result,result.candidates,view,job),signal,waitForBackground);
      signal.throwIfAborted();return files;
    }catch(error){await files.remove();throw error;}
  }
  private async write(kind:Kind,filename:string,rows:Iterable<string>,signal:AbortSignal,waitForBackground:(signal?:AbortSignal)=>Promise<void>){
    await waitForBackground(signal);
    const path=join(this.directory,filename);this.paths.set(kind,{path,filename});
    const file=await open(path,'wx',0o600);
    try{
      let buffer='';
      for(const row of rows){signal.throwIfAborted();buffer+=row;if(buffer.length>=64*1024){await waitForBackground(signal);await file.writeFile(buffer,'utf8');buffer='';}}
      if(buffer)await file.writeFile(buffer,'utf8');
    }finally{await file.close();}
    this.manifest.push({kind,filename,bytes:(await stat(path)).size});
  }
  file(kind:Kind){const file=this.paths.get(kind);if(!file)throw new Error('Archivo no disponible');return file;}
  async remove(){
    // Only known files in this privately created directory; no recursive deletion.
    for(const {path} of this.paths.values())await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
    await rmdir(this.directory).catch(error=>{if(error.code!=='ENOENT')throw error;});
  }
}
