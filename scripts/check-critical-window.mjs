import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { tradingPriority } from '../server/trading-priority.ts';
import { loopbackAgent } from './loopback-agent.mjs';

async function livePriority(){
 const agent=loopbackAgent();
 const read=(path,cookie)=>new Promise((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port:4002,path,agent,headers:cookie?{cookie}:{},signal:AbortSignal.timeout(10_000)},res=>{
   let body='';res.setEncoding('utf8');
   res.on('data',chunk=>body+=chunk);
   res.once('error',reject);
   res.once('end',()=>{
    if(res.statusCode!==200){reject(new Error(`HTTP ${res.statusCode} en ${path}`));return;}
    resolve({body,headers:res.headers});
   });
  });
  req.once('error',reject);req.end();
 });
 try{
  const session=await read('/api/session');
  const cookie=session.headers['set-cookie']?.map(value=>value.split(';',1)[0]).join('; ');
  if(!cookie)throw new Error('El motor no devolvió una sesión local');
  const health=JSON.parse((await read('/api/health',cookie)).body);
  if(!health.ok||typeof health.priority?.paused!=='boolean')throw new Error('El motor no confirmó su estado en vivo');
  return health.priority;
 }finally{agent.destroy();}
}

if(process.argv.includes('--live')){
 console.log(JSON.stringify(await livePriority()));
 process.exit(0);
}
const path='data/spot.sqlite';
if(!existsSync(path)){console.log(JSON.stringify({paused:false}));process.exit(0);}
const db=new DatabaseSync(path,{readOnly:true});
try{
 const bots=db.prepare("SELECT data FROM bots WHERE json_extract(data,'$.status') NOT IN ('COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED')").all().map(row=>JSON.parse(row.data));
 console.log(JSON.stringify(tradingPriority(bots,Date.now())));
}finally{db.close();}
