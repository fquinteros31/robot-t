import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { demoSymbols } from '../server/demo.ts';
import { runBacktest } from '../server/backtest.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API/backtest; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
const cache=new BacktestHistoryCache(),requests=[],results=[],errors=[],rejected=[];
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{const p=i<10?100:i<20?110:i<30?104.5:i<40?106:100;return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
let browser,pageForFailure;
try{
 browser=await launchQaBrowser();const page=await browser.newPage({viewport:{width:1600,height:1400}});pageForFailure=page;
 await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;let data=[];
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
  else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true,testnet:false,real:false}};
  else if(path==='/api/dashboard')data={environment:'demo',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
  else if(path==='/api/symbols')data=demoSymbols;
  else if(path.startsWith('/api/price/'))data={price:'60000'};
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/backtest'){const body=route.request().postDataJSON();requests.push(body);data=await runBacktest(body,history,cache);results.push(data);}
  else if(!['/api/presets','/api/activations','/api/diagnostics/client','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'].includes(path))throw new Error(`Unexpected API ${path}`);
  await route.fulfill({json:data});
 });

 await page.goto(server.url,{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');
 await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:31:00');
 await form.getByRole('checkbox',{name:'Repetir en loop después de cada venta',exact:true}).check();await expect(form.getByLabel('Referencia de la caída')).toHaveCount(0);await form.getByRole('checkbox',{name:'Activar después de caída',exact:true}).check();await expect(form.getByLabel('Referencia de la caída')).toHaveValue('attempt');await form.getByLabel('Caída para activar (%)').fill('5');await form.getByLabel('Espera máxima de caída (minutos)').fill('5');await form.getByLabel('Trailing BUY (%)',{exact:false}).fill('1');
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(results.at(-1).days[0].trades.length,0);
 await form.getByLabel('Referencia de la caída').selectOption('rolling-high');await expect(form.getByLabel('Período del máximo (minutos)')).toHaveValue('5');await expect(form.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:true})).toHaveCount(0);await form.getByLabel('Período del máximo (minutos)').fill('3');
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();const last=requests.at(-1).config;assert.equal(last.loopDropReference,'rolling-high');assert.equal(last.loopDropWindowMinutes,3);assert.equal(results.at(-1).days[0].trades.length,1);assert.equal(results.at(-1).days[0].trades[0].status,'completed');assert.ok(results.at(-1).days[0].events.some(e=>e.label.includes('máximo de ventana móvil')));
 await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/drop-reference-rolling.png',fullPage:true});
 await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();await expect(page.locator('.optimizer').getByLabel('Período del máximo (minutos)',{exact:false})).toBeVisible();await expect(page.locator('.optimizer').getByLabel('Espera máxima de caída (minutos)',{exact:false})).toHaveCount(0);
 await form.getByLabel('Referencia de la caída').selectOption('attempt');await expect(form.getByLabel('Período del máximo (minutos)')).toHaveCount(0);await expect(form.getByLabel('Espera máxima de caída (minutos)')).toHaveValue('5');await expect(page.locator('.optimizer').getByLabel('Período del máximo (minutos)',{exact:false})).toHaveCount(0);
 await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();const dialog=page.getByRole('dialog');await expect(dialog.getByLabel('Referencia de la caída')).toHaveCount(0);await dialog.getByRole('checkbox',{name:'Activar después de caída',exact:false}).check();await expect(dialog.getByLabel('Referencia de la caída')).toHaveValue('attempt');await dialog.getByLabel('Referencia de la caída').selectOption('rolling-high');await expect(dialog.getByLabel('Período del máximo (minutos)')).toHaveValue('5');await expect(dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:false})).toHaveCount(0);
 const align=async(names)=>{const boxes=await Promise.all(names.map(name=>dialog.getByLabel(name,{exact:false}).boundingBox()));assert.ok(boxes.every(Boolean));assert.ok(Math.max(...boxes.map(b=>b.y))-Math.min(...boxes.map(b=>b.y))<2,JSON.stringify(boxes));};
 await align(['Máximo de compras por activación','Espera entre compras (minutos)']);await align(['Caída para activar (%)','Referencia de la caída','Período del máximo (minutos)']);
 await dialog.getByRole('checkbox',{name:'Limitar cantidad de compras',exact:true}).uncheck();await expect(dialog.getByLabel('Máximo de compras por activación')).toBeDisabled();await align(['Máximo de compras por activación','Espera entre compras (minutos)']);await dialog.getByRole('checkbox',{name:'Limitar cantidad de compras',exact:true}).check();
 await dialog.locator('.modal-body').evaluate(node=>{node.scrollTop=node.scrollHeight;});await page.screenshot({path:'.logs/qa/robot-fields-repeat-desktop.png',fullPage:true});
 await dialog.getByLabel('Referencia de la caída').selectOption('attempt');await align(['Caída para activar (%)','Referencia de la caída','Espera máxima de caída (minutos)']);await dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:true}).uncheck();await expect(dialog.getByLabel('Espera máxima de caída (minutos)')).toBeDisabled();await align(['Caída para activar (%)','Referencia de la caída','Espera máxima de caída (minutos)']);
 await page.setViewportSize({width:768,height:1000});assert.ok(await dialog.locator('.modal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1),'Repeat dialog body must fit at 768px');await page.setViewportSize({width:390,height:844});await page.screenshot({path:'.logs/qa/robot-fields-repeat-mobile.png',fullPage:true});assert.ok(await dialog.locator('.modal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1));await page.setViewportSize({width:1600,height:1400});
 await dialog.getByLabel('Referencia de la caída').selectOption('attempt');await expect(dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:false})).toBeVisible();

 await dialog.getByRole('button',{name:'Cerrar',exact:true}).click();await dialog.getByRole('button',{name:'Descartar cambios',exact:true}).click();await dialog.waitFor({state:'hidden'});await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();const normal=page.getByRole('dialog');await normal.locator('summary',{hasText:'Espera de inicio desde el open'}).click();const inputs=await Promise.all(['Esperar inicio (segundos)','Subida fuerte desde el open (%)'].map(name=>normal.getByLabel(name,{exact:true}).boundingBox()));assert.ok(Math.abs(inputs[0].y-inputs[1].y)<2);await expect(normal.getByLabel('Subida fuerte desde el open (%)')).toBeDisabled();await expect(normal.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true})).toBeDisabled();await normal.getByLabel('Esperar inicio (segundos)').fill('30');await normal.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await expect(normal.getByLabel('Subida fuerte desde el open (%)')).toBeEnabled();
 await normal.locator('summary',{hasText:'Persecución por caída'}).click();await normal.getByRole('checkbox',{name:'Persecución por caída',exact:true}).check();assert.equal(await normal.getByLabel('Caída para iniciar persecución (%)',{exact:true}).inputValue(),'3');
 // "Segunda oportunidad" was removed from the form; the current follow-up toggle is
 // "Omitir compra principal (solo rebotes)", which forces pursuit on and disables
 // its checkbox while keeping the pursuit fields editable.
 const omitMain=normal.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true});await omitMain.check();
 const pursuitBox=normal.getByRole('checkbox',{name:'Persecución por caída',exact:true});assert.equal(await pursuitBox.isChecked(),true);assert.equal(await pursuitBox.isDisabled(),true);
 const followups=await normal.locator('.followup-options .followup-fields').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));assert.equal(followups.length,1);
 const pursuitGroup=normal.getByRole('group',{name:'Persecución por caída',exact:true});const pursuitInputBoxes=await Promise.all([pursuitGroup.getByLabel('Activation Price',{exact:true}).boundingBox(),pursuitGroup.getByLabel('Caída desde el precio al activar (%)',{exact:true}).boundingBox(),pursuitGroup.getByLabel('Segundos desde la activación',{exact:true}).boundingBox()]);assert.ok(pursuitInputBoxes.every(Boolean));assert.ok(Math.max(...pursuitInputBoxes.map(b=>b.y))-Math.min(...pursuitInputBoxes.map(b=>b.y))<2,JSON.stringify(pursuitInputBoxes));
 await normal.locator('.modal-body').evaluate(node=>{node.scrollTop=node.scrollHeight;});await page.screenshot({path:'.logs/qa/robot-fields-normal-desktop.png',fullPage:true});
 assert.deepEqual(errors,[]);assert.deepEqual(rejected,[],'external requests must be rejected');console.log('PASS: both drop-reference modes, default compatibility, conditional period/timer, rolling simulation and optimization inputs; mocked APIs only.');
}catch(error){await captureQaFailure(pageForFailure,{script:'robot-fields-layout-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
