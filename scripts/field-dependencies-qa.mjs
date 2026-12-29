import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';
import { runBacktest } from '../server/backtest.ts';
import { BacktestHistoryCache } from '../server/backtest-history-cache.ts';

const root=resolve('dist'),cache=new BacktestHistoryCache(),requests=[],results=[],errors=[],saved=[];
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
  else if(path==='/api/presets'&&route.request().method()==='POST'){const body=route.request().postDataJSON();configSchema.parse(body.preset.config);saved.push(body);data={id:body.id};}
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/backtest'){const body=route.request().postDataJSON();requests.push(body);data=await runBacktest(body,history,cache);results.push(data);}
  else if(!['/api/presets','/api/activations','/api/diagnostics/client','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'].includes(path))throw new Error(`Unexpected API ${path}`);
  await route.fulfill({json:data});
 });


 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();let dialog=page.getByRole('dialog');
 await dialog.locator('summary',{hasText:'Espera de inicio desde el open'}).click();
 const rise=dialog.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}),wait=dialog.getByLabel('Esperar inicio (segundos)');await expect(wait).toHaveValue('0');await expect(rise).toBeDisabled();await expect(rise).not.toBeChecked();await expect(dialog.getByLabel('Subida fuerte desde el open (%)')).toBeDisabled();
 await wait.fill('30');await expect(rise).toBeEnabled();await rise.check();await expect(dialog.getByLabel('Subida fuerte desde el open (%)')).toBeEnabled();await wait.fill('0');await expect(rise).toBeDisabled();await expect(rise).not.toBeChecked();await wait.fill('30');await expect(rise).not.toBeChecked();await rise.check();await wait.fill('');await expect(rise).toBeDisabled();await wait.fill('0');
 await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/field-dependencies-normal-zero.png',fullPage:true});
 await dialog.locator('summary',{hasText:'Persecución por caída'}).click();
 const pursuit=dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true});await pursuit.check();await dialog.getByLabel('Caída para iniciar persecución (%)',{exact:false}).fill('0');await expect(pursuit).toBeEnabled();await expect(pursuit).not.toBeChecked();await expect(dialog.getByRole('checkbox',{name:'Segunda oportunidad tras vender la compra principal',exact:true})).toHaveCount(0);await dialog.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).check();await expect(pursuit).toBeDisabled();await expect(pursuit).toBeChecked();await expect(dialog.locator('.primary-entry-fields').getByLabel('Trailing BUY nativo',{exact:false})).toBeDisabled();await expect(dialog.getByLabel('Caída para iniciar persecución (%)',{exact:false})).toBeEnabled();
 await dialog.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).uncheck();await expect(pursuit).toBeEnabled();await expect(dialog.locator('.primary-entry-fields').getByLabel('Trailing BUY nativo',{exact:false})).toBeEnabled();await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);assert.equal(saved[0].preset.config.startDelaySeconds,0);assert.equal(saved[0].preset.config.cancelRisePercent,undefined);
 await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();dialog=page.getByRole('dialog');const drop=dialog.getByRole('checkbox',{name:'Activar después de caída',exact:true});await expect(dialog.getByLabel('Referencia de la caída')).toHaveCount(0);await dialog.getByRole('checkbox',{name:'Limitar cantidad de compras',exact:true}).uncheck();await expect(dialog.getByLabel('Máximo de compras por activación')).toBeDisabled();await dialog.getByRole('checkbox',{name:'Detener nuevas compras por subida',exact:true}).check();await expect(dialog.getByLabel('Subida máxima desde el inicio de sesión (%)')).toBeEnabled();await dialog.getByRole('checkbox',{name:'Detener nuevas compras por subida',exact:true}).uncheck();await expect(dialog.getByLabel('Subida máxima desde el inicio de sesión (%)')).toBeDisabled();
 await drop.check();await dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:true}).uncheck();await expect(dialog.getByLabel('Espera máxima de caída (minutos)')).toBeDisabled();await dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:true}).check();await dialog.getByLabel('Espera máxima de caída (minutos)').fill('');await dialog.getByLabel('Referencia de la caída').selectOption('rolling-high');await expect(dialog.getByLabel('Espera máxima de caída (minutos)')).toHaveCount(0);await dialog.getByLabel('Período del máximo (minutos)').fill('');await dialog.getByLabel('Referencia de la caída').selectOption('attempt');await expect(dialog.getByRole('checkbox',{name:'Limitar espera antes de enviar la compra',exact:true})).not.toBeChecked();await drop.uncheck();await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);assert.equal(saved[1].preset.config.loopEntryTimeoutSeconds,undefined);assert.equal(saved[1].preset.config.loopDropWindowMinutes,undefined);
 await page.getByRole('button',{name:'Probar robot',exact:true}).click();const form=page.locator('.backtest-config');const testRise=form.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true});await expect(testRise).toBeEnabled();await testRise.check();await form.getByLabel('Esperar inicio (segundos)').fill('30');await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();const optimizer=page.locator('.optimizer');await expect(optimizer.getByLabel('Subida fuerte desde el open (%)',{exact:false})).toBeVisible();await optimizer.getByLabel('Esperar inicio (segundos)',{exact:false}).fill('0;30');await expect(optimizer.getByText('Con Cancelar por subida fuerte activado, todos los valores de Esperar inicio deben ser mayores que 0.',{exact:false})).toBeVisible();await form.getByLabel('Esperar inicio (segundos)').fill('0');await expect(testRise).toBeEnabled();await expect(testRise).not.toBeChecked();await testRise.check();await expect(testRise).toBeChecked();await testRise.uncheck();await expect(optimizer.getByLabel('Subida fuerte desde el open (%)',{exact:false})).toHaveCount(0);
 await page.getByRole('button',{name:'Una configuración',exact:true}).click();await form.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true}).check();await expect(form.getByLabel('Trailing BUY (%)',{exact:false}).first()).toBeDisabled();await expect(form.getByLabel('Activation Price',{exact:true}).first()).toBeDisabled();await expect(form.getByLabel('Tipo de venta',{exact:false})).toBeDisabled();await expect(form.getByLabel('Trailing SELL (%)',{exact:false})).toBeDisabled();await expect(form.getByLabel('Caída para iniciar persecución (%)',{exact:false})).toBeEnabled();await expect(form.getByRole('group',{name:'Persecución por caída',exact:true}).getByLabel('Trailing BUY (%)',{exact:false})).toBeEnabled();
 await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/field-dependencies.png',fullPage:true});assert.deepEqual(errors,[]);console.log('PASS: zero wait disables/clears rise, saved payloads validated, pursuit/second-opportunity dependencies, repetition hidden drafts, primary fields and optimizer gating; all APIs mocked.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
