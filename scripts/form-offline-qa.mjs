import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { configSchema } from '../server/rules.ts';
import { validatePresetMarkets } from '../server/preset-validation.ts';
import { BinanceError } from '../server/binance.ts';
import { demoSymbols } from '../server/demo.ts';

// API fixtures only: never access real accounts, credentials or orders.
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage();page.setDefaultTimeout(60_000);
  let offline=true,symbolReads=0,priceReads=0,priceFail=false;const saved=[],errors=[],quoted=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'real',profiles:[],availableModes:{demo:true,real:true}};
    else if(path==='/api/presets/state')data={presets:saved};
    else if(path==='/api/presets'&&method==='GET')data=saved;
    else if(path==='/api/dashboard')data={environment:'real',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/portfolio')data={environment:'real',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    else if(path==='/api/symbols'){
      symbolReads++;if(offline){await route.fulfill({status:503,json:{error:'BINANCE DESCONECTADO'}});return;}data=demoSymbols;
    }else if(path.startsWith('/api/price/')){
      priceReads++;quoted.push(path);if(priceFail){await route.fulfill({status:503,json:{error:'BINANCE DESCONECTADO'}});return;}data={price:'64250'};
    }else if(path==='/api/presets'&&method==='POST'){
      const body=route.request().postDataJSON();body.preset.config=configSchema.parse(body.preset.config);
      const deferred=await validatePresetMarkets([body.preset],async()=>{throw new BinanceError(-1001);},undefined,true);
      assert.deepEqual(deferred,[body.preset.config.symbol]);
      const preset={...body.preset,id:body.id,changes:{},executing:false,canPlay:true};saved.push(preset);data=preset;
    }else if(method!=='GET')assert.fail(`Unexpected mutation ${method} ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded',timeout:60_000});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const open=()=>page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  await open();const dialog=page.getByRole('dialog');
  await dialog.getByText(/No se pudieron consultar los pares/).waitFor();
  await dialog.getByLabel('Par Spot USDT').fill('BTC');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(saved.length,1);assert.equal(saved[0].config.symbol,'BTCUSDT');assert.equal(priceReads,0);
  await open();await dialog.getByText(/No se pudieron consultar los pares/).waitFor();await dialog.getByLabel('Par Spot USDT').fill('AX');offline=false;
  await page.waitForFunction(()=>document.querySelectorAll('#spot-symbols option').length>0,{},{timeout:15000});
  await dialog.getByLabel('Par Spot USDT').fill('B');await page.waitForTimeout(700);
  await dialog.getByLabel('Par Spot USDT').fill('AX');await page.waitForTimeout(700);
  assert.equal(priceReads,0,'Unknown or incomplete symbols must not trigger price reads');
  priceFail=true;await dialog.getByLabel('Par Spot USDT').fill('BTC');
  await dialog.getByText(/No se pudo actualizar el precio/).waitFor();priceFail=false;
  await dialog.getByText(/No se pudo actualizar el precio/).waitFor({state:'hidden',timeout:15000});
  assert.ok(symbolReads>=3);assert.equal(priceReads,2);assert.deepEqual(quoted,['/api/price/BTCUSDT','/api/price/BTCUSDT']);
  assert.deepEqual(errors,[]);
  console.log('PASS: configuration saves during Binance outage, symbols recover automatically, incomplete pairs are not queried, price failures recover.');
}finally{await browser.close();}
