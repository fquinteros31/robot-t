import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { baseDashboard, captureQaFailure, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated loopback server + mocked API; zero access to port 4002, data/, credentials or retired /api/portfolio.
await mkdir('.logs/qa',{recursive:true});
const server=await startQaStaticServer();
const browser=await launchQaBrowser();
let pageForFailure;
try{
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  let balanceFailed=false,invalidDashboard=false,brokenRender=false,portfolioHits=0,sessions=0;
  let positionsFailuresRemaining=0,positionsError500=false,positionsGate=null,releasePositions=()=>{},positionsReached=false,stoppedRequests=0;
  let configuredSettings=false,telegramConfigured=false,telegramDeletes=0;
  let currentEnv='demo',envPostHits=0,envPostFails=false,envPostGate=null,releaseEnvPost=()=>{};
  let dashboardGate=null,releaseDashboard=()=>{},dashboardReached=false,closeMissingHits=0;
  const mutations=[],unexpected=[],errors=[],getCounts=new Map();
  const positionsBot={id:'qa-position',presetId:'p-qa',environment:'demo',manualPosition:false,status:'MONITORING_ONLY',tradingDisabled:false,userStopRequested:false,createdAt:'2026-10-14T12:00:00Z',updatedAt:'2026-10-14T12:00:00Z',priceUpdatedAt:'2026-10-14T12:00:00Z',capitalReserved:'100',entrySubmitted:true,exitSubmitted:true,buyCost:'100',averageBuyPrice:'100',price:'105',sellableQty:'1',exitQty:'1',config:{symbol:'SOLUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,stopProtection:{name:'Plan QA',tiers:[{rise:2,mode:'stop',gain:1}]}},stopProtection:{reached:0,applied:0,fallback:false},exitOrder:{symbol:'SOLUSDT',orderId:101,clientOrderId:'qa-sell',status:'NEW',side:'SELL',type:'STOP_LOSS',stopPrice:'99',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'}};
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
    if(url.origin!==new URL(server.url).origin){
      if(url.hostname==='fonts.googleapis.com'){await route.fulfill({contentType:'text/css',body:''});return;}
      unexpected.push(url.origin);await route.abort();return;
    }
    if(!path.startsWith('/api/')){await route.continue();return;}
    if(method==='GET')getCounts.set(path,(getCounts.get(path)??0)+1);
    if(path.startsWith('/api/portfolio')){portfolioHits++;await route.fulfill({status:410,json:{error:'Retired'}});return;}
    if(path==='/api/bots/qa-position/cancel'&&method==='POST'){stoppedRequests++;await route.fulfill({json:{ok:true}});return;}
    if(path==='/api/settings/telegram'&&method==='DELETE'){telegramConfigured=false;telegramDeletes++;await route.fulfill({json:{stepPercent:3,configured:false,chatId:''}});return;}
    if(path==='/api/environment'&&method==='POST'){
      envPostHits++;
      if(envPostGate){const gate=envPostGate;envPostGate=null;await gate;}
      if(envPostFails){await route.fulfill({status:503,json:{error:'Cambio de cuenta no confirmado'}});return;}
      currentEnv=route.request().postDataJSON()?.environment??currentEnv;
      await route.fulfill({json:{ok:true}});return;
    }
    if(path.startsWith('/api/activation-operations/')){if(path.includes('/close-missing'))closeMissingHits++;await route.fulfill({status:404,json:{code:'ACTIVATION_OPERATION_NOT_FOUND',error:'La solicitud de activación no existe'}});return;}
    if(method!=='GET'&&path!=='/api/diagnostics/client'){mutations.push(path);await route.fulfill({status:400,json:{error:'Unexpected mutation'}});return;}
    let data;
    if(path==='/api/session'){sessions++;data={csrf:`fixture-${sessions}`};}
    else if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    else if(path==='/api/settings')data={environment:currentEnv,configured:false,profiles:configuredSettings?[{environment:'testnet',configured:true,apiKey:'••••••••',activeBots:false},{environment:'real',configured:false,apiKey:null,activeBots:false}]:[],availableModes:{demo:true,testnet:true,real:false}};
    else if(path==='/api/settings/telegram')data={stepPercent:3,configured:telegramConfigured,chatId:telegramConfigured?'-1001234':''};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/daily-pnl/robots')data={robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}};
    else if(path==='/api/security/passkeys')data={passkeys:[],recoveryCodesRemaining:0};
    else if(path==='/api/dashboard'){
      if(invalidDashboard){await route.fulfill({status:502,contentType:'text/html',body:'<html>Service unavailable</html>'});return;}
      const envAtEntry=currentEnv;
      if(dashboardGate){const gate=dashboardGate;dashboardGate=null;dashboardReached=true;await gate;}
      data=baseDashboard({
        environment:envAtEntry,
        connected:!balanceFailed,
        usdtTotal:balanceFailed?undefined:envAtEntry==='testnet'?'37':'1000',
        available:balanceFailed?undefined:envAtEntry==='testnet'?'37':'1000',
        balanceError:balanceFailed?'Saldo temporalmente inaccesible':undefined,
        bots:brokenRender?{}:[],
      });
    }else if(path==='/api/presets/state')data={version:'qa-1',presets:[]};
    else if(path==='/api/stop-protection/positions'){
      if(positionsGate){const gate=positionsGate;positionsGate=null;positionsReached=true;await gate;}
      if(positionsError500){await route.fulfill({status:500,json:{error:'Posiciones no disponibles en la prueba'}});return;}
      if(positionsFailuresRemaining>0){positionsFailuresRemaining--;await route.fulfill({status:429,json:{error:'Demasiadas solicitudes',code:'RATE_LIMITED'}});return;}
      data=url.searchParams.get('view')==='versioned'?(url.searchParams.get('since')==='qa-positions-v1'?{version:'qa-positions-v1'}:{version:'qa-positions-v1',positions:[positionsBot]}):[positionsBot];
    }
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/presets'||path==='/api/activations'||path==='/api/activation-operations'||path==='/api/symbols')data=[];
    else if(path==='/api/public-ip')data={ip:'203.0.113.10',checkedAt:Date.now()};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'stable',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0}};
    else if(path==='/api/stop-protection/activity')data={stepPercent:1,entries:[]};
    else if(path==='/api/stop-protection/unprotected')data={environment:'demo',rows:[]};
    else{unexpected.push(`${method} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});return;}
    try{await route.fulfill({json:data});}catch{/* Aborted late responses are discarded by the page. */}
  });
  const page=await context.newPage();pageForFailure=page;page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install();
  await page.goto(server.url);
  await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Mi cuenta',exact:true})).toBeVisible();
  balanceFailed=true;
  await page.clock.fastForward(6_000);
  await expect(page.getByText(/Saldo temporalmente inaccesible/).first()).toBeVisible();
  balanceFailed=false;
  await page.clock.fastForward(6_000);
  await expect(page.getByText(/Saldo temporalmente inaccesible/)).toHaveCount(0);

  invalidDashboard=true;await page.clock.fastForward(6_000);
  await expect(page.getByText(/respuesta inválida.*HTTP 502/)).toBeVisible();
  invalidDashboard=false;await page.clock.fastForward(6_000);
  await expect(page.getByText(/respuesta inválida.*HTTP 502/)).toHaveCount(0);

  // M02: switching account while a Demo dashboard read is in flight must not
  // publish Demo balances under the Testnet label, and must POST exactly once.
  dashboardGate=new Promise(resolve=>{releaseDashboard=resolve;});
  envPostGate=new Promise(resolve=>{releaseEnvPost=resolve;});
  await page.clock.fastForward(6_000);
  await expect.poll(()=>dashboardReached,{timeout:5000}).toBe(true);
  await page.getByLabel('Cuenta mostrada').selectOption('testnet');
  await expect(page.getByText('Cambiando cuenta…').first()).toBeVisible();
  await expect(page.locator('.big-balance')).not.toContainText('1.000,00');
  releaseEnvPost();
  releaseDashboard();
  await page.clock.fastForward(6_000);
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('testnet');
  await expect(page.locator('.big-balance')).toContainText('37,00');
  assert.equal(envPostHits,1,'account switch POST must be sent exactly once');
  dashboardReached=false;
  envPostFails=true;
  await page.getByLabel('Cuenta mostrada').selectOption('demo');
  await expect(page.getByText(/Cambio de cuenta no confirmado/)).toBeVisible();
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('testnet');
  assert.equal(envPostHits,2,'failed switch must not be retried automatically');
  envPostFails=false;

  // M02 cross-tab: another tab switches the server account; this tab adopts
  // only the matching settings+dashboard pair and sends no POST of its own.
  const postsBeforeCrossTab=envPostHits;
  currentEnv='demo';
  await page.clock.fastForward(6_000);
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('demo');
  await expect(page.locator('.big-balance')).toContainText('1.000,00');
  assert.equal(envPostHits,postsBeforeCrossTab,'cross-tab adoption must not POST');

  // Keyboard focus stays inside the form and returns to the opening button.
  const open=page.getByRole('button',{name:'Nueva configuración',exact:true});await open.focus();await open.press('Enter');
  const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Cerrar',exact:true})).toBeFocused();
  await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(open).toBeFocused();

  await page.setViewportSize({width:390,height:844});await open.click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.keyboard.press('Escape');

  // Render recovery UI check.
  brokenRender=true;await page.clock.fastForward(6_000);
  await expect(page.getByRole('heading',{name:'No se pudo mostrar la aplicación'})).toBeVisible();
  brokenRender=false;await page.getByRole('button',{name:'Recargar aplicación'}).click();
  await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();

  // B10: hidden-tab visual polling. Positions/holdings/activity are migrated visual routes;
  // activation receipts and user-requested sounds are exceptions that keep polling.
  const visualRoutes=['/api/stop-protection/positions','/api/stop-protection/unprotected','/api/stop-protection/activity'];
  const countOf=path=>getCounts.get(path)??0;
  const snapshotCounts=()=>Object.fromEntries(visualRoutes.map(path=>[path,countOf(path)]));
  const setHidden=async hidden=>{await page.evaluate(value=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>value});document.dispatchEvent(new Event('visibilitychange'));},hidden);};
  await expect.poll(()=>countOf('/api/stop-protection/positions'),{timeout:5000}).toBeGreaterThan(0);
  await page.clock.fastForward(2500);
  await setHidden(true);
  assert.equal(await page.evaluate(()=>document.hidden),true,'QA hidden emulation must report document.hidden=true');
  await page.clock.fastForward(1500);
  const hiddenSnapshot=snapshotCounts();
  await page.clock.fastForward(30_000);
  assert.deepEqual(snapshotCounts(),hiddenSnapshot,'hidden tab without sounds or receipts must generate zero reads of migrated visual routes');

  // Returning fires exactly one immediate read per key; a delayed positions response stays single-flight.
  positionsGate=new Promise(resolve=>{releasePositions=resolve;});
  const beforeShow=snapshotCounts();
  await setHidden(false);
  await expect.poll(()=>positionsReached,{timeout:5000}).toBe(true);
  await expect.poll(()=>countOf('/api/stop-protection/activity'),{timeout:5000}).toBe(beforeShow['/api/stop-protection/activity']+1);
  await expect.poll(()=>countOf('/api/stop-protection/unprotected'),{timeout:5000}).toBe(beforeShow['/api/stop-protection/unprotected']+1);
  assert.equal(countOf('/api/stop-protection/positions'),beforeShow['/api/stop-protection/positions']+1);
  await page.clock.fastForward(10_000);
  assert.equal(countOf('/api/stop-protection/positions'),beforeShow['/api/stop-protection/positions']+1,'a response delayed beyond the poll period must not spawn parallel requests');
  releasePositions();
  await page.clock.fastForward(1500);

  // User-requested sounds are an exception: activity alerts keep polling while hidden, positions do not.
  await page.locator('.topbar-more>summary').click();
  await page.getByRole('button',{name:'Activar sonido',exact:true}).click();
  await expect(page.getByRole('button',{name:'Sonido activado',exact:true})).toBeVisible();
  await setHidden(true);
  await page.clock.fastForward(1500);
  const soundSnapshot=snapshotCounts();
  // Stepped advance: the next activity tick is scheduled only after its async read
  // resolves, so one 8s jump would fire just the already-scheduled timer (or none).
  for(let step=0;step<8;step++){await page.clock.fastForward(1000);await page.evaluate(()=>document.hidden);}
  assert.ok(countOf('/api/stop-protection/activity')>soundSnapshot['/api/stop-protection/activity'],`activity must keep polling while hidden when sounds were requested; counts=${JSON.stringify(snapshotCounts())} soundSnapshot=${JSON.stringify(soundSnapshot)} hidden=${await page.evaluate(()=>document.hidden)} toggle=${await page.getByRole('button',{name:'Sonido activado',exact:true}).count()}`);
  assert.equal(countOf('/api/stop-protection/positions'),soundSnapshot['/api/stop-protection/positions'],'positions stay suspended while hidden even with sounds on');
  assert.equal(countOf('/api/stop-protection/unprotected'),soundSnapshot['/api/stop-protection/unprotected']);
  await setHidden(false);
  await page.getByRole('button',{name:'Sonido activado',exact:true}).click();
  await page.clock.fastForward(1500);

  // M32 (browser): sound-off hidden tab for a simulated 60s, and StrictMode-style
  // remounts. A production build does not double-invoke effects under StrictMode,
  // so remount is simulated as mount -> cleanup -> mount by leaving and re-entering
  // the protection section repeatedly: a leaked poller/listener would keep polling
  // while unmounted, double the cadence, and fire twice on visibility return.
  // The fake clock advances timers without real waiting; visibility is controlled.
  const topbarMore=page.locator('.topbar-more');
  if(!await topbarMore.evaluate(element=>element.open))await topbarMore.locator('>summary').click();
  if(await page.getByRole('button',{name:'Sonido activado',exact:true}).count())await page.getByRole('button',{name:'Sonido activado',exact:true}).click();
  await expect(page.getByRole('button',{name:'Activar sonido',exact:true})).toBeVisible();
  await page.clock.fastForward(1500);
  await setHidden(true);
  assert.equal(await page.evaluate(()=>document.hidden),true,'M32 sound-off hidden emulation must report document.hidden=true');
  const hidden60Snapshot=snapshotCounts();
  await page.clock.fastForward(60_000);
  assert.deepEqual(snapshotCounts(),hidden60Snapshot,`M32: sound-off hidden tab must generate zero visual rounds in 60s; before=${JSON.stringify(hidden60Snapshot)} after=${JSON.stringify(snapshotCounts())}`);
  const beforeReturn60=snapshotCounts();
  await setHidden(false);
  await expect.poll(()=>countOf('/api/stop-protection/positions'),{timeout:5000}).toBe(beforeReturn60['/api/stop-protection/positions']+1);
  await expect.poll(()=>countOf('/api/stop-protection/activity'),{timeout:5000}).toBe(beforeReturn60['/api/stop-protection/activity']+1);
  await expect.poll(()=>countOf('/api/stop-protection/unprotected'),{timeout:5000}).toBe(beforeReturn60['/api/stop-protection/unprotected']+1);
  await page.clock.fastForward(1500);

  // Remount cycles: protection pollers must stop entirely while on Mi cuenta.
  await page.setViewportSize({width:1440,height:1000});
  for(let cycle=0;cycle<3;cycle++){
    await page.getByRole('button',{name:'Mi cuenta',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Mi cuenta',exact:true})).toBeVisible();
    await page.clock.fastForward(1500);
    const awaySnapshot=snapshotCounts();
    await page.clock.fastForward(5000);
    assert.deepEqual(snapshotCounts(),awaySnapshot,`M32 remount cycle ${cycle}: visual pollers must stop while protection is unmounted (a leaked interval would keep polling); away=${JSON.stringify(awaySnapshot)} after=${JSON.stringify(snapshotCounts())}`);
    await page.getByRole('button',{name:'Asegurar tramos',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Asegurar tramos',exact:true})).toBeVisible();
    await page.clock.fastForward(1500);
  }

  // Single cadence after remounts: one poller per route (positions 1s, activity 2s, unprotected 5s).
  // Advance in 1s steps (not one 10s jump): each tick schedules the next only after its
  // async read resolves, so a single jump would fire just the already-scheduled timers.
  const cadenceBase=snapshotCounts();
  for(let step=0;step<10;step++){
    await page.clock.fastForward(1000);
    await page.evaluate(()=>document.hidden);
  }
  const cadenceNow=snapshotCounts();
  const cadenceDelta=Object.fromEntries(visualRoutes.map(path=>[path,cadenceNow[path]-cadenceBase[path]]));
  assert.ok(cadenceDelta['/api/stop-protection/positions']>=5&&cadenceDelta['/api/stop-protection/positions']<=12,`M32: positions cadence after remounts must stay single-poller (~1/s over 10s, not duplicated); delta=${cadenceDelta['/api/stop-protection/positions']} base=${JSON.stringify(cadenceBase)} now=${JSON.stringify(cadenceNow)}`);
  assert.ok(cadenceDelta['/api/stop-protection/activity']>=2&&cadenceDelta['/api/stop-protection/activity']<=7,`M32: activity cadence after remounts must stay single-poller (~1/2s over 10s, not duplicated); delta=${cadenceDelta['/api/stop-protection/activity']} base=${JSON.stringify(cadenceBase)} now=${JSON.stringify(cadenceNow)}`);
  assert.ok(cadenceDelta['/api/stop-protection/unprotected']>=1&&cadenceDelta['/api/stop-protection/unprotected']<=3,`M32: unprotected cadence after remounts must stay single-poller (~1/5s over 10s, not duplicated); delta=${cadenceDelta['/api/stop-protection/unprotected']} base=${JSON.stringify(cadenceBase)} now=${JSON.stringify(cadenceNow)}`);

  // Visibility return after remounts fires exactly once per route (no leaked listeners).
  await setHidden(true);
  await page.clock.fastForward(1500);
  const remountHiddenSnapshot=snapshotCounts();
  await page.clock.fastForward(6000);
  assert.deepEqual(snapshotCounts(),remountHiddenSnapshot,`M32: hidden tab after remounts (sound off) must generate zero visual rounds; before=${JSON.stringify(remountHiddenSnapshot)} after=${JSON.stringify(snapshotCounts())}`);
  const beforeRemountReturn=snapshotCounts();
  await setHidden(false);
  await expect.poll(()=>countOf('/api/stop-protection/positions'),{timeout:5000}).toBe(beforeRemountReturn['/api/stop-protection/positions']+1);
  await expect.poll(()=>countOf('/api/stop-protection/activity'),{timeout:5000}).toBe(beforeRemountReturn['/api/stop-protection/activity']+1);
  await expect.poll(()=>countOf('/api/stop-protection/unprotected'),{timeout:5000}).toBe(beforeRemountReturn['/api/stop-protection/unprotected']+1);
  await page.clock.fastForward(1500);
  await page.setViewportSize({width:390,height:844});

  // 429 on a read: bounded progressive retry inside the poller, then cadence recovery after success.
  const backoffBase=countOf('/api/stop-protection/positions');
  await expect.poll(()=>countOf('/api/stop-protection/positions'),{timeout:5000}).toBeGreaterThan(backoffBase);
  positionsFailuresRemaining=2;
  await page.clock.fastForward(1500);
  await expect.poll(()=>countOf('/api/stop-protection/positions'),{timeout:5000}).toBe(backoffBase+2);
  await expect(page.getByRole('alert').filter({hasText:'Demasiadas solicitudes'})).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(page.getByRole('alert').filter({hasText:'Demasiadas solicitudes'})).toHaveCount(0);
  const recoveredBase=countOf('/api/stop-protection/positions');
  let recoveredInChunks=0;
  for(let chunk=1;chunk<=3;chunk++){await page.clock.fastForward(1500);if(countOf('/api/stop-protection/positions')>recoveredBase){recoveredInChunks=chunk;break;}}
  assert.ok(recoveredInChunks>0,`base cadence must recover promptly after a successful read; base=${recoveredBase} now=${countOf('/api/stop-protection/positions')}`);

  // Detener keeps working while positions reads are failing; the last known row stays on screen.
  positionsError500=true;
  await page.clock.fastForward(1500);
  await expect(page.getByRole('alert').filter({hasText:'Posiciones no disponibles'})).toBeVisible();
  const positionRow=page.getByRole('region',{name:'Posiciones con Asegurar tramos'}).getByRole('row',{name:/SOLUSDT/});
  await positionRow.getByRole('button',{name:'Detener',exact:true}).click();
  await expect(page.getByText(/Detención solicitada/)).toBeVisible();
  assert.equal(stoppedRequests,1,'Detener must send its mutation even during read errors');
  positionsError500=false;

  // Configuration clarity: a configured account and Telegram are shown as active without
  // exposing the key, and key rotation keeps the account linked to its verified identity.
  configuredSettings=true;telegramConfigured=true;
  await page.getByRole('button',{name:'Menú',exact:true}).click();
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.clock.fastForward(6_000);
  const binance=page.getByRole('region',{name:'Conexión Binance'});
  await expect(binance.locator('.active-badge')).toContainText('Cuenta activa · Binance Testnet');
  await expect(binance.getByText('Ingresada (oculta)',{exact:true})).toBeVisible();
  await expect(binance.getByText(/Para cambiar la clave, usa «Reemplazar clave»\. El servidor verificará la cuenta antes de confirmar cualquier cambio; la conexión actual no se toca hasta entonces\./)).toBeVisible();
  await expect(binance.getByLabel(/API Key de/)).toHaveCount(0,'the add-account form is not shown while credentials are active');
  await expect(binance.getByRole('button',{name:'Eliminar credenciales de este entorno',exact:true})).toBeVisible();
  assert.equal(await binance.innerText().then(text=>/LocalFakeKey|••••/.test(text)),false,'no key material is shown');
  const telegram=page.getByRole('region',{name:'Alertas de Telegram'});
  await expect(telegram.locator('.active-badge')).toContainText('Telegram activo');
  await expect(telegram.getByText(/Destino vinculado\s*••••1234/)).toBeVisible();
  await expect(telegram.getByText(/Para agregar una nueva, elimina primero la configuración actual/)).toBeVisible();
  await expect(telegram.getByLabel('Token del bot')).toHaveCount(0,'the add-Telegram form is not shown while one is active');
  await telegram.getByRole('button',{name:'Eliminar configuración de Telegram',exact:true}).click();
  await telegram.getByRole('button',{name:'Confirmar eliminación',exact:true}).click();
  await expect(telegram.getByLabel('Token del bot')).toBeVisible();
  assert.equal(telegramDeletes,1,'deleting Telegram removes the stored configuration before adding another');
  await expect(telegram.getByRole('status').filter({hasText:'Configuración de Telegram eliminada'})).toBeVisible();

  // M06: receipts seeded before app load — broken JSON warns without hiding the
  // valid receipt, and the broken value is preserved untouched.
  const page2=await context.newPage();
  await page2.addInitScript(()=>{
    localStorage.setItem('spot.activation.default.qa-broken','{roto');
    localStorage.setItem('spot.activation.default.qa-valid',JSON.stringify({id:'qa-valid',createdAt:new Date().toISOString(),rows:[{presetId:'p1',symbol:'SOLUSDT',environment:'demo'}]}));
  });
  await page2.goto(server.url,{waitUntil:'domcontentloaded'});
  await expect(page2.getByText(/Algunos recibos no se pudieron leer/)).toBeVisible();
  await expect(page2.getByText(/Comprobando la solicitud de SOLUSDT/)).toBeVisible();
  assert.equal(await page2.evaluate(()=>localStorage.getItem('spot.activation.default.qa-broken')),'{roto','broken receipt data must not be deleted');
  assert.equal(closeMissingHits,0,'the receipt timer must never invoke close-missing');
  await page2.close();

  assert.equal(portfolioHits,0,'must never query retired /api/portfolio routes');
  assert.deepEqual(mutations,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log('PASS reliability-qa: zero retired portfolio hits, balance error/recovery, 502 HTML handling, focus trap, mobile layout, render recovery, hidden-tab visual polling (zero reads, one on return, single-flight, sound exception, 429 recovery, Detener during errors), M32 browser remount/no-duplicate cadence & visibility-return plus 60s sound-off hidden with zero visual rounds, active account/Telegram clarity without exposing keys and delete-before-add flow.');
}catch(error){await captureQaFailure(pageForFailure,{script:'reliability-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser.close();await server.close();}
