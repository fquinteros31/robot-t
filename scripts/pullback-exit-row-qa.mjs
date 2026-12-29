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
const history=async input=>{const q=new URL(String(input)).searchParams,start=Number(q.get('startTime')),end=Number(q.get('endTime'));return Response.json(Array.from({length:Math.ceil((end+1-start)/1000)},(_,i)=>{const p=i<10?100:i<20?106:i<30?102.82:i<40?101:i<50?102.1:100;return [start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999];}));};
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
 console.log('stage: new robot');
 await page.goto('http://127.0.0.1:'+server.address().port);await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();const dialog=page.getByRole('dialog');
 assert.deepEqual((await dialog.locator('h3').allTextContents()).slice(0,2),['Robot y capital','Inicio y límites']);
 const pull=dialog.getByRole('group',{name:'Rebote desde máximo (pullback)',exact:true});await expect(pull.getByRole('checkbox',{name:'Habilitar compra por pullback'})).not.toBeChecked();await pull.getByRole('checkbox',{name:'Habilitar compra por pullback'}).check();await expect(pull.getByLabel('Trailing SELL del pullback (%)',{exact:true})).toBeVisible();await pull.getByLabel('Tipo de venta del pullback',{exact:false}).selectOption('stop');await expect(pull.getByLabel('Stop Loss del pullback (%)',{exact:true})).toBeVisible();await pull.getByLabel('Tipo de venta del pullback',{exact:false}).selectOption('trailing');
 await pull.getByLabel('Subida mínima desde apertura (%)',{exact:true}).fill('5');await pull.getByLabel('Subida máxima permitida (%)',{exact:true}).fill('20');await pull.getByLabel('Caída mínima desde máximo (%)',{exact:true}).fill('3');await pull.getByLabel('Invalidar si cae desde el máximo (%)',{exact:true}).fill('8');await pull.getByRole('checkbox',{name:'Cancelar por pérdida de fuerza'}).check();await pull.getByLabel('Caída desde el precio al activar (%)',{exact:true}).fill('3');
 const paired=pull.getByRole('group',{name:'Activation Price y pérdida de fuerza',exact:true});const apBox=await paired.getByLabel('Activation Price',{exact:true}).boundingBox(),weakBox=await paired.getByLabel('Caída desde el precio al activar (%)',{exact:true}).boundingBox();assert.ok(apBox.x+apBox.width<=weakBox.x);assert.ok(Math.abs(apBox.y-weakBox.y)<2);await page.screenshot({path:'.logs/qa/activation-strength-desktop.png',fullPage:true});await dialog.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).check();await expect(dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true})).not.toBeChecked();await expect(dialog.getByLabel('Trailing BUY nativo')).toBeDisabled();
 await page.setViewportSize({width:390,height:844});await pull.scrollIntoViewIfNeeded();const exitRow=pull.locator('.pullback-exit-fields');await exitRow.scrollIntoViewIfNeeded();const exitBox=await exitRow.locator('input').boundingBox(),typeBox=await exitRow.locator('select').boundingBox();assert.ok(Math.abs(exitBox.y-typeBox.y)<2);assert.ok(exitBox.x+exitBox.width<=typeBox.x);await exitRow.screenshot({path:'.logs/qa/pullback-exit-row-mobile.png'});assert.ok(await dialog.locator('.modal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1));await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/pullback-mobile.png',fullPage:true});await page.setViewportSize({width:1600,height:1100});await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await expect(dialog).toHaveCount(0);assert.equal(saved[0].preset.config.pullback.weaknessPercent,3);assert.equal(saved[0].preset.config.pursuit,undefined);assert.equal(saved[0].preset.config.pursuitOnly,true);
 console.log('stage: backtest');
 await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');await form.getByLabel('Desde',{exact:true}).fill('2026-10-05');await form.getByLabel('Hasta',{exact:true}).fill('2026-10-05');await form.getByLabel('Hora final · Chile').fill('10:31:00');const bp=form.getByRole('group',{name:'Rebote desde máximo (pullback)',exact:true});await bp.getByRole('checkbox',{name:'Habilitar compra por pullback'}).check();await form.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).check();await bp.getByLabel('Subida mínima desde apertura (%)',{exact:true}).fill('5');await bp.getByLabel('Subida máxima permitida (%)',{exact:true}).fill('20');await bp.getByLabel('Caída mínima desde máximo (%)',{exact:true}).fill('3');await bp.getByLabel('Trailing BUY del pullback (%)',{exact:true}).fill('1');
 await form.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(results.at(-1).days[0].trades.length,1);assert.equal(results.at(-1).days[0].trades[0].strategy,'pullback');await expect(page.getByText('Operación 1 · pullback desde máximo',{exact:true})).toBeVisible();
 console.log('stage: optimizer');
 await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();await expect(page.getByLabel('Pullback: caída mínima (%)',{exact:false})).toBeVisible();await expect(page.getByLabel('Pullback: Trailing BUY (%)',{exact:false})).toBeVisible();await expect(page.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).last()).toBeChecked();await page.screenshot({path:'.logs/qa/pullback-optimizer.png',fullPage:true});
 await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();await expect(page.getByRole('heading',{name:'Pullback y pérdida de fuerza',exact:true})).toBeVisible();assert.deepEqual(errors,[]);console.log('PASS: optional pullback, own weakness, omit principal without deep, historical purchase, optimizer fields, guide, mobile; all API calls mocked.');
}catch(error){console.error(error);throw error;}finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
