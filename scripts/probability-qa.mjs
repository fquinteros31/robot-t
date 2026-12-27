import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1600,height:1000}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const presets=[61,87,74,52].map((probabilidad,i)=>({id:String(i),sortOrder:i,environment:'demo',changes:{},config:{symbol:['BTCUSDT','ETHUSDT','SOLUSDT','ADAUSDT'][i],capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},probability:{fecha_sesion:'2026-10-07',probabilidad,clasificacion:['NORMAL','MUY FAVORABLE','FAVORABLE','DÉBIL'][i],retorno_1d:-3.8,retorno_3d:-5.9,racha_roja:2,movimiento_fuerte_5d:true}}));
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    const data=path.endsWith('/presets')?presets:path.endsWith('/settings')?{environment:'demo',profiles:[],availableModes:{demo:true}}:path.endsWith('/dashboard')?{environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]}:path.includes('/portfolio')?{environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0}:[];
    return route.fulfill({json:data});
  });
  for(const preset of presets){preset.probability.calculatedAt='2026-10-07T12:01:00.000Z';preset.probability.provisional=true;preset.probability.dataThrough='2026-10-07T12:01:00.000Z';}
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012');
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.locator('.probability-value').first().waitFor();
  const headers=await page.locator('.presets-table thead th').allTextContents();
  assert.deepEqual(headers.slice(9,12),['Estado','Probabilidad','P/L']);
  for(const key of ['retorno_1d','retorno_3d','racha_roja','movimiento_fuerte_5d'])assert(headers.includes(key));
  for(const key of ['12 h','24 h','48 h','72 h'])assert(!headers.includes(key));
  await page.getByRole('button',{name:'Probabilidad',exact:true}).click();
  assert.deepEqual(await page.locator('.probability-value').allTextContents(),['87% · MUY FAVORABLE','74% · FAVORABLE','61% · NORMAL','52% · DÉBIL']);
  assert((await page.locator('.probability-value').first().getAttribute('title')).includes('Base: 68%'));
  assert((await page.locator('.probability-value').first().getAttribute('title')).includes('Sesión anterior (parcial)'));
  assert((await page.locator('.probability-session').first().textContent()).includes('Provisional · 09:01'));
  assert.deepEqual(errors,[]);
  mkdirSync('.logs/qa',{recursive:true});
  await page.screenshot({path:'.logs/qa/probability-desktop.png',fullPage:true});
  console.log('Probability browser QA passed');
}finally{await browser.close();}
