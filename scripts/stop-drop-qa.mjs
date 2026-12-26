import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';
import { simulateBacktestDay, summarizeBacktestDays } from '../server/backtest.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});let releaseCapital,capitalReceived;const capitalReady=new Promise(resolve=>{capitalReceived=resolve;});
try{
  const page=await browser.newPage(),errors=[],stops=[],updates=[],tests=[];page.on('pageerror',e=>errors.push(e.message));
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:1,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,loop:true,loopMaxBuys:2,loopEntryTimeoutSeconds:60,loopBuyWaitMinutes:0,cancelDropPercent:1};
  const make=symbol=>{const id=randomUUID(),c={...config,symbol};return {id,sortOrder:1,environment:'demo',loopEnabled:true,executing:true,canPlay:false,changes:{},config:c,activeRun:{id:randomUUID(),presetId:id,config:c,environment:'demo',status:'ENTRY_PENDING',entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,entryClientId:randomUUID(),createdAt:new Date().toISOString()}};};
  const first=make('BTCUSDT'),second=make('ETHUSDT');let presets=[first,second];
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(path==='/api/session')data={csrf:'mock'};
    else if(path==='/api/diagnostics/client')return route.fulfill({status:204});
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:presets.map(p=>p.activeRun).filter(Boolean)};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',costedAssets:0};
    else if(path==='/api/presets/capital'){await new Promise(resolve=>{releaseCapital=resolve;capitalReceived();});data={updated:2};}
    else if(method==='POST'&&path.endsWith('/stop')){
      const id=path.split('/')[3];stops.push(id);const complete=stops.filter(s=>s===id).length>1;
      presets=presets.map(p=>p.id===id?{...p,loopEnabled:false,executing:!complete,canPlay:complete,activeRun:complete?undefined:{...p.activeRun,userStopRequested:true,error:'Binance aún no confirma la cancelación de la entrada.'}}:p);data={ok:true,pending:!complete};
    }else if(method==='PUT'&&path===`/api/presets/${first.id}`){const body=route.request().postDataJSON();configSchema.parse(body.config);updates.push(body);presets=presets.map(p=>p.id===first.id?{...p,...body}:p);data=presets.find(p=>p.id===first.id);}
    else if(path==='/api/backtest'){
      const request=route.request().postDataJSON();configSchema.parse(request.config);tests.push(request);const start=Date.parse(`${request.dateFrom}T13:30:00Z`),row=(second,price)=>({time:start+second*1000,open:price,high:price,low:price,close:price,closeTime:start+second*1000+999}),rows=[row(0,100),row(5,93),row(8,95)],day=simulateBacktestDay(request.config,rows,request.dateFrom,start,start+10_000);
      data={symbol:request.config.symbol,dateFrom:request.dateFrom,dateTo:request.dateTo,startTime:request.startTime,endTime:request.endTime,precision:'1s',points:rows,days:[day],summary:summarizeBacktestDays([day]),source:'Mock',assumptions:[]};
    }else if(method!=='GET')assert.fail(`Unexpected mutation ${method} ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('group',{name:'Tabla de robots'}).getByRole('button',{name:/Repetición/}).click();
  const btc=page.locator('tbody tr').filter({hasText:'BTCUSDT'}),eth=page.locator('tbody tr').filter({hasText:'ETHUSDT'});
  await btc.getByRole('button',{name:'■ Detener',exact:true}).waitFor();await page.getByLabel('Monto para todos los robots').fill('66');await page.getByRole('button',{name:'Aplicar a todos',exact:true}).click();await capitalReady;
  await page.getByText(/Hay una configuración o acción en proceso/).waitFor();assert.equal(await btc.getByRole('button',{name:'■ Detener',exact:true}).isEnabled(),true);assert.equal(await eth.getByRole('button',{name:'■ Detener',exact:true}).isEnabled(),true);
  await btc.getByRole('button',{name:'■ Detener',exact:true}).click();await page.getByText('Detención pendiente de confirmación en Binance',{exact:true}).waitFor();await eth.getByRole('button',{name:'■ Detener',exact:true}).click();await eth.getByRole('button',{name:'Reintentar detención',exact:true}).waitFor();assert.equal(stops.length,2);
  await btc.getByRole('button',{name:'Reintentar detención',exact:true}).click();await btc.getByRole('button',{name:'▶ Play',exact:true}).waitFor();assert.equal(await btc.locator('.execution-cell').innerText(),'No');releaseCapital();await page.getByText(/Hay una configuración o acción en proceso/).waitFor({state:'hidden'});
  await btc.getByRole('button',{name:'Configurar',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByRole('checkbox',{name:/^Activar después de caída/}).check();const drop=dialog.getByLabel('Caída para activar (%)');assert.equal(await drop.inputValue(),'5');await drop.fill('6,5');await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(updates[0].config.loopActivationDropPercent,-6.5);
  await btc.getByRole('button',{name:'Probar',exact:true}).click();const form=page.locator('.backtest-config');assert.equal(await form.getByLabel('Caída para activar (%)').inputValue(),'6.5');await form.getByRole('button',{name:'Ejecutar prueba histórica'}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();assert.equal(tests[0].config.loopActivationDropPercent,-6.5);assert.deepEqual(errors,[]);
  console.log('PASS: stop controls and unsigned drop values in the robot form and historical simulation.');
}finally{releaseCapital?.();await browser.close();}
