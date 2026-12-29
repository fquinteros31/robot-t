import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';
import { runBacktest } from '../server/backtest.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';

let scenario='rise';
const saved=[];
const root=resolve('dist'),cache=new BacktestHistoryCache(),requests=[],results=[],errors=[];
const sessionStart=Date.parse('2026-10-05T13:30:00Z');
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.min(1000,Math.ceil((end+1-start)/1000))},(_,i)=>{const t=(start+i*1000-sessionStart)/1000,p=t<0?100:t<120?104:t<130?101:t<135?102.1:99;return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
const server=createServer(async(req,res)=>{const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}try{res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(path)]??'text/html');res.end(await readFile(path===root?resolve(root,'index.html'):path));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});const page=await browser.newPage({viewport:{width:1600,height:1100}});page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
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
  else if(path==='/api/presets'&&route.request().method()==='POST'){const body=route.request().postDataJSON();configSchema.parse(body.preset.config);saved.push(body);data={id:body.id};}
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/backtest'){const body=route.request().postDataJSON();requests.push(body);data=await runBacktest(body,history,new BacktestHistoryCache());results.push(data);}
  else if(!['/api/presets','/api/activations','/api/diagnostics/client','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'].includes(path))throw new Error(`Unexpected API ${path}`);
  await route.fulfill({json:data});
 });
 await page.goto('http://127.0.0.1:'+server.address().port);await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Esperar inicio (segundos)',{exact:true}).fill('30');await dialog.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await dialog.getByRole('checkbox',{name:'Cancelar principal por caída desde open',exact:true}).check();
 const low=dialog.getByRole('group',{name:'Cercanía al mínimo móvil',exact:true});await expect(low.getByRole('checkbox')).not.toBeChecked();await low.getByRole('checkbox').check();await expect(low.getByLabel('Espera máxima de cercanía (segundos)',{exact:true})).toHaveValue('300');await expect(dialog.getByLabel('Esperar inicio (segundos)',{exact:true})).toBeDisabled();await expect(dialog.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true})).toBeDisabled();await expect(dialog.getByRole('checkbox',{name:'Cancelar principal por caída desde open',exact:true})).toBeDisabled();
 await low.scrollIntoViewIfNeeded();await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/near-low-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await low.scrollIntoViewIfNeeded();assert.ok(await dialog.locator('.modal-body').evaluate(n=>n.scrollWidth<=n.clientWidth+1));await page.screenshot({path:'.logs/qa/near-low-mobile.png',fullPage:true});await page.setViewportSize({width:1600,height:1100});await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await expect(dialog).toHaveCount(0);assert.deepEqual(saved[0].preset.config.nearLow,{lookbackMinutes:60,distancePercent:2,waitSeconds:300});assert.equal(saved[0].preset.config.cancelRisePercent,undefined);assert.equal(saved[0].preset.config.cancelOpenDropPercent,undefined);
 console.log('PASS: saved near-low settings and fixed-delay/open-guard dependencies.');
 await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:36:00');const testLow=form.getByRole('group',{name:'Cercanía al mínimo móvil',exact:true});await testLow.getByRole('checkbox').check();await testLow.getByLabel('Mirar mínimo de los últimos (minutos)',{exact:true}).fill('3');await testLow.getByLabel('Espera máxima de cercanía (segundos)',{exact:true}).fill('300');
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();const first=results.at(-1).days[0];assert.equal(first.trades.length,1);assert.equal(first.events.find(e=>e.label.includes('Cercanía al mínimo alcanzada')).time,sessionStart+120000);assert.ok(first.trades[0].entryTime<sessionStart+300000);
 await testLow.getByLabel('Espera máxima de cercanía (segundos)',{exact:true}).fill('60');await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(results.at(-1).days[0].trades.length,0);await page.screenshot({path:'.logs/qa/near-low-timeout.png',fullPage:true});
 await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();for(const text of ['Mínimo móvil: ventana anterior (minutos)','Mínimo móvil: cercanía máxima (%)','Mínimo móvil: espera máxima de cercanía (segundos)'])await expect(page.getByLabel(text,{exact:false})).toBeVisible();await expect(page.locator('.optimizer').getByRole('textbox',{name:'Esperar inicio (segundos)',exact:true})).toHaveCount(0);
 await form.getByRole('checkbox',{name:'Repetir en loop después de cada venta',exact:true}).check();await expect(form.getByRole('group',{name:'Cercanía al mínimo móvil',exact:true})).toHaveCount(0);await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();await expect(page.getByRole('heading',{name:'Cercanía al mínimo móvil',exact:true})).toBeVisible();assert.deepEqual(errors,[]);console.log('PASS: activates at minute 2 of a 5-minute maximum, timeout, earlier history, optimizer fields, guide and mobile layout; all APIs mocked.');
}catch(error){console.error(error);throw error;}finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
