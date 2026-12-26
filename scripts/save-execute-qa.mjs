import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],mutations=[];let presets=[],failPlay=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname,method=route.request().method();let data=[];
    if(method!=='GET'){
      mutations.push({path,method,body:route.request().postDataJSON()});
      if(path==='/api/presets'&&method==='POST'){
        const {id,preset}=route.request().postDataJSON();configSchema.parse(preset.config);assert(!presets.some(p=>p.id===id));presets.push({...preset,id,changes:{},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});data={id};
      }else if(path==='/api/activations'){
        if(failPlay)return route.fulfill({status:422,json:{error:'No hay conexión para activar'}});data=[];
      }else if(path.startsWith('/api/presets/')&&method==='PUT'){
        const preset=route.request().postDataJSON();configSchema.parse(preset.config);const id=path.split('/').at(-1);assert(presets.some(p=>p.id===id));presets=presets.map(p=>p.id===id?{...p,...preset}:p);data={id};
      }else assert.fail(`Unexpected mutation ${method} ${path}`);
    }else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true},profiles:[]};
    else if(path==='/api/dashboard')data={environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]};
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/portfolio'))data={environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0};
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();const dialog=page.getByRole('dialog');
  const execute=dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true});await execute.waitFor();
  for(const [label,expected] of [['Máximo de compras por activación','2'],['Tiempo por intento de loop (minutos)','2'],['Monto de referencia','50'],['Trailing BUY nativo','2'],['Trailing SELL · cuándo vender','1'],['Plazo general (minutos)','240']])assert.equal(await dialog.getByLabel(label).inputValue(),expected);
  assert(await dialog.getByRole('checkbox',{name:/Limitar cantidad de compras/}).isChecked());assert(await dialog.getByRole('checkbox',{name:/Reiniciar compra pendiente por tiempo/}).isChecked());assert.equal(await dialog.getByRole('checkbox',{name:/Usar plazo general/}).isChecked(),false);assert(await dialog.getByLabel('Plazo general (minutos)').isDisabled());
  assert.equal(await dialog.locator('input[type="number"]').count(),0);assert.equal(await dialog.getByText('Caída para reiniciar intento (%)',{exact:true}).count(),0);await dialog.getByLabel('Tiempo por intento de loop (minutos)').fill('2,5');
  const capital=dialog.getByLabel('Monto de referencia');await capital.fill('50.5');await capital.press('ArrowUp');await capital.press('ArrowDown');await capital.hover();await page.mouse.wheel(0,-200);assert.equal(await capital.inputValue(),'50.5');
  const trailing=dialog.getByLabel('Trailing BUY nativo');await trailing.fill('');await trailing.pressSequentially('2.5');assert.equal(await trailing.inputValue(),'2.5');await trailing.fill('2,5');await capital.click();assert.equal(await trailing.inputValue(),'2.5');
  await dialog.getByRole('checkbox',{name:/Usar plazo general/}).check();assert.equal(await dialog.getByLabel('Plazo general (minutos)').inputValue(),'240');await dialog.getByRole('checkbox',{name:/Usar plazo general/}).uncheck();
  // Native form validation still blocks fractional purchase counts and out-of-range amounts.
  const count=dialog.getByLabel('Máximo de compras por activación');await count.fill('2.5');await execute.click();assert.equal(mutations.length,0);assert.equal(await count.evaluate(e=>e.validity.valid),false);await count.fill('2');
  await capital.fill('-1');await execute.click();assert.equal(mutations.length,0);await capital.fill('50.5');
  await execute.click();await dialog.waitFor({state:'hidden'});assert.deepEqual(mutations.map(m=>m.method),['POST','POST']);assert.equal(mutations[1].path,'/api/activations');assert.deepEqual(mutations[1].body.ids,[presets[0].id]);
  assert.equal(presets[0].config.loopEntryTimeoutSeconds,150);assert.equal(presets[0].config.cancelDropPercent,undefined);assert.equal(presets[0].config.capital,50.5);assert.equal(presets[0].config.entryTrailingPercent,2.5);assert.equal(presets[0].config.cancelAfterMinutes,undefined);
  await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:/Repetición/}).click();await page.getByRole('button',{name:'Configurar',exact:true}).click();await dialog.getByLabel('Monto de referencia').fill('75,5');await execute.click();await dialog.waitFor({state:'hidden'});
  assert.equal(mutations[2].method,'PUT');assert.equal(mutations[3].path,'/api/activations');assert.deepEqual(mutations[3].body.ids,[presets[0].id]);assert.equal(presets[0].config.capital,75.5);
  // Save-only never calls Play; a failed Play keeps the saved config and retries via PUT.
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();await dialog.getByLabel('Par Spot USDT').fill('ETHUSDT');await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(mutations.length,5);assert.equal(mutations[4].method,'POST');
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();await dialog.getByLabel('Par Spot USDT').fill('BNBUSDT');failPlay=true;await execute.click();await dialog.getByRole('alert').filter({hasText:'La configuración quedó guardada'}).waitFor();assert.equal(presets.length,3);failPlay=false;await execute.click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(mutations.slice(-4).map(m=>m.method),['POST','POST','PUT','POST']);assert.equal(presets.length,3);
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();assert.equal(await page.locator('input[type="number"]').count(),0);const testTrailing=page.getByLabel('Trailing BUY (%)');await testTrailing.fill('');await testTrailing.pressSequentially('1.5');assert.equal(await testTrailing.inputValue(),'1.5');
  assert.deepEqual(errors,[]);console.log('Save/execute QA passed: create, edit, save-only, failed activation retry, repetition defaults, decimal typing, no wheel/arrows, and numeric validation.');
}finally{await browser.close();}
