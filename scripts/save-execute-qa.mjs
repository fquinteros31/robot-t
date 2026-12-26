import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';
import { baseDashboard, startQaStaticServer } from './qa-server.mjs';

const server=await startQaStaticServer();
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[],mutations=[];let presets=[],failPlay=false,portfolioHits=0;
  const receipts=new Map();
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(server.url).origin){return route.abort();}
    if(!path.startsWith('/api/')){return route.continue();}
    if(path.startsWith('/api/portfolio')){portfolioHits++;return route.fulfill({status:410,json:{error:'Retired'}});}
    if(path==='/api/session')return route.fulfill({json:{csrf:'qa-csrf-token'}});
    if(path==='/api/diagnostics/client')return route.fulfill({status:204});
    let data=[];
    if(method!=='GET'){
      const body=route.request().postDataJSON();
      mutations.push({path,method,body});
      if(path==='/api/presets'&&method==='POST'){
        const {id,preset}=body;configSchema.parse(preset.config);assert(!presets.some(p=>p.id===id));
        const saved={...preset,id,revision:0,changes:{},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
        presets.push(saved);data=saved;
      }else if(path==='/api/activations'){
        const receipt=body.operationId?{
          version:1,operationId:body.operationId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
          rows:body.ids.map(id=>{
            const preset=presets.find(p=>p.id===id);
            return failPlay
              ?{presetId:id,symbol:preset?.config.symbol??'BTCUSDT',environment:preset?.environment??'demo',activationId:'act-'+id,state:'rejected',reason:'No hay conexión para activar'}
              :{presetId:id,symbol:preset?.config.symbol??'BTCUSDT',environment:preset?.environment??'demo',activationId:'act-'+id,state:'queued'};
          }),
        }:undefined;
        if(receipt)receipts.set(receipt.operationId,receipt);
        data=receipt??[];
      }else if(path.startsWith('/api/presets/')&&method==='PUT'){
        const preset=body;configSchema.parse(preset.config);const id=path.split('/').at(-1);
        const existing=presets.find(p=>p.id===id);assert(existing);
        const saved={...existing,...preset,revision:(existing.revision??0)+1,updatedAt:new Date().toISOString()};
        presets=presets.map(p=>p.id===id?saved:p);data=saved;
      }else assert.fail(`Unexpected mutation ${method} ${path}`);
    }else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data=baseDashboard();
    else if(path==='/api/presets/state')data={version:`v-${presets.length}`,presets};
    else if(path==='/api/presets')data=presets;
    else if(path.startsWith('/api/activation-operations/')){
      const id=decodeURIComponent(path.split('/')[3]??'');
      if(!receipts.has(id))return route.fulfill({status:404,json:{code:'ACTIVATION_OPERATION_NOT_FOUND',error:'Not found'}});
      return route.fulfill({json:receipts.get(id)});
    }
    else if(path==='/api/activations'||path==='/api/activation-operations'||path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path==='/api/public-ip')data={ip:'203.0.113.10',checkedAt:Date.now()};
    else if(path==='/api/stop-protection/activity')data={stepPercent:1,items:[]};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'stable',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0}};
    return route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  const dialog=page.getByRole('dialog');
  const execute=dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true});await execute.waitFor();
  await dialog.getByLabel('Espera entre compras (minutos)').fill('2,5');
  await dialog.getByLabel('Monto de referencia').fill('50.5');
  await execute.click();await dialog.waitFor({state:'hidden'});
  assert.equal(mutations[0].method,'POST');assert.equal(mutations[0].path,'/api/presets');
  assert.equal(mutations[1].path,'/api/activations');assert.deepEqual(mutations[1].body.ids,[presets[0].id]);

  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  await dialog.getByLabel('Par Spot USDT').fill('ETHUSDT');
  await page.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(presets.length,2);

  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  await dialog.getByLabel('Par Spot USDT').fill('BNBUSDT');
  failPlay=true;await execute.click();
  await dialog.getByRole('alert').filter({hasText:'La configuración quedó guardada'}).waitFor();
  await page.waitForFunction(presetId=>!Object.keys(localStorage).some(key=>key.startsWith('spot.activation.')
    &&JSON.parse(localStorage.getItem(key)??'null')?.rows.some(row=>row.presetId===presetId)),presets.at(-1).id);
  failPlay=false;await execute.click();await dialog.waitFor({state:'hidden'});
  assert.equal(portfolioHits,0,'must never query retired /api/portfolio routes');
  assert.deepEqual(errors,[]);
  console.log('PASS save-execute-qa: isolated loopback, CSRF, revisioned saves, receipted activations, failed retry.');
}finally{await browser.close();await server.close();}
