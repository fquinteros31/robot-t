import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store.ts';
import { createHistoryReader, deleteCancelledHistory, readDailyRobotPnl } from '../server/history.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

const server=await startQaStaticServer();
const store=new Store(':memory:');
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage(),errors=[],deletions=[],rejected=[],unmocked=[];pageForFailure=page;page.on('pageerror',e=>errors.push(e.message));
  let deleteRequests=0,holdRealHistoryGate=null,releaseRealHistory=()=>{},realHistoryReached=false,realHistoryCompleted=false,failNextDemoHistory=false;
  let freezeDashboardRevision=false,frozenRevision=0,reportedRevision=0;
  let notifyRealHeld;const realHistoryHeld=new Promise(resolve=>{notifyRealHeld=resolve;});
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true};
  const base={config,status:'CANCELLED',environment:'real',capitalReserved:'50.5',entrySubmitted:true,exitSubmitted:false,tradingDisabled:true,createdAt:'2026-10-09T13:00:00Z',updatedAt:'2026-10-09T13:00:00Z',finishedAt:'2026-10-09T13:00:00Z'};
  const completed={...base,id:randomUUID(),status:'COMPLETED',buyCost:'50',realizedPnl:'1',realizedPercent:'2'};
  const stopped={...base,id:randomUUID(),userStopRequested:true},demo={...base,id:randomUUID(),environment:'demo'},tomorrow={...stopped,id:randomUUID(),finishedAt:'2026-10-10T13:00:00Z'};
  const bots=[completed,stopped,demo,tomorrow,{...base,id:randomUUID(),status:'ATTEMPT_RESTARTED',entryCancelReason:'loop-timeout'},{...base,id:randomUUID(),entryCancelReason:'loop-timeout',error:'Entrada cancelada al completar 60 segundos sin compra.'}];
  for(const bot of bots)store.save(bot);
  const readHistory=createHistoryReader(store);
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  await page.route('**/api/**',async route=>{
    const {pathname:path,searchParams:query}=new URL(route.request().url()),method=route.request().method();let data=[];
    if(method==='DELETE')deleteRequests++;
    if(path==='/api/session')data={csrf:'mock'};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false};
    else if(path==='/api/activation-operations'||path==='/api/activations'||path==='/api/events')data=[];
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard'){
      assert.equal(query.get('view'),'active');
      const revision=freezeDashboardRevision?frozenRevision:store.historyRevision();
      reportedRevision=revision;
      data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[],historyVersion:`qa:${revision}`,historyCount:store.historyCount(revision)};
    }else if(path==='/api/history'){
      if(query.get('environment')==='real'&&holdRealHistoryGate){const gate=holdRealHistoryGate;holdRealHistoryGate=null;realHistoryReached=true;notifyRealHeld();await gate;realHistoryCompleted=true;}
      else if(query.get('environment')==='demo'&&failNextDemoHistory){failNextDemoHistory=false;await route.fulfill({status:503,json:{error:'Historial no disponible en la prueba'}});return;}
      data=readHistory({environment:query.get('environment'),result:query.get('result'),symbol:query.get('symbol'),day:query.get('day')??undefined},
        Number(query.get('size')),query.get('cursor')??undefined,query.has('overviewRevision')?Number(query.get('overviewRevision')):undefined);
    }else if(path==='/api/daily-pnl/robots')data=readDailyRobotPnl(store,query.get('environment'),query.get('day'));
    else if(path==='/api/bots/history/cancelled'&&method==='DELETE'){
      const body=route.request().postDataJSON();deletions.push(body);
      assert.deepEqual(body,{environment:'real',day:'2026-10-09',revision:store.historyRevision(),presetRevision:store.presetRevision()});
      data=deleteCancelledHistory(store,body);
    }else if(method!=='GET')assert.fail(`Unexpected mutation ${method} ${path}`);
    else{unmocked.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});return;}
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:/^Historial/}).click();
  const filters=page.locator('.history-selectors'),result=filters.getByRole('combobox',{name:/^Resultado/}),account=filters.getByRole('combobox',{name:/^Cuenta/});
  await expect(page.locator('.history-card')).toHaveCount(1);
  await result.selectOption('all');await expect(page.locator('.history-card')).toHaveCount(3);assert.equal(await page.getByText('Entrada cancelada al completar 60 segundos sin compra.').count(),0);
  const coin=filters.getByRole('searchbox',{name:'Moneda'});
  await coin.fill('ETH');await expect(page.locator('.history-card')).toHaveCount(0);await expect(coin).toBeFocused();
  await coin.fill('BTC');await expect(page.locator('.history-card')).toHaveCount(3);await coin.fill('');
  await result.selectOption('cancelled');await expect(page.locator('.history-card')).toHaveCount(2);
  await page.getByRole('combobox',{name:/^Día/}).selectOption('2026-10-09');await expect(page.locator('.history-card')).toHaveCount(1);
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();assert.equal(deletions.length,0);
  await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();await page.getByText('No hay operaciones en esta vista',{exact:true}).waitFor();assert.equal(deletions.length,1);
  await page.getByRole('combobox',{name:/^Día/}).selectOption('');await expect(page.locator('.history-card')).toHaveCount(1);
  await account.selectOption('demo');await expect(page.locator('.history-card')).toHaveCount(1);
  await result.selectOption('completed');await expect(page.getByRole('button',{name:'Eliminar todos',exact:true})).toHaveCount(0);
  await account.selectOption('real');await expect(page.locator('.history-card')).toHaveCount(1);

  // B03: a late Real response must not leak into the Demo filter when Demo fails.
  const realPlus10={...completed,id:randomUUID(),realizedPnl:'10',realizedPercent:'20'};
  const demoMinus3={...completed,id:randomUUID(),environment:'demo',config:{...config,symbol:'SOLUSDT'},buyCost:'50',realizedPnl:'-3',realizedPercent:'-6'};
  store.save(realPlus10);store.save(demoMinus3);
  // Freeze the dashboard revision during the error window so a background poll
  // cannot refetch Demo and clear the retry state before the assertions run.
  frozenRevision=reportedRevision;freezeDashboardRevision=true;
  await account.selectOption('demo');
  await expect(page.locator('.history-card')).toHaveCount(1);
  await expect(page.locator('.history-card').first()).toContainText('SOLUSDT');
  const deletesBeforeError=deleteRequests;
  holdRealHistoryGate=new Promise(resolve=>{releaseRealHistory=resolve;});
  await account.selectOption('real');
  await expect.poll(()=>realHistoryReached,{timeout:5000}).toBe(true);
  failNextDemoHistory=true;
  await account.selectOption('demo');
  await page.getByRole('button',{name:'Reintentar',exact:true}).waitFor();
  releaseRealHistory();
  await expect.poll(()=>realHistoryCompleted,{timeout:5000}).toBe(true);
  await page.waitForTimeout(500);
  assert.equal(await page.getByRole('button',{name:'Reintentar',exact:true}).count(),1,'late Real response must not clear the Demo error');
  assert.equal(await account.inputValue(),'demo');
  assert.equal(await page.locator('.history-card').count(),0);
  assert.equal(await page.locator('.history-summary').count(),0);
  assert.equal(await page.locator('.history-performance').count(),0);
  assert.equal(await page.locator('a[href*="BTC_USDT"]').count(),0);
  assert.equal(await page.getByRole('button',{name:/Ver estadísticas de BTCUSDT/}).count(),0);
  const errorText=await page.locator('body').textContent();
  assert.equal(errorText.includes('+10'),false,'Real +10 must not leak into the Demo error');
  assert.equal(errorText.includes('BTCUSDT'),false,'Real BTC must not leak into the Demo error');
  assert.equal(await page.getByRole('button',{name:/Eliminar ejecución/}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Eliminar todos',exact:true}).count(),0);
  assert.equal(deleteRequests,deletesBeforeError);
  assert.equal(await filters.getByRole('searchbox',{name:'Moneda'}).isVisible(),true);
  await page.getByRole('button',{name:'Reintentar',exact:true}).click();
  await expect(page.locator('.history-card')).toHaveCount(1);
  await expect(page.locator('.history-card').first()).toContainText('SOLUSDT');
  await expect(page.locator('.history-card').first()).toContainText('-3');
  assert.equal((await page.locator('body').textContent()).includes('BTCUSDT'),false,'retry should show only the Demo SOL row');
  assert.equal(deleteRequests,deletesBeforeError);
  freezeDashboardRevision=false;

  // B03.4: deleting the first record of page 2 from another tab returns to page 1 once.
  const pageTwoIds=[];
  for(let i=0;i<26;i++){
    const id=randomUUID();pageTwoIds.push(id);
    store.save({...stopped,id,finishedAt:`2026-10-09T13:${String(i).padStart(2,'0')}:00Z`});
  }
  await account.selectOption('real');
  await result.selectOption('cancelled');
  await expect(page.locator('.history-card')).toHaveCount(25);
  await page.getByRole('button',{name:'Siguiente',exact:true}).click();
  await expect(page.locator('.history-card')).toHaveCount(2);
  await expect(page.getByText('26–27 de 27',{exact:true})).toBeVisible();
  store.deleteHistory(pageTwoIds[1]);
  const cursorWarning=page.getByText('El registro que iniciaba esta página ya no existe. Se muestra la primera página.',{exact:true});
  await expect(cursorWarning).toBeVisible({timeout:15000});
  await expect(page.locator('.history-card')).toHaveCount(25);
  await expect(page.getByText('1–25 de 26',{exact:true})).toBeVisible();
  assert.equal(await cursorWarning.count(),1);
  await page.waitForTimeout(1200);
  assert.equal(await cursorWarning.count(),1,'cursor warning must appear once');
  assert.deepEqual(errors,[]);assert.deepEqual(rejected,[],'external requests must be rejected');assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');console.log('PASS: restarts hidden, bulk deletion scoped, no cross-filter rows on error, retry shows only SOL -3, missing cursor resets once to page 1.');
}catch(error){await captureQaFailure(pageForFailure,{script:'history-restarts-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();store.close();}
