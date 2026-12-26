import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const MIME={
  '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8',
  '.svg':'image/svg+xml',
  '.png':'image/png',
  '.ico':'image/x-icon',
  '.json':'application/json',
  '.woff2':'font/woff2',
};

// Serves a built frontend strictly on loopback with an ephemeral port and NO backend proxy.
export async function startQaStaticServer(distDir=resolve(process.env.QA_DIST??'dist')){
  const root=resolve(distDir);
  const server=createServer(async(req,res)=>{
    const rawPath=(req.url??'/').split('?')[0];
    if(rawPath.startsWith('/api/')){
      res.writeHead(404,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({code:'QA_UNMOCKED_API',error:`Unmocked API route ${rawPath}`}));
      return;
    }
    const relative=normalize(rawPath==='/'?'index.html':rawPath.replace(/^\/+/,''));
    const target=resolve(root,relative);
    if(!target.startsWith(root)){
      res.writeHead(403);res.end('Forbidden');return;
    }
    try{
      const content=await readFile(target);
      res.writeHead(200,{'Content-Type':MIME[extname(target)]??'application/octet-stream','Cache-Control':'no-store'});
      res.end(content);
    }catch{
      const html=await readFile(join(root,'index.html'));
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      res.end(html);
    }
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const address=server.address();
  const url=`http://127.0.0.1:${address.port}`;
  return {
    url,
    close:()=>new Promise(ok=>server.close(()=>ok())),
  };
}

export function baseDashboard(overrides={}){
  return {
    environment:'demo',connected:true,stream:'Prueba local',
    usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',
    openPnl:'0',openPnlPercent:'0',openPositionsCount:0,openPositionsUnpriced:0,openPositionsStale:0,
    utilization:0,bots:[],botsVersion:'qa-v1',...overrides,
  };
}
