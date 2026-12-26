import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';

const days=Array.from({length:31},(_,i)=>({date:`2026-08-${String(i+1).padStart(2,'0')}`,status:i%2?'open':'completed',pnlPercent:i%2?-1.2:1.5,trades:[],events:[]}));
const result={symbol:'BTCUSDT',dateFrom:days[0].date,dateTo:days.at(-1).date,startTime:'10:30:00',endTime:'10:40:00',precision:'1s',days,points:[],summary:{days:31,daysWithEntry:31,completedTrades:16,openTrades:15,wins:16,losses:0,winRate:100,averageDailyPnlPercent:.2,averageTradePnlPercent:1.5,totalPnlPercent:6.2,compoundedPnlPercent:6,averageMaxGainPercent:2,averageMaxDrawdownPercent:-1},source:'Prueba de interfaz',assumptions:[]};
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1600,height:1000},timezoneId:'America/Santiago'});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const submitted=[];
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/backtest')submitted.push(route.request().postDataJSON());
    const json=path==='/api/backtest'?result:path==='/api/session'?{csrf:'fixture'}:path==='/api/settings'?{environment:'demo',profiles:[],availableModes:{demo:true}}:path==='/api/dashboard'?{environment:'demo',bots:[],stream:'Demo'}:path==='/api/portfolio'?{environment:'demo',holdings:[]}:[];
    return route.fulfill({json});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012');
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  await page.getByLabel('Desde',{exact:true}).fill('2026-08-01');await page.getByLabel('Hasta',{exact:true}).fill('2026-08-31');
  await page.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();
  await page.getByRole('heading',{name:'Qué ocurrió cada día',exact:true}).waitFor();
  for(const [name,width,height] of [['desktop',1600,1000],['mobile',390,844]]){
    await page.setViewportSize({width,height});
    assert.equal(await page.locator('.backtest-table tbody tr').count(),31);
    const dimensions=await page.locator('.backtest-table-wrap').evaluate(element=>({height:element.clientHeight,scrollHeight:element.scrollHeight,width:element.clientWidth,scrollWidth:element.scrollWidth,overflow:getComputedStyle(element).overflow,maxHeight:getComputedStyle(element).maxHeight}));
    assert.equal(dimensions.maxHeight,'none');assert.equal(dimensions.overflow,'visible');
    assert(dimensions.height>315);assert(dimensions.scrollHeight<=dimensions.height+1);assert(dimensions.scrollWidth<=dimensions.width+1);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    mkdirSync('.logs/qa',{recursive:true});await page.screenshot({path:`.logs/qa/backtest-full-table-${name}.png`,fullPage:true});
  }
  await page.getByLabel('Desde',{exact:true}).fill('2016-03-31');
  const until=page.getByLabel('Hasta',{exact:true});assert.equal(await until.getAttribute('max'),'2024-02-29');
  await until.fill('2024-03-01');assert.equal(await until.evaluate(element=>element.validity.rangeOverflow),true);
  await until.fill('2024-02-29');assert.equal(await until.evaluate(element=>element.checkValidity()),true);
  await page.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();
  await page.getByRole('heading',{name:'Qué ocurrió cada día',exact:true}).waitFor();
  assert.equal(submitted.at(-1).dateFrom,'2016-03-31');assert.equal(submitted.at(-1).dateTo,'2024-02-29');
  assert.deepEqual(errors,[]);console.log('Backtest QA passed: no internal scrolling on desktop/mobile, 95 calendar months selectable, excess range rejected.');
}finally{await browser.close();}
