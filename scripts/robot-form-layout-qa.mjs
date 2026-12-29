import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { demoSymbols } from '../server/demo.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[],rejected=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const config={cancelDropPercent:3,capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const presets=['BTCUSDT','ETHUSDT','SOLUSDT'].map((symbol,i)=>{
    const startedAt=i<2?`2026-10-14T13:0${i}:00Z`:undefined;
    const run={id:`run-${i}`,environment:'demo',config:{...config,symbol},status:i<2?'COMPLETED':'SCHEDULE_MISSED',entrySubmitted:i<2,createdAt:'2026-10-14T12:00:00Z',startedAt,finishedAt:'2026-10-14T13:30:56Z',realizedPnl:i<2?'1.5':undefined,realizedPercent:i<2?'1.5':undefined,error:i===2?'Inicio omitido: pasó más de un minuto de la hora programada.':undefined};
    return {id:`p-${i}`,environment:'demo',config:{...config,symbol},sortOrder:i+1,createdAt:run.createdAt,updatedAt:run.createdAt,lastRun:run,latestRun:run,lastExecutionAt:startedAt,changes:{}};
  });
  presets.push({...presets[0],id:'repeat',config:{...presets[0].config,loop:true,reservePercent:25,cancelDropPercent:undefined,loopMaxBuys:2,loopEntryTimeoutSeconds:120,loopBuyWaitMinutes:0},lastRun:undefined,latestRun:undefined});
  const saved=[];
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(route.request().method()==='PUT'){saved.push(route.request().postDataJSON());await route.fulfill({json:{ok:true}});return;}
    if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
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
    assert.equal(route.request().method(),'GET','UI checks must not send orders or configuration mutations');
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:/Ahora/}).click();

  mkdirSync('.logs/qa',{recursive:true});
  await page.locator('.presets-table tbody tr').filter({hasText:'BTCUSDT'}).getByRole('button',{name:'Configurar',exact:true}).click();
  const dialog=page.getByRole('dialog'),body=dialog.locator('.modal-body');
  await dialog.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished));});
  await dialog.locator('.strategy-fields input').first().waitFor();
  // Current form: strategy fields are Trailing BUY plus the Activation
  // Price/loss-of-force/time-without-buy group (6 inputs incl. both toggles).
  // The Activation Price, weakness drop and timeout inputs share one row.
  const strength=dialog.getByRole('group',{name:'Activation Price y pérdida de fuerza',exact:true});
  const boxes=await Promise.all([strength.getByLabel('Activation Price',{exact:true}).boundingBox(),strength.getByLabel('Caída desde el precio al activar (%)',{exact:true}).boundingBox(),strength.getByLabel('Segundos desde la activación',{exact:true}).boundingBox()]);
  assert.ok(boxes.every(Boolean),JSON.stringify(boxes));
  assert.ok(Math.max(...boxes.map(b=>b.y))-Math.min(...boxes.map(b=>b.y))<3,JSON.stringify(boxes));
  assert.ok(boxes.every(b=>b.width<=360),JSON.stringify(boxes));
  assert.equal(await dialog.getByLabel('Trailing BUY nativo',{exact:false}).count(),1);
  // The dialog fits the 1440x900 viewport with a sticky footer; the body scrolls
  // internally instead of fitting every section without scrolling.
  const dialogBox=await dialog.boundingBox();
  assert.ok(dialogBox&&dialogBox.x>=0&&dialogBox.y>=0&&dialogBox.x+dialogBox.width<=1440&&dialogBox.y+dialogBox.height<=900,JSON.stringify(dialogBox));
  assert.ok(await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).isVisible());
  await dialog.getByRole('button',{name:'Programar inicio',exact:true}).click();
  await dialog.getByRole('checkbox',{name:'Usar plazo general',exact:true}).check();
  const aligned=await dialog.locator('.execution-fields').evaluate(node=>Array.from(node.querySelectorAll('input:not([type="checkbox"])')).map(input=>input.getBoundingClientRect().y));
  assert.equal(aligned.length,3);assert.ok(Math.max(...aligned)-Math.min(...aligned)<3,JSON.stringify(aligned));
  await page.screenshot({path:'.logs/qa/compact-normal-desktop.png'});
  await dialog.getByLabel('Posici\u00f3n a vender',{exact:false}).fill('50');
  await dialog.getByRole('checkbox',{name:'Confirmo esta venta parcial',exact:true}).check();
  await dialog.locator('summary',{hasText:'Persecuci\u00f3n por ca\u00edda'}).click();
  await dialog.getByRole('checkbox',{name:'Persecuci\u00f3n por ca\u00edda',exact:true}).check();
  const pursuit=dialog.getByRole('group',{name:'Persecuci\u00f3n por ca\u00edda',exact:true});
  assert.equal(await pursuit.getByLabel('Ca\u00edda para iniciar persecuci\u00f3n (%)',{exact:true}).inputValue(),'3');
  await dialog.getByRole('region',{name:'Condiciones de entrada',exact:true}).getByLabel('Activation Price',{exact:true}).fill('0.5');
  await pursuit.getByRole('textbox',{name:'Activation Price',exact:true}).fill('0.3');
  // "Segunda oportunidad" was removed from the form in a previous phase; the
  // current follow-up toggle is "Omitir compra principal (solo rebotes)", which
  // forces pursuit on (checkbox checked and disabled) with its own fields.
  await pursuit.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).check();
  assert.equal(await pursuit.getByRole('checkbox',{name:'Persecuci\u00f3n por ca\u00edda',exact:true}).isChecked(),true);
  assert.equal(await pursuit.getByRole('checkbox',{name:'Persecuci\u00f3n por ca\u00edda',exact:true}).isDisabled(),true);
  const opportunity=pursuit;
  await dialog.getByLabel('Posici\u00f3n a vender',{exact:false}).fill('100');
  await body.evaluate(node=>node.scrollTop=0);
  await page.screenshot({path:'.logs/qa/normal-followups-desktop.png'});
  await dialog.getByLabel('Posici\u00f3n a vender',{exact:false}).fill('50');
  for(const width of [768,1024]){await page.setViewportSize({width,height:1000});assert.ok(await body.evaluate(node=>node.scrollWidth<=node.clientWidth+1),`Configuration dialog body must fit at ${width}px`);}
  await page.setViewportSize({width:390,height:844});assert.ok(await body.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  await opportunity.getByRole('textbox',{name:'Activation Price',exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:'.logs/qa/normal-followups-mobile.png'});
  await page.setViewportSize({width:1440,height:900});
  await dialog.getByRole('combobox',{name:'Tipo de salida',exact:true}).selectOption('stop');
  await dialog.getByRole('button',{name:'Guardar configuraci\u00f3n',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(saved[0].config.reservePercent,0);assert.equal(saved[0].config.activationValue,.5);assert.equal(saved[0].config.exitMode,'stop');assert.equal(saved[0].config.cancelDropPercent,3);assert.equal(saved[0].config.sellPercent,50);assert.equal(saved[0].config.partialConfirmed,true);assert.equal(saved[0].config.pursuit.activationValue,.3);assert.equal(saved[0].config.pursuitOnly,true);assert.equal(saved[0].config.secondOpportunity,undefined);
  await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:/Repetici\u00f3n/}).click();
  await page.locator('.presets-table').getByRole('button',{name:'Configurar',exact:true}).click();
  assert.equal(await dialog.getByLabel('Reserva adicional',{exact:false}).count(),0);
  assert.ok(await dialog.getByLabel('Trailing BUY nativo',{exact:false}).first().isVisible());
  assert.ok(await dialog.getByLabel('Activation Price',{exact:true}).first().isVisible());
  await page.screenshot({path:'.logs/qa/compact-repeat-desktop.png'});
  await dialog.getByRole('checkbox',{name:/Activar despu\u00e9s de ca\u00edda/}).check();
  await dialog.getByLabel('Ca\u00edda para activar (%)',{exact:false}).fill('4');
  await page.setViewportSize({width:390,height:844});
  assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  assert.ok(await body.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  await page.screenshot({path:'.logs/qa/compact-repeat-mobile.png'});
  await dialog.getByRole('button',{name:'Guardar configuraci\u00f3n',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(saved[1].config.reservePercent,0);assert.equal(saved[1].config.loop,true);assert.equal(saved[1].config.loopActivationDropPercent,-4);
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  console.log('Compact configuration QA passed: aligned strength parameters, dialog fits 1440x900 with internal scroll, pursuit-only toggle, normal/repeat saves and mobile overflow checks.');
}catch(error){await captureQaFailure(pageForFailure,{script:'robot-form-layout-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
