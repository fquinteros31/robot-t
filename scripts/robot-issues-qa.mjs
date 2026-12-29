import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';
import { dailyRobotPnl } from '../shared/history-stats.ts';

// Isolated: ephemeral loopback static build + mocked API; no QA_URL, real service or fixed ports.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],requests=[],rejected=[],unmocked=[];
  pageForFailure=page;
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.setDefaultTimeout(10_000);page.on('pageerror',error=>errors.push(error.message));
  const config={capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,scheduledLocal:'10:29:30'};
  let presets=['BTCUSDT','ETHUSDT','SOLUSDT'].map((symbol,i)=>{
    const run={id:`run-${i}`,environment:'demo',config:{...config,symbol},status:i===0?'SCHEDULE_MISSED':i===1?'ERROR':'CANCELLED',entrySubmitted:i===1,tradingDisabled:i!==1,createdAt:'2026-10-14T12:00:00Z',updatedAt:'2026-10-14T13:30:31Z',error:i===0?'Inicio omitido: pasó más de un minuto.':i===1?'Entrada enviada sin confirmación; revisa Binance.':'Entrada cancelada por caída.'};
    return {id:`p-${i}`,environment:'demo',config:run.config,sortOrder:i+1,createdAt:run.createdAt,updatedAt:run.updatedAt,latestRun:run,canPlay:i!==1,activeRun:i===1?run:undefined,lastRun:i!==1?run:undefined,changes:{}};
  });
  let jobs=[],reject=false;const receipts=new Map(),lostOperations=new Map(),closeMissing=[];
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;let data=[];
    if(path==='/api/session')data={csrf:'qa'};
    else if(path==='/api/emergency')data={paused:false,openEntries:0,queuedActivations:0};
    else if(path==='/api/stop-protection/history')data={entries:[],count:0,coverage:{truncated:false}};
    else if(path==='/api/activation-operations')data=[];
    else if(path==='/api/settings')data={environment:'demo',profiles:[],availableModes:{demo:true}};
    else if(path==='/api/dashboard')data=baseDashboard({bots:[]});
    else if(path.includes('/portfolio'))data={environment:'demo',holdings:[]};
    else if(path==='/api/presets')data=presets;
    else if(path==='/api/presets/state')data={presets};
    else if(path==='/api/diagnostics/client')data={ok:true};
    else if(path==='/api/activations'&&request.method()==='POST'){
      const body=request.postDataJSON();requests.push(body);assert.equal(typeof body.operationId,'string');const{operationId,...payload}=body;
      if(body.ids?.length===1&&(body.ids[0]==='p-sol-1'||body.ids[0]==='p-sol-2')){
        assert.deepEqual(payload,{ids:body.ids,retryNow:true});
        // M21: the POST response is lost; the operation stays uncertain and is
        // only ever consulted/closed by its operationId, never resubmitted.
        lostOperations.set(operationId,body.ids[0]);
        await route.fulfill({status:503,json:{error:'Respuesta de activación perdida en la prueba'}});return;
      }
      assert.deepEqual(payload,{ids:['p-0'],retryNow:true,...(requests.length===1?{maxStartTime:'23:59:00'}:{})});
      if(reject){
        receipts.set(operationId,{version:1,operationId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),rows:[{presetId:'p-0',symbol:'BTCUSDT',environment:'demo',activationId:'act-p-0',state:'rejected',reason:'La entrada sigue pendiente de verificación'}],jobs:[]});
        await route.fulfill({status:400,json:{error:'La entrada sigue pendiente de verificación'}});return;
      }
      jobs=[{id:'accepted',presetId:'p-0',symbol:'BTCUSDT',environment:'demo',status:'queued',createdAt:new Date().toISOString()}];
      data={version:1,operationId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),rows:[{presetId:'p-0',symbol:'BTCUSDT',environment:'demo',activationId:'accepted',state:'queued'}],jobs};
      receipts.set(operationId,data);
    }else if(path==='/api/activations')data=jobs;
    else if(path.startsWith('/api/activation-operations/')&&path.endsWith('/close-missing')&&request.method()==='POST'){
      const id=decodeURIComponent(path.split('/')[3]??'');
      assert.equal(lostOperations.has(id),true,'close-missing must target a lost operation');
      closeMissing.push(id);
      // Server contract (ActivationOperations.closeMissing): a closed receipt
      // with no rows/jobs; M42-valid version/operationId/createdAt.
      data={version:1,operationId:id,createdAt:new Date().toISOString(),rows:[],jobs:[]};
      receipts.set(id,data);
    }
    else if(path.startsWith('/api/activation-operations/')){
      const id=decodeURIComponent(path.split('/')[3]??'');
      if(!receipts.has(id)){await route.fulfill({status:404,json:{code:'ACTIVATION_OPERATION_NOT_FOUND',error:'La solicitud todavía no figura en el servicio.'}});return;}
      data=receipts.get(id);
    }
    else if(path==='/api/public-ip')data={ip:'203.0.113.1',checkedAt:Date.now()};
    else if(path==='/api/daily-pnl/manual')data=null;
    else if(path==='/api/daily-pnl/robots')data=dailyRobotPnl([]);
    else if(path==='/api/events'||path==='/api/activation-operations'||path==='/api/symbols')data=[];
    else if(path==='/api/stop-protection/positions')data=[];
    else if(path==='/api/stop-protection/unprotected')data={rows:[],pending:false};
    else if(path==='/api/stop-protection/activity')data={entries:[],stepPercent:2};
    else if(path==='/api/system')data={storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'development',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0},server:{responding:true,time:new Date().toISOString()},environments:[]};
    else if(request.method()!=='GET')assert.fail(`Unexpected mutation ${path}`);
    else{unmocked.push(`${request.method()} ${path}`);await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:`Unmocked API route ${path}`}});return;}
    await route.fulfill({json:data});
  });
  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  const panel=page.getByRole('region',{name:'Robots con incidencias'});await panel.waitFor();
  const btc=panel.getByRole('listitem').filter({hasText:'BTCUSDT'}),eth=panel.getByRole('listitem').filter({hasText:'ETHUSDT'});
  await btc.getByText('Inicio omitido',{exact:true}).waitFor();
  assert.equal(await eth.getByRole('button',{name:'Reintentar ahora',exact:true}).count(),0);
  assert.match(await eth.innerText(),/validación en curso; espera la conciliación sin reenviar/);
  assert.equal(await panel.getByRole('listitem').filter({hasText:'SOLUSDT'}).count(),0,'Normal drop cancellation must not appear');
  await eth.getByRole('button',{name:'Ocultar aviso de ETHUSDT',exact:true}).click();await eth.waitFor({state:'hidden'});
  await page.reload({waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();await btc.waitFor();
  assert.equal(await eth.count(),0,'Removed alert must remain hidden after reload');
  presets=presets.map((p,i)=>i===1?{...p,latestRun:{...p.latestRun,id:'fresh-error'},activeRun:{...p.activeRun,id:'fresh-error'}}:p);
  await eth.waitFor();
  await panel.getByLabel('Usar hora máxima para reintentar').check();
  await panel.getByLabel('Hora máxima de hoy (Chile)').fill('23:59:00');
  reject=true;await btc.getByRole('button',{name:'Reintentar ahora',exact:true}).click();
  await panel.getByRole('alert').filter({hasText:/BTCUSDT.*pendiente de verificación/}).waitFor();
  await panel.getByLabel('Usar hora máxima para reintentar').uncheck();
  reject=false;await btc.getByRole('button',{name:'Reintentar ahora',exact:true}).click();
  await btc.getByText('Reintento en curso',{exact:true}).waitFor();
  assert.equal(await btc.getByRole('button',{name:'Reintentar ahora',exact:true}).count(),0);
  assert.equal(presets[0].config.scheduledLocal,'10:29:30');
  jobs=[{...jobs[0],error:'Sin conexión; se reintentará automáticamente.',retryAt:new Date(Date.now()+5000).toISOString()}];
  await btc.getByText('Reintento automático',{exact:true}).waitFor();await btc.getByText(/Próximo reintento automático/).waitFor();
  mkdirSync('.logs/qa',{recursive:true});await page.screenshot({path:'.logs/qa/robot-issues-desktop.png'});
  const current={...presets[0].latestRun,id:'new-run',status:'SCHEDULED',error:undefined,entrySubmitted:false,createdAt:jobs[0].createdAt};
  presets=presets.map((p,i)=>i===0?{...p,latestRun:current,activeRun:current,canPlay:false}:p);jobs=[{...jobs[0],status:'completed',error:undefined,retryAt:undefined}];
  await btc.waitFor({state:'hidden'});assert.equal(await eth.count(),1);
  await panel.getByRole('button',{name:'Ocultar todos los avisos',exact:true}).click();await panel.waitFor({state:'hidden'});
  await page.reload({waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();
  assert.equal(await panel.count(),0,'Clear all must persist after reload');
  presets=presets.map((p,i)=>i===1?{...p,latestRun:{...p.latestRun,id:'latest-error'},activeRun:{...p.activeRun,id:'latest-error'}}:p);
  await panel.waitFor();await eth.waitFor();

  // M21 pending case: two SOLUSDT robots whose activation receipts are lost.
  // Resolving the second first must leave the first uncertain, keep its
  // alert, and never resubmit either activation.
  const solRun=(id,error)=>({id,environment:'demo',config:{...config,symbol:'SOLUSDT'},status:'SCHEDULE_MISSED',entrySubmitted:false,tradingDisabled:true,createdAt:'2026-10-14T12:00:00Z',updatedAt:'2026-10-14T13:30:31Z',error});
  presets=[1,2].map(n=>{
    const run=solRun(`sol-missed-${n}`,`Inicio omitido en la prueba SOL ${n}.`);
    return {id:`p-sol-${n}`,environment:'demo',config:run.config,sortOrder:n+3,createdAt:run.createdAt,updatedAt:run.updatedAt,latestRun:run,lastRun:run,canPlay:true,changes:{}};
  });
  jobs=[];
  const sol1=panel.getByRole('listitem').filter({hasText:'#4 SOLUSDT'}),sol2=panel.getByRole('listitem').filter({hasText:'#5 SOLUSDT'});
  await sol1.waitFor();await sol2.waitFor();
  const queue=page.getByRole('region',{name:'Cola de activaciones'});
  const firstUncertain=queue.locator('.queue-unconfirmed').filter({hasText:'#4 SOLUSDT'});
  const secondUncertain=queue.locator('.queue-unconfirmed').filter({hasText:'#5 SOLUSDT'});
  await sol1.getByRole('button',{name:'Reintentar ahora',exact:true}).click();
  await firstUncertain.waitFor();
  assert.equal(await sol1.getByRole('button',{name:'Reintentar ahora',exact:true}).count(),0,'a lost receipt must block a duplicate retry for its own robot');
  await sol2.getByRole('button',{name:'Reintentar ahora',exact:true}).click();
  await secondUncertain.waitFor();
  assert.equal(await queue.locator('.queue-unconfirmed').count(),2,'both lost SOLUSDT receipts stay uncertain, separately');
  assert.equal(requests.filter(r=>r.ids[0]==='p-sol-1').length,1);
  assert.equal(requests.filter(r=>r.ids[0]==='p-sol-2').length,1);
  const secondOperationId=requests.find(r=>r.ids[0]==='p-sol-2').operationId;
  // Resolve the second robot first, through its own operationId only.
  await secondUncertain.getByRole('button',{name:'Cerrar si no llegó',exact:true}).click();
  await secondUncertain.getByText(/Cerrar si no llegó: se consulta el resultado en el servidor/).waitFor();
  await secondUncertain.getByRole('button',{name:'Confirmar cierre si no llegó',exact:true}).click();
  await secondUncertain.waitFor({state:'hidden'});
  assert.deepEqual(closeMissing,[secondOperationId],'only the second lost operation may be closed');
  assert.equal(await queue.locator('.queue-unconfirmed').count(),1,'the first SOLUSDT must remain the only uncertain receipt');
  assert.match(await firstUncertain.innerText(),/Comprobando la solicitud de #4 SOLUSDT/);
  assert.equal(await sol1.count(),1,'the first SOLUSDT alert must not be deleted by resolving the second');
  await sol1.getByText('Reintento en curso',{exact:true}).waitFor();
  assert.equal(await sol1.getByRole('button',{name:'Reintentar ahora',exact:true}).count(),0);
  await sol2.getByText('Inicio omitido',{exact:true}).waitFor();
  assert.equal(await sol2.getByRole('button',{name:'Reintentar ahora',exact:true}).count(),1,'the resolved second robot is retryable again without a duplicate POST');
  // Consulting the first by id (M42 stable code) keeps it uncertain; no resubmit.
  await firstUncertain.getByRole('button',{name:'Consultar estado',exact:true}).click();
  await queue.getByRole('alert').filter({hasText:/Se seguirá consultando por su identificador; no se repite la activación/}).waitFor();
  assert.equal(await firstUncertain.count(),1);
  assert.equal(requests.filter(r=>r.ids[0]==='p-sol-1').length,1,'consulting by id must not repeat the activation');
  assert.equal(requests.filter(r=>r.ids[0]==='p-sol-2').length,1);
  await page.reload({waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Robots',exact:true}).click();
  await firstUncertain.waitFor();
  assert.equal(await queue.locator('.queue-unconfirmed').count(),1,'after reload only the first lost receipt survives as uncertain');
  assert.equal(await sol1.count(),1,'the first SOLUSDT alert survives the reload');
  assert.deepEqual(closeMissing,[secondOperationId]);
  assert.equal(requests.filter(r=>r.ids[0]==='p-sol-1').length,1);
  assert.equal(requests.filter(r=>r.ids[0]==='p-sol-2').length,1);

  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await page.screenshot({path:'.logs/qa/robot-issues-mobile.png'});assert.equal(requests.length,4);assert.deepEqual(errors,[]);
  assert.deepEqual(rejected,[],'external requests must be rejected');
  assert.deepEqual(unmocked,[],'unmocked API routes must fail explicitly');
  console.log('Robot issues QA passed: errors only, optional deadline payload, pending guard, individual/clear-all dismissal across reloads, new-error alerts, M21 two SOLUSDT lost receipts (second resolved first, first stays uncertain with its alert, no duplicate POSTs) and mobile layout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'robot-issues-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
