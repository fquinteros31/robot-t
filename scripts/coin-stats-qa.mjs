import { chromium,expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store.ts';
import { readCoinStats } from '../server/coin-stats.ts';
import { chileLocal } from '../shared/schedule.ts';
import { baseDashboard,startQaStaticServer } from './qa-server.mjs';

const server=await startQaStaticServer();
const store=new Store(':memory:');
let browser;
try{
  const now=new Date().toISOString(),day=chileLocal(new Date()).slice(0,10),errors=[];
  const config={symbol:'SOLUSDT',capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const base={config,status:'COMPLETED',environment:'testnet',capitalReserved:'50',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,createdAt:now,updatedAt:now,buyCost:'50',finishedAt:now};
  store.save({...base,id:randomUUID(),realizedPnl:'2'});
  store.save({...base,id:randomUUID(),manualPosition:true,realizedPnl:'-1'});
  const bot={...base,id:randomUUID(),status:'MONITORING_ONLY',finishedAt:undefined,manualPosition:true,
    config:{...config,stopProtection:{name:'Plan de prueba',tiers:[{rise:2},{rise:5}]}},
    stopProtection:{reached:0,applied:0,fallback:false},averageBuyPrice:'50',sellableQty:'1',price:'52',
    exitOrder:{orderId:1,status:'NEW',stopPrice:'49',origQty:'1',executedQty:'0'}};
  browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:950}});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.request().url().startsWith(server.url+'/')?route.continue():route.abort());
  await page.route('**/api/**',async route=>{
    const {pathname:path,searchParams:q}=new URL(route.request().url());
    if(path==='/api/diagnostics/client')return route.fulfill({status:204});
    assert.equal(route.request().method(),'GET');
    let data=[];
    if(path==='/api/session')data={csrf:'fixture'};
    if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true,testnet:true},profiles:[]};
    if(path==='/api/dashboard')data=baseDashboard({bots:[bot]});
    if(path==='/api/presets/state')data={presets:[]};
    if(path==='/api/stop-protection/positions')data=[bot];
    if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false};
    if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    if(path==='/api/coin-symbols')data=store.historySymbols(q.get('environment'));
    if(path==='/api/coin-stats')data=readCoinStats(store,{...Object.fromEntries(q),page:Number(q.get('page'))});
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).first().click();
  const panel=page.locator('.coin-page'),net=panel.locator('.coin-metrics strong').first();
  await expect(panel.getByLabel('Desde',{exact:true})).toHaveValue(day.slice(0,8)+'01');
  await expect(panel.getByLabel('Hasta',{exact:true})).toHaveValue(day);
  await expect(panel.getByLabel('Entorno del análisis')).toHaveValue('testnet');
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('demo');
  await expect(net).toHaveText('+1');
  await expect(panel.getByRole('img')).toHaveCount(2);
  await expect(panel.getByText(/Tramo alcanzado 1/)).toBeVisible();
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
  console.log('PASS: coin navigation, origin, independent account, charts, Chilean dates, positions, responsive layout.');
}finally{await browser?.close();await server.close();store.close();}
