import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

// Isolated static preview. All API requests are fixtures; no live backend or orders.
const root=resolve('dist');
const server=createServer(async(req,res)=>{
  const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);
  if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
  try{
    const file=path===root?resolve(root,'index.html'):path;
    const types={'.html':'text/html','.js':'application/javascript','.css':'text/css'};
    res.setHeader('Content-Type',types[extname(file)]??'application/octet-stream');res.end(await readFile(file));
  }catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[],walletRequests=[];let phase='pending';
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data;
    if(path.startsWith('/api/portfolio')){walletRequests.push(path);await route.fulfill({status:410,json:{error:'retired'}});return;}
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment:'real',configured:true,profiles:[],availableModes:{demo:true,real:true,testnet:false}};
    else if(path==='/api/dashboard')data={environment:'real',connected:phase==='fresh',stream:'User Data Stream conectado',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[],backgroundPaused:phase==='priority',backgroundPauseReason:phase==='priority'?'Inicio programado de BTCUSDT':undefined,...(phase==='pending'?{balancePending:true}:{available:'100',usdtTotal:'150',usdtLocked:'50',balanceUpdatedAt:'2026-10-19T13:00:00Z',...(phase==='stale'?{balanceError:'BINANCE DESCONECTADO'}:{})})};
    else if(path==='/api/presets/state')data={presets:[]};
    else if(['/api/presets','/api/activations'].includes(path))data=[];
    else if(path==='/api/diagnostics/client')data={ok:true};
    else throw new Error(`Unexpected API request: ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const balance=page.locator('.big-balance');
  await page.getByText('Consultando saldo USDT…').waitFor();assert.match(await balance.innerText(),/—/);
  phase='fresh';await page.reload();await page.getByText('Lectura:',{exact:false}).waitFor();
  assert.match(await balance.innerText(),/100,00/);assert.doesNotMatch(await balance.innerText(),/150,00/);
  assert.equal(await page.getByText('Tus activos Spot',{exact:true}).count(),0);
  phase='priority';await page.reload();await page.getByText('Prioridad de ejecución',{exact:true}).waitFor();
  assert.match(await balance.innerText(),/100,00/);await page.getByText('las órdenes y la protección siguen funcionando.',{exact:false}).waitFor();
  await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/trading-priority.png',fullPage:true});
  phase='stale';await page.reload();await page.getByText('Consulta de saldo USDT:',{exact:false}).waitFor();
  assert.match(await balance.innerText(),/100,00/);await page.getByText('Puede estar desactualizada.',{exact:false}).waitFor();
  phase='fresh';await page.waitForTimeout(5500);
  assert.equal(await page.getByText('Prioridad de ejecución',{exact:true}).count(),0);
  assert.equal(await page.getByText('Consulta de saldo USDT:',{exact:false}).count(),0);
  assert.deepEqual(walletRequests,[]);assert.deepEqual(errors,[]);
  await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/usdt-display.png',fullPage:true});
  console.log('USDT display QA passed: initial loading, free balance, dated stale balance, recovery, zero wallet requests.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
