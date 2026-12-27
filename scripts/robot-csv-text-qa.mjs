import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { robotExamplesCsv } from '../shared/robot-guide.ts';
import { importPresetsCsv } from '../shared/robot-csv.ts';

const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],imports=[];
  page.setDefaultTimeout(10_000);
  let rejectImport=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true}};
    else if(path==='/api/dashboard')data={environment:'demo',stream:'Demo',usdtTotal:'1000',bots:[]};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else if(path==='/api/presets/import'){
      imports.push(route.request().postDataJSON());
      if(rejectImport){await route.fulfill({status:400,json:{error:'Fila 2: monto no permitido'}});return;}
      data={imported:imports.at(-1).presets.length};
    }
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const open=page.getByRole('button',{name:'Importar robot desde texto',exact:true});
  await open.click();
  const dialog=page.getByRole('dialog'),text=dialog.getByLabel('Texto CSV con títulos'),submit=dialog.getByRole('button',{name:'Importar robots',exact:true});
  assert.equal(await submit.isDisabled(),true);
  await text.fill('moneda,monto\nBTCUSDT,100');await submit.click();
  await dialog.getByRole('alert').waitFor();assert.equal(imports.length,0);
  assert.equal(await text.inputValue(),'moneda,monto\nBTCUSDT,100');
  const single=robotExamplesCsv().split('\r\n').slice(0,2).join('\n');
  await text.fill(single);rejectImport=true;await submit.click();
  await dialog.getByRole('alert').filter({hasText:'Fila 2: monto no permitido'}).waitFor();
  assert.equal(await text.inputValue(),single);
  rejectImport=false;await submit.click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(imports.at(-1),JSON.parse(JSON.stringify({presets:importPresetsCsv(single)})));
  await open.click();assert.equal(await text.inputValue(),'');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.equal(await open.evaluate(node=>node===document.activeElement),true);
  await page.setViewportSize({width:390,height:844});await open.click();
  const repeat=robotExamplesCsv('repeat');await text.fill(repeat);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await submit.click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(imports.at(-1),JSON.parse(JSON.stringify({presets:importPresetsCsv(repeat)})));
  assert.equal(imports.at(-1).presets.every(p=>p.config.loop),true);
  assert.deepEqual(errors,[]);
  console.log('CSV text import QA passed: validation, retained text on server errors, single and multiple robots, repetition, Escape/focus and mobile layout.');
}finally{await browser.close();}
