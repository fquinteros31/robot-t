import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

// Serve compiled files only. Every API response is mocked; no live account is accessed.
const root=resolve('dist');
const server=createServer(async(req,res)=>{
 const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);
 if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
 try{const file=path===root?resolve(root,'index.html'):path;res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
try{
 browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});const page=await browser.newPage({viewport:{width:1920,height:1080}});
 const now=new Date().toISOString(),mutations=[],errors=[];let released=false,fail=true;
 page.on('pageerror',error=>errors.push(error.message));
 const config={symbol:'BTCUSDT',capitalMode:'amount',capital:50,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false};
 const bot={id:'old-run',presetId:'preset',config,environment:'real',status:'MONITORING_ONLY',tradingDisabled:true,userStopRequested:true,entrySubmitted:true,exitSubmitted:true,capitalReserved:'50',buyCost:'49',entryClientId:'buy',exitClientId:'sell',createdAt:now,updatedAt:now,exitOrder:{symbol:'BTCUSDT',orderId:1,clientOrderId:'sell',type:'STOP_LOSS',side:'SELL',status:'CANCELED',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'}};
 const preset=()=>({id:'preset',sortOrder:1,environment:'real',config,changes:{},executing:false,canPlay:released,activeRun:released?undefined:bot,latestRun:released?undefined:bot});
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;let data=[];
  if(route.request().method()!=='GET'&&path!=='/api/diagnostics/client')mutations.push(path);
  if(path==='/api/session')data={csrf:'fixture'};
  else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
  else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
  else if(path==='/api/stop-protection/positions')data=[];
  else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
  else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
  else if(path==='/api/activation-operations')data=[];
  else if(path==='/api/daily-pnl/manual')data=null;
  else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
  else if(path==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
  else if(path==='/api/settings')data={environment:'real',availableModes:{real:true,demo:true},profiles:[]};
  else if(path==='/api/dashboard')data={environment:'real',available:'100',balanceUpdatedAt:now,bots:released?[]:[bot]};
  else if(path==='/api/presets/state')data={presets:[preset()]};
  else if(path==='/api/presets')data=[preset()];
  else if(path==='/api/bots/old-run/remove-tracking'){
   assert.deepEqual(route.request().postDataJSON(),{acknowledgeLocalRemoval:true});
   if(fail){await route.fulfill({status:409,json:{error:'La salida cambió; vuelve a revisar.'}});return;}
   released=true;data={ok:true};
  }
  await route.fulfill({json:data});
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Robots',exact:true}).click();
 await expect(page.getByRole('button',{name:'▶ Play',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Liberar configuración',exact:true}).click();
 const dialog=page.getByRole('dialog');await expect(dialog).toContainText('quedan intactas');
 await dialog.getByRole('button',{name:'Volver',exact:true}).click();assert.deepEqual(mutations,[]);
 await page.getByRole('button',{name:'Liberar configuración',exact:true}).click();
 await dialog.getByRole('button',{name:'Sí, liberar configuración',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('La salida cambió');
 await expect(page.getByRole('button',{name:'▶ Play',exact:true})).toHaveCount(0);
 fail=false;await dialog.getByRole('button',{name:'Sí, liberar configuración',exact:true}).click();
 await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'▶ Play',exact:true})).toBeEnabled({timeout:10000});
 assert.deepEqual(mutations,['/api/bots/old-run/remove-tracking','/api/bots/old-run/remove-tracking']);assert.deepEqual(errors,[]);
 await mkdir('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/release-tracking.png',fullPage:true});
 console.log('Release tracking QA passed: cancel, failed release stays blocked, successful release enables Play, no trading requests.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
