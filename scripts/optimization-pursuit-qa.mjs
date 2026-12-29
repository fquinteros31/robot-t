import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { OptimizationJobs } from '../server/backtest-optimization.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';
import { runBacktest } from '../server/backtest.ts';

// Real optimizer and simulator, fixture history and intercepted APIs only.
const root=resolve('dist'),cache=new BacktestHistoryCache(),sent=[],individual=[],errors=[];
const history=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime')),prices=[100,101,100,101,100,96,97,100,98];return Response.json(prices.map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
const jobs=new OptimizationJobs(history,cache);
const server=createServer(async(req,res)=>{
 const pathname=new URL(req.url,'http://127.0.0.1').pathname;
 if(pathname.startsWith('/api/backtest/optimizations/')&&pathname.includes('/files/')){
  try{const file=jobs.file(pathname.split('/')[4],pathname.split('/').at(-1));res.setHeader('Content-Type','text/markdown; charset=utf-8');res.setHeader('Content-Disposition',`attachment; filename="${file.filename}"`);res.end(await readFile(file.path));}catch{res.writeHead(404).end();}return;
 }
 const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
 try{res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(path)]??'text/html');res.end(await readFile(path===root?resolve(root,'index.html'):path));}catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});const page=await browser.newPage({viewport:{width:1800,height:1200},acceptDownloads:true});page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
  try{
   if(path==='/api/session')data={csrf:'fixture'};
   else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
   else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
   else if(path==='/api/stop-protection/positions')data=[];
   else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
   else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
   else if(path==='/api/activation-operations')data=[];
   else if(path==='/api/daily-pnl/manual')data=null;
   else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
   else if(path==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
   else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
   else if(path==='/api/dashboard')data={environment:'demo',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
   else if(path==='/api/presets/state')data={presets:[]};
   else if(path==='/api/backtest/optimizations'&&method==='POST'){const body=route.request().postDataJSON();sent.push(body);data=jobs.create(body);}
   else if(path.startsWith('/api/backtest/optimizations/')&&path.includes('/files/')){await route.continue();return;}
   else if(path.startsWith('/api/backtest/optimizations/'))data=jobs.get(path.split('/')[4]);
   else if(path==='/api/backtest'&&method==='POST'){const body=route.request().postDataJSON();individual.push(body);data=await runBacktest(body,history,cache);}
   else if(!['/api/presets','/api/activations','/api/diagnostics/client','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'].includes(path))throw new Error(`Unexpected route ${method} ${path}`);
   await route.fulfill({json:data});
  }catch(error){await route.fulfill({status:400,json:{error:error.message}});}
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Probar robot',exact:true}).click();
 await page.getByLabel('Desde',{exact:true}).fill('2026-10-05');await page.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await page.getByLabel('Hora final · Chile').fill('10:30:09');
 await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();const optimizer=page.locator('.optimizer');
 await optimizer.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).check();
 await expect(optimizer.getByLabel('Trailing BUY (%)',{exact:true})).toHaveCount(0);
 await expect(optimizer.getByLabel('Activation Price de la búsqueda',{exact:true})).toHaveCount(0);
 await optimizer.getByLabel('Caídas para iniciar persecución (%)',{exact:true}).fill('2; 3');
 await optimizer.getByLabel('Trailing BUY de persecución (%)',{exact:true}).fill('0.5; 1');
 await optimizer.getByLabel('Trailing SELL de persecución (%)',{exact:true}).fill('1; 2');
 await optimizer.getByLabel('Activation Price de persecución',{exact:true}).selectOption('percent');await optimizer.getByLabel('Activation Price de persecución (%)',{exact:true}).fill('0; 0.2');
 await expect(optimizer.getByText(/^16 combinaciones por moneda/)).toBeVisible();
 await mkdir('.logs/qa',{recursive:true});await optimizer.locator('.optimizer-form').screenshot({path:'.logs/qa/optimization-pursuit-form.png'});
 await optimizer.getByRole('button',{name:'Buscar mejores combinaciones',exact:true}).click();await expect(optimizer.getByRole('heading',{name:'Mejores combinaciones'})).toBeVisible({timeout:20000});
 assert.equal(sent.length,1);assert.equal(sent[0].config.pursuitOnly,true);assert.deepEqual(sent[0].variations.cancelDropPercent,[2,3]);assert.deepEqual(sent[0].variations.pursuitEntryTrailingPercent,[0.5,1]);assert.deepEqual(sent[0].variations.pursuitExitPercent,[1,2]);assert.equal(sent[0].variations.entryTrailingPercent,undefined);
 await expect(optimizer.getByRole('columnheader',{name:/Caída \(%\)/})).toBeVisible();await optimizer.getByLabel('Mínimo Caída (%)',{exact:true}).fill('3');await optimizer.getByLabel('Máximo Caída (%)',{exact:true}).fill('3');
 await expect(optimizer.getByText('8 de 16 combinaciones coinciden',{exact:false})).toBeVisible();
 const downloadPromise=page.waitForEvent('download');await optimizer.getByRole('button',{name:'Descargar informe completo (.md)',exact:true}).click();const download=await downloadPromise,csv=await readFile(await download.path(),'utf8');assert.match(download.suggestedFilename(),/\.md$/);assert.equal([...csv.matchAll(/```csv\n/g)].length,2);assert.match(csv,/Resultados completos de las combinaciones/);assert.match(csv,/Datos diarios del mercado/);assert.match(csv,/solo_persecucion/);assert.match(csv,/trailing_buy_persecucion/);assert.match(csv,/cancelacion_caida/);
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:'.logs/qa/optimization-pursuit-mobile.png',fullPage:true});await page.setViewportSize({width:1800,height:1200});
 await optimizer.getByRole('button',{name:'Probar esta combinación',exact:true}).first().click();await expect(page.getByRole('heading',{name:'Mejores combinaciones'})).toHaveCount(0);assert.equal(individual.length,1);assert.equal(individual[0].config.pursuitOnly,true);assert.equal(individual[0].config.cancelDropPercent,3);assert.ok(individual[0].config.pursuit);
 await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
 await optimizer.getByLabel('Destino del reporte').selectOption('files');
 await optimizer.getByLabel('Activation Price de persecución',{exact:true}).selectOption('none');
 await optimizer.getByLabel('Caídas para iniciar persecución (%)',{exact:true}).fill('2; 3');
 await optimizer.getByLabel('Trailing BUY de persecución (%)',{exact:true}).fill('0.5');
 await optimizer.getByLabel('Trailing SELL de persecución (%)',{exact:true}).fill('1');
 await optimizer.getByRole('button',{name:'Generar informe .md en segundo plano',exact:true}).click();
 await expect(optimizer.getByRole('heading',{name:'Archivos del período completo',exact:true})).toBeVisible({timeout:20000});
 const links=optimizer.locator('.optimizer-report a[download]');await expect(links).toHaveCount(1);
 const fileDownloadPromise=page.waitForEvent('download');await links.click();const fileDownload=await fileDownloadPromise,report=await readFile(await fileDownload.path(),'utf8');
 assert.match(fileDownload.suggestedFilename(),/\.md$/);assert.equal([...report.matchAll(/```csv\n/g)].length,2);assert.match(report,/Archivo único/);assert.match(report,/Datos diarios del mercado/);
 await optimizer.locator('.optimizer-report').screenshot({path:'.logs/qa/optimization-markdown-download.png'});
 assert.deepEqual(errors,[]);console.log('PASS: pursuit combinations, filters, single Markdown with guide/results/market in table and file-only modes, individual test, mobile; no trading requests.');
}finally{await jobs.stop();await browser?.close();await new Promise(resolve=>server.close(resolve));}
