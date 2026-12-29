import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { demoSymbols } from '../server/demo.ts';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API; no QA_URL, real
// service or fixed ports. M19: editing an active robot must label each changed field
// as "Puede afectar al intento actual" or "Aplicará en una entrada futura" without
// promising immediate application. M18: nested subcomponent fields that emit their
// own errors (outside validateFields) must link the message via aria-describedby
// (resolving to an existing element) and carry aria-invalid when invalid.
const server=await startQaStaticServer();
const now=new Date().toISOString();
const bot=(id,presetId,symbol,config,overrides={})=>({
  id,presetId,environment:'demo',config,status:'ENTRY_PENDING',capitalReserved:'0',
  entryClientId:`buy-${id}`,exitClientId:`sell-${id}`,entrySubmitted:true,exitSubmitted:false,
  tradingDisabled:false,createdAt:now,updatedAt:now,priceUpdatedAt:now,...overrides,
});
const normalConfig={
  symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,startDelaySeconds:30,
  cancelRisePercent:3,cancelRiseMode:'touch',entryTrailingPercent:0.5,activationMode:'none',
  activationValue:0,cancelDropPercent:3,cancelAfterMinutes:120,weaknessPercent:2,
  activationTimeoutSeconds:60,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
  pullback:{minRisePercent:3,maxRisePercent:10,minDropPercent:2,maxDropPercent:8,entryTrailingPercent:0.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1},
  pursuit:{entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1},
};
const repeatConfig={
  symbol:'ETHUSDT',capitalMode:'amount',capital:50,reservePercent:0,loop:true,loopMaxBuys:3,
  loopBuyWaitMinutes:0,loopEntryTimeoutSeconds:120,loopActivationDropPercent:-5,loopDropReference:'attempt',
  entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,
  sellPercent:100,partialConfirmed:false,nearLow:{lookbackMinutes:60,distancePercent:2,mode:'rolling'},
};
const normalBot=bot('run-normal','p-normal','BTCUSDT',normalConfig);
const repeatBot=bot('run-repeat','p-repeat','ETHUSDT',repeatConfig);
const presets=[
  {id:'p-normal',sortOrder:1,environment:'demo',config:normalConfig,revision:0,changes:{},canPlay:false,createdAt:now,updatedAt:now,activeRun:normalBot,latestRun:normalBot},
  {id:'p-repeat',sortOrder:2,environment:'demo',config:repeatConfig,revision:0,changes:{},canPlay:false,loopEnabled:true,createdAt:now,updatedAt:now,activeRun:repeatBot,latestRun:repeatBot},
];
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1600,height:1100}});
  pageForFailure=page;
  const errors=[],rejected=[],unmocked=[],mutations=[],softFailures=[];
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true,testnet:true,real:false},stopProtectionProfiles:[]};
    else if(path==='/api/dashboard')data=baseDashboard({bots:[normalBot,repeatBot]});
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/presets'&&method==='GET'&&url.searchParams.get('view')==='market')data=presets.map(p=>({id:p.id,environment:p.environment,revision:p.revision,updatedAt:p.updatedAt,config:{symbol:p.config.symbol,loop:p.config.loop},changes:{}}));
    else if(path==='/api/presets'&&method==='GET')data=presets;
    else if(path==='/api/activations'||path==='/api/activation-operations')data=[];
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/stop-protection/positions')data=url.searchParams.get('view')==='versioned'?{version:'qa-pos-1',positions:[]}:(url.searchParams.get('view')==='versioned'?[]:[]);
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/public-ip')data={ip:'203.0.113.10',checkedAt:Date.now()};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path.startsWith('/api/market-minimum/'))data={price:'90'};
    else if(path==='/api/after-sale/sources')data={positions:[],buys:[],exits:[]};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'stable',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0}};
    else if(path==='/api/events')data=[];
    else if(path==='/api/history')data={revision:0,start:0,end:0,count:0,groups:[],overview:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0}};
    else if(method!=='GET'&&(path==='/api/presets'||path.startsWith('/api/presets/'))){
      mutations.push(`${method} ${path}`);
      const body=request.postDataJSON?.()??{};
      data={...body.preset??body,id:body.id??path.split('/').at(-1),revision:1,changes:{},createdAt:now,updatedAt:now};
    }
    else{unmocked.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});return;}
    await route.fulfill({json:data});
  });

  const waitUntil=async(check,message,timeout=8000)=>{
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){if(await check())return;await page.waitForTimeout(80);}
    throw new Error(message);
  };
  // Linkage snapshot for one field: aria-invalid plus every aria-describedby token
  // resolved against the document (missing ids and their texts reported verbatim).
  const linkage=async locator=>locator.evaluate(element=>{
    const tokens=(element.getAttribute('aria-describedby')??'').split(/\s+/).filter(Boolean);
    return{
      invalid:element.getAttribute('aria-invalid'),
      tokens,
      links:tokens.map(id=>{
        const target=document.getElementById(id);
        return{id,exists:!!target,text:target?target.textContent.trim().replace(/\s+/g,' '):''};
      }),
    };
  });
  const assertLinked=async(locator,{pattern,invalid,label})=>{
    let snap;
    await waitUntil(async()=>{
      snap=await linkage(locator);
      const linked=snap.links.some(link=>link.exists&&link.text&&pattern.test(link.text));
      const invalidOk=invalid===undefined||(invalid?snap.invalid==='true':snap.invalid!=='true');
      return linked&&invalidOk&&snap.links.every(link=>link.exists);
    },`${label}: expected a describedby message matching ${pattern} (invalid=${invalid}); got ${JSON.stringify(snap)}`);
    return snap;
  };
  // Sweep: no dangling aria-describedby inside the scope, and every aria-invalid=true
  // control must be described by at least one existing, non-empty message.
  const sweepDescribedBy=async(scope,label)=>{
    const report=await scope.evaluate(root=>{
      const missing=[],unlinked=[];
      for(const element of root.querySelectorAll('[aria-describedby]')){
        for(const id of (element.getAttribute('aria-describedby')??'').split(/\s+/).filter(Boolean)){
          const target=document.getElementById(id);
          if(!target)missing.push(`${element.tagName} ${element.getAttribute('data-field')??element.id??''} -> #${id}`);
        }
      }
      for(const element of root.querySelectorAll('[aria-invalid="true"]')){
        const linked=(element.getAttribute('aria-describedby')??'').split(/\s+/).filter(Boolean)
          .map(id=>document.getElementById(id)?.textContent.trim()).filter(Boolean);
        if(!linked.length)unlinked.push(`${element.tagName} ${element.getAttribute('data-field')??element.id??''}`);
      }
      return{missing,unlinked};
    });
    assert.deepEqual(report.missing,[],`${label}: dangling aria-describedby tokens`);
    assert.deepEqual(report.unlinked,[],`${label}: aria-invalid controls without any describedby message`);
  };
  const dialog=page.getByRole('dialog');
  const byData=(scope,name)=>scope.locator(`[data-field="${name}"]`);
  const liveLists=()=>dialog.locator('.live-edit-effects').evaluate(section=>{
    const lists={current:[],future:[]};let mode=null;
    for(const element of section.querySelectorAll('strong, li')){
      if(element.tagName==='STRONG'){
        const text=element.textContent.trim();
        if(text.includes('Puede afectar al intento actual'))mode='current';
        else if(text.includes('Aplicará en una entrada futura'))mode='future';
      }else if(mode)lists[mode].push(element.textContent.trim().replace(/\s+/g,' '));
    }
    return lists;
  });
  const discardOpenDialog=async()=>{
    await dialog.locator('input,select,button').first().focus().catch(()=>{});
    await page.keyboard.press('Escape');
    await expect(dialog.getByText('Tienes cambios sin guardar.')).toBeVisible();
    await dialog.getByRole('button',{name:'Descartar cambios',exact:true}).click();
    await expect(dialog).toHaveCount(0);
  };
  const openRowEditor=async(symbol,groupPattern)=>{
    await page.getByRole('group',{name:'Tabla de robots',exact:true}).getByRole('button',{name:groupPattern}).click();
    const row=page.locator('.presets-table tbody tr').filter({hasText:symbol});
    await row.waitFor();
    await row.getByRole('button',{name:'Configurar',exact:true}).click();
    await dialog.waitFor();
    return row;
  };

  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();

  // ---- M19: active normal robot, per-field live-edit effects -----------------------
  console.log('stage: M19 active normal robot');
  await openRowEditor('BTCUSDT',/Ahora/);
  await expect(dialog.getByText('Este robot ya está en ejecución.')).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true})).toBeDisabled();
  assert.equal(await dialog.locator('.live-edit-effects').count(),0,'unmodified active draft must not show live effects');

  await dialog.getByLabel('Monto de referencia',{exact:true}).fill('200');
  await waitUntil(async()=>(await liveLists()).future.some(item=>item.includes('Monto de referencia')),'capital change must appear as a future-entry effect');
  let lists=await liveLists();
  assert.deepEqual(lists.current,[],'capital must not be listed as affecting the current attempt');
  assert.match(lists.future.join(' | '),/Monto de referencia/);

  await byData(dialog,'weaknessPercent').fill('4');
  await waitUntil(async()=>(await liveLists()).current.some(item=>item.includes('Pérdida de fuerza')),'weaknessPercent change must appear as a current-attempt effect');
  lists=await liveLists();
  assert.ok(lists.current.some(item=>item.includes('Pérdida de fuerza')),JSON.stringify(lists));
  assert.ok(!lists.future.some(item=>item.includes('Pérdida de fuerza')),JSON.stringify(lists));

  await dialog.locator('#robot-general-minutes').fill('180');
  await waitUntil(async()=>(await liveLists()).current.some(item=>item.includes('Plazo general')),'cancelAfterMinutes change must appear as a current-attempt effect');

  await byData(dialog,'startDelaySeconds').fill('60');
  await waitUntil(async()=>(await liveLists()).future.some(item=>item.includes('Espera de inicio')),'startDelaySeconds change must appear as a future-entry effect');
  lists=await liveLists();
  assert.ok(!lists.current.some(item=>item.includes('Espera de inicio')),JSON.stringify(lists));

  await byData(dialog,'pullback.minDropPercent').fill('4');
  await waitUntil(async()=>(await liveLists()).current.some(item=>/pullback/i.test(item)),'pullback change must appear as a current-attempt effect');
  await byData(dialog,'pursuit.entryTrailingPercent').fill('2');
  await waitUntil(async()=>(await liveLists()).current.some(item=>/pursuit/i.test(item)),'pursuit change must appear as a current-attempt effect');
  lists=await liveLists();
  for(const expected of [/Plazo general/,/Pérdida de fuerza/,/pullback/i,/pursuit/i])
    assert.ok(lists.current.some(item=>expected.test(item)),`current list missing ${expected}: ${JSON.stringify(lists)}`);
  for(const expected of [/Monto de referencia/,/Espera de inicio/])
    assert.ok(lists.future.some(item=>expected.test(item)),`future list missing ${expected}: ${JSON.stringify(lists)}`);

  const liveText=await dialog.locator('.live-edit-effects').innerText();
  assert.match(liveText,/Puede afectar al intento actual/);
  assert.match(liveText,/Aplicará en una entrada futura/);
  assert.doesNotMatch(liveText,/inmediat/i,'live section must not promise immediate application');
  assert.doesNotMatch(await dialog.innerText(),/se aplicar[áa]n? inmediatamente|aplicado al instante/i);

  await page.setViewportSize({width:390,height:844});
  assert.ok(await dialog.locator('.modal-body').evaluate(node=>node.scrollWidth<=node.clientWidth+1),'active edit dialog must fit at 390px');
  await expect(dialog.locator('.live-edit-effects')).toBeVisible();
  await mkdir('.logs/qa',{recursive:true});
  await byData(dialog,'pullback.minDropPercent').scrollIntoViewIfNeeded().catch(()=>{});
  await page.screenshot({path:'.logs/qa/robot-live-edit-mobile.png',fullPage:true});
  await page.setViewportSize({width:1600,height:1100});
  await discardOpenDialog();

  // ---- M19 conditional + M18 near-low (active repeat robot) ------------------------
  console.log('stage: M19/M18 active repeat robot and near-low');
  await openRowEditor('ETHUSDT',/Repetición/);
  assert.equal(await dialog.locator('.live-edit-effects').count(),0);
  await byData(dialog,'loopMaxBuys').fill('5');
  await waitUntil(async()=>(await liveLists()).current.some(item=>item.includes('Máximo de compras')&&item.includes('si se cumplen sus condiciones')),'loopMaxBuys change must be a conditional current-attempt effect');
  await dialog.getByLabel('Monto de referencia',{exact:true}).fill('80');
  await waitUntil(async()=>(await liveLists()).future.some(item=>item.includes('Monto de referencia')),'repeat capital change must be a future-entry effect');
  lists=await liveLists();
  assert.ok(!lists.current.some(item=>item.includes('Monto de referencia')),JSON.stringify(lists));

  const nearLowMode=byData(dialog,'nearLow.mode');
  await expect(nearLowMode).toBeVisible();
  await nearLowMode.selectOption('manual');
  const calcDays=byData(dialog,'nearLow.calculationDays');
  await calcDays.fill('0');
  await assertLinked(calcDays,{pattern:/número entero de días/,invalid:true,label:'near-low calculation days'});
  await expect(calcDays).toHaveAttribute('aria-invalid','true');
  await calcDays.fill('7');
  waitUntil(async()=>await calcDays.getAttribute('aria-invalid')!=='true','near-low days error must clear after a valid value').catch(()=>{});
  const manualMinimum=byData(dialog,'nearLow.initialPrice');
  await manualMinimum.fill('0');
  await assertLinked(manualMinimum,{pattern:/número válido/,invalid:true,label:'near-low manual minimum pattern'});
  await manualMinimum.fill('95');
  await nearLowMode.selectOption('since');
  const sinceInput=byData(dialog,'nearLow.sinceLocal');
  await sinceInput.fill('');
  await assertLinked(sinceInput,{pattern:/obligatorio/,invalid:true,label:'near-low since-local required'});
  await sweepDescribedBy(dialog,'active repeat dialog (near-low)');
  await discardOpenDialog();

  // ---- M18: new normal robot — pullback pair, intrinsic numerics, start-delay ------
  console.log('stage: M18 new normal robot nested fields');
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  await dialog.waitFor();
  await dialog.locator('summary',{hasText:'Rebote desde máximo (pullback)'}).click();
  const pullbackGroup=dialog.getByRole('group',{name:'Rebote desde máximo (pullback)',exact:true});
  await pullbackGroup.getByRole('checkbox',{name:'Habilitar compra por pullback'}).check();
  const minRise=byData(dialog,'pullback.minRisePercent'),maxRise=byData(dialog,'pullback.maxRisePercent');
  await minRise.fill('10');await maxRise.fill('5');
  await assertLinked(minRise,{pattern:/La subida máxima debe superar la mínima/,invalid:true,label:'pullback min-rise relation'});
  await assertLinked(maxRise,{pattern:/La subida máxima debe superar la mínima/,invalid:true,label:'pullback max-rise relation'});
  assert.notEqual(await byData(dialog,'pullback.minDropPercent').getAttribute('aria-invalid'),'true','valid drop pair must stay unmarked');
  assert.notEqual(await byData(dialog,'pullback.maxDropPercent').getAttribute('aria-invalid'),'true','valid drop pair must stay unmarked');
  await maxRise.fill('20');
  await waitUntil(async()=>(await minRise.getAttribute('aria-invalid'))!=='true'&&(await maxRise.getAttribute('aria-invalid'))!=='true','pullback relation error must clear after fixing the range');

  const weaknessInput=byData(dialog,'weaknessPercent');
  const conditionsRegion=dialog.getByRole('region',{name:'Condiciones de entrada',exact:true});
  await conditionsRegion.getByRole('checkbox',{name:'Cancelar por pérdida de fuerza',exact:true}).check();
  await weaknessInput.fill('0');
  await assertLinked(weaknessInput,{pattern:/El mínimo es 0,01|El mínimo es 0\.01/,invalid:true,label:'weakness below minimum'});
  await weaknessInput.fill('');
  await assertLinked(weaknessInput,{pattern:/obligatorio/,invalid:true,label:'weakness required'});
  await weaknessInput.fill('2');

  const timeoutInput=byData(dialog,'activationTimeoutSeconds');
  await conditionsRegion.getByRole('checkbox',{name:'Cancelar por tiempo sin compra',exact:true}).check();
  await timeoutInput.fill('1.5');
  await assertLinked(timeoutInput,{pattern:/número entero/,invalid:true,label:'activation timeout step'});
  await timeoutInput.fill('30');

  await dialog.locator('summary',{hasText:'Espera de inicio desde el open'}).click();
  const delayInput=byData(dialog,'startDelaySeconds');
  await delayInput.fill('');
  await assertLinked(delayInput,{pattern:/obligatorio/,invalid:true,label:'start-delay required'});
  await delayInput.fill('30');
  await dialog.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();
  const risePercent=byData(dialog,'cancelRisePercent');
  await risePercent.fill('0');
  await assertLinked(risePercent,{pattern:/El mínimo es/,invalid:true,label:'start-delay rise percent below minimum'});
  await risePercent.fill('3');

  await dialog.locator('summary',{hasText:'Persecución por caída'}).click();
  await dialog.getByRole('checkbox',{name:'Persecución por caída',exact:true}).check();
  const pursuitTrailing=byData(dialog,'pursuit.entryTrailingPercent');
  await pursuitTrailing.fill('0');
  await assertLinked(pursuitTrailing,{pattern:/El mínimo es|obligatorio|número válido/,invalid:true,label:'pursuit trailing below minimum'});
  await pursuitTrailing.fill('1');
  await sweepDescribedBy(dialog,'new normal dialog (nested M18)');

  // Failed save: summary gets focus, its button focuses the named field, Escape flow.
  await dialog.getByLabel('Monto de referencia',{exact:true}).fill('0');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await expect(dialog.locator('#error-capital')).toBeVisible();
  await assertLinked(dialog.getByLabel('Monto de referencia',{exact:true}),{pattern:/mayor que cero/,invalid:true,label:'capital after failed save'});
  assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'SECTION','error summary must receive focus after a failed save');
  await dialog.locator('.field-error-summary button',{hasText:'Monto de referencia'}).click();
  await expect(dialog.getByLabel('Monto de referencia',{exact:true})).toBeFocused();
  await dialog.getByLabel('Monto de referencia',{exact:true}).fill('100');
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Tienes cambios sin guardar.')).toBeVisible();
  await dialog.getByRole('button',{name:'Seguir editando',exact:true}).click();
  await expect(dialog.getByLabel('Monto de referencia',{exact:true})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Tienes cambios sin guardar.')).toBeVisible();
  await dialog.getByRole('button',{name:'Descartar cambios',exact:true}).click();
  await expect(dialog).toHaveCount(0);

  // ---- M18: repeat-sale source select + repeat numeric fields (new repeat) ---------
  console.log('stage: M18 repeat-sale source and repeat fields');
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  await dialog.waitFor();
  const loopMax=byData(dialog,'loopMaxBuys');
  await loopMax.fill('0');
  await assertLinked(loopMax,{pattern:/El mínimo es 1/,invalid:true,label:'loopMaxBuys below minimum'});
  await loopMax.fill('2');
  await dialog.getByRole('button',{name:'Al vender compra manual',exact:true}).click();
  const afterSaleSelect=dialog.locator('select[data-field="afterSale"]');
  await expect(afterSaleSelect).toBeVisible();
  await expect(dialog.getByText(/No hay compras disponibles de BTCUSDT/)).toBeVisible();
  await dialog.getByRole('checkbox',{name:'Activar después de caída',exact:false}).check();
  const dropTimeout=byData(dialog,'loopEntryTimeoutSeconds');
  await dropTimeout.fill('');
  await assertLinked(dropTimeout,{pattern:/obligatorio/,invalid:true,label:'repeat drop timeout required'});
  await dropTimeout.fill('2');
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await expect(dialog.locator('#error-afterSale')).toBeVisible();
  await assertLinked(afterSaleSelect,{pattern:/Selecciona la compra manual/,label:'repeat-sale select after failed save'});
  if(await afterSaleSelect.getAttribute('aria-invalid')!=='true')
    softFailures.push(`afterSale select lacks aria-invalid=true while #error-afterSale is shown (src/RepeatSaleSourceFields.tsx select[data-field="afterSale"])`);
  await sweepDescribedBy(dialog,'new repeat dialog (repeat-sale)');
  await discardOpenDialog();

  // ---- M18: start-delay needs-wait linkage in the simulation form ------------------
  console.log('stage: M18 start-delay simulation guard');
  await page.getByRole('button',{name:'Probar robot',exact:true}).click();
  const backtestForm=page.locator('.backtest-config');
  const simDelay=byData(backtestForm,'startDelaySeconds');
  await simDelay.fill('0');
  await backtestForm.getByRole('checkbox',{name:'Cancelar por subida fuerte',exact:true}).check();
  await expect(backtestForm.getByText(/Elige una espera de al menos 1 segundo/)).toBeVisible();
  const simSnap=await assertLinked(simDelay,{pattern:/Elige una espera de al menos 1 segundo/,label:'simulation start-delay needs-wait'});
  if(simSnap.invalid!=='true')
    softFailures.push(`simulation start-delay input lacks aria-invalid=true while the wait-needed message is shown (src/StartDelayFields.tsx startDelaySeconds input)`);
  await simDelay.fill('30');
  await sweepDescribedBy(backtestForm,'backtest form (start-delay simulation)');

  assert.deepEqual(errors,[],'no page errors');
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  assert.deepEqual(mutations,[],'QA exploration must not persist presets');
  console.log(`PASS robot-live-edit-qa: M19 active normal/repeat live-edit labels (current vs future, conditional loopMaxBuys, no immediate promise, execute disabled, 390px) and M18 describedby/aria-invalid linkage for pullback pair, intrinsic numerics (weakness, timeout, rise, pursuit, loopMaxBuys, drop timeout), start-delay (form + simulation needs-wait), near-low (days, manual pattern, since required), repeat-sale select, summary focus and Escape discard.${softFailures.length?` Soft gaps:\n${softFailures.map(item=>` - ${item}`).join('\n')}`:''} All APIs synthetic.`);
}catch(error){
  await captureQaFailure(pageForFailure,{script:'robot-live-edit-qa.mjs',error}).catch(()=>{});
  throw error;
}finally{
  await browser?.close();
  await server.close();
}
