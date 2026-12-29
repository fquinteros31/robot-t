import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { demoSymbols } from '../server/demo.ts';
import { runBacktest } from '../server/backtest.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';

const root=resolve('dist'),cache=new BacktestHistoryCache(),requests=[],results=[],errors=[];
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{const p=i<10?100:i<20?104:i<40?100:i<50?101:99;return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
const server=createServer(async(req,res)=>{const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}try{res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(path)]??'text/html');res.end(await readFile(path===root?resolve(root,'index.html'):path));}catch{res.writeHead(404).end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});const page=await browser.newPage({viewport:{width:1600,height:1100}});page.on('pageerror',error=>errors.push(error.message));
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

 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');
 await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:32:00');
 await form.getByLabel('Esperar inicio (segundos)').fill('30');await form.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await form.getByLabel('Subida fuerte desde el open (%)').fill('3');
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();
 assert.equal(requests[0].config.startDelaySeconds,30);assert.equal(requests[0].config.cancelRisePercent,3);assert.equal(results[0].days[0].trades.length,0);assert.ok(results[0].days[0].events.some(e=>e.label.includes('cancelada por subida')));
 await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/start-delay-rise.png',fullPage:true});
 await form.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).uncheck();await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();
 const day=results.at(-1).days[0];assert.equal(day.trades.length,1);assert.equal(day.trades[0].status,'completed');const initial=day.events[0].time;assert.ok(day.trades[0].entryTime>=initial+40000);
 await form.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();await expect(page.locator('.optimizer').getByLabel('Esperar inicio (segundos)',{exact:false})).toBeVisible();await expect(page.locator('.optimizer').getByLabel('Subida fuerte desde el open (%)',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.locator('summary',{hasText:'Espera de inicio desde el open'}).click();await expect(dialog.getByLabel('Esperar inicio (segundos)')).toHaveValue('0');await dialog.getByLabel('Esperar inicio (segundos)').fill('30');await dialog.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await expect(dialog.getByLabel('Subida fuerte desde el open (%)')).toHaveValue('3');await page.screenshot({path:'.logs/qa/start-delay-normal-form.png',fullPage:true});await dialog.getByRole('button',{name:'Cerrar',exact:true}).click();await dialog.getByRole('button',{name:'Descartar cambios',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();await expect(page.getByRole('dialog').getByLabel('Esperar inicio (segundos)')).toHaveCount(0);
const repeat=page.getByRole('dialog');await expect(repeat.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:false})).toHaveCount(0);await repeat.getByRole('checkbox',{name:'Activar después de caída',exact:false}).check();await expect(repeat.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:false})).toBeVisible();await repeat.getByLabel('Espera máxima de caída (minutos)').fill('5');await repeat.getByRole('checkbox',{name:'Activar después de caída',exact:false}).uncheck();await expect(repeat.getByLabel('Espera máxima de caída (minutos)')).toHaveCount(0);await repeat.getByRole('checkbox',{name:'Activar después de caída',exact:false}).check();await expect(repeat.getByLabel('Espera máxima de caída (minutos)')).toHaveValue('5');
 assert.deepEqual(errors,[]);console.log('PASS: delay and strong-rise inputs, cancellation during wait, purchase only after dispatch, and both optimization parameters; mocked APIs only.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
