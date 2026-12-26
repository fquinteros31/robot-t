import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { OptimizationJobs } from '../server/backtest-optimization.ts';

// Frontend + real job manager with intercepted API and fixture history only.
// No accounts, trading database, credentials or requests to Binance.
const base=process.env.QA_URL??'http://127.0.0.1:3012';
const multi=process.env.QA_MULTI==='1';
const historyGaps=process.env.QA_HISTORY_GAPS==='1';
let releaseSecond;const secondGate=new Promise(resolve=>{releaseSecond=resolve;});
const prices=[100,99,100,104,103,101,100,100];
const jobs=new OptimizationJobs(async(input,init)=>{
  const symbol=new URL(String(input)).searchParams.get('symbol');
  if(multi&&symbol==='ETHUSDT')await secondGate;
  await new Promise((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(new DOMException('aborted','AbortError'));};
    const timer=setTimeout(()=>{init?.signal?.removeEventListener('abort',abort);resolve();},70);
    init?.signal?.addEventListener('abort',abort,{once:true});
    if(init?.signal?.aborted)abort();
  });
  const query=new URL(String(input)).searchParams,start=Number(query.get('startTime')),end=Number(query.get('endTime'));
  if(historyGaps&&symbol==='BTCUSDT'&&new Date(start).toISOString().slice(0,10)<'2026-10-03')return Response.json([]);
  if(multi&&symbol==='SOLUSDT')return Response.json([]);
  return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{
    const p=prices[i%prices.length];return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];
  }));
});
// Chrome needs a real HTTP attachment response for native streamed downloads.
// This private fixture server serves only files created by the fixture jobs.
const fileServer=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://fixture').pathname;
    if(!/^\/api\/backtest\/optimizations\/[^/]+\/(?:coins\/[^/]+\/)?files\//.test(path)){
      // Frontend assets only. Other API routes must be intercepted by the fixture.
      if(path.startsWith('/api/'))throw new Error(`Unexpected real API request: ${path}`);
      const upstream=await fetch(`${base}${req.url}`);
      res.writeHead(upstream.status,{'Content-Type':upstream.headers.get('content-type')??'text/plain'});
      res.end(Buffer.from(await upstream.arrayBuffer()));return;
    }
    const parts=path.split('/');
    const kind=parts.at(-1),file=jobs.file(parts[4],kind,parts[5]==='coins'?parts[6]:undefined);
    res.writeHead(200,{'Content-Type':kind==='guide'?'text/markdown':'text/csv','Content-Disposition':`attachment; filename="${file.filename}"`});
    createReadStream(file.path).on('error',()=>res.destroy()).pipe(res);
  }catch(error){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}));}
});
await new Promise(resolve=>fileServer.listen(0,'127.0.0.1',resolve));
const fileOrigin=`http://127.0.0.1:${fileServer.address().port}`;
const browser=await chromium.launch({channel:'chrome',headless:true});
const qaErrors=[];
try{
  const context=await browser.newContext({viewport:{width:1500,height:1100},acceptDownloads:true});
  const requests=[],errors=qaErrors,unexpected=[];
  await context.route('https://fonts.googleapis.com/**',route=>route.fulfill({body:'',contentType:'text/css'}));
  await context.route(/\/api\/(?!backtest\/optimizations\/[^/]+\/(?:coins\/[^/]+\/)?files\/)/,async route=>{
    const url=new URL(route.request().url()),path=url.pathname;
    assert.equal(url.origin,fileOrigin);
    let data=[];
    try{
      if(path==='/api/session')data={csrf:'fixture'};
      else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
      else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
      else if(path==='/api/dashboard')data={environment:'demo',stream:'Prueba local',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
      else if(path==='/api/portfolio')data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[]};
      else if(path==='/api/presets/state')data={presets:[]};
      else if(path==='/api/presets'||path==='/api/activations')data=[];
      else if(path==='/api/backtest/optimizations'&&route.request().method()==='POST'){
        const input=route.request().postDataJSON();requests.push(input);data=jobs.create(input);
      }else if(path.startsWith('/api/backtest/optimizations/')){
        const parts=path.split('/'),id=parts[4];
        data=parts[5]==='cancel'?jobs.cancel(id):jobs.get(id);
        assert.equal(data.result,undefined,'File job must not send candidates to the browser');
      }else unexpected.push(path);
      await route.fulfill({json:data});
    }catch(error){await route.fulfill({status:400,json:{error:error.message}});}
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.goto(fileOrigin);await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  await page.getByLabel('Desde',{exact:true}).fill('2026-10-01');await page.getByLabel('Hasta',{exact:true}).fill('2026-10-11');
  await page.getByLabel('Hora final · Chile',{exact:true}).fill('10:30:08');await page.getByLabel('Incluir sábados y domingos',{exact:true}).check();
  await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  const optimizer=page.locator('.optimizer');
  const defaults='0.1; 0.2; 0.3; 0.4; 0.5; 0.6; 0.7; 0.8; 0.9; 1';
  await expect(optimizer.getByLabel('Trailing BUY (%)',{exact:true})).toHaveValue(defaults);
  await expect(optimizer.getByLabel('Salida (%)',{exact:true})).toHaveValue(defaults);
  await expect(optimizer.getByLabel('Activation Price (%)',{exact:true})).toHaveValue(`0; ${defaults}`);
  await expect(optimizer.getByLabel('Solo combinaciones con resultado total del período positivo')).not.toBeChecked();
  await optimizer.getByLabel('Destino del reporte').selectOption('files');
  await optimizer.getByLabel('Activation Price de la búsqueda').selectOption('none');
  await optimizer.getByLabel('Trailing BUY (%)',{exact:true}).fill('0.5; 10');
  await optimizer.getByLabel('Salida (%)',{exact:true}).fill('1');
  await optimizer.getByLabel('Solo combinaciones con resultado total del período positivo').check();
  await expect(optimizer.getByLabel('Mínimo de operaciones cerradas',{exact:true})).toHaveCount(0);
  if(multi){
    await page.getByLabel('Hasta',{exact:true}).fill(historyGaps?'2026-10-03':'2026-10-01');
    await optimizer.getByLabel('Monedas para el reporte CSV').fill('BTC; ETH; SOL; BNB; XRP');
    await optimizer.getByRole('button',{name:'Generar archivos CSV en segundo plano'}).click();
    const btc=optimizer.getByRole('region',{name:'Reporte BTCUSDT',exact:true});
    await expect(btc.getByText('Archivos disponibles',{exact:false})).toBeVisible({timeout:20000});
    await expect(optimizer.getByText(/Moneda actual: ETHUSDT/)).toBeVisible();
    await expect(optimizer.getByRole('table')).toHaveCount(0);
    const downloadPromise=page.waitForEvent('download');await btc.getByRole('link',{name:/^Descargar resultados CSV/}).click();
    const download=await downloadPromise;assert.ok(download.suggestedFilename().includes(historyGaps?'BTCUSDT_2026-10-03_':'BTCUSDT_2026-10-01_'));
    const csv=await readFile(await download.path(),'utf8');assert.match(csv,/BTCUSDT/);
    if(historyGaps){
      await expect(btc.getByText(/Se encontraron datos completos desde 2026-10-03 hasta 2026-10-03/)).toBeVisible();
      await btc.getByText('Ver fechas omitidas',{exact:true}).click();await expect(btc.getByText('2026-10-01, 2026-10-02',{exact:true})).toBeVisible();
      const rows=csv.trim().split(/\r?\n/),headers=rows[0].split(';');assert.equal(rows[1].split(';')[headers.indexOf('desde')],'2026-10-03');
      const guidePromise=page.waitForEvent('download');await btc.getByRole('link',{name:/^Descargar guía para IA/}).click();
      const guideDownload=await guidePromise,guide=await readFile(await guideDownload.path(),'utf8');assert.match(guide,/Período seleccionado: 2026-10-01 a 2026-10-03/);assert.match(guide,/Días omitidos.*2026-10-01, 2026-10-02/);
    }
    const batchId=await page.evaluate(()=>sessionStorage.getItem('spot-backtest-optimization:batch:false'));assert.equal(jobs.get(batchId).status,'running');
    releaseSecond();
    await expect(optimizer.getByRole('region',{name:'Reporte XRPUSDT',exact:true}).getByText(/Archivos disponibles/)).toBeVisible({timeout:20000});
    await expect(optimizer.getByRole('region',{name:'Reporte SOLUSDT',exact:true}).getByText(/No se pudo generar/)).toBeVisible();
    assert.deepEqual(requests[0].symbols,['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT']);
    await page.reload();await page.getByRole('button',{name:'Probar robot',exact:true}).click();await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
    await expect(optimizer.getByText(/Lista recuperada/)).toBeVisible();await expect(optimizer.getByRole('region',{name:'Reporte BTCUSDT',exact:true}).getByRole('link',{name:/^Descargar resultados CSV/})).toBeVisible();
    assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
    console.log('PASS: five sequential coins, BTC download while ETH runs, SOL without available days followed by remaining coins, effective dates and skipped-day notice when requested, isolated filenames and recovered batch; fixture history only.');
  }else{
  await optimizer.getByRole('button',{name:'Generar archivos CSV en segundo plano'}).click();
  await expect(optimizer.getByText(/Bloque .* de 2/)).toBeVisible();
  await expect(optimizer.getByRole('heading',{name:'Archivos del período completo'})).toBeVisible({timeout:20000});
  await expect(optimizer.getByRole('table')).toHaveCount(0);
  assert.equal(requests[0].exportOnly,true);assert.equal(requests[0].minCompletedTrades,0);assert.equal(requests[0].positiveOnly,true);
  await expect(optimizer.getByText(/2 combinaciones calculadas · 1 exportadas/)).toBeVisible();
  for(const [name,suffix] of [['Descargar resultados CSV','.csv'],['Descargar mercado por día CSV','_mercado.csv'],['Descargar guía para IA','_guia_IA.md']]){
    const downloading=page.waitForEvent('download');await optimizer.getByRole('link',{name:new RegExp(`^${name}`)}).click();
    const download=await downloading,content=await readFile(await download.path(),'utf8');
    assert.equal(download.suggestedFilename(),`combinaciones_BTCUSDT_2026-10-01_a_2026-10-11_103000-103008${suffix}`);
    if(suffix==='.csv'){assert.equal(content.includes('combinacion_id'),false);assert.equal(content.includes('_json'),false);const rows=content.trim().split(/\r?\n/);assert.equal(rows.length,2);const index=rows[0].split(';').indexOf('resultado_total_periodo');assert.ok(Number(rows[1].split(';')[index])>0);}
    if(suffix==='_mercado.csv')assert.equal(content.trim().split(/\r?\n/).length,12);
    if(suffix==='_guia_IA.md'){assert.match(content,/Días de selección: 7. Días de comprobación: 4/);assert.match(content,/acumulado único del rango/);assert.match(content,/estrictamente mayor que 0%/);}
  }
  await page.reload();await page.getByRole('button',{name:'Probar robot',exact:true}).click();await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  await expect(optimizer.getByText(/Último reporte recuperado/)).toBeVisible();await expect(optimizer.getByRole('table')).toHaveCount(0);
  await optimizer.getByRole('button',{name:'Limpiar resultado',exact:true}).click();
  await page.getByLabel('Desde',{exact:true}).fill('2026-10-01');await page.getByLabel('Hasta',{exact:true}).fill('2026-10-11');await page.getByLabel('Hora final · Chile',{exact:true}).fill('10:30:09');
  await optimizer.getByLabel('Destino del reporte').selectOption('files');await optimizer.getByLabel('Activation Price de la búsqueda').selectOption('none');
  await optimizer.getByLabel('Trailing BUY (%)',{exact:true}).fill('0.5; 1');await optimizer.getByLabel('Salida (%)',{exact:true}).fill('1');
  await optimizer.getByRole('button',{name:'Generar archivos CSV en segundo plano'}).click();await optimizer.getByRole('button',{name:'Cancelar búsqueda'}).click();
  await expect(optimizer.getByText(/Búsqueda cancelada/)).toBeVisible();await expect(optimizer.getByRole('link',{name:/^Descargar resultados CSV/})).toHaveCount(0);
  await optimizer.getByLabel('Solo combinaciones con resultado total del período positivo').check();await optimizer.getByLabel('Costos estimados por lado (%)').fill('2');
  await optimizer.getByRole('button',{name:'Generar archivos CSV en segundo plano'}).click();
  await expect(optimizer.getByText(/Ninguna combinación terminó el período en positivo/)).toBeVisible({timeout:20000});
  const emptyDownloadPromise=page.waitForEvent('download');await optimizer.getByRole('link',{name:/^Descargar resultados CSV/}).click();
  const emptyDownload=await emptyDownloadPromise,emptyCsv=await readFile(await emptyDownload.path(),'utf8');assert.equal(emptyCsv.trim().split(/\r?\n/).length,1);
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS: defaults include zero activation, positive-only full-period files and empty report, block progress, streamed downloads, compact CSV, restoration and cancellation; fixture history only.');
  }
}catch(error){
  const page=browser.contexts()[0]?.pages()[0];
  if(page)console.error(JSON.stringify({errors:qaErrors,url:page.url(),body:(await page.locator('body').innerText()).slice(0,1200)}));
  throw error;
}finally{releaseSecond();await jobs.stop();await browser.close();await new Promise(resolve=>fileServer.close(resolve));}
