import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1080}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));let saves=0;
  const symbol=(name,minBuy=10)=>({symbol:name,baseAsset:name.replace('USDT',''),quoteAsset:'USDT',status:'TRADING',isSpotTradingAllowed:true,allowTrailingStop:true,orderTypes:['STOP_LOSS'],filters:[{filterType:'TRAILING_DELTA',minTrailingAboveDelta:minBuy,maxTrailingAboveDelta:2000,minTrailingBelowDelta:20,maxTrailingBelowDelta:1000},{filterType:'PRICE_FILTER',minPrice:'0.01',maxPrice:'10000000',tickSize:'0.01'}]});
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(route.request().method()!=='GET'){assert.equal(path,'/api/presets');saves++;assert.equal(route.request().postDataJSON().preset.config.entryTrailingPercent,.29);return route.fulfill({json:{ok:true}});}
    const data=path==='/api/settings'?{environment:'demo',availableModes:{demo:true},profiles:[]}:path==='/api/dashboard'?{environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]}:path==='/api/symbols'?[symbol('BTCUSDT'),symbol('SOLUSDT',50)]:path.startsWith('/api/price/')?{price:'64250'}:path.startsWith('/api/portfolio')?{environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0}:[];
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012');
  await page.getByRole('button',{name:'Nueva configuración',exact:true}).click();
  const save=page.getByRole('button',{name:'Guardar configuración',exact:true});
  await page.getByText('Permitido: 0,1% a 20% · pasos de 0,01%.',{exact:true}).waitFor();
  const buy=page.getByRole('spinbutton',{name:/Trailing BUY nativo/});
  assert.equal(await buy.getAttribute('min'),'0.1');assert.equal(await buy.getAttribute('max'),'20');assert.equal(await buy.getAttribute('step'),'0.01');
  await buy.fill('0.05');assert.equal(await save.isDisabled(),true);assert.equal(await buy.evaluate(input=>input.checkValidity()),false);assert.equal(saves,0);
  await buy.fill('0.105');assert.equal(await save.isDisabled(),true);
  await buy.fill('0.29');assert.equal(await save.isEnabled(),true);
  const sell=page.getByRole('spinbutton',{name:/Trailing SELL/});assert.equal(await sell.getAttribute('min'),'0.2');assert.equal(await sell.getAttribute('max'),'10');
  await sell.fill('0.1');assert.equal(await save.isDisabled(),true);await sell.fill('0.3');
  await page.getByRole('checkbox',{name:/Usar Activation Price/}).check();
  await page.getByRole('checkbox',{name:/Persecución por caída después de cancelar/}).check();
  const second=page.getByRole('spinbutton',{name:/Trailing BUY de persecución/});assert.equal(await second.getAttribute('min'),'0.1');
  await second.fill('0.05');assert.equal(await save.isDisabled(),true);await second.fill('0.2');assert.equal(await save.isEnabled(),true);
  const pair=page.getByRole('combobox',{name:'Par Spot USDT'});await pair.fill('SOLUSDT');await pair.blur();assert.equal(await buy.getAttribute('min'),'0.5');assert.equal(await save.isDisabled(),true);await pair.fill('BTCUSDT');await pair.blur();
  await page.getByRole('button',{name:'Precio exacto',exact:true}).click();
  const activation=page.getByRole('spinbutton',{name:/^Activation Price/});assert.equal(await activation.getAttribute('step'),'0.01');
  await activation.fill('65000.005');assert.equal(await save.isDisabled(),true);await activation.fill('65000.01');assert.equal(await save.isEnabled(),true);
  await activation.fill('64000');assert.equal(await save.isEnabled(),true);
  assert.equal(saves,0);assert.deepEqual(errors,[]);mkdirSync('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/market-limits-form.png',fullPage:true});
  await save.click();await page.getByRole('dialog').waitFor({state:'hidden'});assert.equal(saves,1);
  console.log('Market limits browser QA passed: BUY/SELL, second entry, per-symbol ranges, exact price and blocked invalid saves.');
}finally{await browser.close();}
