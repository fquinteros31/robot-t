import { chromium, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';
import { demoSymbols } from '../server/demo.ts';

// Isolated preview: every API response is simulated, including configuration saves.
const root=resolve('dist');
const server=createServer(async(req,res)=>{
 const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);
 if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
 try{res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(path)]??'text/html');res.end(await readFile(path===root?resolve(root,'index.html'):path));}catch{res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;const errors=[],writes=[];
try{
 browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});const page=await browser.newPage({viewport:{width:1600,height:1100}});page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;let data=[];
  if(route.request().method()!=='GET'&&path!=='/api/diagnostics/client')writes.push({path,data:route.request().postDataJSON()});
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
  else if(path==='/api/settings')data={environment:'demo',configured:false,profiles:[],availableModes:{demo:true,testnet:false,real:false}};
  else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Fixture',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
  else if(path==='/api/presets/state')data={presets:[]};
  else if(path==='/api/symbols')data=demoSymbols;
  else if(path.startsWith('/api/price/'))data={price:'100'};
  else if(path==='/api/presets'&&route.request().method()==='POST')data={ok:true};
  await route.fulfill({json:data});
 });
 await page.goto(`http://127.0.0.1:${server.address().port}`);
 await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
 const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
 const only=dialog.getByRole('checkbox',{name:'Omitir compra principal (solo rebotes)',exact:true});await expect(only).not.toBeChecked();await only.check();
 await expect(dialog.getByText('Compra principal omitida',{exact:true})).toBeVisible();
 await expect(dialog.locator('.primary-entry-fields input').first()).toBeDisabled();
 await expect(dialog.getByRole('checkbox',{name:'Segunda oportunidad tras vender la compra principal',exact:true})).toBeDisabled();
 await expect(dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true})).toBeChecked();
 await expect(dialog.getByLabel('Caída para iniciar persecución (%)')).toHaveValue('3');
  await dialog.getByLabel('Caída para iniciar persecución (%)').fill('0');await expect(only).toBeChecked();await expect(dialog.locator('.primary-entry-fields input').first()).toBeDisabled();
  assert.equal(await dialog.getByLabel('Caída para iniciar persecución (%)').evaluate(input=>input.validity.valid),false);await dialog.getByLabel('Caída para iniciar persecución (%)').fill('3');
 await mkdir('.logs/qa',{recursive:true});await dialog.screenshot({path:'.logs/qa/pursuit-only-form.png'});
 await only.uncheck();await expect(dialog.locator('.primary-entry-fields input').first()).toBeEnabled();await only.check();
 await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await expect(dialog).not.toBeVisible();
 assert.equal(writes.length,1);assert.equal(writes[0].path,'/api/presets');assert.equal(writes[0].data.preset.config.pursuitOnly,true);assert.ok(writes[0].data.preset.config.pursuit);assert.equal(writes[0].data.preset.config.secondOpportunity,undefined);
 await page.getByRole('button',{name:'Guía y CSV',exact:true}).click();await expect(page.getByText('Solo persecución por caída: marca esta casilla',{exact:false})).toBeVisible();
 assert.deepEqual(errors,[]);console.log('Only-pursuit UI passed: checkbox, omitted primary fields, independent configuration, simulated save, guide; no activation or order requests.');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
