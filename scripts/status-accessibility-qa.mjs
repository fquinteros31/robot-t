import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer, baseDashboard } from './qa-server.mjs';
import { demoSymbols } from '../server/demo.ts';
import { dailyRobotPnl } from '../shared/history-stats.ts';

// Synthetic UI states only: no database, credentials, Binance or real orders.
const staticServer=await startQaStaticServer(resolve(process.env.QA_DIST??'dist'));
const now=new Date().toISOString();
const config=(symbol,extra={})=>({
  symbol,capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,
  cancelDropPercent:3,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,...extra,
});
const baseConfig=config('BTCUSDT');
const profile={id:'11111111-1111-4111-8111-111111111111',name:'Perfil QA',tiers:[{rise:2,mode:'stop',gain:1},...Array(24).fill(null)]};
const order=(symbol,overrides={})=>({symbol,orderId:101,clientOrderId:'qa-order',side:'BUY',type:'MARKET',status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0',...overrides});
const bot=(id,symbol,overrides={})=>({
  id,presetId:'p-'+id,environment:'demo',config:config(symbol),status:'ENTRY_PENDING',capitalReserved:'100',
  entryClientId:'buy-'+id,exitClientId:'sell-'+id,entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,
  createdAt:now,updatedAt:now,priceUpdatedAt:now,...overrides,
});
const presets=[
  {id:'p-unsent',sortOrder:1,environment:'demo',config:baseConfig,changes:{},canPlay:false,
    activeRun:bot('unsent','BTCUSDT',{status:'ERROR',entrySubmitted:true,entryOrder:undefined,error:'Entrada enviada sin confirmación; revisa Binance.'}),
    latestRun:bot('unsent','BTCUSDT',{status:'ERROR',entrySubmitted:true,entryOrder:undefined,error:'Entrada enviada sin confirmación; revisa Binance.'})},
  {id:'p-partial',sortOrder:2,environment:'testnet',config:config('ETHUSDT'),changes:{},canPlay:false,
    activeRun:bot('partial','ETHUSDT',{presetId:'p-partial',environment:'testnet',config:config('ETHUSDT'),status:'ENTRY_PARTIALLY_FILLED',entrySubmitted:true,entryOrder:order('ETHUSDT',{status:'PARTIALLY_FILLED',executedQty:'0.4'})}),
    latestRun:bot('partial','ETHUSDT',{presetId:'p-partial',environment:'testnet',config:config('ETHUSDT'),status:'ENTRY_PARTIALLY_FILLED',entrySubmitted:true,entryOrder:order('ETHUSDT',{status:'PARTIALLY_FILLED',executedQty:'0.4'})})},
  {id:'p-protection',sortOrder:3,environment:'demo',config:config('SOLUSDT'),changes:{},canPlay:false,
    activeRun:bot('protection','SOLUSDT',{presetId:'p-protection',status:'EXIT_CREATING',buyCost:'100',entryOrder:order('SOLUSDT',{status:'FILLED',executedQty:'1',cummulativeQuoteQty:'100'}),exitSubmitted:true,error:'Protección pendiente de confirmación en Binance.'}),
    latestRun:bot('protection','SOLUSDT',{presetId:'p-protection',status:'EXIT_CREATING',buyCost:'100',entryOrder:order('SOLUSDT',{status:'FILLED',executedQty:'1',cummulativeQuoteQty:'100'}),exitSubmitted:true})},
  {id:'p-review',sortOrder:4,environment:'real',config:config('BNBUSDT'),changes:{},canPlay:false,
    activeRun:bot('review','BNBUSDT',{presetId:'p-review',environment:'real',config:config('BNBUSDT'),status:'MONITORING_ONLY',tradingDisabled:true,entryOrder:order('BNBUSDT',{status:'FILLED',executedQty:'1'}),exitOrder:order('BNBUSDT',{orderId:102,side:'SELL',status:'CANCELED',trailingDelta:100}),error:'Salida cancelada; revisa la posición.'}),
    latestRun:bot('review','BNBUSDT',{presetId:'p-review',environment:'real',config:config('BNBUSDT'),status:'MONITORING_ONLY',tradingDisabled:true,exitOrder:order('BNBUSDT',{orderId:102,side:'SELL',status:'CANCELED',trailingDelta:100})})},
  {id:'p-stopping',sortOrder:5,environment:'demo',config:config('XRPUSDT'),changes:{},canPlay:false,
    activeRun:bot('stopping','XRPUSDT',{presetId:'p-stopping',status:'ENTRY_PENDING',userStopRequested:true,entryOrder:order('XRPUSDT')}),
    latestRun:bot('stopping','XRPUSDT',{presetId:'p-stopping',status:'ENTRY_PENDING',userStopRequested:true,entryOrder:order('XRPUSDT')})},
  {id:'p-observing',sortOrder:6,environment:'demo',config:config('ADAUSDT'),changes:{},canPlay:false,
    activeRun:bot('observing','ADAUSDT',{presetId:'p-observing',status:'MONITORING_ONLY',tradingDisabled:true,externalExit:true,entryOrder:order('ADAUSDT',{status:'FILLED',executedQty:'1'}),exitOrder:order('ADAUSDT',{orderId:103,side:'SELL',status:'NEW',type:'STOP_LOSS'})}),
    latestRun:bot('observing','ADAUSDT',{presetId:'p-observing',status:'MONITORING_ONLY',tradingDisabled:true,externalExit:true})},
  {id:'p-scheduled',sortOrder:7,environment:'testnet',config:config('DOTUSDT'),changes:{},canPlay:false,
    activeRun:bot('scheduled','DOTUSDT',{presetId:'p-scheduled',environment:'testnet',config:config('DOTUSDT'),status:'SCHEDULED',entrySubmitted:false,entryOrder:undefined,scheduledAt:now}),
    latestRun:bot('scheduled','DOTUSDT',{presetId:'p-scheduled',environment:'testnet',config:config('DOTUSDT'),status:'SCHEDULED',entrySubmitted:false,entryOrder:undefined,scheduledAt:now})},
  {id:'p-missed',sortOrder:8,environment:'demo',config:config('LINKUSDT'),changes:{},canPlay:true,
    latestRun:bot('missed','LINKUSDT',{presetId:'p-missed',status:'SCHEDULE_MISSED',tradingDisabled:true,entrySubmitted:false,entryOrder:undefined,error:'Inicio omitido: pasó más de un minuto.'})},
];
const jobs=[
  {id:'job-running',presetId:'p-scheduled',symbol:'DOTUSDT',environment:'testnet',status:'running',createdAt:now},
  {id:'job-queued',presetId:'p-partial',symbol:'ATOMUSDT',environment:'demo',status:'queued',createdAt:now},
  {id:'job-failed',presetId:'p-missed',symbol:'LINKUSDT',environment:'demo',status:'failed',createdAt:now,finishedAt:now,error:'Sin conexión'},
];
const activeBots=presets.flatMap(p=>p.activeRun?[p.activeRun]:[]);
let savedPresets=[];
let cancelCalls=0;
const positionRobot=bot('pos-robot','SOLUSDT',{
  presetId:'p-protection',manualPosition:false,status:'MONITORING_ONLY',tradingDisabled:false,userStopRequested:false,
  buyCost:'100',averageBuyPrice:'100',price:'105',exitQty:'1',quantity:'1',sellableQty:'1',
  entryOrder:order('SOLUSDT',{status:'FILLED',executedQty:'1',cummulativeQuoteQty:'100'}),
  exitOrder:order('SOLUSDT',{orderId:201,clientOrderId:'sell-pos',side:'SELL',status:'NEW',stopPrice:'99',trailingDelta:100}),
  config:config('SOLUSDT',{stopProtection:profile}),
  stopProtection:{reached:0,applied:0,fallback:false,peakPrice:'105',pending:{sentAt:now,tier:0,action:{mode:'stop',level:'99'},fallback:false,initialHigh:'105',params:{}}},
});
const positionManual=bot('pos-manual','ETHUSDT',{
  presetId:undefined,manualPosition:true,environment:'real',config:config('ETHUSDT'),status:'MONITORING_ONLY',tradingDisabled:true,
  averageBuyPrice:'2500',price:'2550',buyCost:'250',exitQty:'0.1',quantity:'0.1',sellableQty:'0.1',
  exitOrder:order('ETHUSDT',{orderId:202,clientOrderId:'sell-manual',side:'SELL',status:'NEW',stopPrice:'2400'}),
});
const positions=[positionRobot,positionManual];
const browser=await launchQaBrowser();
const errors=[];
let pageForFailure;
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const rejected=[],unmocked=[];
  await installQaExternalGuard(context,staticServer.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  await context.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    let data=[];
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:true,real:true},marketOpeningTime:'10:30',stopProtectionProfiles:[profile]};
    else if(path==='/api/settings/telegram')data={stepPercent:3,configured:false,chatId:''};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/security/passkeys')data={passkeys:[],recoveryCodesRemaining:0};
    else if(path==='/api/system')data={mode:'development',uptimeSeconds:120,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:2,p99Ms:1,utilization:2},storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},activationQueueFaulted:false,server:{responding:true,time:now},environments:[{environment:'demo',configured:true,engineReady:true,stream:'Eventos de prueba locales',streamUpdatedAt:now,streamAgeMs:1200,lastReconcileAt:now,lastReconcileOk:true,lastReconcileDurationMs:8,lastBalanceAt:now,readsPaused:false,pendingJobs:1,unconfirmedSales:0},{environment:'testnet',configured:false,engineReady:false,stream:'Sin credenciales',readsPaused:false,pendingJobs:0,unconfirmedSales:0},{environment:'real',configured:true,engineReady:false,stream:'Reconectando en 5 s',streamUpdatedAt:now,streamAgeMs:45000,lastReconcileAt:now,lastReconcileOk:true,lastReconcileDurationMs:12,lastBalanceError:'Lectura rechazada',readsPaused:true,pauseReason:'Protección pendiente',pendingJobs:0,unconfirmedSales:1}]};
    else if(path==='/api/dashboard'){
      const environment=url.searchParams.get('environment')??'demo';
      data={...baseDashboard({bots:environment==='demo'?activeBots:[]}),environment,usdtTotal:'1000',available:'1000',botsVersion:'qa-v1',historyVersion:'qa-h1'};
    }
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/presets'&&method==='POST'){const body=request.postDataJSON();savedPresets.push(body);data={...body.preset,id:body.id,createdAt:now,updatedAt:now};}
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/activations')data=jobs;
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/daily-pnl/robots')data=dailyRobotPnl([]);
    else if(path.startsWith('/api/bots/')&&path.endsWith('/cancel')&&method==='POST'){cancelCalls++;data={ok:true};}
    else if(path==='/api/stop-protection/positions')data=positions;
    else if(path==='/api/stop-protection/unprotected')data={at:Date.now(),rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/activity')data={stepPercent:2,entries:[]};
    else if(path==='/api/events')data=[];
    else if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    else if(path==='/api/portfolio'||path==='/api/portfolio/prices'){await route.fulfill({status:410,json:{error:'retirada'}});return;}
    else{unmocked.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});return;}
    await route.fulfill({json:data});
  });
  const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(15_000);page.on('pageerror',error=>{errors.push(error.message);console.error('PAGEERROR',error.message);});page.on('console',message=>{if(message.type()==='error')console.error('CONSOLE',message.text());});
  await mkdir('.logs/qa',{recursive:true});
  await page.goto(staticServer.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const issues=page.getByRole('region',{name:'Robots con incidencias'});await issues.waitFor();
  const issueText=await issues.innerText();
  for(const label of ['Orden enviada sin confirmar','Compra parcial','Protección pendiente','Salida por revisar','Detención solicitada']){
    assert.ok(issueText.includes(label),`Issue panel missing ${label}`);
  }
  assert.ok(issueText.includes('Entorno: Prueba local'));assert.ok(issueText.includes('Par: BTCUSDT'));assert.ok(issueText.includes('Última comprobación:'));assert.ok(issueText.includes('Acción válida:'));
  const linkIssue=issues.getByRole('listitem').filter({hasText:'LINKUSDT'});
  await expect(linkIssue.getByRole('button',{name:'Reintentar ahora',exact:true})).toBeVisible();
  const unsafeIssue=issues.getByRole('listitem').filter({hasText:'BTCUSDT'});
  assert.equal(await unsafeIssue.getByRole('button',{name:'Reintentar ahora',exact:true}).count(),0);
  const queue=page.getByRole('region',{name:'Cola de activaciones'});await queue.waitFor();
  const queueText=await queue.innerText();
  assert.ok(queueText.includes('Validando'));assert.ok(queueText.includes('En cola'));assert.ok(queueText.includes('No se pudo activar'));
  assert.ok(queueText.includes('Entorno: Binance Testnet'));assert.ok(queueText.includes('Par: DOTUSDT'));assert.ok(queueText.includes('Última comprobación:'));assert.ok(queueText.includes('Acción válida:'));
  await page.getByRole('group',{name:'Tabla de robots'}).getByRole('button',{name:/Ahora/}).click();
  await page.locator('.presets-table tbody tr').first().waitFor();
  await page.screenshot({path:'.logs/qa/ficha24-estados-desktop.png',fullPage:true});
  const widths=[1440,768,720,360];
  for(const width of widths){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true,`Page overflow at ${width}`);
    const scroll=page.locator('.presets-scroll').first();
    if(width<1440)assert.ok(await scroll.evaluate(node=>node.scrollWidth>node.clientWidth),'Table should scroll inside its region');
    await scroll.evaluate(node=>node.scrollLeft=0);
    const row=page.locator('.presets-table tbody tr').filter({hasText:'BTCUSDT'});
    const symbolBox=await row.locator('.locked-symbol').boundingBox(),detener=row.getByRole('button',{name:'■ Detener',exact:true});
    assert.ok(symbolBox&&symbolBox.x>=0&&symbolBox.x+symbolBox.width<=width+1,'Pair/account should remain visible');
    const detenerBox=await detener.boundingBox();assert.ok(detenerBox&&detenerBox.x>=0&&detenerBox.x+detenerBox.width<=width+1,'Detener should remain visible');
    assert.equal(await detener.getAttribute('aria-describedby'),'robot-context-p-unsent');
    if(width===360)await page.screenshot({path:'.logs/qa/ficha24-tabla-360.png',fullPage:true});
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  const dialog=page.getByRole('dialog');await dialog.waitFor();
  const nav=await dialog.locator('.form-nav button').allTextContents();assert.deepEqual(nav,['Cuenta y capital','Inicio','Condiciones','Salida','Revisión']);
  assert.deepEqual((await dialog.locator('h3').allTextContents()).slice(0,2),['Robot y capital','Inicio y límites']);
  const contextText=await dialog.locator('.environment-context').innerText();
  assert.match(contextText,/Cuenta mostrada: Prueba local/);assert.match(contextText,/Entorno del robot: Binance Real/);assert.match(contextText,/La cuenta mostrada \(Prueba local\) no cambiará/);
  await dialog.getByLabel('Monto de referencia').fill('0');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await expect(dialog.locator('#error-capital')).toBeVisible();assert.match(await dialog.locator('#error-capital').innerText(),/El capital debe ser mayor que cero/);
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'robot-capital');
  assert.equal(await dialog.getByLabel('Monto de referencia').getAttribute('aria-invalid'),'true');
  await dialog.getByLabel('Monto de referencia').fill('100');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  assert.match(await page.evaluate(()=>document.activeElement?.textContent??''),/Nuevo robot normal/);
  assert.ok(savedPresets.length===0,'Validation must not submit invalid data');
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.locator('.system-status summary').click();
  const system=page.locator('.system-status');await expect(system.getByRole('heading',{name:'Estados operativos'})).toBeVisible();
  const states=system.getByRole('region',{name:'Estados operativos'}),environmentHealth=system.getByRole('region',{name:'Estado del servidor y por entorno'});
  for(const label of ['Validando','Programado','Orden enviada sin confirmar','Compra parcial','Protección pendiente','Solo observación','Salida por revisar','Detención solicitada'])await expect(states.getByText(new RegExp(label))).toBeVisible();
  const environmentText=await environmentHealth.innerText();
  assert.match(environmentText,/Servidor local responde: Sí/);
  assert.match(environmentText,/Prueba local · Configurado[\s\S]*Motor listo\s*Sí/);
  assert.match(environmentText,/Real · Configurado[\s\S]*Motor listo\s*No/);
  assert.match(environmentText,/Lecturas pausadas\s*Sí · Protección pendiente/);
  assert.match(environmentText,/Ventas sin confirmar\s*1/);
  await page.screenshot({path:'.logs/qa/ficha24-estados-sistema.png',fullPage:true});
  await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
  const table=page.getByRole('region',{name:'Posiciones con Asegurar tramos'});await table.waitFor();
  const tableText=await table.innerText();assert.ok(tableText.includes('Protección pendiente'));assert.ok(tableText.includes('Prueba local'));assert.ok(tableText.includes('Binance Real'));
  for(const width of widths){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true,`Tramos overflow at ${width}`);
    const row=table.locator('tbody tr').filter({hasText:'SOLUSDT'});
    const symbolBox=await row.locator('td').first().boundingBox();
    assert.ok(symbolBox&&symbolBox.x>=0&&symbolBox.x+symbolBox.width<=width+1,`Tramos pair/account visible at ${width}`);
    const stopButton=row.getByRole('button',{name:'Detener',exact:true});
    await expect(stopButton).toBeVisible();
    const box=await stopButton.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width+1,`Tramos Detener visible at ${width}`);
    if(width===360)await page.screenshot({path:'.logs/qa/ficha24-tramos-360.png',fullPage:true});
  }
  await page.setViewportSize({width:1440,height:1000});
  await table.locator('tbody tr').filter({hasText:'SOLUSDT'}).getByRole('button',{name:'Detener',exact:true}).click();
  await expect(page.getByText(/Detención solicitada\. Binance confirmará/)).toBeVisible();assert.equal(cancelCalls,1);
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  console.log('PASS: canonical statuses, alert context, safe retries, explicit environment context, grouped form, linked field error/focus, sticky table/tramos controls and 360/720/768/1440 layouts; all APIs synthetic.');
}catch(error){await captureQaFailure(pageForFailure,{script:'status-accessibility-qa.mjs',error}).catch(()=>{});throw error;}finally{
  await browser.close();
  await staticServer.close();
}
