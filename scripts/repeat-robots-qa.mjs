import { demoSymbols } from '../server/demo.ts';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { importPresetsCsv } from '../shared/robot-csv.ts';
import { ROBOT_CSV_HEADERS, REPEAT_CSV_HEADERS } from '../shared/robot-guide.ts';
import { presetsInGroup } from '../shared/presets.ts';

const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1500,height:1000}}),errors=[],deleted=[];
  page.on('pageerror',error=>errors.push(error.message));
  const config={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  let presets=[{id:'normal',config},{id:'scheduled',config:{...config,scheduledLocal:'10:29:50'}},{id:'repeat',config:{...config,loop:true,loopMaxBuys:2,loopEntryTimeoutSeconds:60},lastRun:{status:'COMPLETED',loopBuyCount:2,loopLimitReached:true}}].map((p,i)=>({...p,sortOrder:i+1,environment:'demo',changes:{},createdAt:'2026-10-08T13:30:00Z',updatedAt:'2026-10-08T13:30:00Z'}));
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();let data=[];
    if(path==='/api/presets'&&method==='DELETE'){
      const scope=url.searchParams.get('scope');deleted.push(scope);const ids=new Set(presetsInGroup(presets,scope).map(p=>p.id));presets=presets.filter(p=>!ids.has(p.id));data={deleted:ids.size};
    }else if(path==='/api/presets/capital'&&method==='PUT'){
      const scope=url.searchParams.get('scope'),{capital}=route.request().postDataJSON();assert.equal(scope,'repeat');const ids=new Set(presetsInGroup(presets,scope).map(p=>p.id));presets=presets.map(p=>ids.has(p.id)?{...p,config:{...p.config,capital,capitalMode:'amount'}}:p);data={updated:ids.size};
    }else if(path==='/api/presets/repeat'&&method==='PUT'){
      const payload=route.request().postDataJSON();presets=presets.map(p=>p.id==='repeat'?{...p,...payload}:p);data=presets.find(p=>p.id==='repeat');
    }else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true}};
    else if(path==='/api/dashboard')data={environment:'demo',stream:'Demo',usdtTotal:'1000',bots:[]};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else assert.equal(method,'GET',`Unexpected mutation ${method} ${path}`);
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012');await page.getByRole('button',{name:'Robots',exact:true}).click();
  const selector=page.getByRole('group',{name:'Tabla de robots',exact:true}),table=page.locator('.presets-table');
  await table.waitFor();assert.equal(await table.locator('tbody tr').count(),1);
  const downloadCsv=async()=>{const ready=page.waitForEvent('download');await page.getByRole('button',{name:'Descargar CSV',exact:true}).click();return readFileSync(await(await ready).path(),'utf8').replace(/^\uFEFF/,'');};
  let csv=await downloadCsv();assert.equal(csv.split(/\r?\n/)[0],ROBOT_CSV_HEADERS.map(h=>`"${h}"`).join(','));assert.equal(importPresetsCsv(csv)[0].config.loop,undefined);
  await selector.getByRole('button',{name:/Repetición/}).click();assert.equal(await table.locator('tbody tr').count(),1);
  const headings=await table.locator('thead th').allTextContents();assert(headings.some(h=>h.includes('Compras')));assert(headings.some(h=>h.includes('Ventana')));assert(headings.some(h=>h.includes('Activation Price'))&&headings.every(h=>!h.includes('Persecución')));
  assert((await table.textContent()).includes('2 / 2'));assert.match(await table.innerText(),/Por intento\s+1,00 min/);
  await table.getByRole('button',{name:'Configurar',exact:true}).click();
  const dialog=page.getByRole('dialog');
  assert.equal(await dialog.getByRole('textbox',{name:'Activation Price',exact:true}).inputValue(),'0');
  assert.equal(await dialog.getByText('Cancelaci\u00f3n primera compra (%)',{exact:true}).count(),0);
  await dialog.getByRole('textbox',{name:'Activation Price',exact:true}).fill('0.5');
  await dialog.getByRole('button',{name:'Guardar configuraci\u00f3n',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(presets.find(p=>p.id==='repeat').config.activationMode,'percent');
  assert.equal(presets.find(p=>p.id==='repeat').config.loop,true);
  await table.getByText('+0,50%',{exact:true}).waitFor();
  await table.getByRole('button',{name:'Configurar',exact:true}).click();
  await dialog.getByRole('textbox',{name:'Activation Price',exact:true}).fill('0');
  await dialog.getByRole('button',{name:'Guardar configuraci\u00f3n',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(presets.find(p=>p.id==='repeat').config.activationMode,'none');
  assert.equal(presets.find(p=>p.id==='repeat').config.activationValue,0);
  csv=await downloadCsv();assert.equal(csv.split(/\r?\n/)[0],REPEAT_CSV_HEADERS.map(h=>`"${h}"`).join(','));assert.equal(importPresetsCsv(csv)[0].config.loopMaxBuys,2);
  await page.getByLabel('Monto para todos los robots').fill('75');await page.getByRole('button',{name:'Aplicar a todos',exact:true}).click();await page.getByRole('status').filter({hasText:/Monto actualizado/}).waitFor();
  assert.equal(presets.find(p=>p.id==='repeat').config.capital,75);assert.equal(presets.find(p=>p.id==='normal').config.capital,100);
  mkdirSync('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/repeat-table.png'});await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);await page.screenshot({path:'.logs/qa/repeat-mobile.png'});
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();await page.getByRole('heading',{name:'No hay robots en Repetición',exact:true}).waitFor();
  assert.deepEqual(deleted,['repeat']);assert.equal(presets.length,2);await selector.getByRole('button',{name:/Ahora/}).click();assert.equal(await table.locator('tbody tr').count(),1);await selector.getByRole('button',{name:/Programados/}).click();assert.equal(await table.locator('tbody tr').count(),1);assert.deepEqual(errors,[]);
  console.log('Repetition UI QA passed: separate CSV exports, purchase progress, scoped capital and deletion, desktop and mobile layouts.');
}finally{await browser.close();}
