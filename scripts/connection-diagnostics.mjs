import https from 'node:https';
import http from 'node:http';
import { lookup } from 'node:dns/promises';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';

// Public, read-only endpoints. No credentials, account reads, orders or application changes.
const hosts=['api.binance.com','api-gcp.binance.com','data-api.binance.vision'];
const lag=monitorEventLoopDelay({resolution:20});lag.enable();
async function probe(host,family){
 const start=performance.now(),result={host,family:family??'default'};
 return new Promise(resolve=>{
  const request=https.get({hostname:host,path:'/api/v3/time',agent:false,...(family?{family}:{})},response=>{
   result.status=response.statusCode;result.headersMs=Math.round(performance.now()-start);let bytes=0;
   response.on('data',chunk=>{bytes+=chunk.length;});response.on('end',()=>finish({bytes}));response.on('error',error=>finish({error:error.code??error.message}));
  });
  request.on('socket',socket=>{
   socket.on('lookup',()=>{result.dnsMs=Math.round(performance.now()-start);});
   socket.on('connect',()=>{result.tcpMs=Math.round(performance.now()-start);});
   socket.on('secureConnect',()=>{result.tlsMs=Math.round(performance.now()-start);});
  });
  const timer=setTimeout(()=>request.destroy(new Error('total timeout after 8 seconds')),8000);let settled=false;
  function finish(extra={}){if(settled)return;settled=true;clearTimeout(timer);resolve({...result,...extra,totalMs:Math.round(performance.now()-start)});}
  request.on('error',error=>finish({error:error.code??error.message}));
 });
}
const dns=await Promise.all(hosts.map(async host=>{try{return {host,addresses:await lookup(host,{all:true})};}catch(error){return {host,error:error.code};}}));
const samples=[];
for(let round=1;round<=3;round++){
 const results=await Promise.all(hosts.map(host=>probe(host,round===3?4:undefined)));
 samples.push(...results.map(result=>({round,...result})));
}
const fetchSamples=await Promise.all(hosts.map(async host=>{
 const start=performance.now();try{const response=await fetch(`https://${host}/api/v3/time`,{signal:AbortSignal.timeout(8000)});const headersMs=Math.round(performance.now()-start);await response.text();return {host,status:response.status,headersMs,totalMs:Math.round(performance.now()-start)};}
 catch(error){return {host,error:error.cause?.code??error.name,totalMs:Math.round(performance.now()-start)};}
}));
const local=await new Promise(resolve=>{const start=performance.now();const request=http.get('http://127.0.0.1:4002/api/health',response=>{response.resume();response.on('end',()=>resolve({status:response.statusCode,totalMs:Math.round(performance.now()-start)}));});request.setTimeout(3000,()=>request.destroy());request.on('error',error=>resolve({error:error.code,totalMs:Math.round(performance.now()-start)}));});
lag.disable();
const report={at:new Date().toISOString(),readOnly:true,dns,samples,fetchSamples,local,eventLoop:{meanMs:Number.isFinite(lag.mean)?Math.round(lag.mean/1e6):null,maxMs:Math.round(lag.max/1e6)}};
await mkdir('.logs',{recursive:true});await writeFile('.logs/connection-diagnostics.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
