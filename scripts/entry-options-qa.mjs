import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { demoSymbols } from '../server/demo.ts';
import { configSchema } from '../server/rules.ts';

const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],saved=[];
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const original={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'price',activationValue:65000,cancelDropPercent:4,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const presets=[{id:'existing',environment:'demo',sortOrder:1,config:original,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),changes:{}}];
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true}};
    else if(path==='/api/dashboard')data={environment:'demo',usdtTotal:'1000',available:'1000',bots:[]};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/presets'&&request.method()==='GET')data=presets;
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/presets')&&['POST','PUT'].includes(request.method())){const body=request.postDataJSON(),config=body.preset?.config??body.config;configSchema.parse(config);saved.push(config);data={ok:true};}
    else if(path==='/api/diagnostics/client')data={ok:true};
    else assert.equal(request.method(),'GET',`Unexpected mutation ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3002',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Nueva configuración',exact:true}).click();
  const dialog=page.getByRole('dialog'),activation=dialog.getByLabel('Activation Price',{exact:true}),cancel=dialog.getByLabel(/Cancelación primera compra/),pursuit=dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true});
  assert.equal(await activation.inputValue(),'0');assert.equal(await cancel.inputValue(),'3');
  assert.equal(await dialog.getByRole('checkbox',{name:/Usar Activation Price|Cancelar primera compra/}).count(),0);
  await pursuit.check();await activation.fill('.3');await activation.fill('0');assert.equal(await pursuit.isChecked(),true);
  await cancel.fill('0');assert.equal(await pursuit.isChecked(),false);assert.equal(await pursuit.isDisabled(),true);
  assert.equal(await cancel.isVisible(),true);assert.equal(await activation.isVisible(),true);
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(saved[0].activationMode,'none');assert.equal(saved[0].activationValue,0);assert.equal(saved[0].cancelDropPercent,undefined);assert.equal(saved[0].pursuit,undefined);
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();await dialog.getByRole('button',{name:'Precio exacto',exact:true}).click();await activation.fill('65000');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(saved[1].activationMode,'price');assert.equal(saved[1].activationValue,65000);assert.equal(saved[1].cancelDropPercent,3);
  await page.locator('.presets-table').getByRole('button',{name:'Configurar',exact:true}).click();assert.equal(await activation.inputValue(),'65000');assert.equal(await cancel.inputValue(),'4');
  await activation.fill('0');await cancel.fill('0');mkdirSync('.logs/qa',{recursive:true});await activation.scrollIntoViewIfNeeded();await page.screenshot({path:'.logs/qa/entry-options-desktop.png'});
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(saved[2].activationMode,'none');assert.equal(saved[2].cancelDropPercent,undefined);
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();assert.equal(await page.getByLabel('Activation Price',{exact:true}).inputValue(),'0');assert.equal(await page.getByLabel(/Cancelación primera compra/).inputValue(),'3');
  await page.getByLabel('Activation Price',{exact:true}).fill('0');await page.getByLabel(/Cancelación primera compra/).fill('0');assert.equal(await page.getByRole('checkbox',{name:'Segunda entrada de persecución',exact:true}).isDisabled(),true);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);assert.deepEqual(errors,[]);
  console.log('Entry options QA passed: always-visible fields, default 3/0, zero disables with valid saved payload, exact-price units, existing values, pursuit dependency and backtest/mobile form.');
}finally{await browser.close();}
