import { expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { extname, resolve, sep } from 'node:path';
import { Store } from '../server/store.ts';
import { Demo } from '../server/demo.ts';
import { Engine } from '../server/engine.ts';
import { ActivationQueue } from '../server/activation-queue.ts';
import { AfterSaleStarts } from '../server/after-sale.ts';
import { savePresetConfiguration } from '../server/preset-state.ts';
import { configSchema } from '../server/rules.ts';
import { removeStoppedTracking } from '../server/history.ts';
import { UnprotectedSpotReader } from '../server/unprotected-spot.ts';
import { stopProtectionProfileSchema } from '../shared/stop-protection.ts';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser } from './qa-server.mjs';

// Isolated: ephemeral loopback static server over QA_DIST + in-memory store and mocked API routes below.
const root=resolve(process.env.QA_DIST??'dist'), store=new Store(':memory:');
const gateway=new Demo(store), engine=new Engine(store,gateway);
const queue=new ActivationQueue(store,async()=>{throw new Error('No se procesa la cola durante la prueba de interfaz');});
const afterSales=new AfterSaleStarts(store,queue);
const unprotected=new UnprotectedSpotReader(()=>true,Date.now,()=>store.liveBots());
const symbol='SOLUSDT';
store.set('demo-price-'+symbol,'100');
const buy=await gateway.place({symbol,type:'MARKET',side:'BUY',quantity:'1',newClientOrderId:'browser-manual-buy'});
await gateway.inject(buy.clientOrderId,'filled');
const otherBuy=await gateway.place({symbol:'ETHUSDT',type:'MARKET',side:'BUY',quantity:'0.1',newClientOrderId:'browser-external-buy'});
await gateway.inject(otherBuy.clientOrderId,'filled');
const externalStop=await gateway.place({symbol:'ETHUSDT',type:'STOP_LOSS',side:'SELL',quantity:'0.0999',stopPrice:'2600',newClientOrderId:'browser-external-stop'});
const profiles=[], presets=[];
let review;
let sortingRow;
let partialFixtureRow;
let cancelledTierRow;
let partialNextManualStop=false;
let stalePosition;
let positionsGate=null,releasePositions=()=>{},positionsReached=false,manualStopPosts=0,pausePosts=0;
let holdingRefreshes=0;
let positionsJson='',positionsVersionSeq=0,positionsVersion='qa-positions-0';
let marketJson='',marketVersionSeq=0,marketVersion='qa-market-0';
// M03 partial variant: when armed, the Demo replacement order is filled halfway
// before the manual-stop POST returns it, modelling a partial execution on confirm.
const demoReplaceExit=gateway.replaceExit.bind(gateway);
gateway.replaceExit=async(previous,cancelId,params)=>{
  const result=await demoReplaceExit(previous,cancelId,params);
  if(!partialNextManualStop||!result.newOrderResponse)return result;
  partialNextManualStop=false;
  await gateway.inject(result.newOrderResponse.clientOrderId,'sell-partial');
  const partiallyFilled=await gateway.orderById(result.newOrderResponse.symbol,result.newOrderResponse.orderId);
  return partiallyFilled?{...result,newOrderResponse:partiallyFilled}:result;
};
const server=createServer(async(req,res)=>{
  const path=resolve(root,'.'+new URL(req.url,'http://127.0.0.1').pathname);
  if(path!==root&&!path.startsWith(root+sep)){res.writeHead(403).end();return;}
  try{
    res.setHeader('Content-Type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[extname(path)]??'text/html');
    res.end(await readFile(path===root?resolve(root,'index.html'):path));
  }catch{res.writeHead(404).end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const qaOrigin='http://127.0.0.1:'+server.address().port;
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  pageForFailure=page;
  page.setDefaultTimeout(12_000);
  const errors=[],rejected=[],unmocked=[];
  page.on('pageerror',error=>errors.push(error.message));
  await installQaExternalGuard(page,qaOrigin,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    const body=()=>request.postDataJSON();
    let data=[],headers;
    try{
      if(path==='/api/session')data={csrf:'fixture'};
      else if(path==='/api/settings')data={environment:'demo',profiles:[],stopProtectionProfiles:profiles,availableModes:{demo:true,testnet:false,real:false}};
      else if(path==='/api/dashboard')data={environment:'demo',available:'1000',usdtTotal:'1000',usdtLocked:'0',reserved:'0',invested:'0',openPnl:'0',openPnlPercent:'0',utilization:0,bots:store.bots()};
      else if(path==='/api/symbols')data=await gateway.symbols();
      else if(path.startsWith('/api/price/'))data={price:await gateway.ticker(path.split('/').pop())};
      else if(path==='/api/market-minimum/SOLUSDT'){
        const days=url.searchParams.get('days');
        assert.ok(days==='3'||days==='1');
        assert.equal(url.searchParams.get('environment'),'demo');
        data={price:days==='3'?'156.704004':'0.00000052'};
      }
      else if(path==='/api/presets/state')data={presets:[...(review?[review]:[]),...store.presets().map(preset=>({...preset,changes:{}}))]};
      else if(path==='/api/presets'&&method==='GET'&&url.searchParams.get('view')==='market'){
        const rows=[...(review?[review]:[]),...store.presets()].map(preset=>({id:preset.id,environment:preset.environment,revision:preset.revision,updatedAt:preset.updatedAt,config:{symbol:preset.config.symbol,loop:preset.config.loop},changes:preset.changes??{},marketOpeningTime:preset.marketOpeningTime,probability:preset.probability,probabilityError:preset.probabilityError,marketError:preset.marketError}));
        const json=JSON.stringify(rows);
        if(json!==marketJson){marketJson=json;marketVersion='qa-market-'+(++marketVersionSeq);}
        data=url.searchParams.get('since')===marketVersion?{version:marketVersion}:{version:marketVersion,presets:rows};
      }
      else if(path==='/api/presets'&&method==='POST'){
        const {id,preset}=body(),config=configSchema.parse(preset.config),now=new Date().toISOString();
        presets.push(config);data={...preset,id,config,createdAt:now,updatedAt:now};store.savePreset(data);
      }else if(path.startsWith('/api/presets/')&&method==='PUT'){
        const preset=store.preset(path.split('/').at(-1)),update=body();
        assert.equal(url.searchParams.get('manualSaleDraft'),'true');
        data=savePresetConfiguration(store,{...preset,...update,config:configSchema.parse(update.config),updatedAt:new Date().toISOString()},undefined,url.searchParams.get('waitingActivationId')??undefined);
      }
      else if(path.startsWith('/api/stop-protection/profiles/')&&method==='PUT'){data=stopProtectionProfileSchema.parse(body());profiles.push(data);}
      else if(path==='/api/stop-protection/choices')data=await engine.protectionChoices(url.searchParams.get('symbol'));
      else if(path==='/api/stop-protection/activity'){
        if(method==='PUT')store.protectionActivity.setStep(body().stepPercent);
        data=store.protectionActivity.snapshot();
      }
      else if(path==='/api/stop-protection/unprotected'){
        const refresh=url.searchParams.get('refresh')==='true';
        if(refresh)holdingRefreshes++;
        data=unprotected.snapshot(gateway,refresh);
      }
      else if(path==='/api/stop-protection/positions'&&method==='POST'){
        const input=body();
        data=await afterSales.protectAndArm(input.environment,input.symbol,input.repeatPresetId,()=>engine.addManualProtection({...input,profile:profiles.find(profile=>profile.id===input.profileId)}));
      }else if(path==='/api/stop-protection/positions'){
        const rows=[...store.liveBots().filter(bot=>bot.config.stopProtection),...(sortingRow?[sortingRow]:[]),...(partialFixtureRow?[partialFixtureRow]:[]),...(cancelledTierRow?[cancelledTierRow]:[]),...(stalePosition?[stalePosition]:[])];
        const hadStale=!!stalePosition;
        if(stalePosition)headers={'x-qa-stale-position':'true'};
        stalePosition=undefined;
        if(url.searchParams.get('view')==='versioned'){
          const json=JSON.stringify(rows);
          if(json!==positionsJson){positionsJson=json;positionsVersion='qa-positions-'+(++positionsVersionSeq);}
          data=!hadStale&&url.searchParams.get('since')===positionsVersion?{version:positionsVersion}:{version:positionsVersion,positions:rows};
        }else data=rows;
        if(positionsGate){const gate=positionsGate;positionsGate=null;positionsReached=true;await gate;}
      }else if(path.endsWith('/remove-tracking')&&method==='POST'){
        assert.deepEqual(body(),{acknowledgeLocalRemoval:true});
        const id=path.split('/').at(-2);
        await engine.exclusiveBot(id,async()=>{stalePosition=store.bot(id);removeStoppedTracking(store,id);});
        data={ok:true};
      }
      else if(path.endsWith('/pause')){pausePosts++;data=await engine.pauseProtection(path.split('/').at(-2));}
      else if(path.endsWith('/resume'))data=await engine.resumeProtection(path.split('/').at(-2),body());
      else if(path.endsWith('/manual-stop')&&method==='POST'){
        manualStopPosts++;
        data=await engine.setManualProtectionStop(path.split('/').at(-2),body());
      }
      else if(path.endsWith('/profile')&&method==='PUT'){
        data=await engine.setPositionProtectionProfile(path.split('/').at(-2),stopProtectionProfileSchema.parse(body()));
      }
      else if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
      else if(path==='/api/activation-operations')data=[];
      else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'development',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0},server:{responding:true,time:new Date().toISOString()},environments:[]};
      else if(path==='/api/settings/telegram')data={stepPercent:3,configured:false,chatId:''};
      else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
      else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
      else if(path==='/api/daily-pnl/manual')data=null;
      else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
      else if(path==='/api/security/passkeys')data={passkeys:[],recoveryCodesRemaining:0};
      else if(path==='/api/activations'&&method==='POST'){errors.push('Unexpected independent activation');throw new Error('Unexpected independent activation');}
      else if(!['/api/presets','/api/events','/api/activations','/api/diagnostics/client'].includes(path)){unmocked.push(`${method} ${path}`);throw new Error('Unexpected API '+path);}
      try{await route.fulfill({json:data,headers});}catch{/* Aborted late responses are discarded by the page. */}
    }catch(error){try{await route.fulfill({status:400,json:{error:error.message}});}catch{/* Aborted late responses are discarded by the page. */}}
  });
  await page.goto(qaOrigin);
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  const settings=page.locator('#stop-profiles');
  await expect(settings.getByRole('row')).toHaveCount(26);
  await settings.getByLabel('Nombre del perfil').fill('Normal');
  await settings.getByRole('checkbox',{name:'Tramo 1',exact:true}).check();
  await settings.getByRole('checkbox',{name:'Tramo 25',exact:true}).check();
  await settings.getByLabel('Tipo de venta del tramo 25').selectOption('trailing');
  await settings.getByLabel('Subida del tramo 25 (%)').fill('20');
  await settings.getByLabel('Trailing del tramo 25 (%)').fill('3');
  await settings.getByRole('button',{name:'Guardar perfil'}).click();
  await expect(page.getByRole('status').filter({hasText:'Perfil de tramos guardado'})).toBeVisible();
  await settings.getByRole('button',{name:'Duplicar perfil'}).click();
  await settings.getByLabel('Nombre del perfil').fill('Agresiva');
  await settings.getByLabel('Ganancia del stop del tramo 1 (%)').fill('0.5');
  await settings.getByRole('button',{name:'Guardar perfil'}).click();
  await expect(settings.getByLabel('Perfil guardado').locator('option')).toHaveCount(3);
  await page.setViewportSize({width:390,height:844});
  await settings.scrollIntoViewIfNeeded();
  await expect(settings.getByRole('region',{name:'Tramos de protección'})).toBeVisible();
  if(!await page.locator('.content').evaluate(element=>element.scrollWidth<=element.clientWidth+1))throw new Error('Profile table overflows mobile page');
  await page.setViewportSize({width:1440,height:1000});

  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const robotGroups=page.getByRole('group',{name:'Tabla de robots'});
  const firstGroup=robotGroups.getByRole('button').first();
  await expect(firstGroup).toHaveText(/Repetición/);
  await expect(firstGroup).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  const modal=page.getByRole('dialog');
  await modal.getByLabel('Par Spot USDT').fill('SOLUSDT');
  await modal.getByRole('checkbox',{name:'Exigir cercanía al mínimo antes de cada compra'}).check();
  await modal.getByLabel('Rango para buscar el mínimo').selectOption('manual');
  const days=modal.getByLabel('Días hacia atrás');
  const calculateMinimum=modal.getByRole('button',{name:'Calcular mínimo'});
  const initialMinimum=modal.getByLabel('Mínimo inicial (USDT)');
  await initialMinimum.fill('156,704');
  await days.fill('3');
  await calculateMinimum.click();
  await expect(initialMinimum).toHaveValue('156.70400');
  await days.fill('1');
  await calculateMinimum.click();
  await expect(initialMinimum).toHaveValue('0.00000052');
  await days.fill('3');
  await calculateMinimum.click();
  await expect(initialMinimum).toHaveValue('156.70400');
  await modal.getByRole('checkbox',{name:'Asegurar tramos',exact:true}).check();
  await modal.getByLabel('Perfil de tramos').selectOption({label:'Agresiva'});
  await modal.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await expect(modal).toHaveCount(0);
  if(presets[0]?.stopProtection?.name!=='Agresiva')throw new Error('Selected profile was not saved with the robot');
  assert.equal(presets[0]?.nearLow?.initialPrice,'156.70400');

  store.set('demo-price-'+symbol,'98');
  await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
  const holdings=page.getByRole('region',{name:'Saldos Spot sin tramos configurados'});
  const unprotectedRow=holdings.getByRole('row',{name:/SOLUSDT/});
  const externalRow=holdings.getByRole('row',{name:/ETHUSDT/});
  await expect(externalRow).toContainText('Stop activo',{timeout:12000});
  const firstOpeningRefreshes=holdingRefreshes;
  assert.ok(firstOpeningRefreshes>=1,'first opening must refresh holdings at least once');
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
  await expect.poll(()=>holdingRefreshes).toBeGreaterThan(firstOpeningRefreshes);
  await expect(externalRow).toContainText('Stop activo',{timeout:12000});
  await externalRow.getByRole('button',{name:'Agregar tramos',exact:true}).click();
  await expect(page.getByLabel('Protección inicial')).toHaveValue(String(externalStop.orderId));
  await page.getByRole('button',{name:'Cancelar',exact:true}).click();
  await unprotectedRow.getByRole('button',{name:'Agregar tramos',exact:true}).click({timeout:12000});
  await expect(page.getByLabel('Moneda Spot USDT')).toHaveValue('SOLUSDT');
  await expect(page.getByLabel('Compra ejecutada')).toHaveValue(String(buy.orderId));
  await expect(page.locator('.manual-purchase-preview')).toContainText('-2,00%');
  await page.getByLabel('Acción después de vender').selectOption('protect');
  await page.getByLabel('Definir stop fijo por').selectOption('percent');
  const stopPercent=page.getByLabel('Stop desde la compra (%)'),protect=page.getByRole('button',{name:'Agregar y proteger'});
  await stopPercent.fill('-1');await expect(protect).toBeDisabled();
  await expect(page.getByRole('alert').filter({hasText:'por debajo del precio actual'})).toContainText('por debajo del precio actual');
  await stopPercent.fill('-2');await expect(protect).toBeDisabled();
  await stopPercent.fill('-3');await expect(protect).toBeEnabled();
  await expect(page.locator('.manual-purchase-preview')).toContainText('97 USDT');
  await page.getByRole('button',{name:'Agregar y proteger'}).click();
  const table=page.getByRole('region',{name:'Posiciones con Asegurar tramos'});
  await expect(table.getByText('Stop 97 USDT')).toBeVisible();
  await expect(table.getByRole('columnheader',{name:'Valor de la posición (USDT)'})).toBeVisible();
  const valuation=table.locator('.position-valuation');
  await expect(valuation).toContainText('Invertido 100,00');
  await expect(valuation).toContainText('Valor actual —');
  const positionsY=(await table.boundingBox()).y;
  assert.ok(positionsY<(await page.getByRole('region',{name:'Robots esperando venta'}).boundingBox()).y);
  assert.ok(positionsY<(await page.getByRole('heading',{name:'Saldos Spot sin tramos configurados'}).boundingBox()).y);
  await expect(table.getByRole('cell',{name:/^-3,00%/})).toBeVisible();
  await expect(table.getByRole('button',{name:'Eliminar del seguimiento'})).toHaveCount(0);
  await expect(table.getByRole('cell',{name:'0',exact:true})).toBeVisible();
  await expect(table.getByText('Compra manual', {exact:false})).toBeVisible();
  // M03 variant: hold a positions snapshot, pause, then release the stale read.
  positionsReached=false;
  positionsGate=new Promise(resolve=>{releasePositions=resolve;});
  await expect.poll(()=>positionsReached,{timeout:5000}).toBe(true);
  await table.getByRole('button',{name:'Pausar seguimiento'}).click();
  await expect(table.getByRole('button',{name:'Retomar seguimiento'})).toBeVisible();
  assert.equal(pausePosts,1,'one pause write per click');
  releasePositions();
  await page.waitForTimeout(1500);
  await expect(table.getByRole('button',{name:'Retomar seguimiento'})).toBeVisible('stale snapshot must not undo the pause');
  await table.getByRole('button',{name:'Retomar seguimiento'}).click();
  await page.getByRole('button',{name:'Consultar esta moneda'}).click();
  await expect(page.getByLabel('Protección inicial')).toHaveValue(String(store.liveBots()[0].exitOrder.orderId));
  await page.getByRole('button',{name:'Confirmar seguimiento'}).click();
  await expect(table.getByRole('button',{name:'Pausar seguimiento'})).toBeVisible();
  store.set('demo-price-'+symbol,'101.2');
  engine.pollStopProtection();
  await expect(table.getByText('Stop 100,4 USDT')).toBeVisible();
  await expect(valuation).toContainText('Valor actual 101,10');
  await expect(table.getByText('Tramo 1 confirmado')).toBeVisible();
  const stopCell=table.locator('.position-stop-level');
  await expect(stopCell).toContainText('+0,40%');
  await expect(stopCell).toContainText('Margen');
  // M03: hold the next positions snapshot (old stop) while a manual-stop edit
  // confirms a new one; the stale response must never bring the old stop back.
  positionsGate=new Promise(resolve=>{releasePositions=resolve;});
  await expect.poll(()=>positionsReached,{timeout:5000}).toBe(true);
  const editStop=stopCell.getByRole('button',{name:'Editar stop de SOLUSDT',exact:true});
  const stopEditor=page.getByRole('dialog',{name:/Editar protección · SOLUSDT/});
  await editStop.click();
  await expect(stopEditor.getByLabel('Tipo de protección')).toHaveValue('stop');
  await stopEditor.getByLabel('Tipo de protección').selectOption('trailing');
  await stopEditor.getByLabel('Caída desde el máximo (%)').fill('1,5');
  await stopEditor.getByRole('button',{name:'Confirmar cambio'}).click();
  await expect(stopCell).toContainText('Trailing SELL 1,5%');
  assert.equal(manualStopPosts,1,'one manual-stop write per confirm click');
  releasePositions();
  await page.waitForTimeout(1500);
  await expect(stopCell).toContainText('Trailing SELL 1,5%','stale positions snapshot must not undo the confirmed stop');
  await expect(stopCell).not.toContainText('+0,40%');
  await editStop.click();
  await expect(stopEditor.getByLabel('Tipo de protección')).toHaveValue('trailing');
  await expect(stopEditor.getByLabel('Caída desde el máximo (%)')).toHaveValue('1.5');
  await stopEditor.getByLabel('Tipo de protección').selectOption('stop');
  await stopEditor.getByLabel('Stop desde compra (%)').fill('0,1');
  await stopEditor.getByRole('button',{name:'Confirmar cambio'}).click();
  await expect(stopCell).toContainText('+0,10%');
  await expect(table.getByRole('cell',{name:/^Personalizado/})).toBeVisible();
  // M03 variant: cancelling the stop editor sends no write and keeps the stop.
  await editStop.click();
  await expect(stopEditor.getByLabel('Tipo de protección')).toHaveValue('stop');
  await stopEditor.getByLabel('Tipo de protección').selectOption('trailing');
  await stopEditor.getByLabel('Caída desde el máximo (%)').fill('2,5');
  await stopEditor.getByRole('button',{name:'Cancelar',exact:true}).click();
  await expect(stopEditor).toHaveCount(0);
  await expect(stopCell).toContainText('+0,10%');
  assert.equal(manualStopPosts,2,'cancelled edits must not write');
  const nextTier=table.locator('.position-next-tier');
  await expect(nextTier).toContainText('Tramo 25 al subir +20%');
  await expect(nextTier).toContainText('Trailing 3% desde máximo');
  const retainedOrder=store.liveBots()[0].exitOrder.orderId;
  await nextTier.getByRole('button',{name:'Ver y editar tramos de SOLUSDT'}).click();
  const profileDialog=page.getByRole('dialog',{name:'Tramos de SOLUSDT'});
  await expect(profileDialog.getByLabel('Subida del tramo 1 (%)')).toBeDisabled();
  await profileDialog.getByLabel('Subida del tramo 25 (%)').fill('22');
  await profileDialog.getByRole('button',{name:'Guardar tramos'}).click();
  await expect(profileDialog).toHaveCount(0);
  await expect(nextTier).toContainText('Tramo 25 al subir +22%');
  assert.equal(store.liveBots()[0].exitOrder.orderId,retainedOrder);
  assert.equal(profiles[0].tiers[24].rise,20);
  const position=store.liveBots()[0];
  sortingRow={...position,id:'sorting-fixture',config:{...position.config,symbol:'BTCUSDT'},price:'110',stopProtection:{reached:-1,applied:-1,fallback:false}};
  const rows=table.getByRole('row');
  await expect(rows.nth(1)).toContainText('BTCUSDT');
  const percent=table.getByRole('columnheader',{name:'P/L (%)',exact:true});
  const usdt=table.getByRole('columnheader',{name:'P/L (USDT)',exact:true});
  const headers=await table.getByRole('columnheader').allTextContents();
  assert.deepEqual(headers.slice(1,4),['P/L (%)','P/L (USDT)','Stop desde compra (%)']);
  await percent.getByRole('button').click();
  await expect(percent).toHaveAttribute('aria-sort','descending');
  await expect(rows.nth(1)).toContainText('BTCUSDT');
  sortingRow.price='90';
  await expect(rows.nth(1).locator('.negative').first()).toBeVisible();
  await expect(rows.nth(1)).toContainText('BTCUSDT');
  await usdt.getByRole('button').click();
  await expect(usdt).toHaveAttribute('aria-sort','descending');
  await expect(rows.nth(1)).toContainText('SOLUSDT');
  await usdt.getByRole('button').click();
  await expect(usdt).toHaveAttribute('aria-sort','ascending');
  await expect(rows.nth(1)).toContainText('BTCUSDT');
  const tier=table.getByRole('columnheader',{name:'Máximo observado',exact:true});
  await tier.getByRole('button').click();
  await expect(tier).toHaveAttribute('aria-sort','descending');
  await expect(rows.nth(1).getByRole('cell',{name:/^Personalizado/})).toBeVisible();
  await tier.getByRole('button').click();
  await expect(tier).toHaveAttribute('aria-sort','ascending');
  await expect(rows.nth(1).getByRole('cell',{name:'0',exact:true})).toBeVisible();
  sortingRow={
    ...sortingRow,averageBuyPrice:'0.00263',externalExit:false,
    exitOrder:{...sortingRow.exitOrder,stopPrice:'0.00265'},
    stopProtection:{reached:0,applied:0,fallback:false},
  };
  const roundedStop=rows.filter({hasText:'BTCUSDT'}).locator('.position-stop-level');
  await expect(roundedStop).toContainText('+0,76%');
  await expect(roundedStop).toContainText('Objetivo del tramo +0,4%');
  sortingRow=undefined;
  await engine.pauseProtection(position.id);
  await gateway.cancel(position.config.symbol,position.exitClientId);
  await engine.reconcile();
  const stopped=store.bot(position.id);
  review={id:position.id,environment:'demo',config:position.config,sortOrder:1,changes:{},
    activeRun:stopped,latestRun:stopped,createdAt:position.createdAt,updatedAt:stopped.updatedAt,canPlay:false};
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const incidents=page.getByRole('region',{name:'Robots con incidencias'});
  await expect(incidents.getByText('Salida por revisar',{exact:true})).toBeVisible();
  await expect(incidents.getByRole('button',{name:'Ocultar todos los avisos'})).toBeDisabled();
  await incidents.getByRole('button',{name:'Revisar y volver a proteger'}).click();
  await expect(page.getByRole('heading',{name:'Revisar y proteger SOLUSDT'})).toBeVisible();
  const remove=table.getByRole('button',{name:'Eliminar del seguimiento'});
  await remove.click();
  await table.getByRole('button',{name:'Volver',exact:true}).click();
  assert.equal(store.trackingRemoved(stopped.id),false);
  positionsReached=false;
  positionsGate=new Promise(resolve=>{releasePositions=resolve;});
  await expect.poll(()=>positionsReached,{timeout:5000}).toBe(true);
  await remove.click();
  const nextRead=page.waitForResponse(response=>response.headers()['x-qa-stale-position']==='true');
  await table.getByRole('button',{name:'Sí, eliminar seguimiento'}).click();
  await expect(page.getByRole('status').filter({hasText:'Seguimiento de SOLUSDT eliminado.'})).toBeVisible();
  await nextRead;
  releasePositions();
  await page.waitForTimeout(1500);
  await expect(table).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Revisar y proteger SOLUSDT'})).toHaveCount(0);
  assert.equal(store.trackingRemoved(stopped.id),true);
  assert.equal((await gateway.orderById(symbol,stopped.exitOrder.orderId)).status,'CANCELED');
  const existingStop=await gateway.place({symbol,type:'STOP_LOSS',side:'SELL',quantity:'1',stopPrice:'97',newClientOrderId:'browser-archived-existing-stop'});
  await page.getByRole('button',{name:'Agregar compra manual',exact:true}).click();
  await page.getByLabel('Moneda Spot USDT').fill(symbol);
  await page.getByRole('button',{name:'Consultar esta moneda'}).click();
  const purchase=page.getByLabel('Compra ejecutada');
  await expect(purchase).toHaveValue(String(buy.orderId));
  await expect(purchase.locator('option:checked')).toContainText('Seguimiento archivado');
  await page.getByLabel('Acción después de vender').selectOption('protect');
  await page.getByLabel('Protección inicial').selectOption(String(existingStop.orderId));
  await expect(page.getByText(/0,001 unidades de tu saldo adicional/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Agregar y seguir tramos'})).toBeDisabled();
  await page.getByLabel('Aceptar la cantidad del stop existente').check();
  await page.getByRole('button',{name:'Agregar y seguir tramos'}).click();
  await expect(table.getByText('Stop 97 USDT')).toBeVisible();
  const reincorporated=store.liveBots()[0];
  assert.equal(reincorporated.restoredTrackingFrom,stopped.id);
  assert.equal(reincorporated.exitOrder.orderId,existingStop.orderId);
  assert.equal(reincorporated.exitOrder.origQty,'1');
  assert.equal(reincorporated.manualProtectionAllocation.extraQty,'0.001');
  assert.equal((await gateway.orderById(symbol,existingStop.orderId)).status,'NEW');
  assert.equal(store.trackingRemoved(stopped.id),true);
  assert.equal((await gateway.openOrders(symbol)).length,1);
  await externalRow.getByRole('button',{name:'Agregar tramos',exact:true}).click();
  await expect(page.getByLabel('Protección inicial')).toHaveValue(String(externalStop.orderId));
  await page.getByLabel('Acción después de vender').selectOption('protect');
  await page.getByRole('button',{name:'Agregar y seguir tramos'}).click();
  await expect(table.getByRole('row',{name:/ETHUSDT/})).toBeVisible();
  assert.deepEqual((await gateway.openOrders('ETHUSDT')).map(order=>order.orderId),[externalStop.orderId]);
  const solRow=table.getByRole('row',{name:/SOLUSDT/});
  await solRow.getByRole('button',{name:'Pausar seguimiento',exact:true}).click();
  await solRow.getByRole('button',{name:'Eliminar del seguimiento'}).click();
  await solRow.getByRole('button',{name:'Sí, eliminar seguimiento'}).click();
  await expect(solRow).toHaveCount(0);
  assert.deepEqual((await gateway.openOrders(symbol)).map(order=>order.orderId),[reincorporated.exitOrder.orderId]);
  await page.getByRole('button',{name:'Agregar compra manual',exact:true}).click();
  await page.getByLabel('Moneda Spot USDT').fill(symbol);
  await page.getByRole('button',{name:'Consultar esta moneda'}).click();
  await expect(page.getByLabel('Protección inicial')).toHaveValue(String(reincorporated.exitOrder.orderId));
  await page.getByLabel('Acción después de vender').selectOption('protect');
  await page.getByRole('button',{name:'Agregar y seguir tramos'}).click();
  await expect(solRow.getByText('Stop 97 USDT')).toBeVisible();
  assert.deepEqual((await gateway.openOrders(symbol)).map(order=>order.orderId),[reincorporated.exitOrder.orderId]);
  const btcBuy=await gateway.place({symbol:'BTCUSDT',type:'MARKET',side:'BUY',quantity:'0.001',newClientOrderId:'browser-repeat-source'});
  await gateway.inject(btcBuy.clientOrderId,'filled');
  const btcOld=await gateway.place({symbol:'BTCUSDT',type:'STOP_LOSS',side:'SELL',quantity:'0.00099',stopPrice:'62000',newClientOrderId:'browser-replace-source-stop'});
  await page.getByRole('button',{name:'Agregar compra manual',exact:true}).click();
  await page.getByLabel('Moneda Spot USDT').fill('BTCUSDT');
  await page.getByRole('button',{name:'Consultar esta moneda'}).click();
  await page.getByLabel('Protección inicial').selectOption('replace:'+btcOld.orderId);
  await page.getByLabel('Precio del stop inicial (USDT)').fill('63000');
  await page.getByLabel('Acción después de vender').selectOption('repeat');
  await page.getByRole('button',{name:'Crear robot para BTCUSDT'}).click();
  const repeatDialog=page.getByRole('dialog');
  await expect(repeatDialog.getByLabel('Par Spot USDT')).toBeDisabled();
  await expect(repeatDialog.getByLabel('Prueba o compra real')).toBeDisabled();
  await expect(repeatDialog.getByRole('button',{name:'Guardar y ejecutar'})).toHaveCount(0);
  await expect(repeatDialog.getByRole('button',{name:'Ahora',exact:true})).toHaveCount(0);
  await repeatDialog.getByRole('button',{name:'Guardar y seleccionar'}).click();
  await expect(repeatDialog).toHaveCount(0);
  const created=store.presets().find(preset=>preset.config.symbol==='BTCUSDT');
  assert.ok(created);
  const repeatChoice=page.getByLabel('Robot de repetición que quedará esperando');
  await expect(repeatChoice).toHaveValue(created.id);
  assert.equal(queue.list().length,0);
  await page.getByRole('button',{name:'Editar robot seleccionado'}).click();
  await repeatDialog.getByLabel('Monto de referencia').fill('73');
  await repeatDialog.getByRole('button',{name:'Guardar y seleccionar'}).click();
  await expect(repeatChoice.locator('option:checked')).toContainText('73 USDT');
  await expect(page.getByLabel('Compra ejecutada')).toHaveValue(String(btcBuy.orderId));
  await expect(page.getByLabel('Precio del stop inicial (USDT)')).toHaveValue('63000');
  await page.getByRole('button',{name:'Proteger y activar espera de repetición'}).click();
  await expect(page.getByRole('status').filter({hasText:'ACTIVO EN ESPERA'})).toBeVisible();
  const waiting=store.preset(created.id);
  assert.equal(waiting.afterSale.config.capital,73);
  assert.equal(waiting.afterSale.config.scheduledLocal,undefined);
  const btcRow=table.getByRole('row',{name:/BTCUSDT/});
  await expect(btcRow.getByRole('button',{name:'Cancelar inicio tras venta'})).toBeVisible();
  await btcRow.getByRole('button',{name:'Editar robot en espera'}).click();
  await expect(repeatDialog.getByRole('button',{name:'Guardar y ejecutar'})).toHaveCount(0);
  await repeatDialog.getByLabel('Monto de referencia').fill('81');
  await repeatDialog.getByRole('button',{name:'Guardar cambios'}).click();
  await expect(repeatDialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({hasText:'Sigue esperando la venta completa'})).toBeVisible();
  const updatedWait=store.preset(created.id).afterSale;
  assert.equal(updatedWait.activationId,waiting.afterSale.activationId);
  assert.equal(updatedWait.positionId,waiting.afterSale.positionId);
  assert.equal(updatedWait.config.capital,81);
  afterSales.tick();
  assert.equal(queue.list().length,0);
  const protectedBtc=store.bot(waiting.afterSale.positionId);
  assert.equal(protectedBtc.exitOrder.stopPrice,'63000');
  assert.equal((await gateway.orderById('BTCUSDT',btcOld.orderId)).status,'CANCELED');
  const activity=page.getByRole('region',{name:'Historial de tramos'});
  await expect(page.getByLabel('Avisar cada (%)')).toHaveValue('5');
  await page.locator('.topbar-more').evaluate(element=>{if(element instanceof HTMLDetailsElement)element.open=true;});
  await page.getByLabel('Avisar cada (%)').fill('2,5');
  await page.getByRole('button',{name:'Guardar porcentaje'}).click();
  await expect.poll(()=>store.protectionActivity.snapshot().stepPercent).toBe(2.5);
  await page.locator('.topbar-more').evaluate(element=>{if(element instanceof HTMLDetailsElement)element.open=true;});
  await page.getByRole('button',{name:'Activar sonido'}).click();
  await expect(page.getByRole('button',{name:'Sonido activado'})).toHaveAttribute('aria-pressed','true');
  await gateway.inject(protectedBtc.exitClientId,'sell');
  await engine.reconcile();
  const stopAlert=activity.getByRole('row').filter({hasText:'Stop loss ejecutado'}).filter({hasText:'BTCUSDT'});
  await expect(stopAlert).toContainText('#'+protectedBtc.exitOrder.orderId);
  await expect(stopAlert.locator('td').last()).toContainText('USDT');
  await expect(page.getByRole('status').filter({hasText:'BTCUSDT · Venta de protección ejecutada'})).toBeVisible();
  afterSales.tick();
  assert.equal(queue.list().length,1);
  // M03 variant (partial sale): hold a pre-edit positions snapshot (gate) during
  // the stop edit; the POST confirms the replacement order already partially
  // filled (armed just above). The stale snapshot must not restore the old stop.
  const solBeforePartial=store.liveBots().find(bot=>bot.config.symbol==='SOLUSDT'&&bot.exitOrder?.orderId===reincorporated.exitOrder.orderId);
  assert.ok(solBeforePartial,'live SOL position required for the M03 partial variant');
  const manualStopPostsBeforePartial=manualStopPosts;
  const solRowForPartial=table.getByRole('row',{name:/SOLUSDT/});
  const partialStopCell=solRowForPartial.locator('.position-stop-level');
  const solProtectionCell=solRowForPartial.getByRole('cell').nth(7);
  positionsReached=false;
  positionsGate=new Promise(resolve=>{releasePositions=resolve;});
  await expect.poll(()=>positionsReached,{timeout:5000}).toBe(true);
  partialNextManualStop=true;
  await partialStopCell.getByRole('button',{name:'Editar stop de SOLUSDT',exact:true}).click();
  const partialEditor=page.getByRole('dialog',{name:/Editar protección · SOLUSDT/});
  await expect(partialEditor.getByLabel('Tipo de protección')).toHaveValue('stop');
  await partialEditor.getByLabel('Tipo de protección').selectOption('trailing');
  await partialEditor.getByLabel('Caída desde el máximo (%)').fill('1,5');
  await partialEditor.getByRole('button',{name:'Confirmar cambio'}).click();
  await expect(partialStopCell).toContainText('Trailing SELL 1,5%');
  assert.equal(manualStopPosts,manualStopPostsBeforePartial+1,'one manual-stop write for the partial variant');
  const solAfterPartial=store.liveBots().find(bot=>bot.config.symbol==='SOLUSDT'&&bot.exitOrder?.orderId!==solBeforePartial.exitOrder.orderId&&bot.exitOrder?.status==='PARTIALLY_FILLED');
  assert.ok(solAfterPartial,'manual-stop POST must confirm the partially filled replacement order');
  assert.equal(solAfterPartial.exitOrder.origQty,'1');
  assert.equal(solAfterPartial.exitOrder.executedQty,'0.5');
  assert.equal((await gateway.orderById(symbol,solAfterPartial.exitOrder.orderId)).status,'PARTIALLY_FILLED');
  assert.equal((await gateway.orderById(symbol,solAfterPartial.exitOrder.orderId)).executedQty,'0.5');
  await expect(solProtectionCell).toContainText(/Cantidad 0,5/);
  await expect(solProtectionCell).toContainText('#'+solAfterPartial.exitOrder.orderId);
  await expect(page.getByRole('status').filter({hasText:'Stop personalizado de SOLUSDT confirmado'})).toBeVisible();
  releasePositions();
  await page.waitForTimeout(1500);
  await expect(partialStopCell).toContainText('Trailing SELL 1,5%','stale snapshot must not undo the partially filled stop');
  await expect(solProtectionCell).not.toContainText('Stop 97 USDT');
  await expect(solProtectionCell).toContainText(/Cantidad 0,5/,'stale snapshot must not restore the pre-edit quantity');
  await expect(solRowForPartial).toContainText('En seguimiento');
  // M22: exact remaining quantity on a partially filled order (0,3 - 0,1 = 0,2)
  // and a reached tier whose exit was cancelled must never read as protected now.
  const partialSource=solAfterPartial;
  partialFixtureRow={
    ...partialSource,id:'m22-partial-fixture',
    config:{...partialSource.config,symbol:'BNBUSDT'},
    price:'600',externalExit:false,manualSaleWatch:false,userStopRequested:false,
    exitClientId:'m22-partial-fixture-exit',
    exitParams:{type:'STOP_LOSS',quantity:'0.3',stopPrice:'590',newClientOrderId:'m22-partial-fixture-exit'},
    exitOrder:{...partialSource.exitOrder,orderId:990001,clientOrderId:'m22-partial-fixture-exit',symbol:'BNBUSDT',status:'PARTIALLY_FILLED',origQty:'0.3',executedQty:'0.1',stopPrice:'590',trailingDelta:undefined},
    stopProtection:{reached:0,applied:0,fallback:false},
  };
  cancelledTierRow={
    ...partialSource,id:'m22-cancelled-tier-fixture',
    config:{...partialSource.config,symbol:'XRPUSDT'},
    price:'2',externalExit:false,manualSaleWatch:false,userStopRequested:false,
    exitClientId:'m22-cancelled-tier-exit',
    exitParams:{type:'STOP_LOSS',quantity:'0.3',stopPrice:'1.9',newClientOrderId:'m22-cancelled-tier-exit'},
    exitOrder:{...partialSource.exitOrder,orderId:990002,clientOrderId:'m22-cancelled-tier-exit',symbol:'XRPUSDT',status:'CANCELED',origQty:'0.3',executedQty:'0',stopPrice:'1.9',trailingDelta:undefined},
    stopProtection:{reached:0,applied:0,fallback:false},
  };
  const partialFixtureProtectionCell=table.getByRole('row',{name:/BNBUSDT/}).getByRole('cell').nth(7);
  await expect(partialFixtureProtectionCell).toContainText(/Cantidad 0,2/);
  await expect(partialFixtureProtectionCell).toContainText('#990001');
  await expect(partialFixtureProtectionCell).toContainText('Tramo 1 confirmado');
  const cancelledTierRowLocator=table.getByRole('row',{name:/XRPUSDT/});
  const cancelledTierProtectionCell=cancelledTierRowLocator.getByRole('cell').nth(7);
  await expect(cancelledTierProtectionCell).toContainText('Tramo 1 confirmado antes');
  await expect(cancelledTierProtectionCell).toContainText('Cobertura actual incierta');
  await expect(cancelledTierProtectionCell).not.toContainText('Stop 1,9 USDT');
  assert.doesNotMatch((await cancelledTierProtectionCell.textContent())??'',/Tramo 1 confirmado(?! antes)/,'cancelled tier must not be announced as currently protected');
  await expect(cancelledTierRowLocator).toContainText('Salida por revisar');
  await expect(cancelledTierRowLocator).not.toContainText('En seguimiento');
  partialFixtureRow=undefined;
  cancelledTierRow=undefined;
  await expect(table.getByRole('row',{name:/BNBUSDT/})).toHaveCount(0);
  await expect(table.getByRole('row',{name:/XRPUSDT/})).toHaveCount(0);
  if(errors.length)throw new Error(errors.join('\n'));
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  console.log('PASS: manual protection, archived tracking and linking an active stop from the holdings list. All API calls isolated.');
}catch(error){await captureQaFailure(pageForFailure,{script:'stop-protection-qa.mjs',error}).catch(()=>{});throw error;}finally{
  await browser?.close();
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  store.db.close();
}
