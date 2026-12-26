import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { baseDashboard, startQaStaticServer } from './qa-server.mjs';

// Isolated loopback server + mocked API; zero access to port 4002, data/, credentials or retired /api/portfolio.
await mkdir('.logs/qa',{recursive:true});
const server=await startQaStaticServer();
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  let balanceFailed=false,invalidDashboard=false,brokenRender=false,portfolioHits=0,sessions=0;
  const mutations=[],unexpected=[],errors=[];
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(server.url).origin){
      if(url.hostname==='fonts.googleapis.com'){await route.fulfill({contentType:'text/css',body:''});return;}
      unexpected.push(url.origin);await route.abort();return;
    }
    if(!path.startsWith('/api/')){await route.continue();return;}
    if(path.startsWith('/api/portfolio')){portfolioHits++;await route.fulfill({status:410,json:{error:'Retired'}});return;}
    if(method!=='GET'&&path!=='/api/diagnostics/client'){mutations.push(path);await route.fulfill({status:400,json:{error:'Unexpected mutation'}});return;}
    let data;
    if(path==='/api/session'){sessions++;data={csrf:`fixture-${sessions}`};}
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
    else if(path==='/api/dashboard'){
      if(invalidDashboard){await route.fulfill({status:502,contentType:'text/html',body:'<html>Service unavailable</html>'});return;}
      data=baseDashboard({
        connected:!balanceFailed,
        usdtTotal:balanceFailed?undefined:'1000',
        available:balanceFailed?undefined:'1000',
        balanceError:balanceFailed?'Saldo temporalmente inaccesible':undefined,
        bots:brokenRender?{}:[],
      });
    }else if(path==='/api/presets/state')data={version:'qa-1',presets:[]};
    else if(path==='/api/presets'||path==='/api/activations'||path==='/api/activation-operations'||path==='/api/symbols'||path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/public-ip')data={ip:'203.0.113.10',checkedAt:Date.now()};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'stable',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0}};
    else if(path==='/api/stop-protection/activity')data={stepPercent:1,entries:[]};
    else if(path==='/api/stop-protection/unprotected')data={environment:'demo',rows:[]};
    else{unexpected.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});return;}
    await route.fulfill({json:data});
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install();
  await page.goto(server.url);
  await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Mi cuenta',exact:true})).toBeVisible();
  balanceFailed=true;
  await page.clock.fastForward(6_000);
  await expect(page.getByText(/Saldo temporalmente inaccesible/)).toBeVisible();
  balanceFailed=false;
  await page.clock.fastForward(6_000);
  await expect(page.getByText(/Saldo temporalmente inaccesible/)).toHaveCount(0);

  invalidDashboard=true;await page.clock.fastForward(6_000);
  await expect(page.getByText(/respuesta inválida.*HTTP 502/)).toBeVisible();
  invalidDashboard=false;await page.clock.fastForward(6_000);
  await expect(page.getByText(/respuesta inválida.*HTTP 502/)).toHaveCount(0);

  // Keyboard focus stays inside the form and returns to the opening button.
  const open=page.getByRole('button',{name:'Nueva configuración',exact:true});await open.focus();await open.press('Enter');
  const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Cerrar',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(open).toBeFocused();

  await page.setViewportSize({width:390,height:844});await open.click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.keyboard.press('Escape');

  // Render recovery UI check.
  brokenRender=true;await page.clock.fastForward(6_000);
  await expect(page.getByRole('heading',{name:'No se pudo mostrar la aplicación'})).toBeVisible();
  brokenRender=false;await page.getByRole('button',{name:'Recargar aplicación'}).click();
  await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();

  assert.equal(portfolioHits,0,'must never query retired /api/portfolio routes');
  assert.deepEqual(mutations,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log('PASS reliability-qa: zero retired portfolio hits, balance error/recovery, 502 HTML handling, focus trap, mobile layout, render recovery.');
}finally{await browser.close();await server.close();}
