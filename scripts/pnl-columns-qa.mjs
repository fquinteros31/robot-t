import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1920,height:1080}});
  const preset={id:'fixture',sortOrder:1,environment:'demo',executing:false,canPlay:true,changes:{},config:{symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopMaxBuys:2,loopEntryTimeoutSeconds:120},recentResults:[{id:'1',realizedPercent:'2.25',realizedPnl:'1.125',finishedAt:'2026-10-11T13:00:00Z'},{id:'2',realizedPercent:'-1.1',realizedPnl:'-.55',finishedAt:'2026-10-10T13:00:00Z'},{id:'3',realizedPercent:'0',realizedPnl:'0',finishedAt:'2026-10-09T13:00:00Z'}],probability:{probabilidad:80,clasificacion:'FAVORABLE',movimiento_fuerte_5d:true}};
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/presets/state')data={presets:[preset]};
    else if(path==='/api/presets')data=[preset];
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'100',usdtLocked:'0',reserved:'0',invested:'0',available:'100',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/portfolio')data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    await route.fulfill({json:data});
  });
  await page.goto('http://127.0.0.1:3012',{waitUntil:'domcontentloaded',timeout:60000});
  await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('group',{name:'Tabla de robots'}).getByRole('button',{name:/Repetición/}).click();
  await page.locator('.recent-pnl').waitFor();assert.deepEqual(await page.locator('.recent-pnl strong').allTextContents(),['+2,25%','-1,10%','0,00%']);
  assert.equal(await page.locator('.recent-pnl>.positive').count(),1);assert.equal(await page.locator('.recent-pnl>.negative').count(),1);
  const widths=await page.evaluate(()=>({pnl:document.querySelector('th.preset-pnl-column').getBoundingClientRect().width,movement:document.querySelector('th.strong-move-column').getBoundingClientRect().width}));
  await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/pnl-columns.png',fullPage:true});assert.ok(widths.pnl>widths.movement,JSON.stringify(widths));
  assert.equal(await page.locator('.recent-pnl strong').first().evaluate(element=>getComputedStyle(element).fontSize),'13px');
  await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/pnl-columns.png',fullPage:true});
  console.log('PASS: last three percentages, gain/loss colors, readable P/L and compact movement column.',widths);
}finally{await browser.close();}
