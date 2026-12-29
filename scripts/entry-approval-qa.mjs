import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: loopback static build + mocked stateful API. Covers P05 passkeys,
// recovery codes, emergency pause and the browser passkey confirmation round-trip.
const server=await startQaStaticServer();
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const settingsBody={
    environment:'demo',configured:true,
    profiles:[
      {environment:'testnet',configured:false,apiKey:null,activeBots:false,selectionVersion:null},
      {environment:'real',configured:false,apiKey:null,activeBots:false,selectionVersion:null},
    ],
    availableModes:{demo:true,testnet:true,real:false},marketOpeningTime:'10:30',stopProtectionProfiles:[],
    profile:{profileId:'personal',name:'Personal',role:'owner'},
    connections:[],
  };
  const commonApi=async(route,path,request)=>{
    if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return true;}
    if(path==='/api/public-ip'){await route.fulfill({json:{ip:'127.0.0.1',checkedAt:Date.now()}});return true;}
    if(path==='/api/system'){await route.fulfill({json:{storage:{running:false,deferred:false,count:0,databaseBytes:1024,walBytes:0,freeBytes:1024**3},mode:'production',uptimeSeconds:10,environment:'demo',stream:'Prueba local',denied:[],priority:{paused:false},eventLoop:{maxMs:1,p99Ms:1,utilization:0},server:{responding:true,time:new Date().toISOString()},environments:[]}});return true;}
    if(path==='/api/dashboard'){await route.fulfill({json:baseDashboard()});return true;}
    if(path==='/api/settings'&&request.method()==='GET'){await route.fulfill({json:settingsBody});return true;}
    if(path==='/api/presets/state'){await route.fulfill({json:{version:'qa-1',presets:[]}});return true;}
    if(['/api/presets','/api/activations','/api/activation-operations','/api/symbols','/api/events','/api/stop-protection/positions'].includes(path)){await route.fulfill({json:[]});return true;}
    if(path==='/api/stop-protection/activity'){await route.fulfill({json:{stepPercent:2,entries:[]}});return true;}
    if(path==='/api/stop-protection/unprotected'){await route.fulfill({json:{at:Date.now(),rows:[],pending:false,paused:false}});return true;}
    if(path==='/api/stop-protection/history'){await route.fulfill({json:{entries:[],count:0,coverage:{}}});return true;}
    if(path==='/api/daily-pnl/robots'){await route.fulfill({json:{robot:{net:'0',cost:'0',completed:0,wins:0,losing:0,flat:0,missing:0,unverifiedFees:0},tramos:{net:'0',cost:'0',completed:0},observed:{net:'0',cost:'0',completed:0}}});return true;}
    if(path==='/api/daily-pnl/manual'){await route.fulfill({json:null});return true;}
    if(path==='/api/settings/telegram'){await route.fulfill({json:{stepPercent:3,configured:false,chatId:''}});return true;}
    return false;
  };

  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(10_000);
  const errors=[],rejected=[],unexpected=[];
  await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  page.on('pageerror',error=>errors.push(error.message));
  await context.addInitScript(()=>{
    window.__qaConfirms=[];window.__qaCreateCount=0;window.__qaAuthCalls=0;
    window.confirm=(message)=>{window.__qaConfirms.push(String(message));return true;};
    class FakePublicKeyCredential{}
    window.PublicKeyCredential=FakePublicKeyCredential;
    const encoder=new TextEncoder();
    const buffer=value=>value instanceof ArrayBuffer?value:new Uint8Array(value).buffer;
    const jsonBuffer=value=>encoder.encode(JSON.stringify(value)).buffer;
    const base64url=value=>{
      const bytes=value instanceof Uint8Array?value:new Uint8Array(value);
      let text='';for(const byte of bytes)text+=String.fromCharCode(byte);
      return btoa(text).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    };
    Object.defineProperty(navigator,'credentials',{configurable:true,value:{
      async get(options){
        window.__qaAuthCalls++;
        if(window.__qaHoldAuth)await window.__qaAuthGate;
        const challenge=options?.publicKey?.challenge;
        const id='cred-1';
        return {
          id,rawId:buffer(encoder.encode(id)),type:'public-key',
          response:{
            clientDataJSON:jsonBuffer({type:'webauthn.get',challenge:base64url(buffer(challenge)),origin:location.origin}),
            authenticatorData:new Uint8Array(37).buffer,
            signature:new Uint8Array(64).buffer,
            userHandle:null,
          },
          authenticatorAttachment:'platform',
          getClientExtensionResults:()=>({}),
        };
      },
      async create(options){
        window.__qaCreateCount++;
        const challenge=options?.publicKey?.challenge;
        const id=`cred-${window.__qaCreateCount}`;
        return {
          id,rawId:buffer(encoder.encode(id)),type:'public-key',
          response:{
            clientDataJSON:jsonBuffer({type:'webauthn.create',challenge:base64url(buffer(challenge)),origin:location.origin}),
            attestationObject:new Uint8Array(16).buffer,
            getTransports:()=>['internal'],
            getPublicKeyAlgorithm:()=>-7,
            getPublicKey:()=>new Uint8Array(32).buffer,
            getAuthenticatorData:()=>new Uint8Array(37).buffer,
          },
          authenticatorAttachment:'platform',
          getClientExtensionResults:()=>({}),
        };
      },
    }});
  });

  const mutations=[];
  const approvalRequests=[];
  const pendingApprovals=new Set();
  let approvalSequence=0;
  let paused=false,reason='',passkeyList=[],recoveryRemaining=0,registrationSequence=0,resumeCalls=0,emergencyGetMode='ok',sessionExpiredEmergency=false,sessionEndpointExpired=false;
  const usedRecoveryCodes=new Set();

  const emergencyState=()=>({paused,...(reason?{reason}:{}),openEntries:paused?1:0,queuedActivations:paused?2:0});
  const issueApproval=async(route,action,details={})=>{
    approvalSequence++;
    const approvalId=`11111111-1111-4111-8111-${String(approvalSequence).padStart(12,'0')}`;
    pendingApprovals.add(approvalId);
    approvalRequests.push(action);
    await route.fulfill({status:428,json:{
      code:'APPROVAL_REQUIRED',error:'Confirma esta acción con una llave de acceso.',
      approval:{
        approvalId,action,expiresAt:'2026-12-27T12:02:00.000Z',
        summary:{action,environment:'demo',details},
        options:{challenge:`auth-challenge-${approvalSequence}`,rpId:'127.0.0.1',allowCredentials:passkeyList.map(item=>({id:item.id,type:'public-key',transports:['internal']})),timeout:120000,userVerification:'required'},
      },
    }});
  };
  const consumeApproval=(body)=>{
    assert.equal(typeof body.approvalId,'string');
    assert.equal(pendingApprovals.has(body.approvalId),true,'approval references must come from the server challenge');
    assert.equal(typeof body.approvalResponse?.id,'string');
    pendingApprovals.delete(body.approvalId);
  };

  const handleApiRoute=async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return;}
    if(path==='/api/session'){
      if(sessionEndpointExpired){await route.fulfill({status:401,json:{code:'AUTH_REQUIRED',error:'Inicia sesión con Google para continuar.',mode:'vps'}});return;}
      await route.fulfill({json:{csrf:'qa-csrf',screenId:'screen-qa',profileId:'personal',profile:{profileId:'personal',name:'Personal'},contextVersion:'ctx-qa',mode:'local'}});
      return;
    }
    if(method!=='GET')assert.equal(request.headers()['x-csrf-token'],'qa-csrf');
    if(path==='/api/emergency'&&method==='GET'){
      if(sessionExpiredEmergency){await route.fulfill({status:403,json:{code:'LOCAL_SESSION_EXPIRED',error:'Tu sesión venció. Vuelve a iniciar sesión para continuar.'}});return;}
      if(emergencyGetMode==='fail'){await route.fulfill({status:503,json:{code:'QA_DOWN',error:'sin conexión simulada'}});return;}
      if(emergencyGetMode==='empty'){await route.fulfill({json:{}});return;}
      if(emergencyGetMode==='stale'){await new Promise(resolve=>setTimeout(resolve,900));await route.fulfill({json:{paused:false,openEntries:0,queuedActivations:0}});return;}
      if(emergencyGetMode==='nocounters'){await route.fulfill({json:{paused:true}});return;}
      await route.fulfill({json:emergencyState()});return;
    }
    if(path==='/api/emergency/pause'&&method==='POST'){
      const body=request.postDataJSON();
      paused=true;reason=body.reason||'';mutations.push('pause');
      await route.fulfill({json:emergencyState()});return;
    }
    if(path==='/api/emergency/resume'&&method==='POST'){
      const body=request.postDataJSON()??{};
      if(!body.approvalId){await issueApproval(route,'Reanudar nuevas entradas');return;}
      consumeApproval(body);
      paused=false;reason='';resumeCalls++;mutations.push('resume');
      await route.fulfill({json:{...emergencyState(),queueResumed:true}});return;
    }
    if(path==='/api/security/passkeys'&&method==='GET'){
      await route.fulfill({json:{passkeys:passkeyList,recoveryCodesRemaining:recoveryRemaining}});return;
    }
    if(path==='/api/security/passkeys/options'&&method==='POST'){
      registrationSequence++;
      await route.fulfill({json:{
        registrationId:`22222222-2222-4222-8222-${String(registrationSequence).padStart(12,'0')}`,
        options:{
          challenge:`registration-challenge-${registrationSequence}`,rp:{name:'robot-t',id:'127.0.0.1'},
          user:{id:'dXNlcg',name:'owner',displayName:'owner'},
          pubKeyCredParams:[{alg:-7,type:'public-key'}],timeout:60000,attestation:'none',
          excludeCredentials:passkeyList.map(item=>({id:item.id,type:'public-key',transports:['internal']})),
          authenticatorSelection:{residentKey:'preferred',userVerification:'required'},
        },
      }});return;
    }
    if(path==='/api/security/passkeys'&&method==='POST'){
      const body=request.postDataJSON();
      if(passkeyList.length>0&&!body.approvalId){await issueApproval(route,'Registrar llave de acceso',{label:body.label});return;}
      if(body.approvalId)consumeApproval(body);
      const created={id:body.response?.id??'cred-x',label:body.label??`Llave ${passkeyList.length+1}`,createdAt:new Date().toISOString(),deviceType:'singleDevice',backedUp:false};
      passkeyList.push(created);mutations.push('register');
      await route.fulfill({json:created});return;
    }
    const revokeMatch=path.match(/^\/api\/security\/passkeys\/([^/]+)\/revoke$/);
    if(revokeMatch&&method==='POST'){
      const id=decodeURIComponent(revokeMatch[1]),body=request.postDataJSON()??{};
      if(!body.recoveryCode){
        if(!body.approvalId){await issueApproval(route,'Retirar llave de acceso');return;}
        consumeApproval(body);
      }else{
        if(body.approvalId)consumeApproval(body);
        if(usedRecoveryCodes.has(body.recoveryCode)){await route.fulfill({status:400,json:{code:'RECOVERY_CODE_INVALID',error:'El código de recuperación no es válido o ya fue utilizado.'}});return;}
        usedRecoveryCodes.add(body.recoveryCode);
        recoveryRemaining=Math.max(0,recoveryRemaining-1);
      }
      passkeyList=passkeyList.filter(item=>item.id!==id);mutations.push(body.recoveryCode?'revoke-recovery':'revoke');
      await route.fulfill({json:{id,revokedAt:new Date().toISOString(),remaining:recoveryRemaining}});return;
    }
    if(path==='/api/security/recovery-codes'&&method==='POST'){
      const body=request.postDataJSON();
      if(passkeyList.length>0&&!body.approvalId){await issueApproval(route,'Generar códigos de recuperación');return;}
      if(body.approvalId)consumeApproval(body);
      recoveryRemaining=body.count??8;mutations.push('recovery');
      await route.fulfill({json:{codes:['AAAA-BBBB-CCCC-DDDD','EEEE-FFFF-GGGG-HHHH']}});return;
    }
    if(await commonApi(route,path,request))return;
    unexpected.push(`${method} ${path}`);
    await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});
  };
  await page.route('**/api/**',handleApiRoute);

  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByRole('heading',{name:'Configuración',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Pausa de emergencia',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Llaves de acceso y recuperación',exact:true}).waitFor();

  // Pause is allowed with the session only and reports already-sent entry orders.
  await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await page.getByText(/Órdenes de entrada ya enviadas.*1.*Activaciones en cola: 2/).waitFor();
  assert.deepEqual(mutations,['pause']);
  assert.equal(approvalRequests.length,0,'pause must not ask for a passkey');

  // Resume returns 428; the client shows the summary and completes WebAuthn once.
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas habilitadas',{exact:false}).waitFor();
  assert.equal(resumeCalls,1);
  assert.deepEqual(approvalRequests,['Reanudar nuevas entradas']);
  assert.equal(mutations.filter(item=>item==='resume').length,1);
  const confirms=await page.evaluate(()=>window.__qaConfirms);
  assert.ok(confirms.some(message=>message.includes('Reanudar nuevas entradas')));
  assert.equal(await page.evaluate(()=>window.__qaAuthCalls),1);

  // First passkey registration is private bootstrap without an approval prompt.
  const form=page.getByRole('form',{name:'Registrar llave de acceso'});
  await form.getByPlaceholder('Teléfono, PC, llave física…').fill('Teléfono');
  await form.getByRole('button',{name:'Registrar llave de acceso',exact:true}).click();
  await page.locator('.passkeys-card .test-result').filter({hasText:/Llave registrada: Teléfono/}).waitFor();
  await page.locator('.passkeys-card li').filter({hasText:/Teléfono/}).waitFor();
  await page.getByText(/Solo tienes una llave/).waitFor();
  assert.equal(approvalRequests.length,1);

  // Second key requires approval and coexists with the first.
  await form.getByPlaceholder('Teléfono, PC, llave física…').fill('PC');
  await form.getByRole('button',{name:'Registrar llave de acceso',exact:true}).click();
  await page.locator('.passkeys-card .test-result').filter({hasText:/Llave registrada: PC/}).waitFor();
  await page.locator('.passkeys-card li').filter({hasText:/PC/}).waitFor();
  assert.equal(await page.locator('.passkeys-card li').count(),2);
  assert.deepEqual(approvalRequests,['Reanudar nuevas entradas','Registrar llave de acceso']);
  assert.equal(await page.evaluate(()=>window.__qaAuthCalls),2);

  // Recovery codes are shown once after passkey confirmation and remain server-side hashed.
  await page.getByRole('button',{name:'Generar códigos de recuperación',exact:true}).click();
  await page.locator('.passkeys-card pre').filter({hasText:/AAAA-BBBB-CCCC-DDDD/}).waitFor();
  await page.getByText(/Códigos de recuperación disponibles: 8/).waitFor();
  assert.deepEqual(approvalRequests,['Reanudar nuevas entradas','Registrar llave de acceso','Generar códigos de recuperación']);
  assert.equal(await page.evaluate(()=>window.__qaAuthCalls),3);
  const stored=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
  assert.equal(stored.includes('AAAA-BBBB'),false,'recovery codes must not be stored in browser storage');

  // Losing a device: a single-use recovery code revokes the key without a passkey prompt.
  await page.getByPlaceholder('XXXX-XXXX-XXXX-XXXX').fill('AAAA-BBBB-CCCC-DDDD');
  const authCallsBeforeRecovery=await page.evaluate(()=>window.__qaAuthCalls);
  await page.locator('.passkeys-card li').filter({hasText:/Teléfono/}).getByRole('button',{name:'Retirar',exact:true}).click();
  await page.locator('.passkeys-card .test-result').filter({hasText:/código de recuperación/}).waitFor();
  assert.equal(await page.evaluate(()=>window.__qaAuthCalls),authCallsBeforeRecovery,'recovery revoke must not prompt for the lost passkey');
  assert.equal(await page.locator('.passkeys-card li').count(),1);
  await page.getByText(/Códigos de recuperación disponibles: 7/).waitFor();

  // Revoking the remaining key without a code requires passkey confirmation.
  await page.getByPlaceholder('XXXX-XXXX-XXXX-XXXX').fill('');
  await page.locator('.passkeys-card li').filter({hasText:/PC/}).getByRole('button',{name:'Retirar',exact:true}).click();
  await page.getByText('Sin llaves registradas.').waitFor();
  assert.ok(approvalRequests.includes('Retirar llave de acceso'));
  assert.equal(await page.locator('.passkeys-card li').count(),1);

  // M01: a failed/empty emergency read must not claim entries are enabled.
  emergencyGetMode='fail';
  const pausesBeforeFailedRead=mutations.filter(item=>item==='pause').length;
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByText('No se pudo confirmar el estado de las entradas',{exact:false}).waitFor();
  await page.getByRole('button',{name:'Reintentar consulta',exact:true}).waitFor();
  await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Reanudar entradas',exact:true}).count(),0,'resume requires a confirmed pause');
  // Pause can still be requested while the read fails; the POST is sent once.
  await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  assert.equal(mutations.filter(item=>item==='pause').length,pausesBeforeFailedRead+1);
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).waitFor();
  emergencyGetMode='ok';

  // M01: a slow stale GET (paused:false) overtaken by a successful pause POST
  // must be discarded by generation; the loading text shows meanwhile.
  paused=false;reason='';
  emergencyGetMode='stale';
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByText('Consultando pausa…',{exact:false}).waitFor();
  await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await page.waitForTimeout(1300);
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).waitFor();
  emergencyGetMode='ok';
  emergencyGetMode='nocounters';
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.locator('.emergency-card').getByText(/Órdenes de entrada ya enviadas que aún pueden ejecutarse: Sin información/).waitFor();
  await page.locator('.emergency-card').getByText(/Activaciones en cola: Sin información/).waitFor();
  emergencyGetMode='ok';

  // M10: changing the profile context (via another tab's storage broadcast)
  // while WebAuthn authentication is pending must discard the approval:
  // the approved request is never sent to the server.
  const page2=await context.newPage();
  await page2.goto(server.url,{waitUntil:'domcontentloaded'});
  const authCallsBefore=await page.evaluate(()=>window.__qaAuthCalls);
  const resumeCallsBefore=resumeCalls;
  await page.evaluate(()=>{window.__qaHoldAuth=true;window.__qaAuthGate=new Promise(resolve=>{window.__qaReleaseAuth=resolve;});});
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).click();
  await expect.poll(async()=>page.evaluate(()=>window.__qaAuthCalls),{timeout:5000}).toBe(authCallsBefore+1);
  await page.evaluate(()=>{window.__qaScopeChanged=new Promise(resolve=>window.addEventListener('spot-profile-changed',()=>resolve(true),{once:true}));});
  await page2.evaluate(()=>localStorage.setItem('spot.context-scope','other-profile'));
  await page.evaluate(()=>window.__qaScopeChanged);
  await page.evaluate(()=>window.__qaReleaseAuth());
  await page.waitForTimeout(800);
  assert.equal(resumeCalls,resumeCallsBefore,'approval must never be sent after the context changed');
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).waitFor();
  await page2.close();

  // M13: topbar pause from Robots, persistent strip in Historial, «Revisar
  // pausa» landing on the emergency card, two-tab sync and expired session.
  const m13ResumeBefore=resumeCalls;
  const m13ApprovalsBefore=approvalRequests.length;
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas habilitadas',{exact:false}).waitFor();
  assert.equal(resumeCalls,m13ResumeBefore+1);
  assert.equal(approvalRequests.length,m13ApprovalsBefore+1);
  await expect.poll(()=>page.locator('.emergency-strip').count()).toBe(0);
  await page.getByRole('button',{name:'Pausar entradas',exact:true}).waitFor();

  const tabB=await context.newPage();tabB.setDefaultTimeout(10_000);
  tabB.on('pageerror',error=>errors.push(error.message));
  await installQaExternalGuard(tabB,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
  await tabB.route('**/api/**',handleApiRoute);
  await tabB.goto(server.url,{waitUntil:'domcontentloaded'});
  await tabB.getByRole('button',{name:'Pausar entradas',exact:true}).waitFor();
  await tabB.evaluate(()=>{window.__m13Marker='tab-b';});

  // Pause from the topbar while staying in Robots (no passkey, no navigation).
  await page.bringToFront();
  await page.getByRole('button',{name:'Robots',exact:true}).click();
  await page.getByRole('heading',{name:'Robots configurados',exact:true}).waitFor();
  const pausesBeforeTopbar=mutations.filter(item=>item==='pause').length;
  const approvalsBeforeTopbar=approvalRequests.length;
  const topbarPause=page.getByRole('button',{name:'Pausar entradas',exact:true});
  await topbarPause.waitFor();
  assert.equal(await topbarPause.isEnabled(),true);
  assert.equal(await page.locator('.emergency-strip').count(),0);
  await topbarPause.click();
  await page.locator('.emergency-strip').filter({hasText:'Entradas pausadas'}).waitFor();
  await page.locator('.emergency-strip').getByText(/Entradas ya enviadas que aún pueden ejecutarse: 1/).waitFor();
  await page.locator('.emergency-strip').getByText(/Activaciones en cola: 2/).waitFor();
  assert.equal(mutations.filter(item=>item==='pause').length,pausesBeforeTopbar+1);
  assert.equal(approvalRequests.length,approvalsBeforeTopbar,'topbar pause must not ask for a passkey');
  assert.equal(await page.getByRole('button',{name:'Pausar entradas',exact:true}).count(),0,'confirmed pause hides the topbar button');
  await page.getByRole('heading',{name:'Robots configurados',exact:true}).waitFor();

  // Second tab in the same context syncs the pause without reloading.
  await tabB.bringToFront();
  await tabB.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await tabB.locator('.emergency-strip').filter({hasText:'Entradas pausadas'}).waitFor();
  assert.equal(await tabB.evaluate(()=>window.__m13Marker),'tab-b','second tab must sync without a reload');
  assert.equal(await tabB.getByRole('button',{name:'Pausar entradas',exact:true}).count(),0);

  // The strip stays visible after switching to Historial.
  await page.bringToFront();
  await page.getByRole('button',{name:'Historial',exact:true}).click();
  await page.getByRole('heading',{name:'Historial',exact:true}).waitFor();
  await page.locator('.emergency-strip').filter({hasText:'Entradas pausadas'}).waitFor();
  await page.locator('.emergency-strip').getByText(/Activaciones en cola: 2/).waitFor();
  await page.locator('.emergency-strip').getByRole('button',{name:'Revisar pausa',exact:true}).waitFor();

  // «Revisar pausa» lands on (scrolls to) the emergency card in Configuración.
  await page.locator('.emergency-strip').getByRole('button',{name:'Revisar pausa',exact:true}).click();
  await page.getByRole('heading',{name:'Configuración',exact:true}).waitFor();
  await page.locator('#emergency .emergency-card').waitFor();
  await page.getByRole('heading',{name:'Pausa de emergencia',exact:true}).waitFor();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await expect.poll(async()=>page.evaluate(()=>{
    const rect=document.getElementById('emergency')?.getBoundingClientRect();
    return !!rect&&rect.top>=-4&&rect.top<window.innerHeight&&rect.bottom>0;
  }),{timeout:8000}).toBe(true);
  const m13Landing=await page.evaluate(()=>{
    const active=document.activeElement;
    return {hash:location.hash,tag:active?.tagName??'',inCard:!!document.querySelector('#emergency .emergency-card')?.contains(active)};
  });
  assert.equal(m13Landing.hash,'#emergency');
  assert.ok(m13Landing.tag==='H1'||m13Landing.inCard,'anchor landing must focus the heading or the emergency card');

  // Resume from the card; the second tab syncs back to unpaused without reloading.
  const resumesBeforeSync=resumeCalls;
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas habilitadas',{exact:false}).waitFor();
  assert.equal(resumeCalls,resumesBeforeSync+1);
  await expect.poll(()=>page.locator('.emergency-strip').count()).toBe(0);
  await tabB.bringToFront();
  await tabB.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await tabB.getByRole('button',{name:'Pausar entradas',exact:true}).waitFor();
  assert.equal(await tabB.evaluate(()=>window.__m13Marker),'tab-b','second tab must sync the resume without a reload');
  assert.equal(await tabB.locator('.emergency-strip').count(),0);
  await tabB.close();
  await page.bringToFront();

  // Re-pause so the expired-session check runs against a confirmed pause.
  const pausesBeforeRepause=mutations.filter(item=>item==='pause').length;
  await page.getByRole('button',{name:'Pausar entradas',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  assert.equal(mutations.filter(item=>item==='pause').length,pausesBeforeRepause+1);

  // Expired session (403 LOCAL_SESSION_EXPIRED on the emergency read): the UI
  // must keep the last known paused value as stale, offer neither «enabled»
  // nor resume, send no mutation and stay navigable.
  const mutationsBeforeExpiry=[...mutations];
  const approvalsBeforeExpiry=approvalRequests.length;
  const resumesBeforeExpiry=resumeCalls;
  sessionExpiredEmergency=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.locator('.emergency-card').getByText('No se pudo confirmar el estado de las entradas',{exact:false}).waitFor();
  await page.locator('.emergency-card').getByText(/Tu sesión venció/).waitFor();
  await page.locator('.emergency-card').getByText(/Último valor conocido: pausadas/).waitFor();
  await page.locator('.emergency-strip').filter({hasText:'Sin actualizar'}).waitFor();
  await page.getByRole('button',{name:'Reintentar consulta',exact:true}).waitFor();
  await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Reanudar entradas',exact:true}).count(),0,'an unconfirmed pause must not offer resume');
  assert.deepEqual(mutations,mutationsBeforeExpiry);
  assert.equal(approvalRequests.length,approvalsBeforeExpiry);
  assert.equal(resumeCalls,resumesBeforeExpiry);
  await page.getByRole('button',{name:'Historial',exact:true}).click();
  await page.getByRole('heading',{name:'Historial',exact:true}).waitFor();
  await page.locator('.emergency-strip').filter({hasText:'Sin actualizar'}).waitFor();
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByRole('heading',{name:'Configuración',exact:true}).waitFor();
  sessionExpiredEmergency=false;
  await page.getByRole('button',{name:'Reintentar consulta',exact:true}).click();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await expect.poll(async()=>(await page.locator('.emergency-strip').innerText()).includes('Sin actualizar')).toBe(false);

  // Expired session endpoint (401 on /api/session): safe login screen, no app
  // chrome and no mutation; restoring the session recovers without a crash.
  sessionEndpointExpired=true;
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('heading',{name:'Tu espacio de trading',exact:true}).waitFor();
  await page.getByRole('link',{name:'Continuar con Google',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Configuración',exact:true}).count(),0,'expired session must not show the app shell');
  assert.equal(await page.getByRole('button',{name:'Pausar entradas',exact:true}).count(),0);
  assert.deepEqual(mutations,mutationsBeforeExpiry);
  assert.equal(resumeCalls,resumesBeforeExpiry);
  sessionEndpointExpired=false;
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByRole('heading',{name:'Pausa de emergencia',exact:true}).waitFor();
  await page.locator('.emergency-card').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await page.locator('.emergency-strip').filter({hasText:'Entradas pausadas'}).waitFor();

  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);assert.deepEqual(rejected,[]);
  await context.close();
  console.log('Entry approval QA passed: emergency pause/resume with passkey summary, first and second passkeys, recovery codes, lost-device revoke, M13 topbar pause / persistent strip / Revisar pausa landing / two-tab sync / expired session, and mobile layout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'entry-approval-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
