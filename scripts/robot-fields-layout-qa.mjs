import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { demoSymbols } from '../server/demo.ts';
import { runBacktest } from '../server/backtest.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';

const root=resolve('dist'),cache=new BacktestHistoryCache(),requests=[],results=[],errors=[];
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{const p=i<10?100:i<20?110:i<30?104.5:i<40?106:100;return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
const server=createServer(async(req,res)=>{const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}try{res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(path)]??'text/html');res.end(await readFile(path===root?resolve(root,'index.html'):path));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});const page=await browser.newPage({viewport:{width:1600,height:1400}});page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;let data=[];
  if(path==='/api/session')data={csrf:'fixture'};
  else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true,testnet:false,real:false}};
  else if(path==='/api/dashboard')data={environment:'demo',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
  else if(path==='/api/symbols')data=demoSymbols;
  else if(path.startsWith('/api/price/'))data={price:'60000'};
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/backtest'){const body=route.request().postDataJSON();requests.push(body);data=await runBacktest(body,history,cache);results.push(data);}
  else if(!['/api/presets','/api/activations','/api/diagnostics/client'].includes(path))throw new Error(`Unexpected API ${path}`);
  await route.fulfill({json:data});
 });

 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');
 await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:31:00');
 await form.getByRole('checkbox',{name:'Repetir en loop después de cada venta',exact:true}).check();await expect(form.getByLabel('Referencia de la caída')).toHaveCount(0);await form.getByRole('checkbox',{name:'Activar después de caída',exact:true}).check();await expect(form.getByLabel('Referencia de la caída')).toHaveValue('attempt');await form.getByLabel('Caída para activar (%)').fill('-5');await form.getByLabel('Espera máxima de caída (minutos)').fill('5');await form.getByLabel('Trailing BUY (%)',{exact:false}).fill('1');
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
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:'.logs/qa/robot-fields-repeat-mobile.png',fullPage:true});assert.ok(await dialog.locator('.modal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1));await page.setViewportSize({width:1600,height:1400});
 await dialog.getByLabel('Referencia de la caída').selectOption('attempt');await expect(dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:false})).toBeVisible();

 await dialog.getByRole('button',{name:'Cerrar',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();const normal=page.getByRole('dialog');const inputs=await Promise.all(['Esperar inicio (segundos)','Subida fuerte desde el open (%)'].map(name=>normal.getByLabel(name,{exact:true}).boundingBox()));assert.ok(Math.abs(inputs[0].y-inputs[1].y)<2);await expect(normal.getByLabel('Subida fuerte desde el open (%)')).toBeDisabled();await expect(normal.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true})).toBeDisabled();await normal.getByLabel('Esperar inicio (segundos)').fill('30');await normal.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await expect(normal.getByLabel('Subida fuerte desde el open (%)')).toBeEnabled();
 await normal.getByRole('checkbox',{name:'Persecución por caída',exact:true}).check();await normal.getByRole('checkbox',{name:'Segunda oportunidad tras vender la compra principal',exact:true}).check();const followups=await normal.locator('.followup-options .followup-fields').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));assert.equal(followups.length,2);assert.ok(Math.abs(followups[0]-followups[1])<2);await normal.locator('.modal-body').evaluate(node=>{node.scrollTop=node.scrollHeight;});await page.screenshot({path:'.logs/qa/robot-fields-normal-desktop.png',fullPage:true});
 assert.deepEqual(errors,[]);console.log('PASS: both drop-reference modes, default compatibility, conditional period/timer, rolling simulation and optimization inputs; mocked APIs only.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
