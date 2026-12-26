import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store.ts';
import { createHistoryReader, deleteCancelledHistory, readDailyRobotPnl } from '../server/history.ts';
import { startQaStaticServer } from './qa-server.mjs';

const server=await startQaStaticServer();
const store=new Store(':memory:');
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage(),errors=[],deletions=[];page.on('pageerror',e=>errors.push(e.message));
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true};
  const base={config,status:'CANCELLED',environment:'real',capitalReserved:'50.5',entrySubmitted:true,exitSubmitted:false,tradingDisabled:true,createdAt:'2026-10-09T13:00:00Z',updatedAt:'2026-10-09T13:00:00Z',finishedAt:'2026-10-09T13:00:00Z'};
  const completed={...base,id:randomUUID(),status:'COMPLETED',buyCost:'50',realizedPnl:'1',realizedPercent:'2'};
  const stopped={...base,id:randomUUID(),userStopRequested:true},demo={...base,id:randomUUID(),environment:'demo'},tomorrow={...stopped,id:randomUUID(),finishedAt:'2026-10-10T13:00:00Z'};
  const bots=[completed,stopped,demo,tomorrow,{...base,id:randomUUID(),status:'ATTEMPT_RESTARTED',entryCancelReason:'loop-timeout'},{...base,id:randomUUID(),entryCancelReason:'loop-timeout',error:'Entrada cancelada al completar 60 segundos sin compra.'}];
  for(const bot of bots)store.save(bot);
  const readHistory=createHistoryReader(store);
  await page.route('**/*',route=>route.request().url().startsWith(server.url+'/')?route.continue():route.abort());
  await page.route('**/api/**',async route=>{
    const {pathname:path,searchParams:query}=new URL(route.request().url()),method=route.request().method();let data=[];
    if(path==='/api/session')data={csrf:'mock'};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard'){
      assert.equal(query.get('view'),'active');
      const revision=store.historyRevision();
      data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[],historyVersion:`qa:${revision}`,historyCount:store.historyCount(revision)};
    }else if(path==='/api/history'){
      data=readHistory({environment:query.get('environment'),result:query.get('result'),symbol:query.get('symbol'),day:query.get('day')??undefined},
        Number(query.get('size')),query.get('cursor')??undefined,query.has('overviewRevision')?Number(query.get('overviewRevision')):undefined);
    }else if(path==='/api/daily-pnl/robots')data=readDailyRobotPnl(store,query.get('environment'),query.get('day'));
    else if(path==='/api/bots/history/cancelled'&&method==='DELETE'){
      const body=route.request().postDataJSON();deletions.push(body);
      assert.deepEqual(body,{environment:'real',day:'2026-10-09',revision:store.historyRevision(),presetRevision:store.presetRevision()});
      data=deleteCancelledHistory(store,body);
    }else if(method!=='GET')assert.fail(`Unexpected mutation ${method} ${path}`);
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
  assert.deepEqual(errors,[]);console.log('PASS: old and new restarts hidden, completed records retained, bulk deletion confirmed and scoped to selected account/day.');
}finally{await browser?.close();await server.close();store.close();}
