import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DiagnosticLogger, diagnosticContext } from '../server/diagnostics';
import { safeLogValue } from '../shared/log-redaction';

test('diagnostics persist correlated exceptions and nested causes without credentials',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-diagnostics-'));const logger=new DiagnosticLogger(dir);
  try{
    const cause=Object.assign(new Error('getaddrinfo ENOTFOUND api.binance.com'),{code:'ENOTFOUND'});
    const error=new Error('fetch failed',{cause});
    diagnosticContext.run({requestId:'correlation',path:'/symbols'},()=>logger.log('error','BINANCE_NETWORK_ERROR',{environment:'real',apiKey:'fake-key',nested:{signature:'fake-signature',cookie:'fake-cookie'},url:'https://example/?signature=hidden&apiKey=hidden2'},error));
    await logger.flush();const raw=await readFile(join(dir,(await readdir(dir))[0]),'utf8');const row=JSON.parse(raw);
    assert.equal(row.requestId,'correlation');assert.equal(row.error.cause.code,'ENOTFOUND');assert.ok(row.error.stack);
    for(const secret of ['fake-key','fake-signature','fake-cookie','hidden2','signature=hidden'])assert.equal(raw.includes(secret),false);
    assert.equal(row.environment,'real');assert.equal(row.error.message,'fetch failed');
  }finally{for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});
test('diagnostic files rotate, expire only owned files and preserve valid JSON lines',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-log-rotation-'));const date=new Date('2026-10-10T15:00:00Z');const logger=new DiagnosticLogger(dir,600,()=>date);
  try{
    await writeFile(join(dir,'2026-09-01.jsonl'),'old');await writeFile(join(dir,'keep.txt'),'keep');
    for(let i=0;i<30;i++)logger.log('warn','REPEATED_ERROR',{index:i,message:'x'.repeat(100)});
    await logger.flush();const files=await readdir(dir);assert.ok(files.includes('2026-10-10.jsonl.2'));assert.ok(files.includes('keep.txt'));assert.equal(files.includes('2026-09-01.jsonl'),false);
    for(const file of files.filter(file=>file.includes('jsonl'))){const lines=(await readFile(join(dir,file),'utf8')).trim().split('\n');lines.forEach(line=>assert.equal(JSON.parse(line).event,'REPEATED_ERROR'));}
  }finally{for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});
test('an unwritable log destination never rejects application work and cyclic payloads are bounded',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-log-failure-'));const original=console.error;console.error=()=>{};
  try{const file=join(dir,'file');await writeFile(file,'occupied');const logger=new DiagnosticLogger(file);logger.log('error','FAILURE',{},new Error('failure'));await assert.doesNotReject(logger.flush());
    const cyclic:Record<string,unknown>={token:'private'};cyclic.self=cyclic;assert.deepEqual(safeLogValue(cyclic),{token:'[REDACTED]',self:'[circular]'});
  }finally{console.error=original;for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});
