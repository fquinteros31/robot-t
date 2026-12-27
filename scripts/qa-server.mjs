import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium } from '@playwright/test';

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

// B14.2: every isolated script launches the browser the same configurable way.
export function qaBrowserChannel(){
  return process.env.SPOT_QA_BROWSER??'chrome';
}

export async function launchQaBrowser(){
  return chromium.launch({channel:qaBrowserChannel(),headless:true});
}

// B14.2: reject every request that leaves the ephemeral loopback origin. Fonts CSS is
// answered with an empty synthetic stylesheet when listed in allowHosts, never fetched.
export async function installQaExternalGuard(target,serverUrl,rejected=[],{allowHosts=[]}={}){
  const origin=new URL(serverUrl).origin;
  await target.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin){await route.continue();return;}
    if(allowHosts.includes(url.hostname)){await route.fulfill({status:200,contentType:'text/css',body:''});return;}
    rejected.push(`${route.request().method()} ${url.origin}${url.pathname}`);
    await route.abort();
  });
}

// B14.4: on failure keep step, test route and a synthetic screenshot under .logs/qa-failures/.
// Only the pathname is recorded: no query, account data or page content leaves the QA folder.
export async function captureQaFailure(page,{script,step='main',error}={}){
  const directory=resolve('.logs/qa-failures');
  await mkdir(directory,{recursive:true});
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const base=String(script??'qa').replace(/\.mjs$/,'');
  let screenshot=null,routePath=null;
  try{routePath=page?new URL(page.url()).pathname:null;}catch{routePath=null;}
  if(page){
    screenshot=join(directory,`${base}-${stamp}.png`);
    try{await page.screenshot({path:screenshot,fullPage:true});}catch{screenshot=null;}
  }
  const metadata={script:`scripts/${script}`,step,routePath,error:String(error?.message??error??'').slice(0,500),at:new Date().toISOString(),screenshot};
  const metadataPath=join(directory,`${base}-${stamp}.json`);
  await writeFile(metadataPath,JSON.stringify(metadata,null,2),'utf8');
  return {...metadata,metadataPath};
}

export function baseDashboard(overrides={}){
  return {
    environment:'demo',connected:true,stream:'Prueba local',
    usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',
    openPnl:'0',openPnlPercent:'0',openPositionsCount:0,openPositionsUnpriced:0,openPositionsStale:0,
    utilization:0,bots:[],botsVersion:'qa-v1',...overrides,
  };
}
