import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],mutations=[];let failing=true,slow=false,releaseDashboard;
  const dashboard={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
  let presets=[{id:'existing',sortOrder:1,environment:'demo',changes:{},config:{symbol:'ETHUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}}];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(path==='/api/dashboard'){
      if(slow)await new Promise(resolve=>{releaseDashboard=resolve;});
      if(failing)return route.fulfill({status:422,json:{error:'Reloj desincronizado con Binance'}});data=dashboard;
    }else if(method!=='GET'){
      const body=route.request().postDataJSON();mutations.push({path,method,body});
      if(path==='/api/presets'){configSchema.parse(body.preset.config);presets.push({...body.preset,id:body.id,changes:{}});data={id:body.id};}
      else if(path==='/api/presets/capital'){for(const preset of presets)preset.config.capital=body.capital;data={updated:presets.length};}
      else assert.fail(`Unexpected mutation ${method} ${path}`);
    }else if(path==='/api/presets')data=presets;
    else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0};
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  await page.getByRole('alert').filter({hasText:'Reloj desincronizado'}).waitFor();
  await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  const dialog=page.getByRole('dialog');await dialog.getByRole('status').filter({hasText:'No se pudo actualizar el saldo'}).waitFor();
  const save=dialog.getByRole('button',{name:'Guardar configuración',exact:true});await save.click();await dialog.waitFor({state:'hidden'});assert.equal(mutations[0].path,'/api/presets');assert.equal(presets.length,2);
  // Recovery clears the read error and reloads the balance without reopening the form or losing input.
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();await dialog.getByRole('status').filter({hasText:'No se pudo actualizar el saldo'}).waitFor();await dialog.getByLabel('Monto de referencia').fill('77.5');failing=false;
  await dialog.getByRole('status').filter({hasText:'No se pudo actualizar el saldo'}).waitFor({state:'hidden',timeout:15_000});assert.equal(await dialog.getByLabel('Monto de referencia').inputValue(),'77.5');await page.getByRole('alert').filter({hasText:'Reloj desincronizado'}).waitFor({state:'hidden',timeout:15_000});await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  // A slow background balance refresh must not leave the entire table disabled after a successful edit.
  slow=true;await page.getByLabel('Monto para todos los robots').fill('88');await page.getByRole('button',{name:'Aplicar a todos',exact:true}).click();await page.getByRole('status').filter({hasText:'Monto actualizado'}).waitFor();
  assert(await page.getByRole('group',{name:'Tabla de robots'}).getByRole('button',{name:/Repetición/}).isEnabled());await page.getByRole('group',{name:'Tabla de robots'}).getByRole('button',{name:/Repetición/}).click();slow=false;releaseDashboard?.();
  assert.deepEqual(errors,[]);console.log('Clock recovery UI QA passed: save without account read, automatic balance/error recovery, preserved edits, and unlocked tables during slow refresh.');
}finally{await browser.close();}
