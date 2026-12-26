import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { demoSymbols } from '../server/demo.ts';
import { configSchema } from '../server/rules.ts';
import { importPresetsCsv } from '../shared/robot-csv.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],writes=[];
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopMaxBuys:3,loopBuyWaitMinutes:5};
  let preset={id:randomUUID(),sortOrder:1,environment:'demo',config,loopEnabled:true,changes:{},lastRun:{status:'COMPLETED',config,loopBuyCount:1,loopRestartAt:new Date(Date.now()+300_000).toISOString()}};
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(method!=='GET'){
      const body=route.request().postDataJSON();writes.push({path,body});assert.equal(method,'PUT');assert.equal(path,`/api/presets/${preset.id}`);configSchema.parse(body.config);preset={...preset,...body};return route.fulfill({json:preset});
    }
    if(path==='/api/presets')data=[preset];
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:/Repetición/}).click();
  await page.getByText('Esperando siguiente compra',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'■ Detener',exact:true}).isEnabled(),true);
  await page.getByRole('button',{name:'Configurar',exact:true}).click();const dialog=page.getByRole('dialog'),wait=dialog.getByLabel('Espera entre compras (minutos)');assert.equal(await wait.inputValue(),'5');
  await wait.fill('-1');await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();assert.equal(writes.length,0);
  await wait.fill('1,5');await dialog.getByLabel('Monto de referencia').click();assert.equal(await wait.inputValue(),'1.5');
  await wait.press('ArrowUp');assert.equal(await wait.inputValue(),'1.5');assert.equal(await wait.getAttribute('type'),'text');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(writes[0].body.config.loopBuyWaitMinutes,1.5);
  await page.getByText('Espera 1.5 min entre compras',{exact:true}).waitFor();
  const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'Descargar CSV',exact:true}).click();const csv=await readFile(await (await downloaded).path(),'utf8');assert.equal(importPresetsCsv(csv)[0].config.loopBuyWaitMinutes,1.5);
  await page.getByRole('button',{name:'Replicar',exact:true}).click();assert.equal(await wait.inputValue(),'1.5');await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();assert.equal(await wait.inputValue(),'0');await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();assert.equal(await wait.count(),0);await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  assert.deepEqual(errors,[]);console.log('PASS: cooldown status, stop during wait, decimal field, validation, save, CSV, replication and default zero only for repetition.');
}finally{await browser.close();}
