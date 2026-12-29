import assert from 'node:assert/strict';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';
import { baseDashboard, captureQaFailure, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

const conflictPayload={code:'PRESET_CONFLICT',error:'La configuración del robot cambió mientras se editaba. Recarga el robot e inténtalo de nuevo.'};
const waitFor=async(check,message,timeout=6000)=>{
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,40));}
  throw new Error(message);
};
const configFor=(symbol,overrides={})=>configSchema.parse({
  symbol,capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,...overrides,
});

const server=await startQaStaticServer();
const browser=await launchQaBrowser();
let pageForFailure;
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  pageForFailure=page;
  page.setDefaultTimeout(10000);
  const errors=[],mutations=[],putRequests=[],postPresetBodies=[],unexpected=[];
  let presets=[],failPlay=false,portfolioHits=0,positions=[],lastPutConflictAt=0;
  let putGate,onPutReached;
  let positionsJson='',positionsVersionSeq=0,positionsVersion='qa-positions-0';
  let marketJson='',marketVersionSeq=0,marketVersion='qa-market-0';
  const receipts=new Map();
  const backtestResult={
    symbol:'ETHUSDT',dateFrom:'2026-12-01',dateTo:'2026-12-01',startTime:'10:30:00',endTime:'10:40:00',includeWeekends:false,precision:'1m',
    points:[{time:Date.parse('2026-12-01T13:30:00Z'),open:100,high:101,low:99,close:100.5},{time:Date.parse('2026-12-01T13:40:00Z'),open:100.5,high:102,low:100,close:101}],
    days:[{date:'2026-12-01',status:'no-entry',pnlPercent:0,trades:[],events:[]}],
    summary:{days:1,daysWithEntry:0,completedTrades:0,openTrades:0,wins:0,losses:0,winRate:0,averageDailyPnlPercent:0,averageTradePnlPercent:0,totalPnlPercent:0,compoundedPnlPercent:0,averageMaxGainPercent:0,averageMaxDrawdownPercent:0},
    requestedDays:1,missingDates:[],source:'Prueba QA aislada',assumptions:['Datos ficticios'],
  };
  const mutationCount=(path,method)=>mutations.filter(item=>item.path===path&&(!method||item.method===method)).length;
  const findPreset=id=>presets.find(p=>p.id===id);
  const conflict=route=>route.fulfill({status:409,json:conflictPayload});
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(server.url).origin){if(url.hostname==='fonts.googleapis.com'||url.hostname==='fonts.gstatic.com')return route.fulfill({status:200,contentType:'text/css',body:''});unexpected.push(`${method} ${url.origin}${path}`);return route.abort();}
    if(!path.startsWith('/api/')){return route.continue();}
    if(path.startsWith('/api/portfolio')){portfolioHits++;return route.fulfill({status:410,json:{error:'Retired'}});}
    if(path==='/api/session')return route.fulfill({json:{csrf:'qa-csrf-token'}});
    if(path==='/api/emergency')return route.fulfill({json:{paused:false,openEntries:0,queuedActivations:0}});
    if(path==='/api/diagnostics/client')return route.fulfill({status:204});
    let data=[];
    if(method!=='GET'){
      const body=route.request().postDataJSON();
      mutations.push({path,method,body});
      if(path==='/api/presets'&&method==='POST'){
        const {id,preset}=body;postPresetBodies.push(preset);configSchema.parse(preset.config);assert(!presets.some(p=>p.id===id));
        assert.equal(Object.prototype.hasOwnProperty.call(preset,'revision'),false,'POST never sends an existing revision');
        const saved={...preset,id,revision:0,changes:{},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
        presets.push(saved);data=saved;
      }else if(path==='/api/activations'&&method==='POST'){
        const receipt=body.operationId?{
          version:1,operationId:body.operationId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
          rows:body.ids.map(id=>{
            const preset=presets.find(p=>p.id===id);
            return failPlay
              ?{presetId:id,symbol:preset?.config.symbol??'BTCUSDT',environment:preset?.environment??'demo',activationId:'act-'+id,state:'rejected',reason:'No hay conexión para activar'}
              :{presetId:id,symbol:preset?.config.symbol??'BTCUSDT',environment:preset?.environment??'demo',activationId:'act-'+id,state:'queued'};
          }),
          jobs:[],
        }:undefined;
        if(receipt)receipts.set(receipt.operationId,receipt);
        data=receipt??[];
      }else if(path.startsWith('/api/presets/')&&method==='PUT'){
        const preset=body;configSchema.parse(preset.config);const id=path.split('/').at(-1);
        const existing=findPreset(id);assert(existing);
        if(!Number.isInteger(preset.revision)||preset.revision<0)return route.fulfill({status:400,json:{code:'PRESET_REVISION_REQUIRED',error:'Falta la revisión de la configuración del robot. Recarga el robot e inténtalo de nuevo.'}});
        putRequests.push({id,path,query:url.search,revision:preset.revision,body:preset});
        if(preset.revision!==(existing.revision??0)){lastPutConflictAt=Date.now();return conflict(route);}
        if(putGate){onPutReached?.();await putGate;}
        const fresh=findPreset(id);
        if(preset.revision!==(fresh?.revision??0)){lastPutConflictAt=Date.now();return conflict(route);}
        const saved={...fresh,...preset,revision:(fresh.revision??0)+1,updatedAt:new Date().toISOString()};
        if(fresh.afterSale)saved.afterSale={...fresh.afterSale,config:{...structuredClone(preset.config),scheduledLocal:undefined}};
        presets=presets.map(p=>p.id===id?saved:p);data=saved;
      }else if(path==='/api/backtest'&&method==='POST'){
        data={...backtestResult,startTime:body.startTime,endTime:body.endTime,dateFrom:body.dateFrom,dateTo:body.dateTo};
      }else assert.fail(`Unexpected mutation ${method} ${path}`);
    }else if(path==='/api/settings')data={environment:'demo',availableModes:{demo:true,testnet:true,real:false},profiles:[],stopProtectionProfiles:[]};
    else if(path==='/api/dashboard')data=baseDashboard();
    else if(path==='/api/presets/state')data={version:`v-${presets.length}-${presets.reduce((sum,p)=>sum+(p.revision??0),0)}`,presets};
    else if(path==='/api/presets'&&url.searchParams.get('view')==='market'){
      const rows=presets.map(preset=>({id:preset.id,environment:preset.environment,revision:preset.revision,updatedAt:preset.updatedAt,config:{symbol:preset.config.symbol,loop:preset.config.loop},changes:preset.changes??{},marketOpeningTime:preset.marketOpeningTime,probability:preset.probability,probabilityError:preset.probabilityError,marketError:preset.marketError}));
      const json=JSON.stringify(rows);
      if(json!==marketJson){marketJson=json;marketVersion='qa-market-'+(++marketVersionSeq);}
      data=url.searchParams.get('since')===marketVersion?{version:marketVersion}:{version:marketVersion,presets:rows};
    }
    else if(path==='/api/presets')data=presets;
    else if(path.startsWith('/api/activation-operations/')){
      const id=decodeURIComponent(path.split('/')[3]??'');
      if(!receipts.has(id))return route.fulfill({status:404,json:{code:'ACTIVATION_OPERATION_NOT_FOUND',error:'Not found'}});
      return route.fulfill({json:receipts.get(id)});
    }
    else if(path==='/api/activations'||path==='/api/activation-operations')data=[];
    else if(path==='/api/stop-protection/positions'&&url.searchParams.get('view')==='versioned'){
      const json=JSON.stringify(positions);
      if(json!==positionsJson){positionsJson=json;positionsVersion='qa-positions-'+(++positionsVersionSeq);}
      data=url.searchParams.get('since')===positionsVersion?{version:positionsVersion}:{version:positionsVersion,positions};
    }
    else if(path==='/api/stop-protection/positions')data=positions;
    else if(path==='/api/stop-protection/unprotected')data={environment:'demo',at:new Date().toISOString(),pending:false,rows:[]};
    else if(path==='/api/symbols')data=demoSymbols;
    else if(path.startsWith('/api/price/'))data={price:'64250'};
    else if(path==='/api/public-ip')data={ip:'203.0.113.10',checkedAt:Date.now()};
    else if(path==='/api/stop-protection/activity')data={stepPercent:1,items:[],entries:[]};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'stable',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0}};
    else{unexpected.push(`${method} ${path}`);return route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});}
    return route.fulfill({json:data});
  });
  const dialog=page.getByRole('dialog');
  const capital=dialog.getByLabel('Monto de referencia');
  const environmentSelect=dialog.getByLabel('Prueba o compra real');
  const conflictRegion=dialog.getByRole('region',{name:'Conflicto de configuración'});
  const rowFor=symbol=>page.locator('.presets-table tbody tr').filter({hasText:symbol});
  const selectGroup=async label=>{await page.locator('.preset-group-selector').getByRole('button',{name:new RegExp('^'+label)}).click();};

  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('button',{name:'Nuevo robot de repetición',exact:true}).click();
  await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).waitFor();
  await dialog.getByLabel('Espera entre compras (minutos)').fill('2,5');
  await dialog.getByLabel('Monto de referencia').fill('50.5');
  await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(mutations[0].method,'POST');assert.equal(mutations[0].path,'/api/presets');
  assert.equal(mutations[1].path,'/api/activations');assert.deepEqual(mutations[1].body.ids,[presets[0].id]);

  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  await dialog.getByLabel('Par Spot USDT').fill('ETHUSDT');
  await page.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(presets.length,2);
  await selectGroup('Ahora');
  await rowFor('ETHUSDT').waitFor();

  // A replica starts as a new preset without the template revision.
  await rowFor('ETHUSDT').getByRole('button',{name:'Replicar'}).click();
  await dialog.getByLabel('Par Spot USDT').fill('SOLUSDT');
  await page.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(postPresetBodies.at(-1).config.symbol,'SOLUSDT');
  assert.equal(Object.prototype.hasOwnProperty.call(postPresetBodies.at(-1),'revision'),false);
  assert.equal(presets.find(p=>p.config.symbol==='SOLUSDT').revision,0);

  // Failed activation keeps the returned revision so the next save is PUT with revision 0.
  await page.getByRole('button',{name:'Nuevo robot normal',exact:true}).click();
  await dialog.getByLabel('Par Spot USDT').fill('BNBUSDT');
  failPlay=true;await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).click();
  await dialog.getByRole('alert').filter({hasText:'La configuración quedó guardada'}).waitFor();
  await page.waitForFunction(presetId=>!Object.keys(localStorage).some(key=>key.startsWith('spot.activation.')
    &&JSON.parse(localStorage.getItem(key)??'null')?.rows.some(row=>row.presetId===presetId)),presets.at(-1).id);
  failPlay=false;await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).click();await dialog.waitFor({state:'hidden'});
  const bnbSaved=presets.find(p=>p.config.symbol==='BNBUSDT');
  await page.waitForFunction(presetId=>!Object.keys(localStorage).some(key=>key.startsWith('spot.activation.')
    &&JSON.parse(localStorage.getItem(key)??'null')?.rows.some(row=>row.presetId===presetId)),bnbSaved.id);
  assert.equal(putRequests.at(-1).revision,0);
  assert.equal(bnbSaved.revision,1);
  await rowFor('BNBUSDT').waitFor();

  // Draft B conflicts with a save from another tab: first saved capital stays and B remains open.
  await rowFor('BNBUSDT').getByRole('button',{name:'Configurar'}).click();
  await dialog.getByLabel('Monto de referencia').fill('30');
  presets=presets.map(p=>p.id===bnbSaved.id?{...p,revision:2,updatedAt:new Date().toISOString(),config:{...p.config,capital:75}}:p);
  const activationsBeforeConflict=mutationCount('/api/activations');
  const createsBeforeConflict=mutationCount('/api/presets','POST');
  const putsBeforeConflict=putRequests.length;
  await dialog.getByRole('button',{name:'Guardar y ejecutar',exact:true}).click();
  await conflictRegion.waitFor();
  assert.equal(putRequests.at(-1).revision,1);
  assert.equal(putRequests.length,putsBeforeConflict+1);
  assert.equal(findPreset(bnbSaved.id).config.capital,75);
  assert.equal(findPreset(bnbSaved.id).revision,2);
  assert.equal(mutationCount('/api/activations'),activationsBeforeConflict);
  assert.equal(mutationCount('/api/presets','POST'),createsBeforeConflict);
  assert.equal(await dialog.getByLabel('Monto de referencia').inputValue(),'30');
  const conflictText=await conflictRegion.textContent();
  assert.match(conflictText,/Monto de referencia/);
  assert.match(conflictText,/75/);
  assert.match(conflictText,/30/);
  await conflictRegion.getByRole('button',{name:'Recargar configuración guardada'}).click();
  await waitFor(async()=>await capital.inputValue()==='75','reload should restore saved capital 75');
  assert.equal(await conflictRegion.count(),0);
  assert.equal(putRequests.length,putsBeforeConflict+1);
  assert.equal(mutationCount('/api/activations'),activationsBeforeConflict);
  await dialog.getByRole('button',{name:'Cancelar'}).click();await dialog.waitFor({state:'hidden'});

  // Changing environment before conflict preserves the draft environment and the opened revision.
  const ethSaved=presets.find(p=>p.config.symbol==='ETHUSDT');
  await rowFor('ETHUSDT').getByRole('button',{name:'Configurar'}).click();
  await environmentSelect.selectOption('testnet');
  await capital.fill('40');
  presets=presets.map(p=>p.id===ethSaved.id?{...p,revision:(p.revision??0)+1,updatedAt:new Date().toISOString(),config:{...p.config,capital:88}}:p);
  await dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await conflictRegion.waitFor();
  assert.equal(putRequests.at(-1).revision,ethSaved.revision??0);
  assert.equal(putRequests.at(-1).body.environment,'testnet');
  assert.equal(await environmentSelect.inputValue(),'testnet');
  assert.equal(await capital.inputValue(),'40');
  assert.equal(findPreset(ethSaved.id).config.capital,88);
  assert.match(await conflictRegion.textContent(),/Entorno \/ cuenta/);
  await conflictRegion.getByRole('button',{name:'Recargar configuración guardada'}).click();
  await waitFor(async()=>await capital.inputValue()==='88'&&await environmentSelect.inputValue()==='demo','reload should restore environment and capital');
  await dialog.getByRole('button',{name:'Cancelar'}).click();await dialog.waitFor({state:'hidden'});

  // Slow validation: another save lands while the PUT awaits, so the later conflict keeps the draft.
  const ethAfterReload=findPreset(ethSaved.id);
  await waitFor(async()=>await rowFor('ETHUSDT').locator('.amount-input').inputValue()===String(ethAfterReload.config.capital),'robots table should refresh ETH before slow edit');
  await rowFor('ETHUSDT').getByRole('button',{name:'Configurar'}).click();
  await capital.fill('55');
  let releasePut;const gate=new Promise(resolve=>{releasePut=resolve;});
  let reachedPut;const putReached=new Promise(resolve=>{reachedPut=resolve;});
  putGate=gate;onPutReached=reachedPut;
  const slowSave=dialog.getByRole('button',{name:'Guardar configuración',exact:true}).click();
  await Promise.race([putReached,new Promise((_,reject)=>setTimeout(()=>reject(new Error('slow PUT did not start')),6000))]);
  // Background reads may now show a newer revision; the open draft must keep its own revision.
  presets=presets.map(p=>p.id===ethSaved.id?{...p,revision:(p.revision??0)+1,updatedAt:new Date().toISOString(),config:{...p.config,capital:66}}:p);
  await page.waitForTimeout(2200);
  releasePut();putGate=undefined;onPutReached=undefined;
  await slowSave;
  await conflictRegion.waitFor();
  assert.equal(putRequests.at(-1).revision,ethAfterReload.revision??0);
  assert.equal(await capital.inputValue(),'55');
  assert.equal(findPreset(ethSaved.id).config.capital,66);
  assert.match(await conflictRegion.textContent(),/66/);
  await conflictRegion.getByRole('button',{name:'Recargar configuración guardada'}).click();
  await waitFor(async()=>await capital.inputValue()==='66','reload should restore slow-validation saved value');
  await dialog.getByRole('button',{name:'Cancelar'}).click();await dialog.waitFor({state:'hidden'});
  assert.equal(mutationCount('/api/activations'),activationsBeforeConflict);

  // Manual waiting repeat keeps manualSaleDraft/waitingActivationId and its revision on conflict.
  const waitingId='waiting-preset-qa',positionId='position-qa';
  const waitingConfig=configFor('SOLUSDT',{capital:60,loop:true,loopMaxBuys:2});
  const now=new Date().toISOString();
  presets.push({
    id:waitingId,sortOrder:3,environment:'demo',config:waitingConfig,revision:0,changes:{},createdAt:now,updatedAt:now,
    afterSale:{positionId,activationId:'act-wait-qa',armedAt:now,config:{...waitingConfig,scheduledLocal:undefined}},
  });
  positions=[{
    id:positionId,environment:'demo',manualPosition:true,tradingDisabled:true,config:waitingConfig,
    status:'MONITORING_ONLY',capitalReserved:'0',entryClientId:'buy-qa',exitClientId:'sell-qa',entrySubmitted:true,exitSubmitted:true,
    entryOrder:{symbol:'SOLUSDT',orderId:1,clientOrderId:'buy-qa',side:'BUY',type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'60'},
    exitOrder:{symbol:'SOLUSDT',orderId:2,clientOrderId:'sell-qa',side:'SELL',type:'STOP_LOSS',status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0',stopPrice:'55'},
    buyQty:'1',sellableQty:'1',buyCost:'60',averageBuyPrice:'60',price:'62',priceUpdatedAt:now,
    stopProtection:{reached:-1,applied:-1,fallback:false},createdAt:now,updatedAt:now,
  }];
  await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
  await page.getByRole('button',{name:'Editar robot en espera'}).waitFor();
  await page.getByRole('button',{name:'Editar robot en espera'}).click();
  await dialog.getByLabel('Monto de referencia').fill('33');
  presets=presets.map(p=>p.id===waitingId?{...p,revision:1,updatedAt:new Date().toISOString(),config:{...p.config,capital:77},afterSale:{...p.afterSale,config:{...p.afterSale.config,capital:77}}}:p);
  await dialog.getByRole('button',{name:'Guardar cambios',exact:true}).click();
  await conflictRegion.waitFor();
  assert.match(putRequests.at(-1).query,/manualSaleDraft=true/);
  assert.match(putRequests.at(-1).query,/waitingActivationId=act-wait-qa/);
  assert.equal(putRequests.at(-1).revision,0);
  assert.equal(await dialog.getByLabel('Monto de referencia').inputValue(),'33');
  assert.equal(findPreset(waitingId).config.capital,77);
  assert.equal(findPreset(waitingId).afterSale.activationId,'act-wait-qa');
  await conflictRegion.getByRole('button',{name:'Recargar configuración guardada'}).click();
  await waitFor(async()=>await dialog.getByLabel('Monto de referencia').inputValue()==='77','manual wait reload should restore 77');
  await dialog.getByLabel('Monto de referencia').fill('80');
  await dialog.getByRole('button',{name:'Guardar cambios',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(putRequests.at(-1).revision,1);
  assert.match(putRequests.at(-1).query,/waitingActivationId=act-wait-qa/);
  assert.equal(findPreset(waitingId).config.capital,80);
  assert.equal(findPreset(waitingId).afterSale?.activationId,'act-wait-qa');

  // Simulator sends the originating revision, keeps tested results on conflict and updates only after success.
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await selectGroup('Ahora');
  const ethReady=findPreset(ethSaved.id);
  await rowFor('ETHUSDT').waitFor();
  await waitFor(async()=>await rowFor('ETHUSDT').locator('.amount-input').inputValue()===String(ethReady.config.capital),'robots table should refresh external ETH state');
  await rowFor('ETHUSDT').getByRole('button',{name:'Probar'}).click();
  await page.getByRole('heading',{name:'Probar robot'}).waitFor();
  const trailingInput=page.locator('.backtest-config label').filter({hasText:'Trailing BUY (%)'}).locator('input');
  await trailingInput.fill('1.25');
  await page.getByRole('button',{name:'Ejecutar prueba histórica'}).click();
  // Current flow: review the differences before the update button exists.
  await page.getByRole('button',{name:'Revisar cambios del robot',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).count(),0,'update button must wait for the review step');
  await page.getByRole('button',{name:'Revisar cambios del robot',exact:true}).click();
  await page.locator('.bt-review').waitFor();
  assert.match(await page.locator('.bt-review').textContent(),/Revisa antes de actualizar/);
  assert.match(await page.locator('.bt-review').textContent(),/Trailing BUY/);
  await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).waitFor();
  const simulatorActivations=mutationCount('/api/activations');
  const ethForSimulator=findPreset(ethSaved.id);
  presets=presets.map(p=>p.id===ethSaved.id?{...p,revision:(p.revision??0)+1,updatedAt:new Date().toISOString(),config:{...p.config,capital:79,entryTrailingPercent:0.8}}:p);
  const simulatorPuts=putRequests.length;
  await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).click();
  const simulatorConflict=page.getByRole('region',{name:'Conflicto de configuración'});
  await simulatorConflict.waitFor();
  assert.equal(putRequests.at(-1).revision,ethForSimulator.revision??0);
  assert.equal(putRequests.length,simulatorPuts+1);
  assert.equal(mutationCount('/api/activations'),simulatorActivations);
  assert.equal(await trailingInput.inputValue(),'1.25');
  assert.match(await page.locator('.backtest-report-head').textContent(),/RESULTADO DE LA PRUEBA/);
  assert.equal(findPreset(ethSaved.id).config.capital,79);
  assert.equal(findPreset(ethSaved.id).config.entryTrailingPercent,0.8);
  assert.match(await simulatorConflict.textContent(),/Trailing BUY/);
  assert.match(await simulatorConflict.textContent(),/79/);
  await page.waitForTimeout(220);
  assert.equal(putRequests.length,simulatorPuts+1,'simulator conflict must not retry automatically');
  await simulatorConflict.getByRole('button',{name:'Recargar configuración guardada'}).click();
  await waitFor(async()=>await trailingInput.inputValue()==='0.8','simulator reload should restore saved trailing');
  await simulatorConflict.waitFor({state:'detached'});
  // Successful updates refresh the simulator reference for the next save.
  // The reviewed configuration now matches the saved one, so a new difference
  // (and a new simulation + review) is needed before updating again.
  await trailingInput.fill('1.25');
  await page.getByRole('button',{name:'Ejecutar prueba histórica'}).click();
  await page.getByRole('button',{name:'Revisar cambios del robot',exact:true}).waitFor();
  const reloadedRevision=findPreset(ethSaved.id).revision??0;
  await page.getByRole('button',{name:'Revisar cambios del robot',exact:true}).click();
  await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).waitFor();
  await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).click();
  await page.getByText('Robot actualizado. No se inició una ejecución.').waitFor();
  assert.equal(putRequests.at(-1).revision,reloadedRevision);
  await trailingInput.fill('0.8');
  await page.getByRole('button',{name:'Ejecutar prueba histórica'}).click();
  await page.getByRole('button',{name:'Revisar cambios del robot',exact:true}).waitFor();
  await page.getByRole('button',{name:'Revisar cambios del robot',exact:true}).click();
  await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).waitFor();
  await page.getByRole('button',{name:'Actualizar robot con esta configuración',exact:true}).click();
  await waitFor(async()=>putRequests.at(-1).revision===reloadedRevision+1,'second successful simulator update should use returned revision');
  assert.equal(mutationCount('/api/activations'),simulatorActivations);

  assert.equal(portfolioHits,0,'must never query retired /api/portfolio routes');
  assert.deepEqual(errors,[]);
  assert.deepEqual(unexpected,[],'external or unmocked requests must fail explicitly');
  console.log('PASS save-execute-qa: revisioned PUT, conflict drafts, reloads, manual wait, simulator, deferred activation and zero extra mutations.');
}catch(error){await captureQaFailure(pageForFailure,{script:'save-execute-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser.close();await server.close();}
