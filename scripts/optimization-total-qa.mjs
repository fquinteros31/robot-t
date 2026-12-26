import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Fixture API only; never reads an account, historical API or trading database.
const base=process.env.QA_URL??'http://127.0.0.1:3012';
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext({viewport:{width:1500,height:1100},acceptDownloads:true});
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.1,activationMode:'percent',activationValue:.1,exitMode:'trailing',exitPercent:.1,sellPercent:100,partialConfirmed:false};
  const metrics=(days,total)=>({days,daysWithData:days,completedTrades:days,openTrades:0,netPnlPercent:total,averageDailyNetPercent:total/days,closedNetPnlPercent:total,winRate:50,worstDayPercent:-1,worstTradeDrawdownPercent:-1});
  const candidates=[
    {id:1,config,eligible:true,training:metrics(3,3),validation:metrics(2,-.5)},
    {id:2,config:{...config,entryTrailingPercent:.2},eligible:true,training:metrics(3,2)},
    {id:3,config:{...config,entryTrailingPercent:.3},eligible:true,training:metrics(3,1),validation:metrics(2,-2)}
  ];
  const result={request:{config,dateFrom:'2026-10-05',dateTo:'2026-10-09',startTime:'10:30:00',endTime:'10:40:00',includeWeekends:false,variations:{entryTrailingPercent:[.1,.2,.3]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:30,minCompletedTrades:1,criterion:'profit'},candidates,combinations:3,eligible:3,trainingDates:['2026-10-05','2026-10-06','2026-10-07'],validationDates:['2026-10-08','2026-10-09'],missingDates:[],costPerSidePercent:.1,criterion:'profit'};
  result.analysisVersion=2;
  result.marketDays=[{date:'2026-10-05',openPrice:100,lastPrice:102,highPrice:105,lowPrice:99,changePercent:2,maxRiseFromOpenPercent:5,maxFallFromOpenPercent:-1}];
  for(const candidate of candidates)for(const metrics of [candidate.training,candidate.validation].filter(Boolean)){metrics.bestTradeMaxGainPercent=4;metrics.bestDayPercent=2;metrics.wins=1;metrics.losses=1;metrics.daysWithEntry=1;}
  const job={id:'00000000-0000-4000-8000-000000000001',status:'completed',completedUnits:15,totalUnits:15,combinations:3,createdAt:new Date().toISOString(),finishedAt:new Date().toISOString(),result};
  const unexpected=[],errors=[];
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname;
    if(url.origin!==new URL(base).origin){await route.fulfill({body:'',contentType:'text/css'});return;}
    if(!path.startsWith('/api/')){await route.continue();return;}
    let data=[];
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
    else if(path==='/api/dashboard')data={environment:'demo',stream:'Prueba local',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/portfolio')data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[]};
    else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/presets'||path==='/api/activations')data=[];
    else if(path.startsWith('/api/backtest/optimizations'))data=job;
    else unexpected.push(path);
    await route.fulfill({json:data});
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base);await page.getByRole('button',{name:'Probar robot',exact:true}).click();await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  const optimizer=page.locator('.optimizer');await optimizer.getByRole('button',{name:'Buscar mejores combinaciones'}).click();
  const table=optimizer.getByRole('table');await expect(table.locator('tbody tr')).toHaveCount(3);
  const cells=()=>table.locator('tbody tr td:nth-child(2) strong');
  assert.deepEqual(await cells().allTextContents(),['+2,50%','+2,00%','-1,00%']);
  await table.getByRole('button',{name:/^Resultado total del período/}).click();
  assert.deepEqual(await cells().allTextContents(),['-1,00%','+2,00%','+2,50%']);
  await table.getByRole('button',{name:/^Resultado total del período/}).click();
  assert.deepEqual(await cells().allTextContents(),['+2,50%','+2,00%','-1,00%']);
  await optimizer.getByLabel('Mínimo Resultado total del período (%)',{exact:true}).fill('2,4');await expect(table.locator('tbody tr')).toHaveCount(1);
  const downloading=page.waitForEvent('download');await optimizer.getByRole('button',{name:'Exportar resultados CSV'}).click();
  const download=await downloading,csv=await readFile(await download.path(),'utf8'),lines=csv.trim().split(/\r?\n/),headers=lines[0].split(';');
  assert.equal(download.suggestedFilename(),'combinaciones_BTCUSDT_2026-10-05_a_2026-10-09_103000-104000.csv');
  assert.equal(lines.length,2);assert.equal(Number(lines[1].split(';')[headers.indexOf('resultado_total_periodo')]),2.5);
  await expect(optimizer.getByPlaceholder('Moneda o parámetro')).toHaveCount(0);
  const guidePromise=page.waitForEvent('download');await optimizer.getByRole('button',{name:'Descargar guía para IA'}).click();
  const guideDownload=await guidePromise,guide=await readFile(await guideDownload.path(),'utf8');
  assert.match(guide,/Selección \(antes entrenamiento\)/);assert.match(guide,/Exportadas 1 de 3/);assert.match(guide,/mayor_subida_desde_entrada_seleccion/);
  const marketPromise=page.waitForEvent('download');await optimizer.getByRole('button',{name:'Exportar mercado por día CSV'}).click();
  const marketDownload=await marketPromise,market=await readFile(await marketDownload.path(),'utf8');assert.match(market,/BTCUSDT;2026-10-05/);
  await page.reload();await page.getByRole('button',{name:'Probar robot',exact:true}).click();await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  await expect(optimizer.getByText(/Último resultado recuperado/)).toBeVisible();
  await expect(optimizer.getByRole('table').locator('tbody tr')).toHaveCount(3);
  await expect(optimizer.getByText(/Es el acumulado del rango completo, no el promedio diario/)).toBeVisible();
  await optimizer.getByRole('button',{name:'Limpiar resultado',exact:true}).click();await expect(optimizer.getByRole('table')).toHaveCount(0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('spot-backtest-optimization:BTCUSDT:false')),null);
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS: totals, sorting, filtering, CSV/guide/market downloads and filenames, restored result and clearing; fixture API only.');
}finally{await browser.close();}
