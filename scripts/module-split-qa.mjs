import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { baseDashboard, captureQaFailure, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated loopback static build + mocked API. Verifies lazy guide/optimizer chunks and styles.
const server=await startQaStaticServer();
const browser=await launchQaBrowser();
let pageForFailure;
async function mockApi(context){
  const unexpected=[],errors=[];
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(server.url).origin){
      if(url.hostname==='fonts.googleapis.com'||url.hostname==='fonts.gstatic.com'){await route.fulfill({status:200,contentType:'text/css',body:''});return;}
      unexpected.push(url.origin);await route.abort();return;
    }
    if(!path.startsWith('/api/')){await route.continue();return;}
    let data;
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false},marketOpeningTime:'10:30',stopProtectionProfiles:[]};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'development',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0},server:{responding:true,time:new Date().toISOString()},environments:[]};
    else if(path==='/api/dashboard')data=baseDashboard();
    else if(path==='/api/presets/state')data={version:'qa-1',presets:[]};
    else if(path==='/api/presets'||path==='/api/activations'||path==='/api/activation-operations'||path==='/api/symbols'||path==='/api/events')data=[];
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={at:Date.now(),rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/activity')data={stepPercent:2,entries:[]};
    else if(path==='/api/public-ip')data={ip:'203.0.113.10',checkedAt:Date.now()};
    else{unexpected.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});return;}
    await route.fulfill({json:data});
  });
  return {unexpected,errors};
}
async function metrics(page){
  return page.evaluate(()=>{
    const origin=location.origin,assets=performance.getEntriesByType('resource').filter(entry=>{
      const name=entry.name;if(!name.startsWith(origin)||!/\.(?:js|css)(?:$|\?)/.test(name))return false;
      return entry.initiatorType==='script'||entry.initiatorType==='link'||entry.initiatorType==='css'||entry.initiatorType==='other';
    }).map(entry=>{const name=new URL(entry.name).pathname;return {name,bytes:(entry.encodedBodySize||0)};});
    return {assets,jsBytes:assets.filter(asset=>asset.name.endsWith('.js')).reduce((sum,asset)=>sum+asset.bytes,0),cssBytes:assets.filter(asset=>asset.name.endsWith('.css')).reduce((sum,asset)=>sum+asset.bytes,0)};
  });
}
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const {unexpected,errors}=await mockApi(context);
  const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(15_000);
  page.on('pageerror',error=>errors.push(error.message));
  const started=Date.now();
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();
  const initial=await metrics(page);
  const initialNames=initial.assets.map(asset=>asset.name);
  assert.equal(initialNames.some(name=>/GuidePage-/.test(name)),false,'Guide must not load before opening it');
  assert.equal(initialNames.some(name=>/BacktestOptimizer-/.test(name)),false,'Optimizer must not load before opening it');

  await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Guía del robot y del CSV',exact:true})).toBeVisible();
  const guide=await metrics(page);
  assert.ok(guide.assets.some(asset=>/GuidePage-/.test(asset.name)&&!initialNames.includes(asset.name)),'Guide chunk should load on demand');
  const guideStyle=await page.locator('.guide-section').first().evaluate(node=>{const style=getComputedStyle(node);return {background:style.backgroundColor,border:style.borderTopLeftRadius};});
  assert.notEqual(guideStyle.background,'rgba(0, 0, 0, 0)','Guide stylesheet must apply');
  assert.equal(guideStyle.border,'11px','Guide stylesheet must preserve card radius');

  await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Probar robot',exact:true})).toBeVisible();
  const backtest=await metrics(page);
  assert.ok(backtest.assets.some(asset=>/BacktestPage-/.test(asset.name)),'Backtest page should load on demand');
  assert.equal(backtest.assets.some(asset=>/BacktestOptimizer-/.test(asset.name)),false,'Optimizer chunk must wait for search mode');
  const backtestStyle=await page.locator('.backtest-layout').evaluate(node=>getComputedStyle(node).display);
  assert.equal(backtestStyle,'grid','Backtest stylesheet must apply');

  const namesBeforeSearch=backtest.assets.map(asset=>asset.name);
  await page.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  await expect(page.locator('.optimizer')).toBeVisible();
  await expect(page.locator('.optimizer h2')).toHaveText('Buscar combinaciones');
  const optimizer=await metrics(page);
  const optimizerAsset=optimizer.assets.find(asset=>/BacktestOptimizer-/.test(asset.name)&&!namesBeforeSearch.includes(asset.name));
  const backtestPage=backtest.assets.find(asset=>/BacktestPage-/.test(asset.name));
  console.log('MODULE_SPLIT_METRICS '+JSON.stringify({
    initialJsBytes:initial.jsBytes,initialCssBytes:initial.cssBytes,
    initialAssets:initial.assets.map(asset=>asset.name),
    guideAssets:guide.assets.filter(asset=>!initial.assets.some(previous=>previous.name===asset.name)).map(asset=>asset.name),
    backtestPageBytes:backtestPage?.bytes,optimizerBytes:optimizerAsset?.bytes,elapsedMs:Date.now()-started,
  }));
  assert.ok(optimizerAsset,'Optimizer chunk must load only when search mode opens');
  const optimizerStyle=await page.locator('.optimizer').evaluate(node=>{const style=getComputedStyle(node);return {display:style.display,gap:style.gap};});
  assert.equal(optimizerStyle.display,'grid','Optimizer stylesheet must apply');

  // A failed lazy module must keep the existing recovery screen.
  const failure=await context.newPage();failure.setDefaultTimeout(15_000);
  failure.on('pageerror',error=>errors.push(error.message));
  await failure.route('**/assets/BacktestOptimizer-*',route=>route.abort());
  await failure.goto(server.url,{waitUntil:'domcontentloaded'});
  await expect(failure.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();
  await failure.getByRole('button',{name:'Probar robot',exact:true}).click();
  await expect(failure.getByRole('heading',{name:'Probar robot',exact:true})).toBeVisible();
  await failure.getByRole('button',{name:'Buscar combinaciones',exact:true}).click();
  await expect(failure.getByRole('heading',{name:'No se pudo mostrar la aplicación'})).toBeVisible();
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log('PASS module-split-qa: lazy guide/optimizer chunks, styles after source split and failed-module recovery; all APIs synthetic.');
}catch(error){await captureQaFailure(pageForFailure,{script:'module-split-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser.close();await server.close();}
