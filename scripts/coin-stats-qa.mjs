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
  const [todayStart]=chileDayRange(day,day);
  const gapStart=Date.parse(todayStart)+3_600_000;
  store.manualPnl.connect('qa-profile','seg-qa-1',gapStart);
  store.manualPnl.disconnect('qa-profile','seg-qa-1',gapStart+15*60_000);
  store.manualPnl.connect('qa-profile','seg-qa-2',gapStart+45*60_000);
  let coinStatsRequests=0,holdSolGate=null,releaseSolHistory=()=>{},solHistoryReached=false,solHistoryCompleted=false;
  const bot={...base,id:randomUUID(),status:'MONITORING_ONLY',finishedAt:undefined,manualPosition:true,
    config:{...config,stopProtection:{name:'Plan de prueba',tiers:[{rise:2},{rise:5}]}},
    stopProtection:{reached:0,applied:0,fallback:false},averageBuyPrice:'50',sellableQty:'1',price:'52',
    exitOrder:{orderId:1,status:'NEW',stopPrice:'49',origQty:'1',executedQty:'0'}};
  store.protectionActivity.recordHistorical(bot,[
    {kind:'reached',at:Date.parse(now),data:{kind:'reached',tierIndex:0,peakPrice:'52',buyPrice:'50',observedVia:'live'}},
    {kind:'tier',at:Date.parse(now)+1000,data:{kind:'tier',tierIndex:0,orderId:77,stopPrice:'49',fallback:false,remainingQty:'0.5'}},
  ],'');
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
    if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true,testnet:true},profiles:[]};
    if(path==='/api/dashboard')data=baseDashboard({bots:[bot],historyVersion:`qa:${store.historyRevision()}`});
    if(path==='/api/presets/state')data={presets:[]};
    if(path==='/api/activations'||path==='/api/activation-operations')data=[];
    if(path==='/api/stop-protection/positions')data=[bot];
    if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false};
    if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    if(path==='/api/stop-protection/history')data=store.protectionActivity.history(undefined,{environment:q.get('environment'),symbol:q.get('symbol'),from:q.get('from')??undefined,to:q.get('to')??undefined,size:Number(q.get('size')??50)});
    if(path==='/api/daily-pnl/robots')data=readDailyRobotPnl(store,q.get('environment'),q.get('day'));
    if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    if(path==='/api/coin-symbols')data=store.historySymbols(q.get('environment'));
    if(path==='/api/coin-stats'){
      coinStatsRequests++;
      if(q.get('symbol')==='SOLUSDT'&&holdSolGate){const gate=holdSolGate;holdSolGate=null;solHistoryReached=true;await gate;solHistoryCompleted=true;}
      data=readCoinStats(store,{...Object.fromEntries(q),page:Number(q.get('page'))},{scope:'qa-profile',capturing:true,segment:'seg-qa-2'});
    }
    const knownPaths=['/api/session','/api/settings','/api/dashboard','/api/presets/state','/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/activity','/api/daily-pnl/robots','/api/public-ip','/api/coin-symbols','/api/coin-stats','/api/activations','/api/activation-operations','/api/stop-protection/history'];
    if(!knownPaths.includes(path)){unmocked.push(`${route.request().method()} ${path}`);try{await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});}catch{/* Aborted late responses are discarded by the page. */}return;}
    try{await route.fulfill({json:data});}catch{/* Aborted late responses are discarded by the page. */}
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).first().click();
  const panel=page.locator('.coin-page'),net=panel.locator('.coin-metrics strong').first();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue(day.slice(0,8)+'01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue(day);
  await expect(panel.getByLabel('Entorno del análisis')).toHaveValue('testnet');
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('demo');
  await expect(net).toHaveText('+1');
  await expect(panel.getByText(/Sin captura manual:/).first()).toBeVisible();
  await expect(panel.getByText(/desconexión/).first()).toBeVisible();
  await expect(panel.getByRole('img')).toHaveCount(2);
  await expect(panel.getByText(/Tramo alcanzado 1/)).toBeVisible();
  await expect(panel.getByRole('heading',{name:/Historial de tramos/})).toBeVisible();
  await expect(panel.locator('.coin-history-marker')).toHaveCount(1);
  const chronology=panel.getByRole('region',{name:'Cronología de tramos'});
  await expect(chronology).toContainText('Tramo alcanzado (observado)');
  await chronology.focus();
  assert.equal(await chronology.evaluate(el=>document.activeElement===el),true,'history chronology must be keyboard focusable');
  for(const width of [1440,768,360]){
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow at '+width);
  }
  await panel.getByRole('button',{name:'Manual',exact:true}).click();
  await expect(net).toHaveText('-1');
  await panel.getByRole('button',{name:'Robot',exact:true}).click();
  await expect(net).toHaveText('+2');
  await panel.getByRole('button',{name:'Mes anterior'}).click();
  await expect(panel.getByText(/Sin resultados realizados/)).toBeVisible();
  await expect(panel.getByText(/Tramo alcanzado 1/)).toBeVisible();
  await panel.getByRole('button',{name:'Mes actual'}).click();
  await expect(net).toHaveText('+2');

  // B16.4: 26 movements, page 2, remove two from the substitute, sync back to page 1 of 24 without loops.
  await panel.getByRole('button',{name:'Ambos',exact:true}).click();
  await expect(net).toHaveText('+1');
  const seededIds=[];
  for(let i=0;i<24;i++){
    const id=randomUUID();seededIds.push(id);
    store.save({...base,id,realizedPnl:'1'});
  }
  await panel.getByRole('button',{name:'Actualizar'}).click();
  await expect(panel.locator('.coin-table tbody tr')).toHaveCount(25);
  await expect(net).toHaveText('+25');
  await panel.getByRole('button',{name:'Siguiente',exact:true}).click();
  await expect(panel.locator('.coin-table tbody tr')).toHaveCount(1);
  await expect(net).toHaveText('+25','totals stay the same on every page');
  store.deleteHistory(seededIds[0]);
  store.deleteHistory(seededIds[1]);
  const requestsBeforeSync=coinStatsRequests;
  await panel.getByRole('button',{name:'Actualizar'}).click();
  await expect(panel.getByRole('heading',{name:'Movimientos (24)'})).toBeVisible();
  assert.equal(await panel.getByRole('button',{name:'Anterior',exact:true}).count(),0,'with one synced page there is no previous page to navigate to');
  await expect(panel.locator('.coin-table tbody tr')).toHaveCount(24);
  await expect(net).toHaveText('+23');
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
  const slider=panel.getByRole('slider',{name:'Día con resultados'});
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
  await expect(net).toHaveText('+23');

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
  assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  console.log('PASS: coin navigation, origin, independent account, charts, Chilean dates, positions, responsive layout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'coin-stats-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();store.close();}
