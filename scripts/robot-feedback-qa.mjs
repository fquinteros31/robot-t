import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

// Every API route is mocked: no live account or order is touched.
await mkdir('.logs/qa',{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const config={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:10,entryTrailingPercent:.5,activationMode:'price',activationValue:101,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
let bot={id:'fixture-pending',environment:'real',config,status:'ENTRY_PENDING',capitalReserved:'220',entryClientId:'fixture-buy',exitClientId:'fixture-sell',entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,createdAt:'2026-10-02T12:00:00Z',updatedAt:'2026-10-02T12:00:00Z',entryReferencePrice:'100',entryCurrentPrice:'100',entryPriceUpdatedAt:'2026-10-02T12:00:00Z',entryParams:{stopPrice:'101'},entryOrder:{symbol:'BTCUSDT',orderId:1,clientOrderId:'fixture-buy',side:'BUY',type:'STOP_LOSS',status:'NEW',origQty:'2',executedQty:'0',cummulativeQuoteQty:'0',stopPrice:'101',trailingTime:-1}};const completed={...bot,id:'fixture-completed',status:'COMPLETED',tradingDisabled:true,buyCost:'200',realizedPnl:'10',realizedPercent:'5',finishedAt:'2026-10-02T15:00:00Z'};
const preset={id:'11111111-1111-4111-8111-111111111111',identity:'BTCUSDT|2026-10-03T10:29:50',sortOrder:7,environment:'real',config:{...config,reservePercent:1,scheduledLocal:'2026-10-03T10:29:50'},createdAt:'2026-10-02T12:00:00Z',updatedAt:'2026-10-02T12:00:00Z',changes:{session:'1.5',sessionLowDistance:'2.75',h12:'2',h24:'-1',h48:'3',h72:'4'}};const presets=[preset];let portfolioPrice='100';
try{
  const context=await browser.newContext({viewport:{width:1440,height:1100},timezoneId:'Asia/Tokyo'});
  await context.addInitScript(()=>{
    window.__toneCount=0;
    const original=AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator=function(...args){window.__toneCount++;return original.apply(this,args);};
  });
  await context.route('**/api/**',async route=>{
    const url=new URL(route.request().url());const path=url.pathname;let data;
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment:'real',configured:true,profiles:[{environment:'real',configured:true,apiKey:'QA-MASKED-KEY',activeBots:true},{environment:'testnet',configured:false,apiKey:null,activeBots:false}],availableModes:{real:true,demo:true,testnet:false}};
    else if(path==='/api/dashboard')data={environment:url.searchParams.get('environment')??'real',connected:true,stream:'Conectado',usdtTotal:'1000',usdtLocked:'0',reserved:'220',invested:'0',available:'780',openPnl:'0',openPnlPercent:'0',utilization:22,bots:[bot,completed]};
    else if(path.endsWith('/play')){preset.activeRun={...bot,id:'fixture-scheduled',presetId:preset.id,config:preset.config,status:'SCHEDULED',scheduledAt:'2026-10-03T13:29:50Z',entrySubmitted:false};data=preset.activeRun;}
    else if(path==='/api/presets/capital'&&route.request().method()==='PUT'){const body=route.request().postDataJSON();for(const item of presets){item.config={...item.config,capitalMode:'amount',capital:body.capital};item.updatedAt=new Date().toISOString();}data={updated:presets.length,capital:body.capital};}
    else if(path==='/api/presets'&&route.request().method()==='POST'){const body=route.request().postDataJSON();data={id:body.id,...body.preset,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),changes:{...preset.changes}};presets.push(data);}
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/portfolio/prices')data=[{symbol:'BTCUSDT',price:portfolioPrice}];
    else if(path==='/api/portfolio')data={environment:'real',updatedAt:'2026-10-02T12:00:00Z',holdings:[{asset:'BTC',free:'.2',locked:'0',quantity:'.2',symbol:'BTCUSDT',price:'100',value:'20',cost:'18',averageCost:'90',pnl:'2',pnlPercent:'11.11',note:'QA-MASKED-KEY'}],valuedTotal:'20',unpricedAssets:0,knownCostValue:'20',knownCostPnl:'2',costedAssets:1};
    else if(path==='/api/symbols')data=[{symbol:'BTCUSDT',baseAsset:'BTC',quoteAsset:'USDT',status:'TRADING',isSpotTradingAllowed:true,allowTrailingStop:true,orderTypes:['STOP_LOSS'],filters:[]}];
    else if(path==='/api/price/BTCUSDT')data={price:'100'};
    else if(path==='/api/events')data=[];
    else throw new Error(`Unexpected API request: ${path}`);
    await route.fulfill({json:data});
  });
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date('2026-10-02T12:00:00Z')});
  await page.goto('http://127.0.0.1:3002');
  await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('heading',{name:'Robots configurados',exact:true}).waitFor();await page.getByRole('columnheader',{name:'24 h'}).click();await page.getByText('+2,00%',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(7, 17, 13)');
  await page.getByRole('button',{name:'Replicar',exact:true}).click();await page.getByText('Robots configurados 2',{exact:true}).waitFor();await page.getByLabel('Monto para todos los robots').fill('75');await page.getByRole('button',{name:'Aplicar a todos',exact:true}).click();await page.getByText(/Monto actualizado a 75,00 USDT en 2 robots/).waitFor();assert.ok(presets.every(item=>item.config.capital===75&&item.config.capitalMode==='amount'));await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();await page.getByRole('group',{name:'Confirmar eliminación de todos los robots'}).waitFor();await page.getByRole('button',{name:'Cancelar',exact:true}).click();await page.getByRole('button',{name:/Play/}).first().click();await page.getByText('Programado',{exact:true}).waitFor();
  await page.locator('input[type="file"]').setInputFiles({name:'robots-invalid.csv',mimeType:'text/csv',buffer:Buffer.from('foo\nbar')});const csvError=page.getByRole('alert').filter({hasText:'Falta la columna id'});await csvError.waitFor();await page.clock.runFor(5000);assert.equal(await csvError.isVisible(),true);await page.getByRole('button',{name:'Cerrar error',exact:true}).click();assert.equal(await csvError.count(),0);
  await page.screenshot({path:'.logs/qa/robots-dark.png',fullPage:true});
  await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();await page.getByRole('heading',{name:'Guía del robot y del CSV',exact:true}).waitFor();await page.getByRole('heading',{name:'Reglas operativas importantes',exact:true}).waitFor();await page.getByRole('heading',{name:'Qué representa la prueba histórica',exact:true}).waitFor();await page.getByRole('columnheader',{name:'Columna',exact:true}).waitFor();await page.getByRole('table').getByText('cancelacion_minutos',{exact:true}).waitFor();await page.getByText('Requiere cancelación por caída.',{exact:true}).waitFor();await page.getByText(/Los CSV antiguos se migran a caída 2% y plazo general 120 minutos/).waitFor();await page.screenshot({path:'.logs/qa/guide-csv.png',fullPage:true});
  await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  const movement=page.getByRole('region',{name:'Movimiento antes de la compra'});await movement.waitFor();
  await movement.getByText('Esperando activación del trailing',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__toneCount),0);
  await page.getByRole('button',{name:'Activar sonido',exact:true}).click();await page.getByRole('button',{name:'Sonido activado',exact:true}).waitFor();
  const testTones=await page.evaluate(()=>window.__toneCount);assert.equal(testTones,2);
  portfolioPrice='101.1';await page.clock.runFor(5000);await page.getByText('+1,10%',{exact:true}).waitFor();await page.getByText(/BTCUSDT: movimiento \+1%/).waitFor();const marketTones=await page.evaluate(()=>window.__toneCount);assert.ok(marketTones>testTones);
  bot={...bot,entryTrackingAt:'2026-10-02T12:00:03Z',entryTrackingPrice:'101',entryTrackingPriceSource:'trade',entryCurrentPrice:'100',entryObservedLow:'99.5',entryObservedHigh:'101',entryOrder:{...bot.entryOrder,trailingTime:1790942403000}};
  await page.clock.runFor(5000);await movement.getByText('Trailing activo confirmado por Binance',{exact:true}).waitFor();
  assert.match(await movement.innerText(),/-0,99% desde el inicio observado del trailing/);
  await page.getByText('BTCUSDT: Trailing de entrada activado',{exact:true}).waitFor();
  const activeTones=await page.evaluate(()=>window.__toneCount);assert.ok(activeTones>marketTones);
  bot={...bot,entryCurrentPrice:'100.2'};await page.clock.runFor(5000);await movement.getByText('100,20000000 USDT',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.__toneCount),activeTones,'Price updates must stay silent');
  await page.screenshot({path:'.logs/qa/entry-tracking-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'Nueva configuración',exact:true}).click();await page.getByRole('button',{name:'Programar inicio',exact:true}).click();
  assert.equal(await page.getByLabel('Prueba o compra real').inputValue(),'real');
  assert.equal(await page.getByLabel('Reserva adicional').inputValue(),'1');
  const schedule=page.getByLabel('Hora de Chile');assert.equal(await schedule.inputValue(),'10:29:50');assert.equal(await schedule.getAttribute('step'),'1');
  const symbol=page.getByLabel('Par Spot USDT');await symbol.fill('BTC_USDT');await symbol.blur();assert.equal(await symbol.inputValue(),'BTCUSDT');
  assert.equal(await page.getByLabel('Plazo general (minutos)').inputValue(),'120');
  await page.getByLabel(/Usar Activation Price/).check();assert.equal(await page.getByRole('spinbutton',{name:'Activation Price %'}).inputValue(),'0.4');await page.getByLabel('Persecución por caída').check();assert.equal(await page.getByLabel('Trailing BUY de persecución (%)').inputValue(),'1');
  await page.screenshot({path:'.logs/qa/schedule-seconds.png',fullPage:true});await page.getByRole('button',{name:'Cerrar',exact:true}).click();
  await page.getByRole('button',{name:/Historial/}).click();await page.getByText('Resultado neto',{exact:true}).waitFor();await page.getByText('+10,00 USDT',{exact:true}).first().waitFor();const historySelectors=page.locator('.history-selectors select');assert.equal(await historySelectors.nth(0).inputValue(),'real');assert.equal(await historySelectors.nth(1).inputValue(),'completed');await page.getByRole('button',{name:'Eliminar ejecución de BTCUSDT'}).waitFor();await page.screenshot({path:'.logs/qa/history-daily.png',fullPage:true});await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);await page.screenshot({path:'.logs/qa/entry-tracking-mobile.png',fullPage:true});
  await page.getByRole('button',{name:'Sonido activado',exact:true}).click();const mutedTones=await page.evaluate(()=>window.__toneCount);
  bot={...bot,status:'ERROR',error:'QA-MASKED-KEY order rejected'};await page.clock.runFor(5000);await page.getByText('QA-MASKED-KEY order rejected',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.__toneCount),mutedTones);
  assert.deepEqual(errors,[]);console.log('Robot feedback QA passed: native activation, changing prices, no repeated audio, muted errors, real-mode default, pursuit defaults, Chile seconds and mobile layout.');
}finally{await browser.close();}
