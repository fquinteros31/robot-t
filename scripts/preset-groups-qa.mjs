import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const browser=await chromium.launch({channel:process.env.SPOT_QA_BROWSER??'chrome',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1500,height:1000}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  let presets=[false,true].map((scheduled,i)=>({id:String(i),sortOrder:i+1,environment:'demo',changes:{},config:{symbol:scheduled?'ETHUSDT':'BTCUSDT',scheduledLocal:scheduled?'10:29:50':undefined,capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}}));
  presets.push({...presets[0],id:'repeat',config:{...presets[0].config,symbol:'SOLUSDT',loop:true}});
  const activePresets=[
    {...presets[0],id:'normal-queued',sortOrder:9,activationPending:true,config:{...presets[0].config,symbol:'XRPUSDT'}},
    {...presets[0],id:'normal-active',sortOrder:5,executing:true,config:{...presets[0].config,symbol:'UNIUSDT'}},
    {...presets[1],id:'scheduled-active',sortOrder:8,executing:true,config:{...presets[1].config,symbol:'XLMUSDT'}},
    {...presets[2],id:'repeat-active',sortOrder:8,loopEnabled:true,config:{...presets[2].config,symbol:'TRUMPUSDT'}},
  ];
  let showActivePresets=true;
  let openingTime='10:29';
  let environment='demo';
  const deleted=[];
  const completed={id:'pnl-today',environment:'demo',config:presets[0].config,status:'COMPLETED',finishedAt:new Date().toISOString(),buyCost:'100',realizedPnl:'5'};
  const history=[completed,{...completed,id:'pnl-yesterday',finishedAt:'2025-01-03T01:30:00Z',realizedPnl:'-2',sellableQty:'2',exitOrder:{executedQty:'1'}},
    {...completed,id:'pnl-real',environment:'real',realizedPnl:'100'},
    {...completed,id:'pnl-tramos',environment:'real',manualPosition:true,realizedPnl:'8'}];
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());const path=url.pathname;
    let data=[];
    if(path==='/api/presets'){
      if(route.request().method()==='DELETE'){
        const scope=url.searchParams.get('scope');assert(['scheduled','immediate'].includes(scope));deleted.push(scope);
        presets=presets.filter(p=>p.config.loop||Boolean(p.config.scheduledLocal)!==(scope==='scheduled'));data={deleted:1};
      }else data=[...presets,...(showActivePresets?activePresets:[])].map(p=>({...p,marketOpeningTime:openingTime,changes:{session:'2.00'}}));
    }else if(path==='/api/session')data={csrf:'fixture'};
    else if(path==='/api/settings')data={environment,profiles:[],availableModes:{demo:true,real:true},marketOpeningTime:openingTime};
    else if(path==='/api/environment'){environment=route.request().postDataJSON().environment;data={ok:true};}
    else if(path==='/api/daily-pnl/manual'){
      assert.equal(url.searchParams.get('environment'),'real');
      data={day:url.searchParams.get('day'),since:Date.now()-86400000,net:'12',cost:'40',sales:1,pending:1,estimated:0,interrupted:0,capturing:true};
    }
    else if(path==='/api/settings/market-session'&&route.request().method()==='PUT'){
      openingTime=route.request().postDataJSON().openingTime;data={marketOpeningTime:openingTime};
    }
    else if(path==='/api/dashboard')data={environment,stream:'Demo',usdtTotal:'1000',bots:history};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    await route.fulfill({json:data});
  });
  await page.goto(process.env.QA_URL??'http://127.0.0.1:3012');
  const dailyPnl=page.getByRole('region',{name:'P/L realizado por fecha'});
  await dailyPnl.getByText('+5,00 USDT · +5,00%',{exact:true}).waitFor();
  await dailyPnl.getByLabel('Fecha del P/L (Chile)').fill('2025-01-02');
  await dailyPnl.getByText('-2,00 USDT · -4,00%',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await dailyPnl.getByText('-2,00 USDT · -4,00%',{exact:true}).waitFor();
  await dailyPnl.getByRole('button',{name:'Hoy',exact:true}).click();
  await dailyPnl.getByText('+5,00 USDT · +5,00%',{exact:true}).waitFor();
  const selector=page.getByRole('group',{name:'Tabla de robots',exact:true});
  await selector.getByRole('button',{name:/Ahora/}).click();
  const symbols=()=>page.locator('.presets-table .locked-symbol').allTextContents();
  await page.locator('.locked-symbol').first().waitFor();
  const activeColumn=page.locator('th[data-sort-key=active]');
  const activeValues=()=>page.locator('.presets-table .execution-cell').allTextContents();
  assert.deepEqual(await symbols(),['UNIUSDT','XRPUSDT','BTCUSDT']);
  assert.deepEqual(await activeValues(),['Sí','Sí','No']);
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  const dialog=page.getByRole('dialog');
  const checkbox=dialog.getByRole('checkbox',{name:'Activar después de caída',exact:true});
  const checkboxLabel=checkbox.locator('..');
  await checkboxLabel.click();
  assert.equal(await checkbox.isChecked(),false);
  await checkboxLabel.click({position:{x:22,y:6}});
  assert.equal(await checkbox.isChecked(),false);
  await checkbox.check();
  assert.equal(await checkbox.isChecked(),true);
  const drop=dialog.getByLabel('Caída para activar (%)',{exact:true});
  assert.equal(await drop.inputValue(),'5');
  await drop.fill('3');
  assert.equal(await drop.evaluate(input=>input.checkValidity()),true);
  await checkbox.press('Space');
  assert.equal(await checkbox.isChecked(),false);
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  assert.equal(await activeColumn.getAttribute('aria-sort'),'descending');
  await activeColumn.getByRole('button',{name:'Ordenar por Activo'}).click();
  assert.deepEqual(await symbols(),['BTCUSDT','UNIUSDT','XRPUSDT']);
  await selector.getByRole('button',{name:/Programados/}).click();
  assert.deepEqual(await symbols(),['XLMUSDT','ETHUSDT']);
  assert.deepEqual(await activeValues(),['Sí','No']);
  await selector.getByRole('button',{name:/Ahora/}).click();
  await page.getByRole('button',{name:'Ordenar por Sesión 10:29–18:00',exact:true}).click();
  await selector.getByRole('button',{name:/Repetición/}).click();
  assert.deepEqual(await symbols(),['TRUMPUSDT','SOLUSDT']);
  assert.deepEqual(await activeValues(),['Sí','No']);
  assert.equal(await activeColumn.getAttribute('aria-sort'),'descending');
  for(const name of [/Ordenar por Sesión/,/Ordenar por Retorno/,/Ordenar por Racha roja/,/Ordenar por Probabilidad/]){
    assert.equal(await page.getByRole('button',{name}).count(),0);
  }
  assert.equal(await page.locator('.presets-table thead th').count(),await page.locator('.presets-table tbody tr').first().locator('th,td').count());
  showActivePresets=false;
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  const opening=page.getByLabel('Hora de apertura',{exact:true});
  assert.equal(await opening.inputValue(),'10:29');
  await opening.fill('11:30');
  await page.getByRole('button',{name:'Guardar hora de apertura',exact:true}).click();
  await page.getByText('Hora de apertura guardada.',{exact:false}).waitFor();
  assert.equal(openingTime,'11:30');
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await selector.getByRole('button',{name:/Ahora/}).click();
  await page.getByRole('button',{name:'Ordenar por Sesión 11:30–18:00',exact:true}).waitFor();
  await page.getByText('UNIUSDT',{exact:true}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();
  await selector.getByRole('button',{name:/Programados/}).click();
  assert.equal(await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).count(),0);
  assert.deepEqual(await symbols(),['ETHUSDT']);
  await selector.getByRole('button',{name:/Ahora/}).click();
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();
  assert((await page.locator('.delete-all-confirm').textContent()).includes('1 robots de Ahora'));
  await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();
  await page.getByRole('heading',{name:'No hay robots en Ahora',exact:true}).waitFor();
  assert.deepEqual(deleted,['immediate']);assert.equal(presets.length,2);
  await selector.getByRole('button',{name:/Programados/}).click();assert.deepEqual(await symbols(),['ETHUSDT']);
  await page.setViewportSize({width:390,height:844});
  assert(await selector.isVisible());
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();
  await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();
  await page.getByRole('heading',{name:'No hay robots en Programados',exact:true}).waitFor();
  assert.deepEqual(deleted,['immediate','scheduled']);assert.deepEqual(errors,[]);
  await page.getByLabel('Cuenta mostrada').selectOption('real');
  await dailyPnl.getByText('+120,00 USDT · +50,00%',{exact:true}).waitFor();
  await dailyPnl.getByText('Desglose',{exact:true}).click();
  const breakdown=dailyPnl.locator('.daily-pnl-breakdown');
  for(const [label,pnl] of [['Robot','+100,00 USDT'],['Asegurar tramos','+8,00 USDT'],['Manual','+12,00 USDT'],['Total parcial','+120,00 USDT']]){
    const amount=breakdown.getByText(label,{exact:true}).locator('xpath=following-sibling::dd');
    assert.equal(await amount.textContent(),pnl);
  }
  assert.equal(await breakdown.getByText(/venta pendientes de calcular/).isVisible(),true);
  console.log('Browser QA passed: daily P/L, active-first ordering, configurable market opening and scoped robot controls.');
}finally{await browser.close();}
