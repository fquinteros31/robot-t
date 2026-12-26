import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],mutations=[];
  page.on('pageerror',error=>errors.push(error.message));
  const config={symbol:'BTCUSDT',scheduledLocal:'11:15:17',capitalMode:'amount',capital:79.5,reservePercent:2.5,entryTrailingPercent:1.25,activationMode:'percent',activationValue:.7,cancelDropPercent:3,cancelAfterMinutes:180,pursuit:{entryTrailingPercent:.8,exitMode:'stop',exitPercent:1.5},exitMode:'trailing',exitPercent:2.2,sellPercent:100,partialConfirmed:false};
  const original=[{id:'normal',sortOrder:5,environment:'demo',config,changes:{}},{id:'repeat',sortOrder:3,environment:'demo',loopEnabled:true,config:{...config,scheduledLocal:undefined,capital:123.45,entryTrailingPercent:1.4,activationMode:'none',activationValue:0,pursuit:undefined,loop:true,loopMaxBuys:7,loopEntryTimeoutSeconds:35,exitPercent:2.7},changes:{},activeRun:{status:'ENTRY_PENDING',loopBuyCount:3,loopSessionId:'old-session',config:{...config,loop:true}}}];
  let presets=structuredClone(original);
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(method!=='GET'){
      const body=route.request().postDataJSON();mutations.push({path,method,body});
      if(path==='/api/presets'){
        assert.equal(method,'POST');configSchema.parse(body.preset.config);assert(!presets.some(p=>p.id===body.id));presets.push({...body.preset,id:body.id,changes:{}});data={id:body.id};
      }else{assert.equal(path,'/api/activations');assert.equal(method,'POST');data=[];}
    }else if(path==='/api/presets')data=presets;
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0};
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();
  const groups=page.getByRole('group',{name:'Tabla de robots',exact:true}),dialog=page.getByRole('dialog');
  await groups.getByRole('button',{name:/Programados/}).click();await page.getByRole('button',{name:'Replicar',exact:true}).click();await dialog.getByRole('heading',{name:'Replicar robot normal',exact:true}).waitFor();
  assert.equal(mutations.length,0);assert.equal(presets.length,2);assert(await dialog.getByLabel('Par Spot USDT').isEnabled());assert.equal(await dialog.getByLabel('Hora de Chile').inputValue(),'11:15:17');assert.equal(await dialog.getByLabel('Monto de referencia').inputValue(),'79.5');assert.equal(await dialog.getByLabel('Número para ordenar').inputValue(),'5');assert.equal(await dialog.getByLabel('Trailing BUY de persecución (%)').inputValue(),'0.8');
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();assert.equal(mutations.length,0);
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();assert.equal(await dialog.getByLabel('Monto de referencia').inputValue(),'200');await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  await page.getByRole('button',{name:'Replicar',exact:true}).click();await dialog.getByLabel('Par Spot USDT').fill('ETHUSDT');await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(mutations.length,1);assert.notEqual(mutations[0].body.id,'normal');assert.deepEqual(mutations[0].body.preset,{sortOrder:5,environment:'demo',config:{...config,symbol:'ETHUSDT'}});assert.deepEqual(presets[0],original[0]);
  await groups.getByRole('button',{name:/Repetición/}).click();await page.getByRole('button',{name:'Replicar',exact:true}).click();await dialog.getByRole('heading',{name:'Replicar robot de repetición',exact:true}).waitFor();
  assert.equal(mutations.length,1);assert.equal(await dialog.getByLabel('Monto de referencia').inputValue(),'123.45');assert.equal(await dialog.getByLabel('Máximo de compras por activación').inputValue(),'7');assert.equal(await dialog.getByLabel('Tiempo por intento de loop (segundos)').inputValue(),'35');assert.equal(await dialog.getByLabel('Plazo general (minutos)').inputValue(),'180');
  await dialog.getByLabel('Par Spot USDT').fill('BNBUSDT');await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(mutations.length,3);const copied=mutations[1].body;assert.notEqual(copied.id,'repeat');assert.equal(mutations[2].path,'/api/activations');assert.deepEqual(mutations[2].body.ids,[copied.id]);
  assert.deepEqual(copied.preset,JSON.parse(JSON.stringify({sortOrder:3,environment:'demo',config:{...original[1].config,symbol:'BNBUSDT'}})));assert.equal(copied.preset.loopEnabled,undefined);assert.equal(copied.preset.activeRun,undefined);assert.deepEqual(presets[1],original[1]);assert.deepEqual(errors,[]);
  console.log('Replication QA passed: no immediate creation, cancel discards draft, defaults reset, editable pair, exact normal/pursuit/repetition config copies, new IDs, and save/execute.');
}finally{await browser.close();}
