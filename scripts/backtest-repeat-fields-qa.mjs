import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { configSchema } from '../server/rules.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});
let releaseBacktest,receivedBacktest;const received=new Promise(resolve=>{receivedBacktest=resolve;});
try{
  const page=await browser.newPage(),errors=[],requests=[],updates=[];page.on('pageerror',e=>errors.push(e.message));
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopMaxBuys:3,loopEntryTimeoutSeconds:45,loopBuyWaitMinutes:5.5,cancelDropPercent:1};
  const preset={id:randomUUID(),sortOrder:1,environment:'demo',config,changes:{},executing:false,canPlay:true};
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(path==='/api/session')data={csrf:'mock'};
    else if(path==='/api/presets/state')data={presets:[preset]};
    else if(path==='/api/presets')data=[preset];
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    else if(path==='/api/backtest'){
      const request=route.request().postDataJSON();configSchema.parse(request.config);requests.push(request);
      if(requests.length===1)await new Promise(resolve=>{releaseBacktest=resolve;receivedBacktest();});
      data={symbol:request.config.symbol,dateFrom:request.dateFrom,dateTo:request.dateTo,startTime:request.startTime,endTime:request.endTime,precision:'1s',points:[],days:[{date:request.dateFrom,status:'no-entry',pnlPercent:0,trades:[],events:[]}],summary:{days:1,daysWithEntry:0,completedTrades:0,openTrades:0,wins:0,losses:0,winRate:0,averageDailyPnlPercent:0,averageTradePnlPercent:0,totalPnlPercent:0,compoundedPnlPercent:0,averageMaxGainPercent:0,averageMaxDrawdownPercent:0},source:'Mock',assumptions:[]};
    }else if(path===`/api/presets/${preset.id}`&&method==='PUT'){const body=route.request().postDataJSON();configSchema.parse(body.config);updates.push(body);data={...preset,...body};}
    else if(method!=='GET')assert.fail(`Unexpected mutation ${method} ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:/Repetición/}).click();await page.getByRole('button',{name:'Probar',exact:true}).click();
  const form=page.locator('.backtest-config'),wait=form.getByLabel('Espera entre compras (minutos)',{exact:true});
  assert.equal(await form.locator('section').first().evaluate(e=>getComputedStyle(e).paddingLeft),'20px');
  assert.equal(await wait.inputValue(),'5.5');assert.equal(await wait.getAttribute('type'),'text');
  assert.equal(await form.getByLabel('Máximo de compras por activación').inputValue(),'3');assert.equal(await form.getByLabel('Tiempo por intento de loop (minutos)').inputValue(),'0.75');
  assert.equal(await form.getByRole('checkbox',{name:'Reiniciar compra pendiente por caída'}).count(),0);await form.getByLabel('Tiempo por intento de loop (minutos)').fill('2,5');assert.equal(await form.getByRole('checkbox',{name:'Usar plazo general'}).isChecked(),false);
  await form.getByRole('checkbox',{name:'Usar plazo general'}).check();assert.equal(await form.getByLabel('Plazo general (minutos)').inputValue(),'240');await form.getByRole('checkbox',{name:'Usar plazo general'}).uncheck();
  await wait.fill('-1');assert.equal(await wait.evaluate(e=>e.checkValidity()),false);await wait.fill('1,5');await wait.press('ArrowUp');assert.equal(await wait.inputValue(),'1,5');
  await form.getByRole('button',{name:'Ejecutar prueba histórica'}).click();await received;assert.equal(await wait.isDisabled(),true);releaseBacktest();await page.getByRole('button',{name:'Actualizar robot con esta configuración'}).waitFor();assert.equal(requests[0].config.loopBuyWaitMinutes,1.5);assert.equal(requests[0].config.loopEntryTimeoutSeconds,150);assert.equal(requests[0].config.cancelDropPercent,undefined);
  await page.getByRole('button',{name:'Actualizar robot con esta configuración'}).click();await page.getByText('Robot actualizado con la configuración probada.').waitFor();assert.deepEqual(updates[0].config,JSON.parse(JSON.stringify({...config,loopEntryTimeoutSeconds:150,cancelDropPercent:undefined,loopBuyWaitMinutes:1.5})));
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();const mode=form.getByRole('checkbox',{name:'Repetir en loop después de cada venta'});await mode.check();assert.equal(await wait.inputValue(),'0');await wait.fill('2.25');await mode.uncheck();assert.equal(await wait.count(),0);
  await form.getByRole('button',{name:'Ejecutar prueba histórica'}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(requests.length,2);for(const key of ['loopBuyWaitMinutes','loopMaxBuys','loopEntryTimeoutSeconds'])assert.equal(requests[1].config[key],undefined);
  assert.deepEqual(errors,[]);console.log('PASS: loaded wait and limits, minute conversion, decimal editing, no repeat drop cancellation, general deadline default, simulation/update persistence, other fields retained, and repeat-to-normal mode cleanup.');
}finally{releaseBacktest?.();await browser.close();}
