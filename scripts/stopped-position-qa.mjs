import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';
import { dailyRobotPnl } from '../shared/history-stats.ts';

// Isolated: ephemeral loopback static build + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],mutations=[],rejected=[],unmocked=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const bot={id:'stopped-orphan',presetId:'deleted-preset',environment:'real',status:'MONITORING_ONLY',tradingDisabled:true,userStopRequested:true,createdAt:'2026-10-07T16:57:24Z',updatedAt:'2026-10-15T13:00:00Z',config:{symbol:'OPENUSDT',capitalMode:'amount',capital:30,reservePercent:1,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false},buyCost:'28.7742',sellableQty:'260.1396',exitQty:'260.1',averageBuyPrice:'.11',price:'.1',capitalReserved:'30.3',entrySubmitted:true,exitSubmitted:true,error:'POSICIÓN SIN PROTECCIÓN: salida CANCELED. Robot desactivado; no se creará otra orden.',exitOrder:{symbol:'OPENUSDT',clientOrderId:'sell',orderId:1,status:'CANCELED',side:'SELL',type:'STOP_LOSS',origQty:'260.1',executedQty:'0',cummulativeQuoteQty:'0'}};
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;let data=[];
    if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    if(request.method()!=='GET'){assert.equal(path,'/api/bots/stopped-orphan/remove-tracking');assert.deepEqual(request.postDataJSON(),{acknowledgeLocalRemoval:true});mutations.push(path);await route.fulfill({json:{ok:true}});return;}
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/settings')data={environment:'real',profiles:[],availableModes:{demo:true,real:true}};
    else if(path==='/api/dashboard')data=baseDashboard({environment:'real',bots:[bot]});
    else if(path.includes('/portfolio'))data={environment:'real',holdings:[]};
    else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/presets')data=[];
    else if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data=dailyRobotPnl([]);
    else if(path==='/api/events'||path==='/api/activations'||path==='/api/activation-operations'||path==='/api/symbols')data=[];
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false};
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'development',uptimeSeconds:10,environment:'real',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0},server:{responding:true,time:new Date().toISOString()},environments:[]};
    else{unmocked.push(`${request.method()} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});return;}
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  const heading=page.getByRole('heading',{name:/Ejecuciones activas/});await heading.waitFor();assert.match(await heading.innerText(),/Ejecuciones activas\s*0/);
  await page.getByText('No hay ejecuciones activas. Pulsa Play en una configuración para comenzar. Guardar una configuración no envía órdenes.',{exact:true}).waitFor();
  const review=page.getByLabel('Robots detenidos con posiciones por revisar');await review.waitFor();assert.equal(await review.evaluate(node=>node.open),false);
  assert.equal(await page.getByRole('button',{name:'Volver a proteger',exact:true}).isVisible(),false);
  mkdirSync('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/stopped-position-collapsed.png',fullPage:true});
  await review.locator(':scope > summary').click();await review.getByText('Configuración eliminada · ejecución histórica',{exact:true}).waitFor();await review.getByRole('button',{name:'Volver a proteger',exact:true}).waitFor();
  assert.match(await review.innerText(),/no borra la compra histórica ni confirma una venta/);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  assert.deepEqual(mutations,[]);
  await review.getByRole('button',{name:'Eliminar del seguimiento',exact:true}).click();assert.deepEqual(mutations,[]);
  await review.getByRole('button',{name:'Sí, eliminar seguimiento',exact:true}).click();await review.waitFor({state:'hidden'});
  assert.deepEqual(mutations,['/api/bots/stopped-orphan/remove-tracking']);
  await page.clock.install();const refreshing=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/dashboard');await page.clock.runFor(5000);await refreshing;
  assert.equal(await review.count(),0,'An older dashboard response must not resurrect the deleted card');assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  console.log('Stopped position QA passed: collapsed review, explicit local removal, immediate disappearance despite stale dashboard data, no exchange mutations and mobile layout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'stopped-position-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
