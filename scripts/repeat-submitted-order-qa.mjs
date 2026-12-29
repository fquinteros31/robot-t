import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { runBacktest } from '../server/backtest.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';

const root=resolve('dist'),cache=new BacktestHistoryCache(),requests=[],results=[],errors=[];
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{const p=i<240?100:i<360?96:i<420?97:94;return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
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
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/backtest'){const body=route.request().postDataJSON();requests.push(body);data=await runBacktest(body,history,cache);results.push(data);}
  else if(!['/api/presets','/api/activations','/api/diagnostics/client','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'].includes(path))throw new Error(`Unexpected API ${path}`);
  await route.fulfill({json:data});
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');
 await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:40:00');
 await form.getByRole('checkbox',{name:'Repetir en loop después de cada venta',exact:true}).check();
 await expect(form.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:true})).toHaveCount(0);
 await form.getByRole('checkbox',{name:'Activar después de caída',exact:true}).check();await form.getByLabel('Caída para activar (%)').fill('4');
 await form.getByLabel('Espera máxima de caída (minutos)').fill('5');await form.getByLabel('Trailing BUY (%)',{exact:false}).fill('1');
 await form.getByLabel('Espera entre compras (minutos)').fill('0');await form.getByRole('checkbox',{name:'Usar plazo general',exact:true}).uncheck();
 await expect(form.getByText('Una BUY enviada espera compra y venta antes de repetir.',{exact:false})).toBeVisible();
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();
 assert.equal(requests[0].config.loopEntryTimeoutSeconds,300);assert.equal(requests[0].config.loopActivationDropPercent,-4);const day=results[0].days[0];assert.equal(day.trades.length,1);assert.equal(day.trades[0].status,'completed');
 const start=day.events.find(event=>event.kind==='tracking').time;assert.ok(day.trades[0].entryTime>=start+360_000);assert.ok(day.trades[0].exitTime>=start+420_000);assert.equal(day.events.some(event=>event.kind==='timeout'&&event.time<=day.trades[0].exitTime),false);
 await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/repeat-submitted-order.png',fullPage:true});assert.deepEqual(errors,[]);console.log('PASS: 4% drop at minute 4, purchase after minute 5, sale at minute 7, same submitted order; fixture history only.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
