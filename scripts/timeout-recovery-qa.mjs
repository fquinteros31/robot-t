import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const browser=await chromium.launch({channel:'chrome',headless:true});let releaseMarket;
try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const realFetch=window.fetch.bind(window);window.fetch=(input,options)=>window.timeoutDashboard&&String(input)==='/api/dashboard'?Promise.reject(new DOMException('signal timed out','TimeoutError')):realFetch(input,options);});
  const preset={id:'existing',sortOrder:1,environment:'demo',executing:false,canPlay:true,changes:{},config:{symbol:'ETHUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}};
  const dashboard={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};let hold=true,marketCalls=0,stateCalls=0;
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'mock'};
    else if(path==='/api/dashboard')data=dashboard;
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/presets/state'){stateCalls++;data={presets:[preset]};}
    else if(path==='/api/presets'){marketCalls++;if(hold)await new Promise(resolve=>{releaseMarket=resolve;});data=[preset];}
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    else if(route.request().method()!=='GET')assert.fail(`Unexpected mutation ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  // The successful dashboard must render while market data remains unresolved.
  await page.getByText('1.000,00 USDT',{exact:true}).first().waitFor();
  await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'▶ Play',exact:true}).waitFor();assert.equal(await page.locator('.execution-cell').innerText(),'No');
  await page.evaluate(()=>{window.timeoutDashboard=true;});
  const alert=page.getByRole('alert').filter({hasText:'La consulta tardó demasiado'});await alert.waitFor({timeout:15_000});assert.equal((await alert.innerText()).includes('signal timed out'),false);
  assert.equal(marketCalls,1);assert(stateCalls>=2);assert.equal(await page.getByRole('button',{name:'▶ Play',exact:true}).isEnabled(),true);assert.equal(await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).isEnabled(),true);
  await page.evaluate(()=>{window.timeoutDashboard=false;});await alert.waitFor({state:'hidden',timeout:15_000});assert.equal(hold,true);
  hold=false;releaseMarket();assert.deepEqual(errors,[]);console.log('PASS: dashboard updates and recovers independently of blocked market reads, timeout shown in Spanish, execution polling and controls remain available.');
}finally{releaseMarket?.();await browser.close();}
