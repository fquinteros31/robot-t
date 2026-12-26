import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

// Every API request is intercepted; no account, vault, database or order is used.
const base=process.env.QA_URL??'http://127.0.0.1:3012';
await mkdir('.logs/qa',{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  let balanceFailed=false,priceFailed=false,invalidDashboard=false,brokenRender=false,priceReads=0,balanceReads=0;
  const mutations=[],unexpected=[],errors=[];
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(base).origin){
      // The app's optional web font is replaced locally as well.
      if(url.hostname==='fonts.googleapis.com'){await route.fulfill({contentType:'text/css',body:''});return;}
      unexpected.push(url.origin);await route.abort();return;
    }
    if(!path.startsWith('/api/')){await route.continue();return;}
    if(method!=='GET'&&path!=='/api/diagnostics/client'){mutations.push(path);await route.fulfill({status:400,json:{error:'Unexpected mutation'}});return;}
    let data;
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
    else if(path==='/api/dashboard'){
      if(invalidDashboard){await route.fulfill({status:502,contentType:'text/html',body:'<html>Service unavailable</html>'});return;}
      data={environment:'demo',connected:true,stream:'Prueba local',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:brokenRender?{}:[]};
    }else if(path==='/api/presets/state')data={presets:[]};
    else if(path==='/api/presets'||path==='/api/activations'||path==='/api/symbols')data=[];
    else if(path==='/api/portfolio'){
      balanceReads++;
      if(balanceFailed){await route.fulfill({status:503,json:{error:'Saldo temporalmente inaccesible'}});return;}
      data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[{asset:'BTC',symbol:'BTCUSDT',free:'1',locked:'0',quantity:'1',price:'100',value:'100',cost:'80',averageCost:'80',pnl:'20',pnlPercent:'25'}],valuedTotal:'100',unpricedAssets:0,costedAssets:1,knownCostValue:'100'};
    }else if(path==='/api/portfolio/prices'){
      priceReads++;
      if(priceFailed){await route.fulfill({status:503,json:{error:'Cotización temporalmente inaccesible'}});return;}
      data=[{symbol:'BTCUSDT',price:String(100+priceReads)}];
    }else{unexpected.push(`${method} ${path}`);await route.fulfill({status:404,json:{error:'Unexpected route'}});return;}
    await route.fulfill({json:data});
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install();
  await page.goto(base);
  const portfolio=page.locator('.portfolio-panel');
  await expect(portfolio.getByRole('table')).toBeVisible();
  const originalBalanceTime=(await portfolio.locator('.portfolio-updated').innerText()).split('Saldos e historial: ')[1];
  balanceFailed=true;
  await page.clock.fastForward(61_000);
  await expect(portfolio.getByText(/Saldos e historial: Saldo temporalmente inaccesible/)).toBeVisible();
  const before=priceReads;await page.clock.fastForward(5_000);
  await expect.poll(()=>priceReads).toBeGreaterThan(before);
  await expect(portfolio.getByText(/Saldos e historial: Saldo temporalmente inaccesible/)).toBeVisible();
  assert.equal((await portfolio.locator('.portfolio-updated').innerText()).split('Saldos e historial: ')[1],originalBalanceTime);
  priceFailed=true;await page.clock.fastForward(5_000);
  await expect(portfolio.getByText(/Precios: Cotización temporalmente inaccesible/)).toBeVisible();
  priceFailed=false;await page.clock.fastForward(5_000);
  await expect(portfolio.getByText(/Precios: Cotización temporalmente inaccesible/)).toHaveCount(0);
  await expect(portfolio.getByText(/Saldos e historial: Saldo temporalmente inaccesible/)).toBeVisible();
  await page.screenshot({path:'.logs/qa/reliability-stale-balances.png',fullPage:true});
  balanceFailed=false;const reads=balanceReads;
  await portfolio.getByRole('button',{name:'Reintentar consulta de activos'}).click();
  await expect(portfolio.getByRole('alert')).toHaveCount(0);assert.ok(balanceReads>reads);
  invalidDashboard=true;await page.clock.fastForward(5_000);
  await expect(page.getByText(/respuesta inválida.*HTTP 502/)).toBeVisible();
  invalidDashboard=false;await page.clock.fastForward(5_000);
  await expect(page.getByText(/respuesta inválida.*HTTP 502/)).toHaveCount(0);

  // Keyboard focus stays inside the form and returns to the opening button.
  const open=page.getByRole('button',{name:'Nueva configuración',exact:true});await open.focus();await open.press('Enter');
  const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Cerrar',exact:true})).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await dialog.evaluate(element=>element.contains(document.activeElement)),true);
  await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Cerrar',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(open).toBeFocused();
  await page.setViewportSize({width:390,height:844});await open.click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'.logs/qa/reliability-mobile-form.png',fullPage:true});
  await page.keyboard.press('Escape');assert.deepEqual(errors,[]);

  // A controlled rendering exception must show recovery UI instead of a blank page.
  brokenRender=true;await page.clock.fastForward(5_000);
  await expect(page.getByRole('heading',{name:'No se pudo mostrar la aplicación'})).toBeVisible();
  await page.screenshot({path:'.logs/qa/reliability-recovery.png',fullPage:true});
  brokenRender=false;await page.getByRole('button',{name:'Recargar aplicación'}).click();
  await expect(page.getByRole('heading',{name:'Mi cuenta',exact:true})).toBeVisible();
  assert.deepEqual(mutations,[]);assert.deepEqual(unexpected,[]);
  console.log('PASS: independent balance/price errors, freshness timestamps, manual retry, invalid responses, keyboard focus, mobile layout and render recovery; zero trading mutations.');
}finally{await browser.close();}
