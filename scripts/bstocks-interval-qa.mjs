import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API, fixed Chile-session clock and
// a controlled 3 s delay on the 14-day interval request; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[],rejected=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-12-02T15:00:00Z'));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    let data=[];
    if(url.pathname==='/api/session')data={csrf:'fixture'};
    else if(url.pathname==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(url.pathname==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(url.pathname==='/api/stop-protection/positions')data=[];
    else if(url.pathname==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
    else if(url.pathname==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(url.pathname==='/api/activation-operations')data=[];
    else if(url.pathname==='/api/daily-pnl/manual')data=null;
    else if(url.pathname==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(url.pathname==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
    else if(url.pathname==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true,testnet:false,real:false}};
    else if(url.pathname==='/api/dashboard')data={environment:'demo',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(url.pathname==='/api/presets/state')data={presets:[]};
    else if(url.pathname==='/api/presets')data={version:url.searchParams.get('since')??'qa-market-v1',presets:[]};
    else if(url.pathname==='/api/bstocks'){
      const days=Number(url.searchParams.get('days')),from=url.searchParams.get('from'),to=url.searchParams.get('to');
      const future=(to??from)>'2026-12-02T12:00',lowPending=days===14;
      const stats={at:'2026-12-02T15:00:00Z',price:105,low:lowPending?undefined:98,distance:lowPending?undefined:7,probability:61,retorno_1d:5,retorno_3d:7,redStreak:1,greenStreak:0,streakComplete:true,movimiento_fuerte_5d:false,volume:1234};
      const comparison=from&&!future?{fromAt:from,toAt:to??'2026-12-02T12:00',fromPrice:100,toPrice:105,returnPercent:5,lowDistance:7,peakRise:4,retracement:50}:undefined;
      const session={fromPrice:100,toPrice:103,returnPercent:3,lowDistance:6,peakRise:5,retracement:60};
      data={rows:[{symbol:'TSLABUSDT',name:'Tesla',status:'TRADING'},{symbol:'AAPLBUSDT',name:'Apple',status:'TRADING'},{symbol:'MSFTBUSDT',name:'Microsoft',status:'TRADING'}],opening:'10:29',metrics:{TSLABUSDT:{stats,session,sessionState:'live',sessionPending:false,lowPending,comparison,comparisonPending:false,price:105,priceAt:'2026-12-02T15:00:00Z'},AAPLBUSDT:{pending:false,comparisonPending:false,sessionState:'error',sessionError:'Binance HTTP 503',price:50,priceAt:'2026-12-02T15:00:00Z'},MSFTBUSDT:{pending:false,comparisonPending:false,sessionState:'out-of-session',price:80,priceAt:'2026-12-02T15:00:00Z'}}};
    }
    if(url.pathname==='/api/bstocks'&&url.searchParams.get('days')==='14'&&url.searchParams.get('from')==='2026-12-02T13:45')await new Promise(resolve=>setTimeout(resolve,3000));
    await route.fulfill({json:data});
  });
  const open=()=>page.getByRole('button',{name:'bStocks',exact:true}).click();
  const apply=()=>page.getByRole('button',{name:'Aplicar',exact:true}).click();
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await open();
  const row=page.locator('.bstocks-table tbody tr').filter({hasText:'TSLABUSDT'}),comparison=row.locator('.bstock-comparison');
  const days=page.getByLabel('Días para el mínimo'),day=page.getByLabel('Día (Chile)'),start=page.getByLabel('Desde',{exact:true});
  const probability=row.locator('.bstock-probability');
  const threshold=page.getByLabel('Subida mínima para retroceso (%)');
  const sessionRetracement=row.locator('.bstock-session-retracement'),intervalRetracement=row.locator('.bstock-interval-retracement');
  const intervalLow=row.locator('.bstock-interval-low');
  await expect(row.getByRole('link',{name:/TSLABUSDT/})).toHaveAttribute('href',/binance\.com\/es\/trade\/TSLAB_USDT/);
  await expect(page.getByRole('checkbox',{name:'Comparar un intervalo'})).toHaveCount(0);
  await expect(day).toHaveValue('2026-12-02');
  await expect(start).toHaveValue('10:30');
  await expect(page.getByText('Horario de sesión (Chile) 10:29–18:00 · lunes a viernes')).toBeVisible();
  for(const group of ['Intervalo seleccionado','Sesión','Máximos y mínimos','Robots'])await expect(page.getByRole('columnheader',{name:group,exact:true})).toHaveCount(1);
  await expect(page.getByText(/conserva la fecha y hora iniciales/)).toBeAttached();
  await expect(row.locator('.bstock-at')).toContainText('hace pocos segundos');
  const providerRow=page.locator('.bstocks-table tbody tr').filter({hasText:'AAPLBUSDT'});
  await expect(providerRow.locator('[data-column="sessionChange"]')).toContainText('Binance HTTP 503');
  await expect(providerRow.locator('[data-column="scheduled"]')).toContainText('Sin robot');
  await expect(providerRow.getByRole('button',{name:'+ Configurar'}).first()).toBeAttached();
  const inactiveRow=page.locator('.bstocks-table tbody tr').filter({hasText:'MSFTBUSDT'});
  await expect(inactiveRow.locator('[data-column="sessionChange"]')).toContainText('Sesión sin actividad');
  await expect(comparison).toContainText('+5.00%');
  for(const title of ['Retorno 1 día','Retorno 3 días','Al mínimo de sesión','Al mínimo del intervalo'])await expect(page.getByRole('columnheader',{name:'Ordenar por '+title,exact:true})).toBeVisible();
  for(const title of ['Mínimo USDT','Mínimo histórico USDT','Máximo histórico USDT'])await expect(page.getByRole('button',{name:'Ordenar por '+title,exact:true})).toHaveCount(0);
  await expect(threshold).toHaveValue('3');
  await expect(sessionRetracement).toContainText('60.00%');
  await expect(intervalRetracement).toContainText('50.00%');
  await expect(intervalLow).toHaveText('+7.00%');
  await threshold.fill('4');
  await apply();
  await expect(sessionRetracement).toContainText('60.00%');
  await expect(intervalRetracement).toHaveText('—');

  await days.fill('14');
  await start.fill('13:45');
  await apply();
  await expect(comparison).toContainText('Esperando intervalo aplicado');
  await expect(intervalLow).toContainText('Esperando intervalo aplicado');
  await expect(row).toContainText('Esperando mínimo de 14 días');
  await expect(probability).toContainText('61%');
  await expect(row).toContainText('Calculando mínimo');
  await expect(comparison).toHaveText('—',{timeout:8000});
  await expect(intervalLow).toHaveText('—',{timeout:8000});
  await expect(page.getByRole('alert')).toHaveCount(0);
  await day.fill('2026-12-01');
  await apply();
  await expect(comparison).toContainText('+5.00%');

  const reloadRequest=page.waitForRequest(request=>{
    const url=new URL(request.url());
    return url.pathname==='/api/bstocks'&&url.searchParams.get('days')==='14'&&url.searchParams.get('from')==='2026-12-02T13:45';
  });
  await page.reload();
  await open();
  await reloadRequest;
  await expect(day).toHaveValue('2026-12-02');
  await expect(days).toHaveValue('14');
  await expect(start).toHaveValue('13:45');
  await expect(threshold).toHaveValue('4');
  await expect(probability).toContainText('61%');
  await expect(comparison).toHaveText('—',{timeout:8000});

  await page.setViewportSize({width:360,height:740});
  const displayOf=async(column)=>page.locator(`.bstocks-table [data-column="${column}"]`).first().evaluate(el=>getComputedStyle(el).display);
  expect(await displayOf('probability')).toBe('none');
  expect(await displayOf('at')).toBe('none');
  for(const column of ['symbol','sessionChange','price','scheduled','now','repeat'])expect(await displayOf(column)).not.toBe('none');
  await page.setViewportSize({width:390,height:740});
  expect(await displayOf('probability')).toBe('none');
  expect(await displayOf('at')).toBe('none');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'bStocks page must fit at 390px');
  for(const width of [768,1024]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,`bStocks page must fit at ${width}px`);}
  await page.setViewportSize({width:1280,height:720});

  await page.addInitScript(()=>{
    const getItem=Storage.prototype.getItem,setItem=Storage.prototype.setItem;
    Storage.prototype.getItem=function(key){if(String(key).startsWith('bstocks-'))throw new Error('blocked');return getItem.call(this,key);};
    Storage.prototype.setItem=function(key,value){if(String(key).startsWith('bstocks-'))throw new Error('blocked');return setItem.call(this,key,value);};
  });
  const blockedRequest=page.waitForRequest(request=>{
    const url=new URL(request.url());
    return url.pathname==='/api/bstocks'&&url.searchParams.get('days')==='21';
  });
  await page.reload();
  await open();
  await expect(page.getByText('Filtros aplicados solo en esta pestaña')).toBeAttached();
  await page.getByLabel('Días para el mínimo').fill('21');
  await apply();
  await blockedRequest;
  await expect(page.getByText('Filtros aplicados solo en esta pestaña')).toBeAttached();
  await expect(page.getByLabel('Días para el mínimo')).toHaveValue('21');
  expect(errors).toEqual([]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  console.log('bStocks conserva las estadísticas y los filtros aplicados al recargar, incluso con el almacenamiento bloqueado.');
}catch(error){await captureQaFailure(pageForFailure,{script:'bstocks-interval-qa.mjs',error}).catch(()=>{});throw error;}finally{
  await browser?.close();
  await server.close();
}
