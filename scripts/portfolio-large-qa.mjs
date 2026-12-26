import { chromium } from 'playwright';
import assert from 'node:assert/strict';

// Mock every API call; no access to the user's account or trading service.
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const context=await browser.newContext();let rejectPrices=false;const queried=new Set();let requests=0;
  const holdings=Array.from({length:151},(_,i)=>({asset:`LONGASSETNAME${i}`,symbol:`LONGASSETNAME${i}USDT`,free:'1',locked:'0',quantity:'1',price:'1',value:'1'}));
  holdings.push({asset:'USDT',free:'100',locked:'0',quantity:'100',price:'1',value:'100'});
  await context.route('**/api/**',async route=>{
    const url=new URL(route.request().url());let data;
    switch(url.pathname){
      case '/api/session':data={csrf:'fixture'};break;
      case '/api/presets/state':data={presets:[]};break;
      case '/api/presets':
      case '/api/activations':
      case '/api/symbols':data=[];break;
      case '/api/settings':data={environment:'real',configured:true,profiles:[],availableModes:{real:true,demo:true,testnet:false}};break;
      case '/api/dashboard':data={environment:'real',connected:true,stream:'Conectado',usdtTotal:'100',usdtLocked:'0',reserved:'0',invested:'0',available:'100',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};break;
      case '/api/portfolio':data={environment:'real',updatedAt:new Date().toISOString(),holdings,valuedTotal:'251',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0};break;
      case '/api/portfolio/prices':{
        if(rejectPrices){await route.fulfill({status:503,json:{error:'Temporalmente no disponible'}});return;}
        const query=url.searchParams.get('symbols');const symbols=query.split(',');
        assert.ok(query.length<=700);assert.ok(symbols.length<=50);requests++;symbols.forEach(symbol=>queried.add(symbol));
        data=symbols.map(symbol=>({symbol,price:'12'}));break;
      }
      default:throw new Error(`Unexpected API: ${url.pathname}`);
    }
    await route.fulfill({json:data});
  });
  const page=await context.newPage();page.setDefaultTimeout(60_000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded',timeout:60_000});
  const panel=page.locator('.portfolio-panel');
  await page.waitForFunction(()=>document.querySelectorAll('.portfolio-table tbody tr').length===1);
  await page.waitForFunction(()=>document.querySelectorAll('.portfolio-table tbody tr').length===152,{},{timeout:15000});
  assert.equal(queried.size,151);assert.ok(requests>3);assert.equal(await panel.locator('.alert').count(),0);
  const warning=panel.getByText('Temporalmente no disponible',{exact:false});
  rejectPrices=true;await warning.waitFor({timeout:15000});
  assert.equal(await panel.locator('tbody tr').count(),152,'Failed refresh must preserve prior prices');
  rejectPrices=false;await warning.waitFor({state:'hidden',timeout:15000});
  assert.deepEqual(errors,[]);
  console.log('Large portfolio QA passed: 151 symbols, length/count limits, dust repricing, retained snapshot and recovery.');
}finally{await browser.close();}
