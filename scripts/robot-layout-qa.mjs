import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { demoSymbols } from '../server/demo.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],rejected=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const config={capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,cancelDropPercent:3,startDelaySeconds:30,cancelOpenDropPercent:3,cancelAfterMinutes:90,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const presets=['BTCUSDT','ETHUSDT','SOLUSDT'].map((symbol,i)=>{
    const startedAt=i<2?`2026-10-14T13:0${i}:00Z`:undefined;
    const run={id:`run-${i}`,environment:'demo',config:{...config,symbol},status:i<2?'COMPLETED':'SCHEDULE_MISSED',entrySubmitted:i<2,createdAt:'2026-10-14T12:00:00Z',startedAt,finishedAt:'2026-10-14T13:30:56Z',realizedPnl:i<2?'1.5':undefined,realizedPercent:i<2?'1.5':undefined,error:i===2?'Inicio omitido: pasó más de un minuto de la hora programada.':undefined};
    return {id:`p-${i}`,environment:'demo',config:{...config,symbol},sortOrder:i+1,createdAt:run.createdAt,updatedAt:run.createdAt,lastRun:run,latestRun:run,lastExecutionAt:startedAt,changes:{session:'-0.49',sessionLowDistance:'0.08'},probability:{probabilidad:90,clasificacion:'MUY FAVORABLE',calculatedAt:'2026-10-17T14:53:00Z',fecha_sesion:'2026-10-17',retorno_1d:-5.92,retorno_3d:-16.83,racha_roja:3,movimiento_fuerte_5d:true}};
  });
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true}};
    else if(path==='/api/dashboard')data={environment:'demo',usdtTotal:'1000',bots:[]};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    assert.equal(route.request().method(),'GET',`UI checks must not send orders or configuration mutations: ${route.request().method()} ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:/Ahora/}).click();
  const rows=page.locator('.presets-table tbody tr');await rows.first().waitFor();
  const symbols=()=>rows.locator('.locked-symbol').allTextContents();
  const sort=page.getByRole('button',{name:/Última ejecución/});await sort.click();
  assert.deepEqual(await symbols(),['ETHUSDT','BTCUSDT','SOLUSDT']);
  assert.equal(await page.locator('.last-execution-column').getAttribute('aria-sort'),'descending');
  await sort.focus();await page.keyboard.press('Enter');assert.deepEqual(await symbols(),['SOLUSDT','BTCUSDT','ETHUSDT']);
  const missed=rows.filter({hasText:'SOLUSDT'}).locator('.table-status[title]');await missed.hover();
  const detail=await missed.getAttribute('title');assert.match(detail,/Estado: Omitido/);assert.match(detail,/Motivo:.*más de un minuto/);assert.match(detail,/Última ejecución: Nunca inició/);assert.match(detail,/Cómo terminó: Inicio omitido/);assert.match(detail,/Finalización:/);
  mkdirSync('.logs/qa',{recursive:true});
  const cancellation=page.locator('.cancellation-cell').first();
  assert.match(await cancellation.innerText(),/Caída desde open\s+3,00%/);
  assert.match(await cancellation.innerText(),/Plazo general\s+90 min/);
  assert.equal(await page.locator('thead th').count(),await rows.first().locator(':scope > td, :scope > th').count());
  assert.ok(!(await page.locator('.presets-panel').innerText()).includes('?'));
  const widths=[1863,1440,1024,768,390,360];
  for(const width of widths){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,`Page must fit at ${width}px`);
    await page.locator('.presets-scroll').evaluate(node=>node.scrollLeft=0);
    await page.screenshot({path:`.logs/qa/robots-layout-${width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:1863,height:1000});
  const nav=await page.locator('.sidebar').boundingBox(),table=await page.locator('.presets-scroll').boundingBox();
  assert.ok(nav.y+nav.height<table.y);
  assert.ok(await page.locator('.presets-scroll').evaluate(node=>node.scrollWidth>1800),'Wide table content must exceed 1800px inside its scroll region');
  assert.ok(await page.locator('.table-actions').first().getByRole('button',{name:'Configurar',exact:true}).isVisible());
  await page.getByRole('button',{name:'Ordenar por Límites del open',exact:true}).click();
  assert.equal(await page.locator('thead th').filter({has:page.getByRole('button',{name:'Ordenar por Límites del open',exact:true})}).getAttribute('aria-sort'),'ascending');
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  console.log('Robot layout QA passed: grouped cancellation values, sorting, status details, top navigation, controls and no page overflow at 1863/1440/1024/768/390/360px.');
}catch(error){await captureQaFailure(pageForFailure,{script:'robot-layout-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
