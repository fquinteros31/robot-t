import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer, baseDashboard } from './qa-server.mjs';
import { demoSymbols } from '../server/demo.ts';
import { dailyRobotPnl, groupHistory } from '../shared/history-stats.ts';

// Synthetic UI states only: no database, credentials, Binance or real orders.
const staticServer=await startQaStaticServer(resolve(process.env.QA_DIST??'dist'));
const now=new Date().toISOString();
const config=(symbol,extra={})=>({
  symbol,capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,
  cancelDropPercent:3,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,...extra,
});
const baseConfig=config('BTCUSDT');
const LONG_PROFILE_NAME='Perfil QA de tramos con nombre muy largo para ajuste completo';
const LONG_AMOUNT='1234567890123456.78';
const DIAG_POISON={token:'tokQAsecret123',route:'C:\\QA\\ruta\\privada',chat:'chat-secreto-98765',amount:'9876543210.12'};
const profile={id:'11111111-1111-4111-8111-111111111111',name:LONG_PROFILE_NAME,tiers:[{rise:2,mode:'stop',gain:1},...Array(24).fill(null)]};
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
let failStopRender=false;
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
const errors=[];const failures=[];
let pageForFailure;
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000},permissions:['clipboard-read','clipboard-write']});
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
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/security/passkeys')data={passkeys:[],recoveryCodesRemaining:0};
    else if(path==='/api/system')data={mode:'development',uptimeSeconds:120,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:2,p99Ms:1,utilization:2},storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3,error:`Copia QA defectuosa ${DIAG_POISON.token} ${DIAG_POISON.route} ${DIAG_POISON.chat} ${DIAG_POISON.amount}`},activationQueueFaulted:false,server:{responding:true,time:now},environments:[{environment:'demo',configured:true,engineReady:true,stream:'Eventos de prueba locales',streamUpdatedAt:now,streamAgeMs:1200,lastReconcileAt:now,lastReconcileOk:true,lastReconcileDurationMs:8,lastBalanceAt:now,lastBalanceError:`Saldo QA ${DIAG_POISON.token} ${DIAG_POISON.route}`,readsPaused:false,pendingJobs:1,unconfirmedSales:0},{environment:'testnet',configured:false,engineReady:false,stream:'Sin credenciales',readsPaused:false,pendingJobs:0,unconfirmedSales:0},{environment:'real',configured:true,engineReady:false,stream:'Reconectando en 5 s',streamUpdatedAt:now,streamAgeMs:45000,lastReconcileAt:now,lastReconcileOk:true,lastReconcileDurationMs:12,lastBalanceError:'Lectura rechazada',readsPaused:true,pauseReason:'Protección pendiente',pendingJobs:0,unconfirmedSales:1}],telegram:{counts:{'temporary-error':1,uncertain:1},pending:1,last:{status:'temporary-error',reason:`Aviso QA ${DIAG_POISON.chat} ${DIAG_POISON.amount}`,at:Date.now()}}};
    else if(path==='/api/dashboard'){
      const environment=url.searchParams.get('environment')??'demo';
      data={...baseDashboard({bots:environment==='demo'?activeBots:[]}),environment,usdtTotal:LONG_AMOUNT,available:LONG_AMOUNT,botsVersion:'qa-v1',historyVersion:'qa-h1'};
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
    else if(path==='/api/stop-protection/positions'&&failStopRender)data={version:'qa-positions-broken',positions:[{...positionRobot,config:undefined}]};
    else if(path==='/api/stop-protection/positions')data=url.searchParams.get('view')==='versioned'?(url.searchParams.get('since')==='qa-positions-v1'?{version:'qa-positions-v1'}:{version:'qa-positions-v1',positions}):positions;
    else if(path==='/api/stop-protection/unprotected')data={at:Date.now(),rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/activity')data={stepPercent:2,entries:[]};
    else if(path==='/api/history')data={revision:0,start:0,end:0,count:0,groups:[],overview:groupHistory([],{environment:'all',result:'completed',symbol:''}).overview};
    else if(path==='/api/events')data=[];
    else if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    else if(path==='/api/portfolio'||path==='/api/portfolio/prices'){await route.fulfill({status:410,json:{error:'retirada'}});return;}
    else{unmocked.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});return;}
    await route.fulfill({json:data});
  });
  const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(15_000);page.on('pageerror',error=>{errors.push(error.message);console.error('PAGEERROR',error.message);});page.on('console',message=>{if(message.type()==='error')console.error('CONSOLE',message.text());});
  await mkdir('.logs/qa',{recursive:true});
  await page.goto(staticServer.url,{waitUntil:'domcontentloaded'});
  const focusedInfo=()=>page.evaluate(()=>{const el=document.activeElement;if(!el||el.tagName==='BODY')return{label:'',tag:'BODY',describedBy:''};return{label:(el.getAttribute('aria-label')||el.textContent||'').trim().replace(/\s+/g,' ').slice(0,160),tag:el.tagName,describedBy:el.getAttribute('aria-describedby')||''};});
  async function tabUntil(match,max,labelText,key='Tab'){const seen=[];for(let i=0;i<max;i++){await page.keyboard.press(key);const info=await focusedInfo();seen.push(info.label);if(match(info))return{info,seen};}assert.fail(`Keyboard-only traversal did not reach ${labelText}; seen: ${seen.join(' | ')}`);}
  const tabTo=(match,max,labelText)=>tabUntil(match,max,labelText,'Tab');
  const shiftTabTo=(match,max,labelText)=>tabUntil(match,max,labelText,'Shift+Tab');
  async function assertNotClipped(locator,labelText,width,soft=false){const box=await locator.boundingBox();if(!(box&&box.x>=-1&&box.x+box.width<=width+1)){const msg=`${labelText} outside viewport ${width}: ${JSON.stringify(box)}`;if(soft){failures.push(msg);console.error('M11-FAIL',msg);return box;}assert.fail(msg);}const clip=await locator.evaluate(el=>{const rect=el.getBoundingClientRect();let scrollWidth=el.scrollWidth||0,clientWidth=el.clientWidth||Math.ceil(rect.width);if(getComputedStyle(el).display==='inline'){const range=document.createRange();range.selectNodeContents(el);scrollWidth=Math.ceil(range.getBoundingClientRect().width);clientWidth=Math.ceil(rect.width);}return{scrollWidth,clientWidth,text:(el.textContent||'').trim().slice(0,120)};});if(!(clip.scrollWidth<=clip.clientWidth+1)){const msg=`${labelText} clipped horizontally: ${JSON.stringify(clip)}`;if(soft){failures.push(msg);console.error('M11-FAIL',msg);return box;}assert.fail(msg);}return box;}
  async function assertNoPageOverflow(width,labelText,soft=false){const measure=()=>page.evaluate(()=>{const shell=document.querySelector('.app-shell');return{doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,inner:window.innerWidth,client:document.documentElement.clientWidth,shellScroll:shell?.scrollWidth,shellClient:shell?.clientWidth};});let diag=null;for(let attempt=0;attempt<20;attempt++){diag=await measure();if(diag.doc<=diag.inner+1&&diag.body<=diag.inner+1&&(!diag.shellScroll||diag.shellScroll<=diag.shellClient+1))return;await page.waitForTimeout(100);}const detail=await page.evaluate(()=>{const offenders=[];for(const el of document.querySelectorAll('body *')){if(el.closest('details:not([open])')&&!el.closest('summary'))continue;const rect=el.getBoundingClientRect();if(rect.right>window.innerWidth+1&&rect.width>0){let clipped=false;for(let node=el.parentElement;node&&node!==document.documentElement;node=node.parentElement){const style=getComputedStyle(node);if(['auto','scroll','hidden','clip'].includes(style.overflowX)){clipped=true;break;}}if(!clipped)offenders.push({tag:el.tagName,cls:String(el.className||'').slice(0,80),right:Math.round(rect.right),width:Math.round(rect.width),text:(el.textContent||'').trim().replace(/\s+/g,' ').slice(0,80)});}}offenders.sort((a,b)=>b.right-a.right);const breakdown=document.querySelector('.daily-pnl-breakdown');const bRect=breakdown?.getBoundingClientRect();const bStyle=breakdown?getComputedStyle(breakdown):null;return{offenders:offenders.slice(0,12),breakdown:breakdown?{open:breakdown.closest('details')?.open,right:bRect.right,width:bRect.width,left:bRect.left,position:bStyle.position,cssLeft:bStyle.left,cssRight:bStyle.right}:null};});const msg=`${labelText} page/app-shell overflow at ${width}: ${JSON.stringify({...diag,...detail})}`;if(soft){failures.push(msg);console.error('M11-FAIL',msg);return;}assert.fail(msg);}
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
    const isWide=width>=720;
    if(isWide)assert.ok(await scroll.evaluate(node=>node.scrollWidth>node.clientWidth+1),`Table should scroll inside its region at ${width}`);
    await scroll.evaluate(node=>node.scrollLeft=0);
    const row=page.locator('.presets-table tbody tr').filter({hasText:'BTCUSDT'});
    const symbolBox=await row.locator('.locked-symbol').boundingBox(),detener=row.getByRole('button',{name:'■ Detener',exact:true});
    assert.ok(symbolBox&&symbolBox.x>=0&&symbolBox.x+symbolBox.width<=width+1,`Pair/account (sticky) should remain visible at ${width}`);
    if(isWide){
      await detener.scrollIntoViewIfNeeded();
      const detenerBox=await detener.boundingBox();
      assert.ok(detenerBox&&detenerBox.x>=0&&detenerBox.x+detenerBox.width<=width+1,`Detener should be inside the viewport after scrolling its region at ${width}: ${JSON.stringify(detenerBox)}`);
      const containerBox=await scroll.boundingBox();
      assert.ok(containerBox&&detenerBox.x>=containerBox.x-1&&detenerBox.x+detenerBox.width<=containerBox.x+containerBox.width+1,`Detener should be inside the scroll region at ${width}`);
      const stickySymbolBox=await row.locator('.locked-symbol').boundingBox();
      assert.ok(stickySymbolBox&&stickySymbolBox.x>=0&&stickySymbolBox.x+stickySymbolBox.width<=width+1,`Sticky pair/account should stay visible after scrolling Detener into view at ${width}`);
    }else{
      const detenerBox=await detener.boundingBox();assert.ok(detenerBox&&detenerBox.x>=0&&detenerBox.x+detenerBox.width<=width+1,`Detener should remain visible without scrolling at ${width}`);
      assert.equal(await scroll.evaluate(node=>node.scrollLeft),0,`Card layout at ${width} should not need horizontal region scroll`);
    }
    assert.equal(await detener.getAttribute('aria-describedby'),'robot-context-p-unsent');
    const longAmount=page.getByRole('region',{name:'Saldo USDT disponible'}).locator('strong').first();
    assert.match(await longAmount.innerText(),/123/,'M11 long amount should be rendered in full');
    await assertNotClipped(longAmount,`M11 long amount at ${width}`,width);
    await assertNoPageOverflow(width,'M11 Robots');
    if(width===360)await page.screenshot({path:'.logs/qa/ficha24-tabla-360.png',fullPage:true});
  }
  for(const width of [1440,1024,768,360]){
    const cssWidth=Math.max(180,Math.round(width/2));
    await page.setViewportSize({width:cssWidth,height:1000});
    const scroll=page.locator('.presets-scroll').first();
    const isWide=cssWidth>700;
    if(isWide&&!(await scroll.evaluate(node=>node.scrollWidth>node.clientWidth+1))){const msg=`M11 zoom 200% table should scroll inside its region at physical ${width} (css ${cssWidth})`;failures.push(msg);console.error('M11-FAIL',msg);}
    await scroll.evaluate(node=>node.scrollLeft=0);
    await assertNoPageOverflow(cssWidth,`M11 zoom 200% Robots physical ${width}`,true);
    const containerBox=await scroll.boundingBox();
    if(!(containerBox&&containerBox.x>=-1&&containerBox.x+containerBox.width<=cssWidth+1)){const msg=`M11 zoom 200% table container overflows page at physical ${width}: ${JSON.stringify(containerBox)}`;failures.push(msg);console.error('M11-FAIL',msg);}
    const row=page.locator('.presets-table tbody tr').filter({hasText:'BTCUSDT'});
    await assertNotClipped(row.locator('.locked-symbol'),`M11 zoom 200% symbol at physical ${width}`,cssWidth,true);
    const detener=row.getByRole('button',{name:'■ Detener',exact:true});
    if(isWide){
      try{await detener.scrollIntoViewIfNeeded();}catch(error){const msg=`M11 zoom 200% Detener scrollIntoViewIfNeeded failed at physical ${width}: ${error.message}`;failures.push(msg);console.error('M11-FAIL',msg);}
      const detenerBox=await detener.boundingBox(),freshContainerBox=await scroll.boundingBox();
      if(!(freshContainerBox&&detenerBox&&detenerBox.x>=freshContainerBox.x-1&&detenerBox.x+detenerBox.width<=freshContainerBox.x+freshContainerBox.width+1)){const msg=`M11 zoom 200% Detener should be inside the scroll region after scrolling at physical ${width}: ${JSON.stringify(detenerBox)} in ${JSON.stringify(freshContainerBox)}`;failures.push(msg);console.error('M11-FAIL',msg);}
    }
    await assertNotClipped(detener,`M11 zoom 200% Detener at physical ${width}`,cssWidth,true);
    await assertNotClipped(page.getByRole('region',{name:'Saldo USDT disponible'}).locator('strong').first(),`M11 zoom 200% long amount at physical ${width}`,cssWidth,true);
    if(width===360)await page.screenshot({path:'.logs/qa/m11-zoom200-robots-360.png',fullPage:true});
  }
  await page.setViewportSize({width:1440,height:1000});
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  const dialog=page.getByRole('dialog');await dialog.waitFor();
  const nav=await dialog.locator('.form-nav button').allTextContents();assert.deepEqual(nav,['Cuenta y capital','Inicio (1 activas)','Condiciones','Salida','Revisión']);
  assert.deepEqual((await dialog.locator('h3').allTextContents()).slice(0,2),['Robot y capital','Inicio y límites']);
  const contextText=await dialog.locator('.environment-context').innerText();
  assert.match(contextText,/Cuenta mostrada: Prueba local/);assert.match(contextText,/Entorno del robot: Binance Real/);assert.match(contextText,/La cuenta mostrada \(Prueba local\) no cambiará/);
  await dialog.getByLabel('Monto de referencia').fill('0');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await expect(dialog.locator('#error-capital')).toBeVisible();assert.match(await dialog.locator('#error-capital').innerText(),/El capital debe ser mayor que cero/);
  assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'SECTION');
  assert.match(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')??''),/Revisa 1 campo/);
  assert.equal(await dialog.getByLabel('Monto de referencia').getAttribute('aria-invalid'),'true');
  await dialog.getByLabel('Monto de referencia').fill('100');
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Tienes cambios sin guardar.')).toBeVisible();
  await dialog.getByRole('button',{name:'Descartar cambios',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  assert.match(await page.evaluate(()=>document.activeElement?.textContent??''),/Nuevo robot normal/);
  assert.ok(savedPresets.length===0,'Validation must not submit invalid data');
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.locator('.system-status>summary').click();
  const system=page.locator('.system-status');await expect(system.getByRole('heading',{name:'Estados operativos'})).toBeVisible();
  const states=system.getByRole('region',{name:'Estados operativos'}),environmentHealth=system.getByRole('region',{name:'Estado del servidor y por entorno'});
  for(const label of ['Validando','Programado','Orden enviada sin confirmar','Compra parcial','Protección pendiente','Solo observación','Salida por revisar','Detención solicitada'])await expect(states.getByText(new RegExp(label))).toBeVisible();
  const environmentText=await environmentHealth.innerText();
  assert.match(environmentText,/Servidor local responde: Sí/);
  assert.match(environmentText,/Prueba local · Configurado[\s\S]*Motor listo\s*Sí/);
  assert.match(environmentText,/Real · Configurado[\s\S]*Motor listo\s*No/);
  assert.match(environmentText,/Lecturas pausadas\s*Sí · Protección pendiente/);
  assert.match(environmentText,/Ventas sin confirmar\s*1/);
  const attention=page.getByRole('region',{name:'Requieren atención'});
  await expect(attention.getByRole('heading',{name:'Requieren atención',exact:true})).toBeVisible();
  const attentionItems=attention.locator('li');
  assert.ok(await attentionItems.count()>=3,'M38 attention should list several distinct incidents');
  const backupItem=attentionItems.filter({hasText:'Respaldo con error'});
  assert.equal(await backupItem.count(),1,'M38 defective backup should be one incident');await expect(backupItem).toContainText('La última copia puede no ser íntegra');
  const balanceItem=attentionItems.filter({hasText:'Saldo ausente o pendiente'}).filter({hasText:'Prueba local'});
  assert.equal(await balanceItem.count(),1,'M38 missing balance with ready engine/active stream should be one incident');await expect(balanceItem).toContainText('El motor sigue operativo');
  const pausedItem=attentionItems.filter({hasText:'Lecturas secundarias en pausa'}).filter({hasText:'Binance Real'});
  assert.equal(await pausedItem.count(),1,'M38 paused secondary reads should be a distinct incident');await expect(pausedItem).toContainText('Protección pendiente');
  const telegramItem=attentionItems.filter({hasText:'Alertas de Telegram por revisar'});
  assert.equal(await telegramItem.count(),1,'M38 Telegram delivery should be a distinct incident');
  const distinctTexts=[await backupItem.innerText(),await balanceItem.innerText(),await pausedItem.innerText(),await telegramItem.innerText()];
  assert.equal(new Set(distinctTexts).size,distinctTexts.length,'M38 incidents must not be merged into one item');
  assert.match(environmentText,/Eventos de prueba locales/,'M38 active demo stream context should stay in the environment detail');
  assert.ok(!(await backupItem.innerText()).includes('Eventos de prueba locales'),'M38 backup incident must be separate from the active-stream environment');
  const copyDetails=system.locator('details.system-diagnostic-copy');
  await copyDetails.locator('> summary').click();
  const preview=copyDetails.locator('pre');
  await expect(preview).toBeVisible();
  const previewText=await preview.innerText();
  const previewLines=previewText.split(/\r?\n/).filter(Boolean);
  assert.equal(previewLines.length,8,`M38 diagnostic preview should have only the closed field list:\n${previewText}`);
  const allowedLine=/^(Spot · Diagnóstico para compartir|Código:|RequestId:|Hora \(Chile\):|Hora \(UTC\):|Modo:|Entorno:|Sin secretos, cuentas, importes ni contenido de órdenes\.)/;
  for(const line of previewLines)assert.match(line,allowedLine,`M38 diagnostic preview line outside allowlist: ${line}`);
  assert.match(previewText,/^Spot · Diagnóstico para compartir$/m);assert.match(previewText,/Modo: development/);assert.match(previewText,/Entorno: demo/);
  for(const poison of [DIAG_POISON.token,DIAG_POISON.route,DIAG_POISON.chat,DIAG_POISON.amount,'secret.example','chat-secreto','tokQAsecret'])assert.ok(!previewText.includes(poison),`M38 diagnostic preview leaked outside-allowlist data: ${poison}`);
  const copyButton=copyDetails.getByRole('button',{name:'Copiar diagnóstico',exact:true});await copyButton.click();
  await expect(copyDetails.getByRole('button',{name:'Copiado',exact:true})).toBeVisible();
  const clipboardText=await page.evaluate(()=>navigator.clipboard.readText());
  assert.equal(clipboardText.replace(/\r\n/g,'\n').trim(),previewText.replace(/\r\n/g,'\n').trim(),'M38 clipboard content should be exactly the allowlisted preview');
  await page.screenshot({path:'.logs/qa/ficha24-estados-sistema.png',fullPage:true});
  await page.reload({waitUntil:'domcontentloaded'});
  const tramosRegion=page.getByRole('region',{name:'Posiciones con Asegurar tramos'});
  await tramosRegion.waitFor();
  await expect(page.getByRole('button',{name:'Pausar entradas',exact:true})).toBeEnabled();
  const headerSweep=await tabTo(info=>info.label==='Cuenta mostrada',160,'account selector in header');
  const seenHeader=headerSweep.seen;
  const idxSkip=seenHeader.indexOf('Saltar al contenido'),idxStopNav=seenHeader.indexOf('Asegurar tramos'),idxPause=seenHeader.indexOf('Pausar entradas'),idxAccount=seenHeader.indexOf('Cuenta mostrada');
  assert.ok(idxSkip>=0&&idxStopNav>idxSkip&&idxPause>idxStopNav&&idxAccount===seenHeader.length-1,`M30 header traversal order: ${seenHeader.join(' | ')}`);
  await shiftTabTo(info=>info.label==='Historial'&&info.tag==='BUTTON',160,'Historial nav');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:'Historial',exact:true})).toBeVisible();
  await expect(page.getByText('Todo queda registrado')).toBeVisible();
  const queueAfterHistory=page.getByRole('region',{name:'Cola de activaciones'});
  await queueAfterHistory.waitFor();assert.match(await queueAfterHistory.innerText(),/En cola/,'M30 queue should remain listed in Historial');
  await shiftTabTo(info=>info.label==='Robots'&&info.tag==='BUTTON',200,'Robots nav');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:'Robots configurados',exact:true})).toBeVisible();
  failStopRender=true;
  await tabTo(info=>info.label==='Asegurar tramos'&&info.tag==='BUTTON',40,'Asegurar tramos nav for forced section error');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:'No se pudo mostrar Asegurar tramos',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Reintentar',exact:true})).toBeVisible();
  assert.equal(await tramosRegion.count(),0,'M30 tramos table must not render while its ErrorBoundary fallback is shown');
  assert.match(await queueAfterHistory.innerText(),/En cola/,'M30 queue must survive the section error');
  assert.match(await queueAfterHistory.innerText(),/Validando/,'M30 queue activity must survive the section error');
  failStopRender=false;
  await tabTo(info=>info.label==='Reintentar'&&info.tag==='BUTTON',80,'Reintentar in ErrorBoundary');
  await page.keyboard.press('Enter');
  await tramosRegion.waitFor();
  await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();
  assert.match(await queueAfterHistory.innerText(),/En cola/,'M30 queue must survive section recovery');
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
    const profileName=row.locator('td').first().locator('small').filter({hasText:LONG_PROFILE_NAME});
    assert.equal(await profileName.count(),1,`M11 long profile name should render once at ${width}`);await expect(profileName).toBeVisible();
    await assertNotClipped(profileName,`M11 long profile name at ${width}`,width);
    await assertNoPageOverflow(width,'M11 Tramos');
    if(width===360)await page.screenshot({path:'.logs/qa/ficha24-tramos-360.png',fullPage:true});
  }
  for(const width of [1440,1024,768,360]){
    const cssWidth=Math.max(180,Math.round(width/2));
    await page.setViewportSize({width:cssWidth,height:1000});
    await assertNoPageOverflow(cssWidth,`M11 zoom 200% Tramos physical ${width}`,true);
    const scroll=page.locator('.stop-positions-scroll').first();
    const containerBox=await scroll.boundingBox();
    if(!(containerBox&&containerBox.x>=-1&&containerBox.x+containerBox.width<=cssWidth+1)){const msg=`M11 zoom 200% tramos container overflows page at physical ${width}: ${JSON.stringify(containerBox)}`;failures.push(msg);console.error('M11-FAIL',msg);}
    const row=table.locator('tbody tr').filter({hasText:'SOLUSDT'});
    await assertNotClipped(row.locator('td').first().locator('small').filter({hasText:LONG_PROFILE_NAME}),`M11 zoom 200% long profile name at physical ${width}`,cssWidth,true);
    await assertNotClipped(row.getByRole('button',{name:'Detener',exact:true}),`M11 zoom 200% Tramos Detener at physical ${width}`,cssWidth,true);
    if(width===360)await page.screenshot({path:'.logs/qa/m11-zoom200-tramos-360.png',fullPage:true});
  }
  await page.setViewportSize({width:1440,height:1000});
  await tabTo(info=>info.label==='Detener'&&info.describedBy==='position-context-pos-robot',220,'Detener de SOLUSDT solo-teclado');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Detención solicitada\. Binance confirmará/)).toBeVisible();assert.equal(cancelCalls,1);
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  assert.deepEqual(failures,[],`M11 zoom-200% recorded failures:\n${failures.join('\n')}`);
  console.log('PASS: canonical statuses, alert context, safe retries, explicit environment context, grouped form, linked field error/focus, sticky table/tramos controls and 360/720/768/1440 layouts; M11 zoom-200% (1440/1024/768/360 physical) with long profile name/amounts and no page/app-shell overflow; M30 keyboard-only header->stop->history, Detener by keyboard, forced section ErrorBoundary recovery via Reintentar with queue preserved; M38 distinct attention incidents (backup/balance/paused reads/Telegram) and allowlisted diagnostic preview+clipboard without token/route/chat/amount data; all APIs synthetic.');
}catch(error){await captureQaFailure(pageForFailure,{script:'status-accessibility-qa.mjs',error}).catch(()=>{});throw error;}finally{
  await browser.close();
  await staticServer.close();
}
