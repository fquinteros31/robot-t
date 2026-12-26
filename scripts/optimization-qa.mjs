import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';
import { OptimizationJobs } from '../server/backtest-optimization.ts';
import { backtestSchema } from '../server/backtest-validation.ts';
import { runBacktest } from '../server/backtest.ts';

// The real optimization and simulation code runs against fixture history.
// Every browser API call is intercepted. No database, credentials or order is used.
const base=process.env.QA_URL??'http://127.0.0.1:3012';
let paused=false,downloadAborted=false,downloadStarted=false,historyReads=0;const sent=[],errors=[],unexpected=[],individual=[];
const history=async(input,init)=>{
  historyReads++;
  if(paused){downloadStarted=true;return new Promise((_,reject)=>{init?.signal?.addEventListener('abort',()=>{downloadAborted=true;reject(new DOMException('aborted','AbortError'));},{once:true});});}
  const query=new URL(String(input)).searchParams,start=Number(query.get('startTime')),end=Number(query.get('endTime'));
  const prices=[100,102,100,102,105,102,99,101,100];
  return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,index)=>{const price=prices[index%prices.length];return [start+index*1000,String(price),String(price),String(price),String(price),'1',start+index*1000+999];}));
};
const cacheDirectory=await mkdtemp(join(tmpdir(),'spot-optimization-browser-'));
const historyCache=new BacktestHistoryCache(cacheDirectory);
const jobs=new OptimizationJobs(history,historyCache);
await mkdir('.logs/qa',{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext({viewport:{width:1500,height:1100},acceptDownloads:true});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(base).origin){await route.fulfill({body:'',contentType:'text/css'});return;}
    if(!path.startsWith('/api/')){await route.continue();return;}
    let data;
    try{
      if(path==='/api/session')data={csrf:'fixture'};
      else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
      else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
      else if(path==='/api/dashboard')data={environment:'demo',stream:'Prueba local',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
      else if(path==='/api/presets/state')data={presets:[]};
      else if(path==='/api/presets'||path==='/api/activations')data=[];
      else if(path==='/api/portfolio')data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[]};
      else if(path==='/api/backtest/optimizations'&&method==='POST'){const body=route.request().postDataJSON();sent.push(body);data=jobs.create(body);}
      else if(path.startsWith('/api/backtest/optimizations/')){
        const id=path.split('/')[4];data=path.endsWith('/cancel')?jobs.cancel(id):jobs.get(id);
      }else if(path==='/api/backtest'&&method==='POST'){const body=backtestSchema.parse(route.request().postDataJSON());individual.push(body);data=await runBacktest(body,history,historyCache);}
      else{unexpected.push(`${method} ${path}`);throw new Error('Unexpected API route');}
      await route.fulfill({json:data});
    }catch(error){await route.fulfill({status:400,json:{error:error.message}});}
  });
  const page=await context.newPage();page.setDefaultTimeout(20_000);page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base);await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  await page.getByLabel('Desde', {exact:true}).fill('2026-10-05');await page.getByLabel('Hasta',{exact:true}).fill('2026-10-06');
  await page.getByLabel('Hora final · Chile').fill('10:30:08');
  await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  const optimizer=page.locator('.optimizer');await expect(optimizer.getByLabel('Tipo de salida a probar')).toHaveValue('trailing');await optimizer.getByLabel('Tipo de salida a probar').selectOption('stop');await optimizer.getByRole('button',{name:'Generar valores automáticamente'}).click();await expect(optimizer.getByLabel('Tipo de salida a probar')).toHaveValue('stop');
  const defaults='0.1; 0.2; 0.3; 0.4; 0.5; 0.6; 0.7; 0.8; 0.9; 1';
  await expect(optimizer.getByLabel('Trailing BUY (%)',{exact:true})).toHaveValue(defaults);
  await expect(optimizer.getByLabel('Salida (%)',{exact:true})).toHaveValue(defaults);
  await expect(optimizer.getByLabel('Activation Price (%)',{exact:true})).toHaveValue(`0; ${defaults}`);
  await expect(optimizer.getByLabel('Activation Price de la b\u00fasqueda')).toHaveValue('percent');
  await expect(optimizer.getByText(/^1100 combinaciones/)).toBeVisible();
  await optimizer.getByLabel('Activation Price de la b\u00fasqueda').selectOption('none');
  await expect(optimizer.getByLabel('Activation Price (%)',{exact:true})).toHaveCount(0);
  await expect(optimizer.getByText(/^100 combinaciones/)).toBeVisible();
  await optimizer.getByLabel('Activation Price de la b\u00fasqueda').selectOption('price');
  await expect(optimizer.getByLabel('Activation Price (USDT)',{exact:true})).toHaveValue('1');
  await optimizer.getByLabel('Activation Price de la b\u00fasqueda').selectOption('percent');
  await expect(optimizer.getByText(/^1100 combinaciones/)).toBeVisible();
  await optimizer.getByRole('button',{name:'Buscar mejores combinaciones'}).click();
  await expect(optimizer.getByRole('heading',{name:'Mejores combinaciones'})).toBeVisible({timeout:30_000});
  assert.equal(historyReads,2);assert.equal((await readdir(cacheDirectory)).filter(name=>name.endsWith('.gz')).length,2);
  assert.equal(sent.length,1);assert.deepEqual(sent[0].variations.entryTrailingPercent,[.1,.2,.3,.4,.5,.6,.7,.8,.9,1]);assert.deepEqual(sent[0].variations.activationValue,[0,...sent[0].variations.entryTrailingPercent]);assert.equal(sent[0].config.activationMode,'percent');
  assert.equal(await optimizer.locator('tbody tr').count(),1100);assert.deepEqual(sent[0].exitModes,['stop']);assert.equal(sent[0].config.exitMode,'stop');assert.equal(await optimizer.getByRole('button',{name:'P\u00e1gina siguiente'}).count(),0);
  await expect(optimizer.getByText(/Días de selección: 2026-10-05/)).toBeVisible();
  await expect(optimizer.getByText(/Días de comprobación: 2026-10-06/)).toBeVisible();
  await page.screenshot({path:'.logs/qa/optimization-desktop.png',fullPage:true});
  const downloadPromise=page.waitForEvent('download');await optimizer.getByRole('button',{name:'Exportar resultados CSV'}).click();
  const download=await downloadPromise;const csv=await readFile(await download.path(),'utf8');assert.equal(csv.trim().split(/\r?\n/).length,1101);
  // Sorting the full table, range filters and filtered export are client-only.
  const table=optimizer.getByRole('table');
  await table.getByRole('button',{name:/^Trailing BUY/}).click();await table.getByRole('button',{name:/^Trailing BUY/}).click();
  assert.match(await table.locator('tbody tr').first().locator('td').nth(2).innerText(),/1,00%/);
  const sortedBuys=(await table.locator('tbody tr td:nth-child(3)').allTextContents()).map(text=>Number.parseFloat(text.replace(',','.')));
  assert.equal(sortedBuys.length,1100);assert.ok(sortedBuys.every((value,index)=>index===0||sortedBuys[index-1]>=value),'All rows, including offscreen rows, must be sorted');
  await optimizer.locator('.optimizer-table-scroll').evaluate(element=>{element.scrollTop=element.scrollHeight;});
  assert.match(await table.locator('tbody tr').last().locator('td').nth(2).innerText(),/0,10%/);
  await expect(optimizer.getByText(/Ejemplo: con 10 d\u00edas y 30%/)).toBeVisible();
  await expect(table.getByRole('button',{name:'Resultado diario \u00b7 d\u00edas de selecci\u00f3n',exact:true})).toBeVisible();
  await optimizer.getByLabel('M\u00ednimo Trailing BUY (%)',{exact:true}).fill('0,5');await optimizer.getByLabel('M\u00e1ximo Trailing BUY (%)',{exact:true}).fill('0,5');
  await optimizer.getByLabel('M\u00ednimo Activation Price',{exact:true}).fill('0,8');await optimizer.getByLabel('M\u00e1ximo Activation Price',{exact:true}).fill('0,8');
  await expect(optimizer.getByText(/^10 de 1100 combinaciones/)).toBeVisible();
  await optimizer.getByLabel('Filtrar tipo de salida').selectOption('stop');
  await optimizer.getByLabel('M\u00ednimo Salida (%)',{exact:true}).fill('0,2');await optimizer.getByLabel('M\u00e1ximo Salida (%)',{exact:true}).fill('0,3');
  await expect(optimizer.getByText(/^2 de 1100 combinaciones/)).toBeVisible();assert.equal(await table.locator('tbody tr').count(),2);assert.equal(sent.length,1);assert.equal(historyReads,2);
  const filteredDownload=page.waitForEvent('download');await optimizer.getByRole('button',{name:'Exportar resultados CSV'}).click();
  const filtered=await filteredDownload,filteredCsv=await readFile(await filtered.path(),'utf8');assert.equal(filteredCsv.trim().split(/\r?\n/).length,3);
  assert.ok(Number(filteredCsv.trim().split(/\r?\n/)[1].split(';')[0])>1,'Filtering must retain original ranking');
  await optimizer.getByLabel('M\u00ednimo Acierto neto',{exact:true}).fill('101');await expect(optimizer.getByText('No hay combinaciones que coincidan con los filtros.',{exact:true})).toBeVisible();
  await optimizer.getByLabel('M\u00ednimo Acierto neto',{exact:true}).fill('');
  await optimizer.getByRole('button',{name:'Probar esta combinación'}).first().click();
  await expect(page.getByText('RESULTADO DE LA PRUEBA',{exact:true})).toBeVisible();
  await expect(page.getByText(/Binance Spot.*2 días desde caché local, 0 descargados/)).toBeVisible();assert.equal(historyReads,2,'Selected strategy should not download the same history again');assert.equal(individual.at(-1).config.exitMode,'stop');assert.equal(individual.at(-1).config.activationMode,'percent');assert.equal(individual.at(-1).config.activationValue,.8);assert.equal(individual.at(-1).config.entryTrailingPercent,.5);
  assert.equal(await page.getByRole('heading',{name:'Buscar combinaciones',exact:true}).count(),0);

  // Completed searches can be restored after leaving this tab.
  await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  await expect(optimizer.getByRole('heading',{name:'Mejores combinaciones'})).toBeVisible();
  await page.getByLabel('Desde', {exact:true}).fill('2026-10-05');await page.getByLabel('Hasta',{exact:true}).fill('2026-10-06');
  // Zero in the activation list mixes disabled activation with positive percentages.
  await page.getByLabel('Hora final \u00b7 Chile').fill('10:30:08');
  await optimizer.getByLabel('Trailing BUY (%)',{exact:true}).fill('0.5; 1');
  await optimizer.getByLabel('Salida (%)',{exact:true}).fill('1');
  await optimizer.getByLabel('Activation Price (%)',{exact:true}).fill('0; 0.1; 0.2');
  await expect(optimizer.getByText(/^6 combinaciones/)).toBeVisible();
  await optimizer.getByRole('button',{name:'Buscar mejores combinaciones'}).click();
  await expect(optimizer.getByText(/^6 combinaciones\. No se exige/)).toBeVisible();assert.equal(historyReads,2);
  await optimizer.getByLabel('M\u00ednimo Activation Price',{exact:true}).fill('0');await optimizer.getByLabel('M\u00e1ximo Activation Price',{exact:true}).fill('0');
  await expect(optimizer.getByText(/^2 de 6 combinaciones/)).toBeVisible();
  assert.ok((await optimizer.locator('tbody tr td:nth-child(5)').allTextContents()).every(text=>text==='Sin activaci\u00f3n'));
  await optimizer.getByRole('button',{name:'Probar esta combinaci\u00f3n'}).first().click();await expect(page.getByText('RESULTADO DE LA PRUEBA',{exact:true})).toBeVisible();
  assert.equal(individual.at(-1).config.activationMode,'none');assert.equal(individual.at(-1).config.activationValue,0);assert.equal(historyReads,2);
  await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();await expect(optimizer.getByRole('heading',{name:'Mejores combinaciones'})).toBeVisible();
  await page.getByLabel('Hora final · Chile').fill('10:30:09');
  paused=true;await optimizer.getByRole('button',{name:'Buscar mejores combinaciones'}).click();
  await expect(optimizer.getByRole('button',{name:'Cancelar búsqueda'})).toBeEnabled();
  await expect.poll(()=>downloadStarted).toBe(true);
  await expect(page.getByLabel('Hora final · Chile')).toBeDisabled();
  await optimizer.getByRole('button',{name:'Cancelar búsqueda'}).click();
  await expect(optimizer.getByText(/Búsqueda cancelada/)).toBeVisible();assert.equal(downloadAborted,true);paused=false;

  // Repetition gets attempt time and wait variations while preserving type and limits.
  await page.getByRole('checkbox',{name:'Repetir en loop después de cada venta'}).check();
  await optimizer.getByRole('button',{name:'Generar valores automáticamente'}).click();
  await expect(optimizer.getByText(/^1521 combinaciones/)).toBeVisible();
  await optimizer.getByLabel('Trailing BUY (%)',{exact:true}).fill('0,5; 1');
  await optimizer.getByLabel('Salida (%)',{exact:true}).fill('1');
  await optimizer.getByLabel('Tiempo por intento (minutos)',{exact:true}).fill('0,5; 2');
  await optimizer.getByLabel('Espera entre compras (minutos)',{exact:true}).fill('0; 1');
  await optimizer.getByLabel('Tipo de salida a probar').selectOption('trailing');
  await expect(optimizer.getByText(/^8 combinaciones/)).toBeVisible();
  await optimizer.getByRole('button',{name:'Buscar mejores combinaciones'}).click();
  await expect(optimizer.getByRole('heading',{name:'Mejores combinaciones'})).toBeVisible();
  assert.equal(sent.at(-1).config.loop,true);assert.deepEqual(sent.at(-1).variations.loopEntryTimeoutSeconds,[.5,2]);
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Mobile page overflow');
  await page.screenshot({path:'.logs/qa/optimization-mobile.png',fullPage:true});
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS: default 1100 combinations, mixed zero/percentage activation, sortable/filterable full table without pagination, explicit exit selector, clear result explanations, filtered CSV, shared persisted history, individual detail, restoration, cancellation, loop minutes and mobile; no trading mutations.');
}finally{jobs.stop();await browser.close();for(const name of await readdir(cacheDirectory))await unlink(join(cacheDirectory,name));await rmdir(cacheDirectory);}
