import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { demoSymbols } from '../server/demo.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});let release;
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const config={symbol:'ALGOUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopEntryTimeoutSeconds:60,loopMaxBuys:2};
 const algo={id:randomUUID(),sortOrder:1,environment:'demo',config,loopEnabled:true,executing:true,canPlay:false,changes:{},activeRun:{id:randomUUID(),config,status:'ENTRY_PENDING',entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,entryClientId:'buy',createdAt:new Date().toISOString()}};
 const eth={id:randomUUID(),sortOrder:2,environment:'demo',config:{...config,symbol:'ETHUSDT',loop:false,loopEntryTimeoutSeconds:undefined,loopMaxBuys:undefined},executing:false,canPlay:true,changes:{}};
 const bnb={...eth,id:randomUUID(),config:{...eth.config,symbol:'BNBUSDT',scheduledLocal:'10:30:00'},executing:true,canPlay:false,activeRun:{...algo.activeRun,status:'SCHEDULED'}};
 let states=[algo,eth,bnb],held=true;
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
  if(path==='/api/presets/state')data={presets:states};
  else if(path==='/api/presets'){if(held)await new Promise(resolve=>{release=resolve;});data=[{...algo,loopEnabled:false,activeRun:undefined,executing:false,canPlay:true},eth,bnb];}
  else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
  else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
  else if(path==='/api/symbols')data=[...demoSymbols,{...demoSymbols[0],symbol:'ALGOUSDT',baseAsset:'ALGO'}];
  else if(path.startsWith('/api/price/'))data={price:'0.25'};
  else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
  else if(method==='POST'&&path===`/api/presets/${algo.id}/stop`){states=states.map(p=>p.id===algo.id?{...p,loopEnabled:false,executing:false,canPlay:true,activeRun:undefined,loopRetryAt:undefined,loopError:undefined}:p);data={ok:true};}
  else if(method!=='GET')assert.fail(`Unexpected mutation ${path}`);
  return route.fulfill({json:data});
 });
 await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();
 const groups=page.getByRole('group',{name:'Tabla de robots',exact:true});await page.getByRole('columnheader',{name:'Ejecución',exact:true}).waitFor();
 assert.equal(await page.locator('.execution-cell').innerText(),'No');assert.equal(await page.getByRole('button',{name:'▶ Play',exact:true}).isEnabled(),true);
 await groups.getByRole('button',{name:/Programados/}).click();assert.equal(await page.locator('.execution-cell').innerText(),'Sí');assert.equal(await page.getByRole('button',{name:'▶ Play',exact:true}).count(),0);
 await groups.getByRole('button',{name:/Repetición/}).click();assert.equal(await page.locator('.execution-cell').innerText(),'Sí');assert.equal(await page.getByRole('button',{name:'▶ Play',exact:true}).count(),0);
 // Slow, stale market response must not replace current execution state.
 held=false;release();await page.waitForTimeout(300);assert.equal(await page.locator('.execution-cell').innerText(),'Sí');assert.equal(await page.getByRole('button',{name:'▶ Play',exact:true}).count(),0);
 // Status-only updates must not reset a monetary input draft.
 const amount=page.getByLabel('Monto de ALGOUSDT');await amount.fill('77.5');states=states.map(p=>p.id===algo.id?{...p,updatedAt:new Date().toISOString(),loopRetryAt:new Date(Date.now()+60_000).toISOString(),loopError:'Se reintentará automáticamente'}:p);
 await page.getByText(/^Reintentando conexión/).waitFor({timeout:10_000});assert.equal(await amount.inputValue(),'77.5');await amount.fill('50');
 await page.getByRole('button',{name:'Configurar',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Par Spot USDT').waitFor();await page.waitForFunction(()=>document.querySelector('[role="dialog"] input')!==null);
 assert.equal(await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).isEnabled(),false);assert.equal(await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).isEnabled(),true);await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
 await page.getByRole('button',{name:'■ Detener',exact:true}).click();await page.getByRole('button',{name:'▶ Play',exact:true}).waitFor();assert.equal(await page.locator('.execution-cell').innerText(),'No');
 assert.deepEqual(errors,[]);console.log('PASS: Sí/No across all tables, fresh execution despite stale market reads, retry state, preserved input draft, save-only for active robot, and Stop to Play transition.');
}finally{release?.();await browser.close();}
