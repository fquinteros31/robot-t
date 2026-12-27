import express from 'express';
import { createServer, request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile, rename, appendFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { loopbackAgent } from './loopback-agent.mjs';

function endToEndHeaders(headers){
 const forwarded={...headers};
 const named=String(headers.connection??'').toLowerCase().split(',').map(name=>name.trim());
 for(const name of ['connection','keep-alive','proxy-connection','transfer-encoding','te','trailer','upgrade',...named])delete forwarded[name];
 return forwarded;
}

function setStaticSecurityHeaders(res,filePath){
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Cross-Origin-Opener-Policy','same-origin');
 res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 const normalized=String(filePath).replaceAll('\\','/');
 const isHashedAsset=/\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[^/]+$/.test(normalized);
 res.setHeader('Cache-Control',isHashedAsset?'public, max-age=31536000, immutable':'no-cache');
}

function isBlockedStaticPath(rawUrl){
 let pathname=String(rawUrl??'/').split('?')[0];
 try{pathname=decodeURIComponent(pathname);}catch{return true;}
 return /(^|\/)(data|\.logs|\.env[^/]*|\.git)(\/|$)/i.test(pathname)||/\.(sqlite[^/]*|dpapi|bak|pem|crt|tmp)$/i.test(pathname);
}

const MAX_SUPERVISOR_LOG_BYTES=10*1024*1024;
async function rotateIfLarge(file){
 try{const info=await stat(file);if(info.size>=MAX_SUPERVISOR_LOG_BYTES)await rename(file,file+'.1');}catch{}
}

export async function startStable({project=resolve(dirname(fileURLToPath(import.meta.url)),'..'),port=3002,apiPort=4002,entry=resolve(project,'server/index.ts'),retryMs=1000,record=true}={}){
 const logs=resolve(project,'.logs');await mkdir(logs,{recursive:true});
 for(const name of ['api.log','api.err.log','stable.log'])await rotateIfLarge(resolve(logs,name));
 const stdout=createWriteStream(resolve(logs,'api.log'),{flags:'a'}),stderr=createWriteStream(resolve(logs,'api.err.log'),{flags:'a'});
 const upstreamAgent=loopbackAgent({maxSockets:48,maxFreeSockets:12});
 const controlToken=randomBytes(24).toString('hex');
 let child,closing=false,coordinatedExit=false,timer,crashes=0,restartCount=0,startedAt=0,recordTail=Promise.resolve();
 const note=(event,extra={})=>{void appendFile(resolve(logs,'stable.log'),JSON.stringify({time:new Date().toISOString(),event,...extra})+'\n').catch(()=>{});};
 const persist=()=>{
  if(!record)return;
  const data={mode:'stable',supervisorPid:process.pid,webPid:process.pid,apiPid:child?.pid,port,apiPort,restartCount,controlToken,startedAt:new Date(startedAt).toISOString()};
  recordTail=recordTail.then(async()=>{const target=resolve(logs,'processes.json');await writeFile(target+'.tmp',JSON.stringify(data));await rename(target+'.tmp',target);}).catch(error=>note('PROCESS_RECORD_ERROR',{message:error.message}));
 };
 let proxyErrorAt=-Infinity;
 const allowedHosts=new Set([`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`]);
 const staticFiles=express.static(resolve(project,'dist'),{dotfiles:'deny',setHeaders:(res,filePath)=>setStaticSecurityHeaders(res,filePath)});
 const proxy=(req,res)=>{
  // One forwarding attempt only. Mutations are never retried by this proxy.
  const upstream=httpRequest({host:'127.0.0.1',port:apiPort,path:req.url,method:req.method,agent:upstreamAgent,
   headers:{...endToEndHeaders(req.headers),host:`127.0.0.1:${apiPort}`}},response=>{
   res.writeHead(response.statusCode??502,endToEndHeaders(response.headers));
   response.on('error',()=>res.destroy());
   response.pipe(res);
  });
  upstream.on('error',error=>{
   if(res.destroyed)return;
   if(Date.now()-proxyErrorAt>=5000){proxyErrorAt=Date.now();note('BACKEND_PROXY_ERROR',{code:error.code});}
   if(res.headersSent){res.destroy();return;}
   res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':'2'});
   res.end(JSON.stringify({error:'El servicio se está recuperando. Comprueba el estado del robot antes de repetir una acción.'}));
  });
  req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableFinished)upstream.destroy();});req.pipe(upstream);
 };
 const server=createServer((req,res)=>{
  const host=String(req.headers.host??'').toLowerCase();
  if(!allowedHosts.has(host)){
   res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   res.end(JSON.stringify({error:'Host local no permitido'}));
   return;
  }
  if((req.method==='GET'||req.method==='HEAD')&&!req.url?.startsWith('/api/')){
   if(isBlockedStaticPath(req.url)){
    res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify({error:'Ruta local no permitida'}));
    return;
   }
   staticFiles(req,res,()=>proxy(req,res));
  }else proxy(req,res);
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',ok);});
 const launch=()=>{
  if(closing||coordinatedExit)return;startedAt=Date.now();
  child=spawn(process.execPath,['--import','tsx',entry],{cwd:project,env:{...process.env,SPOT_STABLE:'1',SPOT_API_PORT:String(apiPort),SPOT_CONTROL_TOKEN:controlToken,SPOT_INSTALLATION:process.env.SPOT_INSTALLATION??'pc',SPOT_ACCESS_MODE:process.env.SPOT_ACCESS_MODE??'local'},windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  child.stdout.pipe(stdout,{end:false});child.stderr.pipe(stderr,{end:false});persist();note('BACKEND_STARTED',{pid:child.pid,restartCount});
  child.on('message',msg=>{
   if(msg&&typeof msg==='object'&&msg.type==='coordinated-shutdown'){
    coordinatedExit=true;if(timer)clearTimeout(timer);
    note('BACKEND_COORDINATED_SHUTDOWN',{instanceId:msg.instanceId});
   }
  });
  child.on('error',error=>note('BACKEND_PROCESS_ERROR',{message:error.message}));
  child.on('exit',(code,signal)=>{
   note('BACKEND_EXITED',{code,signal,coordinatedExit});if(closing||coordinatedExit)return;
   if(Date.now()-startedAt>60_000)crashes=0;
   const wait=crashes>=5?60_000:Math.min(30_000,retryMs*2**crashes);crashes++;restartCount++;
   note('BACKEND_RESTART_SCHEDULED',{waitMs:wait});timer=setTimeout(launch,wait);
  });
 };
 launch();
 async function close(){
  if(closing)return;closing=true;if(timer)clearTimeout(timer);
  upstreamAgent.destroy();
  const current=child;
  if(current&&current.exitCode===null){const exited=new Promise(resolve=>current.once('exit',resolve));current.kill();await exited;}
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await recordTail;stdout.end();stderr.end();note('SUPERVISOR_STOPPED');
 }
 return {server,get child(){return child;},close};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const service=await startStable();
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{void service.close().finally(()=>process.exit(0));});
 console.log('Spot estable: http://127.0.0.1:3002');
}
