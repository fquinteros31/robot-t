import assert from 'node:assert/strict';
import { captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  pageForFailure=page;
  const errors=[],rejected=[];
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.on('pageerror',error=>errors.push(error.message));
  let presets=[false,true].map((scheduled,i)=>({id:String(i),sortOrder:i+1,environment:'demo',updatedAt:'2026-01-01T00:00:00Z',changes:{},config:{symbol:scheduled?'ETHUSDT':'BTCUSDT',scheduledLocal:scheduled?'10:29:50':undefined,capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}}));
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
  let capitalPuts=0;
  const completed={id:'pnl-today',environment:'demo',config:presets[0].config,status:'COMPLETED',finishedAt:new Date().toISOString(),buyCost:'100',realizedPnl:'5'};
  const history=[completed,{...completed,id:'pnl-yesterday',finishedAt:'2025-01-03T01:30:00Z',realizedPnl:'-2',sellableQty:'2',exitOrder:{executedQty:'1'}},
    {...completed,id:'pnl-real',environment:'real',realizedPnl:'100'},
    {...completed,id:'pnl-tramos',environment:'real',manualPosition:true,realizedPnl:'8'}];
  let marketById={},dashboardCapital=null,marketStaleHold=null,marketBlock=null;
  const probabilityFixture=(moneda,probabilidad,clasificacion='NORMAL')=>({moneda,fecha_sesion:'2026-01-01',probabilidad,clasificacion,retorno_1d:1,retorno_3d:2,racha_roja:0,movimiento_fuerte_5d:false,calculatedAt:'2026-01-01T15:00:00.000Z'});
  const buildMarketRows=()=>[...presets,...(showActivePresets?activePresets:[])].map(p=>{const fixture=marketById[p.id];return{id:p.id,environment:p.environment,...(p.revision!==undefined?{revision:p.revision}:{}),updatedAt:p.updatedAt,config:{symbol:p.config.symbol,...(p.config.loop?{loop:true}:{})},changes:fixture?.changes??{session:'2.00'},marketOpeningTime:openingTime,...(fixture?.probability?{probability:fixture.probability}:{})};});
  const waitForQa=async(predicate,{timeout=15000}={})=>{const start=Date.now();let lastError;for(;;){try{await predicate();return true;}catch(error){lastError=error;}if(Date.now()-start>=timeout)throw lastError??new Error('QA waitFor timed out');await page.waitForTimeout(200);}};
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());const path=url.pathname;
    let data=[];
    if(path==='/api/presets/capital'&&route.request().method()==='PUT'){capitalPuts++;data={updated:1,capital:200,realCount:0,convertedFromPercent:0,activeLoopCount:0,deferred:[],validationDeferred:false};}
    else if(path==='/api/presets/state')data={version:'qa-state-v1',presets:[...presets,...(showActivePresets?activePresets:[])].map(p=>({...p,marketOpeningTime:openingTime,changes:{session:'2.00'}}))};
    else if(path==='/api/presets'){
      if(route.request().method()==='DELETE'){
        const scope=url.searchParams.get('scope');assert(['scheduled','immediate'].includes(scope));deleted.push(scope);
        presets=presets.filter(p=>p.config.loop||Boolean(p.config.scheduledLocal)!==(scope==='scheduled'));data={deleted:1};
      }else if(url.searchParams.get('view')==='market'){
        if(marketStaleHold){const hold=marketStaleHold;hold.reached=true;await hold.promise;data=hold.data;}
        else if(marketBlock){const block=marketBlock;await block.promise;data={version:url.searchParams.get('since')??'qa-market-v2',presets:buildMarketRows()};}
        else data={version:url.searchParams.get('since')??'qa-market-v1',presets:buildMarketRows()};
      }
      else data=[...presets,...(showActivePresets?activePresets:[])].map(p=>({...p,marketOpeningTime:openingTime,changes:{session:'2.00'}}));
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
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1073741824},mode:'production',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0},server:{responding:true,time:new Date().toISOString()},environments:[]};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false,paused:false};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/public-ip')data={ip:'127.0.0.1',checkedAt:Date.now()};
    else if(path==='/api/settings/telegram')data={stepPercent:3,configured:false,chatId:''};
    else if(path==='/api/security/passkeys')data={passkeys:[],recoveryCodesRemaining:0};
    else if(path==='/api/invitations')data={invitations:[]};
    else if(path==='/api/dashboard')data=dashboardCapital?{environment,stream:'Demo',...dashboardCapital.fields,bots:[...history,...dashboardCapital.extraBots]}:{environment,stream:'Demo',usdtTotal:'1000',bots:history};
    else if(path==='/api/coin-symbols')data=['SOLUSDT','ETHUSDT','BTCUSDT','XRPUSDT','TRUMPUSDT'];
    else if(path==='/api/coin-stats')data={count:0,page:1,activity:[],movements:[],days:[],sources:{manual:{net:0,count:0},observed:{net:0,count:0},tiers:{net:0,count:0},robot:{net:0,count:0}},summary:{net:0,cost:0,gains:0,losses:0,wins:0,losing:0,flat:0,completed:0,pending:0,incompleteFees:0,interrupted:0,missingCost:0,cancelled:0,missed:0,errors:0,maxDrop:0}};
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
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
  assert((await page.locator('.delete-all-confirm').textContent()).includes('1 robots de Ahora'));
  // M17: the frozen snapshot must go stale when a revision changes underneath.
  presets[0]={...presets[0],revision:5};
  await page.getByText(/La lista cambió\. Revisa de nuevo las 1 configuraciones\./).waitFor({timeout:12000});
  assert.equal(await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).isDisabled(),true,'stale snapshot must disable confirm');
  assert.deepEqual(deleted,[],'nothing may be deleted from a stale snapshot');
  await page.locator('.delete-all-confirm').getByRole('button',{name:'Cancelar',exact:true}).click();
  // M17 bulk capital: the frozen amount snapshot also goes stale on revision change.
  await page.getByLabel('Monto para todos los robots').fill('200');
  await page.getByRole('button',{name:'Aplicar a todos',exact:true}).click();
  await page.getByRole('button',{name:'Confirmar monto',exact:true}).waitFor();
  presets[0]={...presets[0],revision:9};
  await page.getByText(/La lista cambió\. Revisa de nuevo las 1 configuraciones\./).waitFor({timeout:12000});
  assert.equal(await page.getByRole('button',{name:'Confirmar monto',exact:true}).isDisabled(),true,'stale bulk snapshot must disable confirm');
  assert.equal(capitalPuts,0,'nothing may be written from a stale bulk snapshot');
  await page.locator('.delete-all-confirm').getByRole('button',{name:'Cancelar',exact:true}).click();
  await selector.getByRole('button',{name:/Programados/}).click();
  assert.equal(await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).count(),0);
  assert.deepEqual(await symbols(),['ETHUSDT']);
  await selector.getByRole('button',{name:/Ahora/}).click();
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();
  assert((await page.locator('.delete-all-confirm').textContent()).includes('1 robots de Ahora'));
  await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();
  await page.getByText('1 robots de Ahora eliminados.').waitFor();
  await page.getByRole('heading',{name:'No hay robots en Ahora',exact:true}).waitFor();
  assert.deepEqual(deleted,['immediate']);assert.equal(presets.length,2);
  await selector.getByRole('button',{name:/Programados/}).click();assert.deepEqual(await symbols(),['ETHUSDT']);
  for(const width of [768,1024]){
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,`Preset groups page must fit at ${width}px`);
  }
  await page.setViewportSize({width:390,height:844});
  assert(await selector.isVisible());
  await page.getByRole('button',{name:'Eliminar todos',exact:true}).click();
  await page.getByRole('button',{name:'Sí, eliminar todos',exact:true}).click();
  await page.getByRole('heading',{name:'No hay robots en Programados',exact:true}).waitFor();
  assert.deepEqual(deleted,['immediate','scheduled']);assert.deepEqual(errors,[]);
  // M04/M12/M14/M15: synthetic phase 2 (the checks above stay untouched).
  await page.setViewportSize({width:1440,height:1000});
  const fixturePreset=(id,sortOrder,symbol,extra={},configExtra={})=>({id,sortOrder,environment:'demo',updatedAt:'2026-01-01T00:00:00Z',revision:1,changes:{},config:{symbol,capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,...configExtra},...extra});
  showActivePresets=false;
  presets=[
    fixturePreset('m15-btc',2,'BTCUSDT'),
    fixturePreset('7',7,'SOLUSDT',{revision:3}),
    fixturePreset('m15-xrp',9,'XRPUSDT'),
    fixturePreset('m12-sol-repeat',3,'SOLUSDT',{},{loop:true}),
    fixturePreset('m12-trump-repeat',4,'TRUMPUSDT',{},{loop:true}),
  ];
  marketById={
    '7':{changes:{session:'3.33'},probability:probabilityFixture('SOLUSDT',61)},
    'm15-btc':{changes:{session:'2.22'},probability:probabilityFixture('BTCUSDT',70,'FAVORABLE')},
    'm15-xrp':{changes:{session:'4.44'},probability:probabilityFixture('XRPUSDT',85,'MUY FAVORABLE')},
  };
  const rowBySymbol=symbol=>page.locator('.presets-table tbody tr').filter({hasText:symbol});
  const cellText=async(symbol,column)=>rowBySymbol(symbol).locator(`td[data-column="${column}"]`).textContent();
  await selector.getByRole('button',{name:/Ahora/}).click();
  await page.locator('.locked-symbol').first().waitFor();
  // M04: a held SOLUSDT market answer must not decorate config 7 after it becomes ETHUSDT.
  await waitForQa(async()=>assert.match(await cellText('SOLUSDT','session'),/\+3,33%/));
  const staleMarketData={version:'qa-market-sol-stale',presets:buildMarketRows().map(row=>{
    if(row.id==='7')return{...row,config:{symbol:'SOLUSDT'},revision:3,changes:{session:'9.99'},probability:probabilityFixture('SOLUSDT',99,'MUY FAVORABLE')};
    if(row.id==='m15-btc')return{...row,changes:{session:'8.88'},probability:probabilityFixture('BTCUSDT',88,'MUY FAVORABLE')};
    return row;
  })};
  let releaseStaleMarket;const staleMarketPromise=new Promise(resolve=>{releaseStaleMarket=resolve;});
  marketStaleHold={data:staleMarketData,promise:staleMarketPromise,reached:false};
  await waitForQa(async()=>assert.equal(marketStaleHold.reached,true),{timeout:25000});
  presets=presets.map(p=>p.id==='7'?{...p,revision:4,updatedAt:'2026-01-02T00:00:00Z',config:{...p.config,symbol:'ETHUSDT'}}:p);
  await rowBySymbol('ETHUSDT').waitFor();
  let releaseMarketBlock;const marketBlockPromise=new Promise(resolve=>{releaseMarketBlock=resolve;});
  marketBlock={promise:marketBlockPromise};
  const staleHold=marketStaleHold;marketStaleHold=null;releaseStaleMarket();
  // BTC keeps its identity in the stale payload, so its sentinel proves that payload was merged.
  await waitForQa(async()=>assert.match(await cellText('BTCUSDT','session'),/\+8,88%/));
  const ethSessionAfterStale=await cellText('ETHUSDT','session');
  const ethProbabilityAfterStale=await cellText('ETHUSDT','probability');
  assert.doesNotMatch(ethSessionAfterStale,/9,99/,'late SOL session must not decorate ETHUSDT');
  assert.doesNotMatch(ethProbabilityAfterStale,/99%/,'late SOL probability must not decorate ETHUSDT');
  assert.match(ethProbabilityAfterStale,/—/,'ETHUSDT probability must stay unknown after the stale SOL response');
  marketById['7']={changes:{session:'1.11'},probability:probabilityFixture('ETHUSDT',55)};
  const block=marketBlock;marketBlock=null;releaseMarketBlock();
  await waitForQa(async()=>assert.match(await cellText('ETHUSDT','session'),/\+1,11%/));
  await waitForQa(async()=>assert.match(await cellText('ETHUSDT','probability'),/55%/));
  // M15: probability order survives Operación, with hidden-order notice and header/body alignment.
  for(const [symbol,text] of [['XRPUSDT','85%'],['BTCUSDT','70%'],['ETHUSDT','55%']]){
    await waitForQa(async()=>assert.match(await cellText(symbol,'probability'),new RegExp(text)));
  }
  await page.getByRole('button',{name:'Ordenar por Probabilidad'}).click();
  await waitForQa(async()=>assert.deepEqual(await symbols(),['XRPUSDT','BTCUSDT','ETHUSDT']));
  const probabilityHeader=page.locator('th[data-sort-key="probability"]');
  assert.equal(await probabilityHeader.getAttribute('aria-sort'),'descending');
  assert.match(await page.getByRole('button',{name:'Ordenar por Probabilidad'}).textContent(),/↓/);
  const assertTableAlignment=async()=>{
    const layout=await page.locator('.presets-table').evaluate(table=>{
      const visible=el=>getComputedStyle(el).display!=='none';
      const columns=row=>[...row.children].filter(visible).map(el=>el.dataset.column??'controls');
      const headerRow=table.querySelector('thead tr');
      const headerX=[...headerRow.children].filter(visible).map(el=>el.getBoundingClientRect().x);
      const bodies=[...table.querySelectorAll('tbody tr')].map(row=>columns(row));
      const aligned=[...table.querySelectorAll('tbody tr')].every(row=>[...row.children].filter(visible).every((cell,index)=>Math.abs(cell.getBoundingClientRect().x-headerX[index])<=2));
      return{header:columns(headerRow),bodies,aligned};
    });
    assert.equal(layout.aligned,true,'header and body columns must align in every view');
    for(const columnsOfRow of layout.bodies)assert.deepEqual(columnsOfRow,layout.header,'visible header/body columns must match');
  };
  await assertTableAlignment();
  await page.getByLabel('Vista de la tabla').selectOption('operacion');
  assert.equal(await page.locator('.presets-table').getAttribute('data-view'),'operacion');
  assert.equal(await probabilityHeader.getAttribute('aria-sort'),'descending','probability order identifier must survive the Operación view');
  await page.getByText(/Orden actual: Probabilidad \(columna oculta en esta vista\)/).waitFor();
  assert.equal(await probabilityHeader.isHidden(),true);
  assert.equal(await page.locator('td[data-column="probability"]').first().isHidden(),true);
  assert.deepEqual(await symbols(),['XRPUSDT','BTCUSDT','ETHUSDT']);
  await assertTableAlignment();
  await page.getByLabel('Vista de la tabla').selectOption('completa');
  assert.equal(await page.locator('.presets-table').getAttribute('data-view'),'completa');
  assert.equal(await probabilityHeader.isVisible(),true);
  assert.equal(await probabilityHeader.getAttribute('aria-sort'),'descending');
  assert.equal(await page.getByText(/columna oculta en esta vista/).count(),0);
  assert.deepEqual(await symbols(),['XRPUSDT','BTCUSDT','ETHUSDT']);
  await assertTableAlignment();
  // M14: 120 free / 30 locked / 20 reserved / 80 invested / 150 assigned -> -30, stale balance and P/L coverage.
  const m14Config=symbol=>({symbol,capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false});
  const m14Now='2026-01-01T00:00:00Z';
  dashboardCapital={
    fields:{connected:true,usdtTotal:'150',usdtLocked:'30',reserved:'20',invested:'80',available:'120',balanceError:'Saldo temporalmente inaccesible',balanceUpdatedAt:'2026-01-02T15:00:00.000Z',openPnl:'6',openPnlPercent:'5',openPositionsCount:3,openPositionsUnpriced:1,openPositionsStale:1,utilization:0},
    extraBots:[
      {id:'m14-bot-a',presetId:'7',environment:'demo',config:m14Config('ETHUSDT'),status:'ENTRY_PENDING',capitalReserved:'80',entryClientId:'buy-m14-a',exitClientId:'sell-m14-a',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:m14Now,updatedAt:m14Now},
      {id:'m14-bot-b',presetId:'m15-btc',environment:'demo',config:m14Config('BTCUSDT'),status:'MONITORING_ONLY',capitalReserved:'70',entryClientId:'buy-m14-b',exitClientId:'sell-m14-b',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,createdAt:m14Now,updatedAt:m14Now,buyCost:'70',sellableQty:'1',averageBuyPrice:'100',price:'105',entryOrder:{symbol:'BTCUSDT',orderId:201,clientOrderId:'buy-m14-b',side:'BUY',type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'70'},exitOrder:{symbol:'BTCUSDT',orderId:202,clientOrderId:'sell-m14-b',side:'SELL',type:'TRAILING_STOP_MARKET',status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0',trailingDelta:100}},
    ],
  };
  await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  const capitalPanel=page.locator('.capital-panel');
  await waitForQa(async()=>{
    const text=await capitalPanel.textContent();
    assert.match(text,/120,00 USDT/);assert.match(text,/30,00 USDT/);assert.match(text,/20,00 USDT/);assert.match(text,/80,00 USDT/);
    assert.match(text,/150,00 USDT/);assert.match(text,/-30,00 USDT/);assert.match(text,/Calculada con el saldo anterior/);assert.match(text,/Saldo sin actualizar/);
  });
  await page.getByText(/Consulta de saldo USDT: Saldo temporalmente inaccesible/).waitFor();
  const accountMetrics=page.locator('.metrics-row');
  await waitForQa(async()=>assert.match(await accountMetrics.textContent(),/P\/L estimado de 2 de 3 posiciones/));
  assert.match(await accountMetrics.textContent(),/1 con precio atrasado/);
  dashboardCapital.fields={...dashboardCapital.fields,openPositionsCount:2,openPositionsUnpriced:0};
  await waitForQa(async()=>{const text=await accountMetrics.textContent();assert.match(text,/6,00 USDT/);assert.match(text,/5,00%/);});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const compactCapital=page.locator('.robots-usdt-balance');
  await waitForQa(async()=>{
    const text=await compactCapital.textContent();
    assert.match(text,/120,00 USDT/);assert.match(text,/150,00 USDT/);assert.match(text,/-30,00 USDT/);
    assert.match(text,/Saldo libre menos capital asignado \(comparación informativa\) · Calculada con el saldo anterior/);
    assert.match(text,/Reservado localmente 20,00 USDT · Bloqueado 30,00 USDT/);assert.match(text,/Saldo sin actualizar/);
  });
  // M12: Repetición search survives Por moneda and back to the focused origin row; invalid history lands on a valid section.
  await selector.getByRole('button',{name:/Repetición/}).click();
  const robotSearch=page.getByPlaceholder('Moneda o número');
  await robotSearch.fill('SOL');
  await waitForQa(async()=>assert.deepEqual(await symbols(),['SOLUSDT']));
  await page.waitForTimeout(400);
  await page.getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).click();
  const coinPage=page.locator('.coin-page');
  await coinPage.getByRole('heading',{name:/SOL/}).waitFor();
  await coinPage.getByText('Sin resultados realizados').waitFor();
  assert.equal(await page.getByLabel('Cuenta mostrada').inputValue(),'demo');
  // M12 browser back: real history.back() from Por moneda (not the origin "Volver" button).
  await page.goBack();
  await page.getByRole('heading',{name:'Robots configurados',exact:true}).waitFor();
  await waitForQa(async()=>{
    assert.equal(await robotSearch.inputValue(),'SOL','browser Back must keep the Repetición search');
    assert.deepEqual(await symbols(),['SOLUSDT']);
  });
  let browserBackFocus='';
  await waitForQa(async()=>{
    browserBackFocus=await page.evaluate(()=>{
      const el=document.activeElement;
      return el?.id?`#${el.id}`:`${el?.tagName??''}:${el?.textContent?.trim().slice(0,40)??''}`;
    });
    assert.match(browserBackFocus,/^#robot-context-m12-sol-repeat$|^H1:/,'focus must settle on the origin row or the heading');
  },{timeout:10000});
  console.log(`M12 browser Back: search kept; focus settled on ${browserBackFocus}`);
  // Re-enter Por moneda so the origin-button restore below is exercised as before.
  await page.getByRole('button',{name:'Ver estadísticas de SOLUSDT'}).click();
  await coinPage.getByRole('heading',{name:/SOL/}).waitFor();
  await coinPage.getByText('Sin resultados realizados').waitFor();
  await page.getByRole('button',{name:'Volver a Robots',exact:true}).click();
  await waitForQa(async()=>{
    assert.equal(await robotSearch.inputValue(),'SOL');
    assert.deepEqual(await symbols(),['SOLUSDT']);
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'robot-context-m12-sol-repeat');
  },{timeout:10000});
  await page.evaluate(()=>{
    history.pushState({nav:999999,section:'seccion-caducada',session:'sesion-caducada'},'','/');
    dispatchEvent(new PopStateEvent('popstate',{state:{nav:999999,section:'seccion-caducada',session:'sesion-caducada'}}));
  });
  await page.getByRole('heading',{name:'Asegurar tramos',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Asegurar tramos',exact:true}).getAttribute('aria-current'),'page');
  assert.equal(await page.getByText(/No se pudo mostrar/).count(),0);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('heading',{name:'Asegurar tramos',exact:true}).waitFor();
  assert.equal(await page.getByText(/No se pudo mostrar/).count(),0);
  await page.getByLabel('Cuenta mostrada').selectOption('real');
  await dailyPnl.getByText('+120,00 USDT · +50,00%',{exact:true}).waitFor();
  await dailyPnl.getByText('Desglose',{exact:true}).click();
  const breakdown=dailyPnl.locator('.daily-pnl-breakdown');
  for(const [label,pnl] of [['Robot','+100,00 USDT'],['Asegurar tramos','+8,00 USDT'],['Manual','+12,00 USDT'],['Total parcial','+120,00 USDT']]){
    const amount=breakdown.getByText(label,{exact:true}).locator('xpath=following-sibling::dd');
    assert.equal(await amount.textContent(),pnl);
  }
  assert.equal(await breakdown.getByText(/venta pendientes de calcular/).isVisible(),true);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  // Deferred to the end so one run still covers every other segment when only the browser-back focus is wrong.
  assert.equal(browserBackFocus,'#robot-context-m12-sol-repeat',`M12 browser Back must restore focus to the origin row (settled on ${browserBackFocus})`);
  console.log('Browser QA passed: daily P/L, active-first ordering, configurable market opening, scoped robot controls, M04 stale SOL market vs ETH config 7, M15 probability/Operación alignment, M14 capital/P/L coverage with stale balance, and M12 search/focus restore (origin button and browser Back) plus invalid history state.');
}catch(error){await captureQaFailure(pageForFailure,{script:'preset-groups-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
