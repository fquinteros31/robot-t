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
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{const p=scenario==='early'?(i<10?100:i<20?95:i<30?96:94):(i<10?100:i<20?102.5:i<40?101.5:i<50?102.6:100);return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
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
  else if(path==='/api/presets'&&route.request().method()==='POST'){const body=route.request().postDataJSON();configSchema.parse(body.preset.config);saved.push(body);data={id:body.id};}
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/backtest'){const body=route.request().postDataJSON();requests.push(body);data=await runBacktest(body,history,new BacktestHistoryCache());results.push(data);}
  else if(!['/api/presets','/api/activations','/api/diagnostics/client','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'].includes(path))throw new Error(`Unexpected API ${path}`);
  await route.fulfill({json:data});
 });


 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:31:00');
 await expect(page.getByRole('checkbox',{name:'Segunda oportunidad tras vender la compra principal',exact:true})).toHaveCount(0);await expect(form.getByRole('checkbox',{name:'Cancelar principal por caída desde open',exact:true})).toBeEnabled();await form.getByLabel('Esperar inicio (segundos)').fill('30');await form.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await form.getByLabel('Subida fuerte desde el open (%)').fill('2');await form.getByLabel('Cuándo cancelar por subida',{exact:false}).selectOption('touch');
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(results.at(-1).days[0].trades.length,0);
 await form.getByLabel('Cuándo cancelar por subida',{exact:false}).selectOption('at-start');await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(results.at(-1).days[0].trades.length,1);assert.equal(requests.at(-1).config.cancelRiseMode,'at-start');
 await form.getByRole('checkbox',{name:'Cancelar principal por caída desde open',exact:true}).check();await form.getByLabel('Caída desde open (%)',{exact:false}).fill('2');await form.getByLabel('Cuándo cancelar por caída',{exact:false}).selectOption('touch');await form.getByRole('checkbox',{name:'Persecución por caída',exact:true}).check();await form.getByLabel('Caída para iniciar persecución (%)',{exact:false}).fill('4');await form.getByRole('group',{name:'Persecución por caída',exact:true}).getByLabel('Trailing BUY (%)',{exact:false}).fill('0.5');scenario='early';
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();const day=results.at(-1).days[0];assert.equal(day.trades.length,1);assert.equal(day.trades[0].pursuitUsed,true);assert.ok(day.trades[0].entryTime<day.events[0].time+30000);await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/open-guards-early-pursuit.png',fullPage:true});
 await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.locator('summary',{hasText:'Espera de inicio desde el open'}).click();await expect(dialog.getByRole('checkbox',{name:'Segunda oportunidad tras vender la compra principal',exact:true})).toHaveCount(0);await dialog.getByLabel('Esperar inicio (segundos)').fill('30');await dialog.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();await dialog.getByLabel('Subida fuerte desde el open (%)').fill('2');await dialog.getByLabel('Cuándo cancelar por subida',{exact:false}).selectOption('at-start');await dialog.getByRole('checkbox',{name:'Cancelar principal por caída desde open',exact:true}).check();await dialog.getByLabel('Caída desde open (%)',{exact:false}).fill('3');await dialog.getByLabel('Cuándo cancelar por caída',{exact:false}).selectOption('touch');await dialog.locator('summary',{hasText:'Persecución por caída'}).click();await dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true}).check();await dialog.getByLabel('Caída para iniciar persecución (%)',{exact:false}).fill('4');
 const boxes=await Promise.all(['Esperar inicio (segundos)','Subida fuerte desde el open (%)','Caída desde open (%)'].map(name=>dialog.getByLabel(name,{exact:false}).boundingBox()));assert.ok(Math.max(...boxes.map(box=>box.y))-Math.min(...boxes.map(box=>box.y))<2,JSON.stringify(boxes));await dialog.getByLabel('Subida fuerte desde el open (%)').scrollIntoViewIfNeeded();await page.screenshot({path:'.logs/qa/open-guards-robot.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert.ok(await dialog.locator('.modal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1));await page.screenshot({path:'.logs/qa/open-guards-mobile.png',fullPage:true});await page.setViewportSize({width:1600,height:1100});await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);assert.equal(saved[0].preset.config.cancelRiseMode,'at-start');assert.equal(saved[0].preset.config.cancelOpenDropMode,'touch');assert.equal(saved[0].preset.config.cancelOpenDropPercent,3);assert.equal(saved[0].preset.config.secondOpportunity,undefined);
 assert.deepEqual(errors,[]);console.log('PASS: touch versus dispatch evaluation, recovered rise, early independent pursuit, both open limits, removed opportunity UI, saved configuration and mobile layout; all APIs mocked.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
