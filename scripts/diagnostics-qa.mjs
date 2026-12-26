import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage();const reports=[];
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'private-fixture-token'};
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'100',usdtLocked:'0',reserved:'0',invested:'0',available:'100',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/portfolio'){await route.fulfill({status:503,headers:{'X-Request-Id':'origin-failure'},json:{error:'Simulated Binance outage'}});return;}
    else if(path==='/api/diagnostics/client'){
      reports.push(...route.request().postDataJSON().entries);await route.fulfill({status:204});return;
    }
    await route.fulfill({json:data});
  });
  await page.goto('http://127.0.0.1:3012',{waitUntil:'domcontentloaded',timeout:60000});
  await page.getByText('Simulated Binance outage',{exact:true}).waitFor();
  await page.waitForFunction(()=>true);
  for(let i=0;i<20&&!reports.length;i++)await page.waitForTimeout(100);
  const error=reports.find(report=>report.event==='API_CLIENT_ERROR');assert.equal(error.status,503);assert.equal(error.requestId,'origin-failure');assert.ok(error.error.stack);assert.equal(JSON.stringify(reports).includes('private-fixture-token'),false);
  await page.evaluate(()=>window.dispatchEvent(new ErrorEvent('error',{message:'test apiKey=private-key',error:new Error('test signature=private-signature')})));
  for(let i=0;i<20&&!reports.some(report=>report.event==='BROWSER_ERROR');i++)await page.waitForTimeout(100);
  assert.ok(reports.some(report=>report.event==='BROWSER_ERROR'));
  assert.equal(JSON.stringify(reports).includes('private-key'),false);assert.equal(JSON.stringify(reports).includes('private-signature'),false);
  console.log('PASS: API errors carry correlation ID, browser exceptions are reported, credentials are redacted.');
}finally{await browser.close();}
