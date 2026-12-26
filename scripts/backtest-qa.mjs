import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

await mkdir('.logs/qa',{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const config={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:.4,cancelDropPercent:2,cancelAfterMinutes:120,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,scheduledLocal:'10:29:50'};
const preset={id:'11111111-1111-4111-8111-111111111111',identity:'BTCUSDT|10:29:50',sortOrder:1,environment:'real',config,createdAt:'2026-10-01T12:00:00Z',updatedAt:'2026-10-01T12:00:00Z',changes:{}};
const start=Date.parse('2026-10-02T13:30:00Z');const points=Array.from({length:600},(_,index)=>{const close=100+Math.sin(index/35)*1.2+index*.001;return {time:start+index*1000,open:close-.02,high:close+.06,low:close-.07,close};});
const trade={entryTime:start+95_000,entryPrice:99.4,exitTime:start+420_000,exitPrice:100.7,pnlPercent:1.3078,maxGainPercent:1.8,maxDrawdownPercent:-.35,pursuitUsed:false,status:'completed'};
const result={symbol:'BTCUSDT',dateFrom:'2026-10-02',dateTo:'2026-10-02',startTime:'10:30:00',endTime:'10:40:00',includeWeekends:false,precision:'1s',points,days:[{date:'2026-10-02',status:'completed',pnlPercent:trade.pnlPercent,trades:[trade],events:[{time:start,kind:'tracking',label:'Trailing BUY comenzó a seguir el precio',price:100},{time:trade.entryTime,kind:'entry',label:'Compra por rebote de 0,5%',price:trade.entryPrice},{time:trade.exitTime,kind:'exit',label:'Venta por Trailing Stop',price:trade.exitPrice}]}],summary:{days:1,daysWithEntry:1,completedTrades:1,openTrades:0,wins:1,losses:0,winRate:100,averageDailyPnlPercent:trade.pnlPercent,averageTradePnlPercent:trade.pnlPercent,totalPnlPercent:trade.pnlPercent,compoundedPnlPercent:trade.pnlPercent,averageMaxGainPercent:1.8,averageMaxDrawdownPercent:-.35},source:'Binance Spot · datos públicos de mercado',assumptions:['Los sábados y domingos se excluyen del rango y de todos los promedios.','Resolución de 1 segundo; el orden interno OHLC de cada segundo se aproxima.','P/L bruto sin comisiones, spread ni deslizamiento de una orden Market.']};
let updated=false;
try{
  const context=await browser.newContext({viewport:{width:1600,height:1100},timezoneId:'America/Santiago'});const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await context.route('**/api/**',async route=>{const url=new URL(route.request().url());const path=url.pathname;let data;
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment:'real',configured:true,profiles:[],availableModes:{demo:true,testnet:false,real:true}};
    else if(path==='/api/dashboard')data={environment:'real',connected:true,stream:'Conectado',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/presets'&&route.request().method()==='GET')data=[preset];
    else if(path==='/api/presets/11111111-1111-4111-8111-111111111111'&&route.request().method()==='PUT'){updated=true;data={...preset,...route.request().postDataJSON()};}
    else if(path==='/api/portfolio')data={environment:'real',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0};
    else if(path==='/api/backtest')data=result;
    else if(path==='/api/events')data=[];
    else throw new Error(`Unexpected API request: ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto('http://127.0.0.1:3002');await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Probar',exact:true}).click();
  await page.getByRole('heading',{name:'Probar robot',exact:true}).waitFor();assert.equal(await page.getByLabel('Moneda USDT').inputValue(),'BTCUSDT');assert.equal(await page.getByLabel('Moneda USDT').isDisabled(),true);assert.equal(await page.getByLabel('Hora inicial · Chile').inputValue(),'10:29:50');assert.equal(await page.getByLabel('Incluir sábados y domingos').isChecked(),false);
  await page.getByRole('button',{name:'Ejecutar prueba histórica',exact:true}).click();await page.getByText('RESULTADO DE LA PRUEBA',{exact:true}).waitFor();await page.getByRole('img',{name:'Gráfico histórico de BTCUSDT'}).waitFor();await page.getByText('+1,31%',{exact:true}).first().waitFor();
  await page.screenshot({path:'.logs/qa/backtest-desktop.png',fullPage:true});await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).click();await page.getByText(/Robot actualizado con la configuración probada/).waitFor();assert.equal(updated,true);await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);await page.screenshot({path:'.logs/qa/backtest-mobile.png',fullPage:true});assert.deepEqual(errors,[]);console.log('Backtest QA passed: preset loading, one-second chart, metrics, timeline, mobile layout and preset update.');
}finally{await browser.close();}
