import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { demoSymbols } from '../server/demo.ts';

const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const config={capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const presets=['BTCUSDT','ETHUSDT','SOLUSDT'].map((symbol,i)=>{
    const startedAt=i<2?`2026-10-14T13:0${i}:00Z`:undefined;
    const run={id:`run-${i}`,environment:'demo',config:{...config,symbol},status:i<2?'COMPLETED':'SCHEDULE_MISSED',entrySubmitted:i<2,createdAt:'2026-10-14T12:00:00Z',startedAt,finishedAt:'2026-10-14T13:30:56Z',realizedPnl:i<2?'1.5':undefined,realizedPercent:i<2?'1.5':undefined,error:i===2?'Inicio omitido: pasó más de un minuto de la hora programada.':undefined};
    return {id:`p-${i}`,environment:'demo',config:{...config,symbol},sortOrder:i+1,createdAt:run.createdAt,updatedAt:run.createdAt,lastRun:run,latestRun:run,lastExecutionAt:startedAt,changes:{}};
  });
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true}};
    else if(path==='/api/dashboard')data={environment:'demo',usdtTotal:'1000',bots:[]};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    assert.equal(route.request().method(),'GET','UI checks must not send orders or configuration mutations');
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3002',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const rows=page.locator('.presets-table tbody tr');await rows.first().waitFor();
  const symbols=()=>rows.locator('.locked-symbol').allTextContents();
  const sort=page.getByRole('button',{name:/Última ejecución/});await sort.click();
  assert.deepEqual(await symbols(),['ETHUSDT','BTCUSDT','SOLUSDT']);
  assert.equal(await page.locator('.last-execution-column').getAttribute('aria-sort'),'descending');
  await sort.click();assert.deepEqual(await symbols(),['SOLUSDT','BTCUSDT','ETHUSDT']);
  const missed=rows.filter({hasText:'SOLUSDT'}).locator('.table-status');await missed.hover();
  const detail=await missed.getAttribute('title');assert.match(detail,/Estado: Omitido/);assert.match(detail,/Motivo:.*más de un minuto/);assert.match(detail,/Última ejecución: Nunca inició/);assert.match(detail,/Cómo terminó: Inicio omitido/);assert.match(detail,/Finalización:/);
  await page.getByRole('button',{name:'Importar robot desde texto',exact:true}).click();
  const dialog=page.getByRole('dialog');
  async function verifyDialog(){await dialog.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished));});const box=await dialog.boundingBox();assert.ok(box.width>=1000);assert.ok(Math.abs(box.x+(box.width/2)-720)<2);}
  await verifyDialog();mkdirSync('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/csv-import-wide.png'});
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  await rows.filter({hasText:'BTCUSDT'}).getByRole('button',{name:'Configurar',exact:true}).click();await verifyDialog();
  await page.screenshot({path:'.logs/qa/robot-config-wide.png'});
  await dialog.getByRole('button',{name:'Cerrar',exact:true}).click();
  await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'Importar robot desde texto',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'.logs/qa/csv-import-mobile.png'});assert.deepEqual(errors,[]);
  console.log('Robot table QA passed: actual-date sorting both directions, detailed state, wide centered CSV/configuration dialogs and mobile layout.');
}finally{await browser.close();}
