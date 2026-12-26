import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

// All API requests are intercepted. This check never reads live balances,
// changes credentials, or places orders in the user's running application.
await mkdir('.logs/qa',{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
let environment='real';let fail=false;
const holdings=[
  {asset:'DUST',free:'1',locked:'0',quantity:'1',price:'9.99',value:'9.99'},
  {asset:'EDGE',free:'1',locked:'0',quantity:'1',price:'10',value:'10'},
  {asset:'ABOVE',free:'1',locked:'0',quantity:'1',price:'10.01',value:'10.01'},
  {asset:'BTC',free:'0.005',locked:'0.005',quantity:'0.01',price:'60000',value:'600',averageCost:'50000',cost:'500',pnl:'100',pnlPercent:'20',note:'Estimado según historial USDT y costo promedio'},
  {asset:'ETH',free:'1',locked:'0',quantity:'1',price:'2000',value:'2000',averageCost:'2500',cost:'2500',pnl:'-500',pnlPercent:'-20',note:'Estimado según historial USDT y costo promedio'},
  {asset:'SOL',free:'2',locked:'0',quantity:'2',price:'100',value:'200',note:'Saldo no conciliado con compras USDT: puede incluir transferencias, conversiones u otros pares'},
  {asset:'OTHER',free:'3',locked:'0',quantity:'3',note:'Sin cotización directa en USDT; costo y resultado no disponibles'},
  {asset:'USDT',free:'100',locked:'50',quantity:'150',price:'1',value:'150',note:'Saldo disponible y bloqueado en USDT'}
];
try{
  const context=await browser.newContext({viewport:{width:1440,height:1050}});
  await context.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data;
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment,configured:true,profiles:[{environment:'real',configured:true,apiKey:'QA-MASKED-KEY',activeBots:false},{environment:'testnet',configured:false,apiKey:null,activeBots:false}],availableModes:{real:true,demo:true,testnet:false}};
    else if(path==='/api/dashboard')data={environment,connected:true,stream:'Conectado',usdtTotal:'150',usdtLocked:'50',reserved:'0',invested:'0',available:'100',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/environment'){environment=route.request().postDataJSON().environment;data={ok:true};}
    else if(path==='/api/portfolio'){
      if(fail){await route.fulfill({status:503,json:{error:'Consulta temporalmente no disponible'}});return;}
      data={environment,updatedAt:new Date().toISOString(),holdings:environment==='real'?holdings:[],valuedTotal:'2950',unpricedAssets:1,knownCostValue:'2600',knownCostPnl:'-400',costedAssets:2};
    }else throw new Error(`Unexpected API request: ${path}`);
    await route.fulfill({json:data});
  });
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:3002');
  const table=page.getByRole('table',{name:'Saldos Spot y resultado estimado en USDT'});await table.waitFor();
  assert.equal(await table.locator('tbody tr').count(),5);
  assert.equal(await table.getByText('DUST',{exact:true}).count(),0);
  assert.equal(await table.getByText('EDGE',{exact:true}).count(),0);
  assert.equal(await table.getByText('OTHER',{exact:true}).count(),0);
  await table.getByText('ABOVE',{exact:true}).waitFor();
  assert.equal(await table.getByText('Costo no disponible',{exact:true}).count(),2);
  assert.match(await table.locator('tbody tr').filter({has:page.getByText('BTC',{exact:true})}).innerText(),/20,00%/);
  assert.match(await table.locator('tbody tr').filter({has:page.getByText('ETH',{exact:true})}).innerText(),/-20,00%/);
  await page.screenshot({path:'.logs/qa/portfolio-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'Page must not overflow on mobile');
  await page.screenshot({path:'.logs/qa/portfolio-mobile.png',fullPage:true});
  await page.getByLabel('Cuenta mostrada').selectOption('demo');await page.getByText('No hay activos con valor superior a 10 USDT en esta cuenta Spot.').waitFor();
  assert.equal(await table.count(),0,'Old account holdings must disappear');
  fail=true;await page.getByLabel('Cuenta mostrada').selectOption('real');await page.getByText('Consulta temporalmente no disponible',{exact:true}).waitFor();assert.equal(await table.count(),0);
  assert.deepEqual(errors,[]);console.log('Portfolio QA passed: profit, loss, unknown cost, unpriced asset, empty account, switching, errors and mobile layout.');
}finally{await browser.close();}
