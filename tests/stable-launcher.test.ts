import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

test('stable supervisor recovers a failed backend without retrying a mutation',async()=>{
 // @ts-expect-error The supervisor is intentionally plain Node ESM.
 const {startStable}=await import('../scripts/stable-launcher.mjs');
 // @ts-expect-error This transport is used by the plain Node supervisor.
 const {loopbackAgent}=await import('../scripts/loopback-agent.mjs');
 const browserAgent=loopbackAgent({keepAlive:false});
 const apiPortServer=createServer(),webPortServer=createServer();
 for(const reserved of [apiPortServer,webPortServer])await new Promise<void>((ok,fail)=>{
  reserved.once('error',fail);reserved.listen(0,'127.0.0.1',ok);
 });
 const apiPort=(apiPortServer.address() as {port:number}).port,port=(webPortServer.address() as {port:number}).port;
 await Promise.all([apiPortServer,webPortServer].map(server=>new Promise<void>(ok=>server.close(()=>ok()))));
 const directory=await mkdtemp(resolve('.logs','stable-fixture-'));
 const entry=resolve(directory,'fixture.mjs');
 await writeFile(entry,`import {createServer} from 'node:http';import {readFileSync,writeFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';const file=fileURLToPath(new URL('./counter',import.meta.url));createServer((req,res)=>{if(req.method==='POST'){let n=0;try{n=Number(readFileSync(file,'utf8'));}catch{}writeFileSync(file,String(n+1));process.exit(7);}res.end(JSON.stringify({pid:process.pid,port:req.socket.remotePort}));}).listen(Number(process.env.SPOT_API_PORT),'127.0.0.1');`);
 let service:any;
 try{
  service=await startStable({project:directory,entry,port,apiPort,retryMs:10,record:false});
  const call=(path='/',body?:string)=>new Promise<{status?:number;body:string}>((resolve,reject)=>{
   const req=request({host:'127.0.0.1',port:service.server.address().port,path,method:body?'POST':'GET',agent:browserAgent,
    signal:AbortSignal.timeout(1500)},res=>{
    let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);
    res.once('error',reject);res.once('end',()=>resolve({status:res.statusCode,body:text}));
   });
   req.once('error',reject);req.end(body);
  });
  async function ready(){
   let last:unknown;
   // Allow a cold child process to start while the rest of the suite uses the CPU.
   const deadline=performance.now()+20_000;
   while(performance.now()<deadline){
    try{const response=await call();if(response.status===200)return JSON.parse(response.body) as {pid:number};last=response.status;}
    catch(error){last=(error as NodeJS.ErrnoException).code??String(error);}
    await delay(60);
   }
   const logs=await Promise.all(['stable.log','api.err.log'].map(file=>readFile(resolve(directory,'.logs',file),'utf8').catch(()=>'')));
   throw new Error(`Fixture backend did not recover (${String(last)}): ${logs.join('\n')}`);
  }
  const first=await ready();
  const ports=new Set<number>();
  for(let i=0;i<3;i++){
   const response=await call();
   assert.equal(response.status,200);
   ports.add(JSON.parse(response.body).port);
  }
  assert.equal(ports.size,1,'the proxy reuses its backend connection even when the browser closes its side');
  const failure=await call('/mutate','fixture');assert.equal(failure.status,503);
  const second=await ready();assert.notEqual(first.pid,second.pid);assert.equal(await readFile(resolve(directory,'counter'),'utf8'),'1');
 }finally{
  browserAgent.destroy();
  await service?.close();
  await rm(directory,{recursive:true,force:true});
 }
});

test('stable supervisor rejects invalid Host, blocks sensitive decoy files, and sets security/cache headers',async()=>{
 // @ts-expect-error The supervisor is intentionally plain Node ESM.
 const {startStable}=await import('../scripts/stable-launcher.mjs');
 const viteConfig=(await import('../vite.config')).default;
 const deny=(viteConfig as {server?:{fs?:{deny?:string[]}}}).server?.fs?.deny??[];
 for(const required of ['.env','.env.*','*.{crt,pem}','**/.git/**','**/data/**','**/.logs/**','**/*.sqlite*','**/*.dpapi','**/*.bak']){
  assert.ok(deny.includes(required),`missing vite fs.deny pattern ${required}`);
 }
 const apiPortServer=createServer(),webPortServer=createServer();
 for(const reserved of [apiPortServer,webPortServer])await new Promise<void>((ok,fail)=>{
  reserved.once('error',fail);reserved.listen(0,'127.0.0.1',ok);
 });
 const apiPort=(apiPortServer.address() as {port:number}).port,port=(webPortServer.address() as {port:number}).port;
 await Promise.all([apiPortServer,webPortServer].map(server=>new Promise<void>(ok=>server.close(()=>ok()))));
 const directory=await mkdtemp(resolve('.logs','stable-security-'));
 const entry=resolve(directory,'fixture.mjs');
 await mkdir(resolve(directory,'dist','assets'),{recursive:true});
 await mkdir(resolve(directory,'data'),{recursive:true});
 await writeFile(resolve(directory,'dist','index.html'),'<!doctype html><title>ok</title>');
 await writeFile(resolve(directory,'dist','assets','app-1234abcd.js'),'console.log("ok");');
 await writeFile(resolve(directory,'dist','secret.dpapi'),'DECOY_DPAPI');
 await writeFile(resolve(directory,'dist','backup.bak'),'DECOY_BAK');
 await writeFile(resolve(directory,'data','spot.sqlite'),'DECOY_SQLITE');
 await writeFile(entry,`import {createServer} from 'node:http';import {writeFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';const file=fileURLToPath(new URL('./hits',import.meta.url));let hits=0;createServer((req,res)=>{hits++;writeFileSync(file,String(hits));res.end(JSON.stringify({ok:true,path:req.url}));}).listen(Number(process.env.SPOT_API_PORT),'127.0.0.1');`);
 let service:any;
 try{
  service=await startStable({project:directory,entry,port,apiPort,retryMs:10,record:false});
  const call=(path:string,host=`127.0.0.1:${port}`)=>new Promise<{status?:number;headers:Record<string,string|string[]|undefined>;body:string}>((resolvePromise,reject)=>{
   const req=request({host:'127.0.0.1',port,path,method:'GET',headers:{Host:host},signal:AbortSignal.timeout(1500)},res=>{
    let text='';res.setEncoding('utf8');res.on('data',chunk=>text+=chunk);
    res.once('error',reject);res.once('end',()=>resolvePromise({status:res.statusCode,headers:res.headers,body:text}));
   });
   req.once('error',reject);req.end();
  });
  const deadline=performance.now()+20_000;
  while(performance.now()<deadline){
   try{const r=await call('/api/ping');if(r.status===200)break;}catch{}
   await delay(60);
  }
  const before=(await readFile(resolve(directory,'hits'),'utf8')).trim();
  // Invalid hosts never reach the child backend.
  assert.equal((await call('/api/ping','evil.local')).status,403);
  assert.equal((await call('/api/ping','127.0.0.1:9999')).status,403);
  assert.equal((await readFile(resolve(directory,'hits'),'utf8')).trim(),before);
  // Decoy files are blocked.
  for(const path of ['/data/spot.sqlite','/.logs/stable.log','/secret.dpapi','/backup.bak','/.env']){
   const blocked=await call(path);
   assert.equal(blocked.status,403,path);
   assert.ok(!blocked.body.includes('DECOY_'),path);
  }
  assert.equal((await readFile(resolve(directory,'hits'),'utf8')).trim(),before);
  // Security headers on HTML and long cache on hashed assets.
  const html=await call('/index.html');
  assert.equal(html.status,200);
  assert.equal(html.headers['cache-control'],'no-cache');
  assert.equal(html.headers['x-content-type-options'],'nosniff');
  assert.equal(html.headers['x-frame-options'],'DENY');
  assert.equal(html.headers['referrer-policy'],'no-referrer');
  const asset=await call('/assets/app-1234abcd.js');
  assert.equal(asset.status,200);
  assert.equal(asset.headers['cache-control'],'public, max-age=31536000, immutable');
 }finally{
  await service?.close();
  await rm(directory,{recursive:true,force:true});
 }
});
