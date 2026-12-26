import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

// Isolated compiled UI with fixture APIs only; never connects to the trading service.
const root=resolve('dist');
const server=createServer(async(req,res)=>{
  const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);
  if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
  try{const file=path===root?resolve(root,'index.html'):path;res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1920,height:1080}});const errors=[],walletRequests=[];
  page.on('pageerror',error=>errors.push(error.message));
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const now=new Date().toISOString();
  const order={symbol:'BTCUSDT',orderId:1,clientOrderId:'buy',side:'BUY',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'100'};
  const bot={id:'run',presetId:'preset',config,environment:'real',status:'MONITORING_ONLY',capitalReserved:'100',buyCost:'100',sellableQty:'1',buyQty:'1',price:'110',averageBuyPrice:'100',priceUpdatedAt:now,entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,createdAt:now,updatedAt:now,startedAt:now,entryClientId:'buy',exitClientId:'sell',entryOrder:order,exitOrder:{...order,orderId:2,clientOrderId:'sell',side:'SELL',status:'NEW',executedQty:'0',cummulativeQuoteQty:'0'}};
  const preset={id:'preset',sortOrder:1,environment:'real',config,changes:{},activeRun:bot,latestRun:bot,canPlay:false,executing:true,recentResults:[{id:'previous',realizedPercent:'2',realizedPnl:'2',finishedAt:now}]};
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let data=[];
    if(path.startsWith('/api/portfolio'))walletRequests.push(path);
    if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment:'real',availableModes:{real:true,demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'real',connected:true,stream:'Conectado',available:'100',balanceUpdatedAt:now,usdtLocked:'0',reserved:'0',invested:'100',openPnl:'10',openPnlPercent:'10',utilization:50,bots:[bot,
      {...bot,id:'scheduled',status:'SCHEDULED',capitalReserved:'25.50',buyCost:undefined,scheduledAt:now},
      {...bot,id:'completed',status:'COMPLETED',capitalReserved:'999'},
      {...bot,id:'cancelled',status:'CANCELLED',capitalReserved:'666'},
      {...bot,id:'other-account',environment:'demo',capitalReserved:'888'}]};
    else if(path==='/api/presets/state')data={presets:[preset]};
    else if(path==='/api/presets')data=[preset];
    await route.fulfill({json:data});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await expect(page.locator('.robots-active-capital strong')).toHaveText('125,50 USDT');
  await expect(page.locator('.robots-active-capital small')).toContainText('2 robots');
  await expect(page.locator('.robots-capital-difference strong')).toHaveText('-25,50 USDT');
  await expect(page.locator('.robots-capital-difference strong')).toHaveClass('negative');
  await expect(page.locator('.robots-capital-difference small')).toContainText('faltan');
  await mkdir('.logs/qa',{recursive:true});await page.locator('.robots-usdt-balance').screenshot({path:'.logs/qa/active-robot-capital.png'});
  const live=page.locator('.preset-pnl-cell .live-pnl');
  await expect(live).toContainText('+10,00 USDT');await expect(live).toContainText('+10,00%');
  await expect(page.locator('.recent-pnl')).toContainText('+2,00%');
  bot.price='90';await expect(live).toContainText('-10,00 USDT',{timeout:10000});await expect(live).toContainText('-10,00%');
  bot.priceError='BINANCE DESCONECTADO';await expect(live).toContainText('Precio sin actualizar',{timeout:10000});await expect(live).toContainText('-10,00 USDT');
  bot.price='105';delete bot.priceError;await expect(live).toContainText('+5,00 USDT',{timeout:10000});await expect(live).not.toContainText('Precio sin actualizar');
  await live.evaluate(element=>element.scrollIntoView({inline:'center',block:'center'}));
  assert.ok((await live.boundingBox()).width>=170,'Live P/L column must fit its amount and labels');
  await mkdir('.logs/qa',{recursive:true});await live.screenshot({path:'.logs/qa/live-pnl.png'});
  config.scheduledLocal='10:30:00';bot.status='SCHEDULED';bot.tradingDisabled=false;delete bot.buyCost;delete bot.price;
  bot.preparation={status:'checking',message:'Comprobando conexión',checkedAt:now};
  await page.reload();await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('group',{name:'Tabla de robots'}).getByRole('button',{name:/Programados/}).click();
  await expect(page.getByText('Comprobando preparación',{exact:true})).toBeVisible();
  bot.preparation={status:'error',message:'La API Key no tiene permiso de lectura',checkedAt:now};
  await expect(page.getByText('Revisar preparación',{exact:true})).toBeVisible({timeout:10000});
  bot.preparation={status:'ready',message:'Comprobaciones previas correctas. Se validará de nuevo al iniciar.',checkedAt:now};
  await expect(page.getByText('Preparado',{exact:true})).toBeVisible({timeout:10000});
  await page.getByText('Preparado',{exact:true}).evaluate(element=>element.scrollIntoView({inline:'center',block:'center'}));
  await page.screenshot({path:'.logs/qa/preflight.png',fullPage:true});
  bot.status='CANCELLED';await expect(page.locator('.robots-active-capital strong')).toHaveText('25,50 USDT',{timeout:10000});
  await expect(page.locator('.robots-active-capital small')).toContainText('1 robot');
  await expect(page.locator('.robots-capital-difference strong')).toHaveText('74,50 USDT');
  await expect(page.locator('.robots-capital-difference strong')).not.toHaveClass('negative');
  await expect(page.locator('.robots-capital-difference small')).toContainText('sobran');
  await page.setViewportSize({width:390,height:844});await page.locator('.robots-usdt-balance').screenshot({path:'.logs/qa/active-robot-capital-mobile.png'});
  assert.deepEqual(walletRequests,[]);assert.deepEqual(errors,[]);
  console.log('Live P/L UI passed: profit, loss, stale quote, recovery, closed results retained, zero wallet requests.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
