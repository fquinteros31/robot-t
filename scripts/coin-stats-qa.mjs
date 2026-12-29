import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store.ts';
import { readCoinStats } from '../server/coin-stats.ts';
import { chileDayRange, readDailyRobotPnl } from '../server/history.ts';
import { chileLocal } from '../shared/schedule.ts';
import { baseDashboard,captureQaFailure,installQaExternalGuard,launchQaBrowser,startQaStaticServer } from './qa-server.mjs';

const server=await startQaStaticServer();
const store=new Store(':memory:');
let browser,pageForFailure;
try{
  const now=new Date().toISOString(),day=chileLocal(new Date()).slice(0,10),errors=[],rejected=[],unmocked=[];
  const config={symbol:'SOLUSDT',capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const base={config,status:'COMPLETED',environment:'testnet',capitalReserved:'50',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,createdAt:now,updatedAt:now,buyCost:'50',finishedAt:now};
  store.save({...base,id:randomUUID(),realizedPnl:'2'});
  store.save({...base,id:randomUUID(),manualPosition:true,realizedPnl:'-1'});
  store.save({...base,id:randomUUID(),environment:'real',realizedPnl:'7'});
  const [todayStart]=chileDayRange(day,day);
  const gapStart=Date.parse(todayStart)+3_600_000;
  store.manualPnl.connect('qa-profile','seg-qa-1',gapStart);
  store.manualPnl.disconnect('qa-profile','seg-qa-1',gapStart+15*60_000);
  store.manualPnl.connect('qa-profile','seg-qa-2',gapStart+45*60_000);
  let coinStatsRequests=0,holdSolGate=null,releaseSolHistory=()=>{},solHistoryReached=false,solHistoryCompleted=false;
  let failHistoryWithCursor=false,omitHistoryMarkers=false,historyGate=null,releaseHistory=()=>{},historyReached=false;
  const bot={...base,id:randomUUID(),status:'MONITORING_ONLY',finishedAt:undefined,manualPosition:true,
    config:{...config,stopProtection:{name:'Plan de prueba',tiers:[{rise:2},{rise:5}]}},
    stopProtection:{reached:0,applied:0,fallback:false},averageBuyPrice:'50',sellableQty:'1',price:'52',
    exitOrder:{orderId:1,status:'NEW',stopPrice:'49',origQty:'1',executedQty:'0'}};
  store.protectionActivity.recordHistorical(bot,[
    {kind:'reached',at:Date.parse(now),data:{kind:'reached',tierIndex:0,peakPrice:'52',buyPrice:'50',observedVia:'live'}},
    {kind:'tier',at:Date.parse(now)+1000,data:{kind:'tier',tierIndex:0,orderId:77,stopPrice:'49',fallback:false,remainingQty:'0.5'}},
  ],'');
  const botReal={...bot,id:randomUUID(),environment:'real'};
  // M07/M08: 200 price events on day 1 push today's tier events to page 2,
  // while today's chart marker must still come from markersByDay on page 1.
  const bulkAt=Date.parse(day.slice(0,8)+'01T15:00:00.000Z');
  store.protectionActivity.recordHistorical(bot,Array.from({length:200},(_,i)=>(
    {kind:'price',at:bulkAt+i*1000,data:{kind:'price',level:String(i+1),direction:'up',price:'52'}}
  )), '');
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:950}});
  pageForFailure=page;
  page.on('pageerror',e=>errors.push(e.message));
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  await page.route('**/api/**',async route=>{
    const {pathname:path,searchParams:q}=new URL(route.request().url());
    if(path==='/api/diagnostics/client')return route.fulfill({status:204});
    assert.equal(route.request().method(),'GET');
    let data=[];
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/daily-pnl/manual')data=null;
    if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true,testnet:true,real:true},profiles:[]};
    if(path==='/api/dashboard')data=baseDashboard({bots:[bot,botReal],historyVersion:`qa:${store.historyRevision()}`});
    if(path==='/api/presets/state')data={presets:[]};
    if(path==='/api/activations'||path==='/api/activation-operations')data=[];
    if(path==='/api/stop-protection/positions')data=q.get('view')==='versioned'?(q.get('since')==='qa-positions-v1'?{version:'qa-positions-v1'}:{version:'qa-positions-v1',positions:[bot,botReal]}):[bot,botReal];
    if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false};
    if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    if(path==='/api/stop-protection/history'&&q.get('cursor')&&failHistoryWithCursor){failHistoryWithCursor=false;await route.fulfill({status:500,json:{error:'Historial no disponible en la prueba'}});return;}
    if(path==='/api/stop-protection/history'&&historyGate&&q.get('symbol')==='BTCUSDT'){const gate=historyGate;historyGate=null;historyReached=true;await gate;}
    if(path==='/api/stop-protection/history')data=store.protectionActivity.history(undefined,{environment:q.get('environment'),symbol:q.get('symbol'),from:q.get('from')??undefined,to:q.get('to')??undefined,cursor:q.get('cursor')??undefined,markers:!omitHistoryMarkers&&q.get('markers')==='1',size:Number(q.get('size')??50)});
    if(path==='/api/daily-pnl/robots')data=readDailyRobotPnl(store,q.get('environment'),q.get('day'));
    if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    if(path==='/api/coin-symbols')data=store.historySymbols(q.get('environment'));
    if(path==='/api/coin-stats'){
      coinStatsRequests++;
      if(q.get('symbol')==='SOLUSDT'&&holdSolGate){const gate=holdSolGate;holdSolGate=null;solHistoryReached=true;await gate;solHistoryCompleted=true;}
      data=readCoinStats(store,{...Object.fromEntries(q),page:Number(q.get('page'))},{scope:'qa-profile',capturing:true,segment:'seg-qa-2'});
    }
    const knownPaths=['/api/session','/api/settings','/api/dashboard','/api/presets/state','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/activity','/api/daily-pnl/robots','/api/public-ip','/api/coin-symbols','/api/coin-stats','/api/activations','/api/activation-operations','/api/stop-protection/history','/api/emergency','/api/stop-protection/activity','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/history','/api/activation-operations','/api/daily-pnl/manual','/api/daily-pnl/robots','/api/public-ip'];
    if(!knownPaths.includes(path)){unmocked.push(`${route.request().method()} ${path}`);try{await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});}catch{/* Aborted late responses are discarded by the page. */}return;}
    try{await route.fulfill({json:data});}catch{/* Aborted late responses are discarded by the page. */}
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.locator('tr').filter({hasText:'Binance Testnet'}).getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).click();
  const panel=page.locator('.coin-page'),net=panel.locator('.coin-metrics strong').first();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue(day.slice(0,8)+'01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue(day);
  await expect(panel.getByLabel('Entorno del análisis')).toHaveValue('testnet');
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('demo');
  await expect(net).toHaveText('+1,00');
  await expect(panel.getByText(/Sin captura manual:/).first()).toBeVisible();
  await expect(panel.getByText(/desconexión/).first()).toBeVisible();
  await expect(panel.getByRole('img')).toHaveCount(2);
  await expect(panel.getByText(/Tramo alcanzado 1/)).toBeVisible();
  await expect(panel.getByRole('heading',{name:/Historial de tramos/})).toBeVisible();
  await expect(panel.locator('.coin-history-marker')).toHaveCount(1);
  const chronology=panel.getByRole('region',{name:'Cronología de tramos'});
  await expect(chronology).toContainText('Nivel ↑ 1%');
  await chronology.focus();
  assert.equal(await chronology.evaluate(el=>document.activeElement===el),true,'history chronology must be keyboard focusable');
  // M07/M08: 202 events paginate 200+2; today's marker is present on page 1 via markersByDay.
  await expect(chronology.locator('li')).toHaveCount(200);
  await expect(panel.getByText(/Eventos 1–200 de 202/)).toBeVisible();
  await expect(panel.locator('.coin-history-marker')).toHaveCount(1,'today marker comes from markersByDay while page 1 only shows price events');
  await panel.getByRole('button',{name:'Siguientes',exact:true}).click();
  await expect(chronology.locator('li')).toHaveCount(2);
  await expect(panel.getByText(/Eventos 201–202 de 202/)).toBeVisible();
  await expect(chronology).toContainText('Tramo aplicado 1');
  await expect(chronology).toContainText('Tramo alcanzado (observado)');
  await panel.getByRole('button',{name:'Anteriores',exact:true}).click();
  await expect(chronology.locator('li')).toHaveCount(200);
  // M04: free entry respects the internal selector; explicit links remount with their environment.
  await panel.getByLabel('Entorno del análisis').selectOption('real');
  await expect(panel.getByLabel('Entorno del análisis')).toHaveValue('real');
  await expect(net).toHaveText('+7,00');
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('demo');
  await panel.getByLabel('Entorno del análisis').selectOption('testnet');
  await expect(net).toHaveText('+1,00');
  await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
  await page.locator('tr').filter({hasText:'Binance Real'}).getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).click();
  await expect(panel.getByLabel('Entorno del análisis')).toHaveValue('real','SOL Real link must open exactly Real');
  await expect(net).toHaveText('+7,00');
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('demo');
  await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
  await page.locator('tr').filter({hasText:'Binance Testnet'}).getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).click();
  await expect(panel.getByLabel('Entorno del análisis')).toHaveValue('testnet','SOL Testnet link must remount back to Testnet');
  await expect(net).toHaveText('+1,00');
  // M07: a failed second page keeps page 1 and retries; new events while paging
  // offer a restart from the beginning instead of jumping pages.
  failHistoryWithCursor=true;
  await panel.getByRole('button',{name:'Siguientes',exact:true}).click();
  await expect(panel.getByText(/Historial no disponible en la prueba/)).toBeVisible();
  await expect(panel.getByRole('button',{name:'Reintentar historial de tramos',exact:true})).toBeVisible();
  await expect(chronology.locator('li')).toHaveCount(200);
  await panel.getByRole('button',{name:'Reintentar historial de tramos',exact:true}).click();
  await expect(chronology.locator('li')).toHaveCount(2);
  await expect(panel.getByText(/Eventos 201–202 de 202/)).toBeVisible();
  store.protectionActivity.recordHistorical(bot,[{kind:'tier',at:Date.now()+5000,data:{kind:'tier',tierIndex:1,orderId:78,stopPrice:'50',fallback:false,remainingQty:'0.5'}}],'');
  await panel.getByRole('button',{name:'Actualizar',exact:true}).click();
  await expect(panel.getByText(/Hay cambios más recientes mientras recorres el historial/)).toBeVisible();
  await panel.getByRole('button',{name:'Actualizar desde el inicio',exact:true}).click();
  await expect(chronology.locator('li')).toHaveCount(200);
  await expect(panel.getByText(/Eventos 1–200 de 203/)).toBeVisible();
  // M08: an older server without the aggregate warns instead of inventing markers.
  omitHistoryMarkers=true;
  await panel.getByRole('button',{name:'Actualizar',exact:true}).click();
  await expect(panel.getByText(/Marcadores parciales/)).toBeVisible();
  omitHistoryMarkers=false;
  await panel.getByRole('button',{name:'Actualizar',exact:true}).click();
  await expect(panel.getByText(/Marcadores parciales/)).toHaveCount(0);
  // M07: changing symbol discards the in-flight history of the previous one.
  historyGate=new Promise(resolve=>{releaseHistory=resolve;});
  await panel.getByLabel('Moneda',{exact:true}).fill('BTCUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect.poll(()=>historyReached,{timeout:5000}).toBe(true);
  await panel.getByLabel('Moneda',{exact:true}).fill('SOLUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect(chronology.locator('li')).toHaveCount(200);
  releaseHistory();
  await page.waitForTimeout(600);
  await expect(chronology.locator('li')).toHaveCount(200);
  await expect(panel.getByText(/Eventos 1–200 de 203/)).toBeVisible();
  for(const width of [1440,768,360]){
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow at '+width);
  }
  await panel.getByRole('button',{name:'Manual',exact:true}).click();
  await expect(net).toHaveText('-1,00');
  await panel.getByRole('button',{name:'Robot',exact:true}).click();
  await expect(net).toHaveText('+2,00');
  const toggle=panel.getByRole('button',{name:/^Filtros/});
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await toggle.click();
  await panel.getByRole('button',{name:'Mes anterior'}).click();
  await expect(panel.getByText(/Sin resultados realizados/)).toBeVisible();
  await expect(panel.getByText(/Tramo alcanzado 1/)).toBeVisible();
  await panel.getByRole('button',{name:'Mes actual'}).click();
  await expect(net).toHaveText('+2,00');

  // B16.4: 26 movements, page 2, remove two from the substitute, sync back to page 1 of 24 without loops.
  await panel.getByRole('button',{name:'Ambos',exact:true}).click();
  await expect(net).toHaveText('+1,00');
  const seededIds=[];
  for(let i=0;i<24;i++){
    const id=randomUUID();seededIds.push(id);
    store.save({...base,id,realizedPnl:'1'});
  }
  await panel.getByRole('button',{name:'Actualizar'}).click();
  await expect(panel.locator('.coin-movements .coin-table tbody tr')).toHaveCount(25);
  await expect(net).toHaveText('+25,00');
  await panel.getByRole('button',{name:'Siguiente',exact:true}).click();
  await expect(panel.locator('.coin-movements .coin-table tbody tr')).toHaveCount(1);
  await expect(net).toHaveText('+25,00','totals stay the same on every page');
  store.deleteHistory(seededIds[0]);
  store.deleteHistory(seededIds[1]);
  const requestsBeforeSync=coinStatsRequests;
  await panel.getByRole('button',{name:'Actualizar'}).click();
  await expect(panel.getByRole('heading',{name:'Movimientos (24)'})).toBeVisible();
  assert.equal(await panel.getByRole('button',{name:'Anterior',exact:true}).count(),0,'with one synced page there is no previous page to navigate to');
  await expect(panel.locator('.coin-movements .coin-table tbody tr')).toHaveCount(24);
  await expect(net).toHaveText('+23,00');
  await expect.poll(()=>coinStatsRequests,{timeout:5000}).toBeGreaterThan(requestsBeforeSync);
  await page.waitForTimeout(800);
  const settledRequests=coinStatsRequests;
  await page.waitForTimeout(1200);
  const afterSettleRequests=coinStatsRequests;
  assert.ok(afterSettleRequests<=settledRequests+1,'at most one corrective refetch may follow the sync');
  await page.waitForTimeout(1200);
  assert.ok(coinStatsRequests<=settledRequests+1,'page sync must not loop');

  // B16.4: the chart selection stays anchored to its day across range changes.
  const firstDay=day.slice(0,8)+'01';
  const secondDate=new Date(`${firstDay}T15:00:00.000Z`);secondDate.setUTCDate(secondDate.getUTCDate()+1);
  const secondDay=secondDate.toISOString().slice(0,10);
  const shortDay=iso=>iso.split('-').reverse().join('/');
  store.save({...base,id:randomUUID(),realizedPnl:'5',finishedAt:`${firstDay}T15:00:00.000Z`});
  store.save({...base,id:randomUUID(),realizedPnl:'-5',finishedAt:`${secondDay}T15:00:00.000Z`});
  await panel.getByRole('button',{name:'Actualizar'}).click();
  const slider=panel.getByRole('slider',{name:'Día del gráfico'});
  await expect(slider).toBeVisible();
  await slider.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  if(!((await panel.locator('.coin-scrub output').textContent())??'').includes(shortDay(secondDay))){
    await slider.evaluate(element=>{
      const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value')?.set;
      setter?.call(element,'1');
      element.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  await expect(panel.locator('.coin-scrub output')).toContainText(shortDay(secondDay));
  await panel.getByLabel('Desde',{exact:true}).fill(secondDay);
  await expect(panel.locator('.coin-scrub output')).toContainText(shortDay(secondDay),'selection remains anchored to its day when earlier days leave the range');
  await panel.getByLabel('Desde',{exact:true}).fill(firstDay);
  await expect(panel.locator('.coin-scrub output')).toContainText(shortDay(secondDay));

  // B16.3: a late SOL response is discarded after switching to BTC.
  await panel.getByLabel('Moneda',{exact:true}).fill('BTCUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect(panel.getByText(/Sin resultados realizados/)).toBeVisible();
  holdSolGate=new Promise(resolve=>{releaseSolHistory=resolve;});
  await panel.getByLabel('Moneda',{exact:true}).fill('SOLUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect.poll(()=>solHistoryReached,{timeout:5000}).toBe(true);
  await panel.getByLabel('Moneda',{exact:true}).fill('BTCUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect(panel.getByRole('heading',{name:/BTCUSDT/}).first()).toBeVisible();
  await expect(panel.getByText(/Sin resultados realizados/)).toBeVisible();
  releaseSolHistory();
  await expect.poll(()=>solHistoryCompleted,{timeout:5000}).toBe(true);
  await page.waitForTimeout(500);
  await expect(panel.getByRole('heading',{name:/BTCUSDT/}).first()).toBeVisible();
  assert.equal(await panel.getByText(/Sin resultados realizados/).count(),1,'the late SOL response must not replace BTC');
  await panel.getByLabel('Moneda',{exact:true}).fill('SOLUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect(net).toHaveText('+23,00');

  // B16.3: a new closing adds its symbol to the suggestions when the history version changes.
  store.save({...base,id:randomUUID(),config:{...config,symbol:'XYZUSDT'},realizedPnl:'4'});
  await expect.poll(async()=>await page.locator('#known-pairs option[value="XYZUSDT"]').count(),{timeout:15000}).toBe(1);

  // B16.1/B16.2: controlled Chilean clock at the end of day and month, then into January.
  await page.clock.install({time:new Date('2027-01-01T02:59:00.000Z')});
  await panel.getByRole('button',{name:'Mes actual'}).click();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue('2026-12-01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue('2026-12-31');
  await page.clock.setSystemTime(new Date('2027-01-01T03:01:00.000Z'));
  await page.clock.fastForward(20_000);
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue('2027-01-01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue('2027-01-01');
  await panel.getByLabel('Desde',{exact:true}).fill('2026-11-01');
  await panel.getByLabel('Hasta',{exact:true}).fill('2026-11-30');
  await page.clock.setSystemTime(new Date('2027-01-02T03:01:00.000Z'));
  await page.clock.fastForward(20_000);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue('2026-11-01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue('2026-11-30');
  await panel.getByRole('button',{name:'Mes actual'}).click();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue('2027-01-01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue('2027-01-02');

  await panel.getByLabel('Hasta',{exact:true}).fill('2020-01-01');
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(net).toHaveCount(0);
  await panel.getByRole('button',{name:'Mes actual'}).click();
  await panel.getByLabel('Moneda',{exact:true}).fill('btc/usdt');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect(panel.getByRole('heading',{name:/BTCUSDT/}).first()).toBeVisible();
  await expect(panel.getByText(/Sin resultados realizados/)).toBeVisible();
  await expect(panel.getByText(/Tramo alcanzado/)).toHaveCount(0);

  // A fixed month with gains, losses, a flat day and several sources, independent of the host clock.
  await panel.getByRole('button',{name:'7 días',exact:true}).click();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue('2026-12-27');
  await panel.getByRole('button',{name:'30 días',exact:true}).click();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue('2026-12-04');
  const values=[-4.8,2.6,8.9,-2.1,6.1,4.2,0,-3.1,1.7,7.8,2.1,-3.2,-7.1,4.2,8.4,1.3,-2.2,4.8,8.5,-3.2,3.1,5.2,-4.1,1.8,5.7,-1.9,6.8,3.4,-5.2,6.6];
  for(const [i,value] of values.entries()){
    const finishedAt=new Date(Date.UTC(2026,10,i+1,16)).toISOString();
    store.save({...base,id:randomUUID(),finishedAt,realizedPnl:String(value),manualPosition:i%3===1,manualSaleWatch:i%6===1,
      buyQty:'1',averageBuyPrice:'50',averageSellPrice:String((50+value).toFixed(2))});
    if([5,16,25].includes(i))store.protectionActivity.recordHistorical(bot,[
      {kind:'reached',at:Date.parse(finishedAt),data:{kind:'reached',tierIndex:i,peakPrice:'52',buyPrice:'50',observedVia:'live'}},
    ],'');
  }
  await panel.getByLabel('Desde',{exact:true}).fill('2026-11-01');
  await panel.getByLabel('Hasta',{exact:true}).fill('2026-11-30');
  await panel.getByLabel('Moneda',{exact:true}).fill('SOL');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await expect(panel.getByRole('heading',{name:'Movimientos (30)'})).toBeVisible();
  await expect(panel.locator('.coin-charts figure').last().locator('rect')).toHaveCount(30);
  await expect(panel.locator('.coin-history-marker')).toHaveCount(3);
  await expect(panel.locator('.coin-ring b')).toHaveText('63,3%');
  await expect(panel.locator('.coin-metrics strong').nth(3)).toHaveText('+1,88');
  await slider.press('Home');
  await expect(panel.getByRole('img',{name:/Resultado acumulado.*01\/11\/2026, -4,8/})).toBeVisible();
  await panel.getByRole('button',{name:'Día siguiente'}).click();
  await expect(panel.getByRole('img',{name:/Resultado acumulado.*02\/11\/2026, -2,2/})).toBeVisible();
  await expect(panel.getByRole('img',{name:/Resultado diario.*02\/11\/2026, \+2,6/})).toBeVisible();
  await slider.press('End');
  await toggle.click();
  await page.mouse.move(0,0);
  await slider.evaluate(el=>el.blur());
  await page.evaluate(()=>window.scrollTo(0,0));
  for(const width of [1440,1024,768,390,360]){
    await page.setViewportSize({width,height:1020});
    await expect.poll(()=>panel.locator('.coin-charts svg').first().evaluate(el=>
      Math.abs(el.viewBox.baseVal.width-el.getBoundingClientRect().width))).toBeLessThan(1.5);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'chart layout overflow at '+width);
    if(process.env.SPOT_QA_COIN_PREVIEW==='1'){
      await page.screenshot({path:'.cache/coin-'+width+'.png'});
      if(width===390||width===1440){
        const frame=await panel.boundingBox(),summary=await panel.locator('.coin-analysis').boundingBox();
        await page.screenshot({path:'.cache/coin-summary-'+width+'.png',fullPage:true,clip:{
          x:0,y:frame.y-10,width,height:summary.y+summary.height-frame.y+20,
        }});
      }
      await page.evaluate(()=>window.scrollTo(0,0));
    }
  }
  await page.setViewportSize({width:1440,height:1000});
  const dailyPlot=panel.getByRole('img',{name:/Resultado diario/});
  await dailyPlot.hover({position:{x:62,y:42}});
  await expect(panel.locator('.coin-tooltip')).toContainText('01/11/2026');
  await expect(panel.locator('.coin-scrub output')).toContainText('01/11/2026');

  // M24: days without closings inside the range (and at both edges) are marked
  // in both charts and in «Ver valores por día», are selectable, and stay
  // distinct from a valid zero day. 31/10 and 05/11 are edges, 02/11 is the
  // internal gap, 03/11 is a closing day whose net is a valid 0.
  const gapConfig={...config,symbol:'GAPUSDT'};
  for(const [finishedAt,realizedPnl] of [
    ['2026-11-01T15:00:00.000Z','5'],
    ['2026-11-03T15:00:00.000Z','0'],
    ['2026-11-04T15:00:00.000Z','-2'],
  ])store.save({...base,id:randomUUID(),config:gapConfig,finishedAt,realizedPnl});
  // At this desktop width the filter controls are shown directly.
  await panel.getByLabel('Moneda',{exact:true}).fill('GAPUSDT');
  await panel.getByRole('button',{name:'Buscar'}).click();
  await panel.getByLabel('Desde',{exact:true}).fill('2026-10-31');
  await panel.getByLabel('Hasta',{exact:true}).fill('2026-11-05');
  await expect(net).toHaveText('+3,00');
  await expect(panel.locator('.coin-chart-note')).toContainText('3 días con cierres');
  await expect(panel.locator('.coin-chart-note')).toContainText('3 días sin cierres');
  await expect(panel.locator('.coin-charts figure').last().locator('rect')).toHaveCount(3,'only days with closings draw a daily bar');
  await expect(panel.locator('.coin-no-closing-marker')).toHaveCount(6,'one hollow diamond per unclosed day in each chart');
  for(const missingDay of ['2026-10-31','2026-11-02','2026-11-05']){
    await expect(panel.locator('.coin-no-closing-marker[data-day="'+missingDay+'"]')).toHaveCount(2);
  }
  await expect(panel.locator('.coin-scrub output')).toContainText('04/11/2026','cursor defaults to the last day with closings, not the trailing unclosed edge');
  const gapSlider=panel.getByRole('slider',{name:'Día del gráfico'});
  await expect(gapSlider).toBeVisible();
  await gapSlider.evaluate(element=>{
    const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value')?.set;
    setter?.call(element,'2');
    element.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await expect(panel.locator('.coin-scrub output')).toContainText('02/11/2026');
  await expect(panel.locator('.coin-scrub')).toContainText('Sin cierres');
  await expect(gapSlider).toHaveAttribute('aria-valuetext',/sin cierres/);
  await expect(panel.getByRole('img',{name:/sin cierres/})).toHaveCount(2);
  await expect(panel.locator('.coin-charts figure').first().locator('figcaption')).toContainText('Sin cierres');
  await expect(panel.locator('.coin-no-closing-marker.is-selected')).toHaveCount(2);
  await panel.locator('.coin-day-table summary').click();
  const missingRow=panel.locator('.coin-day-table tbody tr[data-day="2026-11-02"]');
  await expect(missingRow).toContainText('— Sin cierres');
  await expect(missingRow).toHaveAttribute('aria-current','date','selected unclosed day is linked from chart to table');
  const zeroRow=panel.locator('.coin-day-table tbody tr[data-day="2026-11-03"]');
  await expect(zeroRow).not.toContainText('Sin cierres');
  await expect(zeroRow.locator('td').nth(3)).toHaveText('1','valid zero day keeps its closing count');
  await panel.locator('.coin-day-table tbody tr[data-day="2026-11-04"]').click();
  await expect(panel.locator('.coin-scrub output')).toContainText('04/11/2026');
  await expect(panel.locator('.coin-no-closing-marker.is-selected')).toHaveCount(0);
  await missingRow.click();
  await expect(panel.locator('.coin-scrub output')).toContainText('02/11/2026');
  await expect(missingRow).toHaveAttribute('aria-current','date');
  await expect(panel.locator('.coin-no-closing-marker.is-selected')).toHaveCount(2);
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  console.log('PASS: coin navigation, origin, independent account, synchronized charts, Chilean dates, positions, responsive layout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'coin-stats-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();store.close();}
