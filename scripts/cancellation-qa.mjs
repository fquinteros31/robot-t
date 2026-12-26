import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],saved=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(route.request().method()!=='GET'){assert.equal(path,'/api/presets');const config=route.request().postDataJSON().preset.config;configSchema.parse(config);saved.push(config);return route.fulfill({json:{ok:true}});}
    const data=path==='/api/settings'?{environment:'demo',availableModes:{demo:true},profiles:[]}:path==='/api/dashboard'?{environment:'demo',connected:true,stream:'Demo',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',available:'1000',openPnl:'0',openPnlPercent:'0',utilization:0,bots:[]}:path==='/api/symbols'?demoSymbols:path.startsWith('/api/price/')?{price:'64250'}:path.startsWith('/api/portfolio')?{environment:'demo',updatedAt:new Date().toISOString(),holdings:[],valuedTotal:'0',unpricedAssets:0,knownCostValue:'0',knownCostPnl:'0',costedAssets:0}:[];
    return route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Nueva configuración',exact:true}).click();
  const dialog=page.getByRole('dialog'),save=dialog.getByRole('button',{name:'Guardar configuración',exact:true});await save.waitFor();
  await page.getByLabel('Caída desde el precio inicial (%)').waitFor();
  assert.equal(await page.getByLabel('Caída desde el precio inicial (%)').inputValue(),'2');assert.equal(await page.getByLabel('Plazo general (minutos)').inputValue(),'120');
  const pursuit=page.getByRole('checkbox',{name:'Persecución por caída',exact:true});
  await pursuit.check();assert.equal(await page.getByRole('checkbox',{name:/Usar Activation Price/}).isChecked(),false);
  await page.getByLabel('Trailing BUY de persecución (%)').fill('0.8');await page.getByLabel('Salida de persecución').selectOption('stop');await page.getByLabel('Caída para vender en persecución (%)').fill('2.5');
  // Disabling Activation Price preserves an independently configured pursuit.
  const activation=page.getByRole('checkbox',{name:/Usar Activation Price/});await activation.check();await activation.uncheck();assert.equal(await pursuit.isChecked(),true);
  const sections=await dialog.locator('.form-section h3').allTextContents();assert.equal(sections.at(-1),' Cancelación general');assert.equal(sections.includes('Límites de repetición'),false);
  mkdirSync('.logs/qa',{recursive:true});await dialog.locator('h3').filter({hasText:'Configura la entrada'}).scrollIntoViewIfNeeded();await page.screenshot({path:'.logs/qa/cancellation-pursuit.png'});
  await save.click();await dialog.waitFor({state:'hidden'});assert.equal(saved[0].activationMode,'none');assert.deepEqual(saved[0].pursuit,{entryTrailingPercent:.8,exitMode:'stop',exitPercent:2.5});
  await page.getByRole('button',{name:'Robots',exact:true}).click();await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  assert.equal(await page.getByRole('checkbox',{name:/Usar Activation Price/}).count(),0);assert.equal(await pursuit.count(),0);
  const window=page.getByRole('checkbox',{name:/Reiniciar compra pendiente por tiempo/});assert.equal(await window.isChecked(),true);await window.check();await page.getByLabel('Tiempo por intento de loop (segundos)').fill('30');
  await page.getByRole('checkbox',{name:/Limitar cantidad de compras/}).check();await page.getByLabel('Máximo de compras por activación').fill('3');
  await page.getByRole('checkbox',{name:/Reiniciar intento por caída/}).uncheck();await page.getByRole('checkbox',{name:/Usar plazo general/}).uncheck();await save.click();await dialog.waitFor({state:'hidden'});
  assert.equal(saved[1].loop,true);assert.equal(saved[1].loopMaxBuys,3);assert.equal(saved[1].loopEntryTimeoutSeconds,30);assert.equal(saved[1].cancelDropPercent,undefined);assert.equal(saved[1].cancelAfterMinutes,undefined);assert.equal(saved[1].pursuit,undefined);
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();await page.getByRole('checkbox',{name:/Cancelar primera compra por caída/}).uncheck();assert.equal(await pursuit.isDisabled(),true);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);await page.screenshot({path:'.logs/qa/cancellation-mobile.png'});await page.getByRole('button',{name:'Cerrar',exact:true}).click();
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  await page.getByRole('checkbox',{name:'Segunda entrada de persecución',exact:true}).check();assert.equal(await page.getByLabel('Salida de persecución').count(),1);
  await page.getByRole('checkbox',{name:'Repetir en loop después de cada venta',exact:true}).check();assert.equal(await page.getByLabel('Salida de persecución').count(),0);assert.equal(await page.getByRole('combobox',{name:'Activation Price',exact:true}).count(),0);
  assert.deepEqual(errors,[]);console.log('Cancellation browser QA passed: pursuit without activation, independent exits, optional cancellations, loop mode, historical form and mobile layout.');
}finally{await browser.close();}
