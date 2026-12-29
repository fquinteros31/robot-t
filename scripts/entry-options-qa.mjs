import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { demoSymbols } from '../server/demo.ts';
import { configSchema } from '../server/rules.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],saved=[],rejected=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const original={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'price',activationValue:65000,cancelDropPercent:4,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const presets=[{id:'existing',environment:'demo',sortOrder:1,config:original,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),changes:{}}];
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;let data=[];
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
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  await page.getByRole('button',{name:'Nueva configuración',exact:true}).click();
  const dialog=page.getByRole('dialog'),activation=dialog.getByRole('region',{name:'Condiciones de entrada',exact:true}).getByLabel('Activation Price',{exact:true});
  // Current form: Activation Price is always visible with default 0, and the entry
  // guards are now "Cancelar por pérdida de fuerza" (preview 2, disabled) and
  // "Cancelar por tiempo sin compra" (preview 30, disabled), both unchecked.
  // cancelDropPercent survives as "Caída para iniciar persecución (%)", visible
  // only while pursuit is on and defaulting to 3; filling it with 0 removes pursuit.
  assert.equal(await activation.inputValue(),'0');
  const weakness=dialog.getByRole('checkbox',{name:'Cancelar por pérdida de fuerza',exact:true}),weaknessDrop=dialog.getByLabel('Caída desde el precio al activar (%)',{exact:true});
  const timeout=dialog.getByRole('checkbox',{name:'Cancelar por tiempo sin compra',exact:true}),timeoutSeconds=dialog.getByLabel('Segundos desde la activación',{exact:true});
  assert.equal(await weakness.isChecked(),false);assert.equal(await weakness.isDisabled(),false);assert.equal(await weaknessDrop.inputValue(),'2');assert.equal(await weaknessDrop.isDisabled(),true);
  assert.equal(await timeout.isChecked(),false);assert.equal(await timeoutSeconds.inputValue(),'30');assert.equal(await timeoutSeconds.isDisabled(),true);
  assert.equal(await dialog.getByRole('checkbox',{name:/Usar Activation Price|Cancelar primera compra/}).count(),0);
  await dialog.locator('summary',{hasText:'Persecución por caída'}).click();
  const pursuit=dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true}),drop=dialog.getByLabel('Caída para iniciar persecución (%)',{exact:true});
  await pursuit.check();assert.equal(await drop.inputValue(),'3');
  await activation.fill('.3');await activation.fill('0');assert.equal(await pursuit.isChecked(),true);
  await drop.fill('0');assert.equal(await pursuit.isChecked(),false);assert.equal(await drop.count(),0);
  assert.equal(await weaknessDrop.isVisible(),true);assert.equal(await activation.isVisible(),true);
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(saved[0].activationMode,'none');assert.equal(saved[0].activationValue,0);assert.equal(saved[0].cancelDropPercent,undefined);assert.equal(saved[0].pursuit,undefined);assert.equal(saved[0].weaknessPercent,undefined);assert.equal(saved[0].activationTimeoutSeconds,undefined);
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();await dialog.getByRole('combobox',{name:'Tipo de Activation Price',exact:true}).selectOption('price');await activation.fill('65000');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(saved[1].activationMode,'price');assert.equal(saved[1].activationValue,65000);assert.equal(saved[1].cancelDropPercent,3);
  await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:/Ahora/}).click();
  await page.locator('.presets-table').getByRole('button',{name:'Configurar',exact:true}).click();assert.equal(await activation.inputValue(),'65000');
  // Existing cancelDropPercent (4) is preserved in the pursuit drop field once pursuit is on.
  await dialog.locator('summary',{hasText:'Persecución por caída'}).click();
  const pursuitExisting=dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true}),dropExisting=dialog.getByLabel('Caída para iniciar persecución (%)',{exact:true});
  await pursuitExisting.check();assert.equal(await dropExisting.inputValue(),'4');
  await activation.fill('0');await dropExisting.fill('0');mkdirSync('.logs/qa',{recursive:true});await activation.scrollIntoViewIfNeeded();await page.screenshot({path:'.logs/qa/entry-options-desktop.png'});
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(saved[2].activationMode,'none');assert.equal(saved[2].cancelDropPercent,undefined);assert.equal(saved[2].pursuit,undefined);
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  // Backtest mirrors the form: Activation Price defaults to 0, weakness/timeout stay
  // unchecked with preview values, and the pursuit drop defaults to 3 once pursuit
  // is on; filling it with 0 removes pursuit (the former "segunda entrada" toggle no
  // longer exists in the backtest form, so the zero-removes-pursuit intent is kept).
  const backtestMain=page.locator('.backtest-primary-entry').first();
  assert.equal(await backtestMain.getByLabel('Activation Price',{exact:true}).inputValue(),'0');
  assert.equal(await page.getByLabel('Caída desde el precio al activar (%)',{exact:true}).inputValue(),'2');
  const backtestPursuit=page.getByRole('checkbox',{name:'Persecución por caída',exact:true}),backtestDrop=page.getByLabel('Caída para iniciar persecución (%)',{exact:true});
  await backtestPursuit.check();assert.equal(await backtestDrop.inputValue(),'3');
  await backtestMain.getByLabel('Activation Price',{exact:true}).fill('0');await backtestDrop.fill('0');
  assert.equal(await backtestPursuit.isChecked(),false);assert.equal(await backtestDrop.count(),0);
  for(const width of [768,1024]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,`Entry options dialog must fit at ${width}px`);}
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  console.log('Entry options QA passed: always-visible fields, default 3/0, zero disables with valid saved payload, exact-price units, existing values, pursuit dependency and backtest/mobile form.');
}catch(error){await captureQaFailure(pageForFailure,{script:'entry-options-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
