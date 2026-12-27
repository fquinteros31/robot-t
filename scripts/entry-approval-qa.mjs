import assert from 'node:assert/strict';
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
  let paused=false,reason='',passkeyList=[],recoveryRemaining=0,registrationSequence=0,resumeCalls=0;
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

  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method();
    if(path==='/api/session'){
      await route.fulfill({json:{csrf:'qa-csrf',screenId:'screen-qa',profileId:'personal',profile:{profileId:'personal',name:'Personal'},contextVersion:'ctx-qa',mode:'local'}});
      return;
    }
    if(method!=='GET')assert.equal(request.headers()['x-csrf-token'],'qa-csrf');
    if(path==='/api/emergency'&&method==='GET'){await route.fulfill({json:emergencyState()});return;}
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
  });

  await page.goto(server.url,{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Configuración',exact:true}).click();
  await page.getByRole('heading',{name:'Configuración',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Pausa de emergencia',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Llaves de acceso y recuperación',exact:true}).waitFor();

  // Pause is allowed with the session only and reports already-sent entry orders.
  await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).click();
  await page.getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
  await page.getByText(/Órdenes de entrada ya enviadas.*1.*Activaciones en cola: 2/).waitFor();
  assert.deepEqual(mutations,['pause']);
  assert.equal(approvalRequests.length,0,'pause must not ask for a passkey');

  // Resume returns 428; the client shows the summary and completes WebAuthn once.
  await page.getByRole('button',{name:'Reanudar entradas',exact:true}).click();
  await page.getByText('Entradas nuevas habilitadas',{exact:false}).waitFor();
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

  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);assert.deepEqual(rejected,[]);
  await context.close();
  console.log('Entry approval QA passed: emergency pause/resume with passkey summary, first and second passkeys, recovery codes, lost-device revoke and mobile layout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'entry-approval-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
