import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage(),errors=[],deletions=[];page.on('pageerror',e=>errors.push(e.message));
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true};
  const base={config,status:'CANCELLED',environment:'real',capitalReserved:'50.5',entrySubmitted:true,exitSubmitted:false,tradingDisabled:true,createdAt:'2026-10-09T13:00:00Z',updatedAt:'2026-10-09T13:00:00Z',finishedAt:'2026-10-09T13:00:00Z'};
  const completed={...base,id:randomUUID(),status:'COMPLETED',buyCost:'50',realizedPnl:'1',realizedPercent:'2'};
  const stopped={...base,id:randomUUID(),userStopRequested:true},demo={...base,id:randomUUID(),environment:'demo'},tomorrow={...stopped,id:randomUUID(),finishedAt:'2026-10-10T13:00:00Z'};
  let bots=[completed,stopped,demo,tomorrow,{...base,id:randomUUID(),status:'ATTEMPT_RESTARTED',entryCancelReason:'loop-timeout'},{...base,id:randomUUID(),entryCancelReason:'loop-timeout',error:'Entrada cancelada al completar 60 segundos sin compra.'}];
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(path==='/api/session')data={csrf:'mock'};
    else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    else if(path==='/api/bots/history/cancelled'&&method==='DELETE'){
      const body=route.request().postDataJSON();deletions.push(body);assert.deepEqual(body,{environment:'real',day:'2026-10-09'});bots=bots.filter(b=>b.id!==stopped.id);data={deleted:1,retained:0};
    }else if(method!=='GET')assert.fail(`Unexpected mutation ${method} ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:/^Historial/}).click();
  const filters=page.locator('.history-selectors'),result=filters.getByRole('combobox',{name:/^Resultado/}),account=filters.getByRole('combobox',{name:/^Cuenta/});
  await page.locator('.history-card').first().waitFor();assert.equal(await page.locator('.history-card').count(),1);
  await result.selectOption('all');assert.equal(await page.locator('.history-card').count(),3);assert.equal(await page.getByText('Entrada cancelada al completar 60 segundos sin compra.').count(),0);
  await result.selectOption('cancelled');assert.equal(await page.locator('.history-card').count(),2);
  await page.getByRole('combobox',{name:/^Día/}).selectOption('2026-10-09');assert.equal(await page.locator('.history-card').count(),1);
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();assert.equal(deletions.length,0);
  await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();await page.getByText('No hay operaciones en esta vista',{exact:true}).waitFor();assert.equal(deletions.length,1);
  await page.getByRole('combobox',{name:/^Día/}).selectOption('');assert.equal(await page.locator('.history-card').count(),1);
  await account.selectOption('demo');assert.equal(await page.locator('.history-card').count(),1);
  await result.selectOption('completed');assert.equal(await page.getByRole('button',{name:'Eliminar todos',exact:true}).count(),0);
  await account.selectOption('real');assert.equal(await page.locator('.history-card').count(),1);
  assert.deepEqual(errors,[]);console.log('PASS: old and new restarts hidden, completed records retained, bulk deletion confirmed and scoped to selected account/day.');
}finally{await browser.close();}
