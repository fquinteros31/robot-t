import assert from 'node:assert/strict';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: loopback static build + mocked API. Covers P02 key replacement UI and P04 remote access screen/logout.
const server=await startQaStaticServer();
const invitations=[];
const telegramSaved={configured:false,chatId:''};
let browser,pageForFailure;
try{
  browser=await launchQaBrowser();
  const settingsBody={
    environment:'demo',configured:true,
    profiles:[
      {environment:'testnet',configured:true,apiKey:'••••••••',activeBots:false,selectionVersion:'sel-testnet'},
      {environment:'real',configured:false,apiKey:null,activeBots:false,selectionVersion:null},
    ],
    availableModes:{demo:true,testnet:true,real:false},marketOpeningTime:'10:30',stopProtectionProfiles:[],
    profile:{profileId:'personal',name:'Personal',role:'owner'},
    connections:[{environment:'testnet',configured:true,accountLabel:'Binance Testnet · UID ••••1234',selectionVersion:'sel-testnet'}],
  };
  const commonApi=async(route,path,request)=>{
    if(path==='/api/diagnostics/client'){await route.fulfill({status:204});return true;}
    if(path==='/api/public-ip'){await route.fulfill({json:{ip:'203.0.113.10',checkedAt:Date.now()}});return true;}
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
    if(path==='/api/settings/telegram'&&request.method()==='GET'){await route.fulfill({json:{stepPercent:3,configured:telegramSaved.configured,chatId:telegramSaved.chatId}});return true;}
    if(path==='/api/emergency'){await route.fulfill({json:{paused:false,openEntries:0,queuedActivations:0}});return true;}
    if(path==='/api/security/passkeys'){await route.fulfill({json:{passkeys:[],recoveryCodesRemaining:0}});return true;}
    if(path==='/api/invitations'&&request.method()==='GET'){await route.fulfill({json:{invitations}});return true;}
    return false;
  };

  // P04: unauthenticated remote visitor only sees the private login screen.
  {
    const context=await browser.newContext({viewport:{width:1440,height:900}});
    const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(10_000);
    const errors=[],rejected=[],dashboardCalls=[];
    await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const url=new URL(route.request().url()),path=url.pathname;
      if(path==='/api/session'){await route.fulfill({status:401,json:{code:'AUTH_REQUIRED',error:'Inicia sesión con Google para continuar.',mode:'vps'}});return;}
      if(await commonApi(route,path,route.request())){if(path==='/api/dashboard')dashboardCalls.push(path);return;}
      await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});
    });
    await page.goto(server.url,{waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Tu espacio de trading',exact:true}).waitFor();
    const login=page.getByRole('link',{name:'Continuar con Google',exact:true});
    await login.waitFor();
    assert.equal(await login.getAttribute('href'),'/auth/google/start');
    await page.getByRole('checkbox',{name:'Mantener mi sesión en este dispositivo'}).check();
    assert.equal(await login.getAttribute('href'),'/auth/google/start?remember=1');
    await page.getByText(/distinta del permiso temporal de operaciones/).waitFor();
    assert.equal(dashboardCalls.length,0,'unauthenticated visitor never reaches the workspace API');
    assert.deepEqual(errors,[]);assert.deepEqual(rejected,[]);
    await context.close();
  }

  // P02+P04 authenticated workspace: replace key, reject wrong account, clear secrets, logout to login screen.
  {
    const context=await browser.newContext({viewport:{width:1440,height:1000}});
    const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(10_000);
    const errors=[],rejected=[],unexpected=[],prepareBodies=[],mutations=[];
    let prepareCount=0,loggedOut=false,guest=false,locked=false,telegramTestCalls=0,telegramTestMode='ok';
    await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),path=url.pathname;
      if(path==='/api/session'){
        if(loggedOut)await route.fulfill({status:401,json:{code:'AUTH_REQUIRED',error:'Inicia sesión con Google para continuar.',mode:'vps'}});
        else if(guest)await route.fulfill({json:{csrf:'guest-csrf',mode:'vps',profileId:'guest',profile:{name:'Invitada'},remembered:true,canInvite:false,contextVersion:'guest-context'}});
        else await route.fulfill({json:{csrf:'qa-csrf',screenId:'screen-qa',profileId:'personal',profile:{profileId:'personal',name:'Personal'},email:'owner@example.test',contextVersion:'ctx-qa',mode:'vps'}});
        return;
      }
      if(guest){
        if(path==='/api/invitations')unexpected.push('guest attempted to load invitations');
        if(path==='/api/security/passkeys'){
          await route.fulfill({json:{passkeys:[{id:'phone',label:'Móvil',createdAt:new Date().toISOString()}],robotUnlockUntil:locked?0:Date.now()+25*60_000}});return;
        }
        if(path==='/api/security/lock'){
          assert.equal(request.headers()['x-csrf-token'],'guest-csrf');
          locked=true;
          await route.fulfill({json:{ok:true}});return;
        }
        if(path==='/api/settings/telegram/test'){
          telegramTestCalls++;
          if(telegramTestMode==='ok')await route.fulfill({json:{ok:true}});
          else if(telegramTestMode==='rejected')await route.fulfill({status:409,json:{code:'TELEGRAM_REJECTED',error:'Telegram rechazó el mensaje. Revisa el token y el Chat ID.'}});
          else await route.fulfill({status:502,json:{code:'TELEGRAM_UNCONFIRMED',error:'Telegram no confirmó el envío. Revisa el chat.'}});
          return;
        }
        if(path==='/api/settings/telegram/pair'){
          await route.fulfill({json:{pairingId:'guest-pair',chatLabel:'••••4321'}});return;
        }
        if(path==='/api/settings/telegram/pair/confirm'){
          assert.deepEqual(request.postDataJSON(),{pairingId:'guest-pair',code:'103240',stepPercent:3});
          telegramSaved.configured=true;telegramSaved.chatId='••••4321';
          await route.fulfill({json:{stepPercent:3,configured:true,chatId:'••••4321'}});return;
        }
      }
      if(path==='/api/settings/telegram/test'&&!guest){
        telegramTestCalls++;
        await route.fulfill({json:{ok:true}});return;
      }
      if(path==='/api/settings/binance/prepare'){
        assert.equal(request.method(),'POST');
        prepareBodies.push(request.postDataJSON());
        mutations.push(path);
        prepareCount++;
        if(prepareCount===1)await route.fulfill({json:{proposalId:'11111111-1111-4111-8111-111111111111',status:'prepared',accountLabel:'Binance Testnet · UID ••••1234',expiresAt:new Date(Date.now()+120_000).toISOString()}});
        else if(prepareCount===3)await route.fulfill({json:{proposalId:'33333333-3333-4333-8333-333333333333',status:'prepared',accountLabel:'Binance Testnet · UID ••••1234',expiresAt:new Date(Date.now()+120_000).toISOString()}});
        else await route.fulfill({status:409,json:{code:'UID_MISMATCH',error:'La nueva clave pertenece a otra cuenta de Binance. Se conserva la cuenta actual y su historial.'}});
        return;
      }
      if(path==='/api/settings/binance/confirm'){
        mutations.push(path);
        assert.equal(request.headers()['x-csrf-token'],'qa-csrf');
        assert.equal(request.headers()['x-spot-context'],'ctx-qa');
        const body=request.postDataJSON();
        if(body.proposalId==='33333333-3333-4333-8333-333333333333'){
          await route.fulfill({status:409,json:{code:'PENDING_WORK',error:'Hay robots pendientes o activaciones en cola en ese entorno: no se pueden cambiar sus credenciales.'}});return;
        }
        assert.deepEqual(body,{proposalId:'11111111-1111-4111-8111-111111111111'});
        await route.fulfill({json:{proposalId:'11111111-1111-4111-8111-111111111111',status:'applied',environment:'testnet',intent:'replace',credentialVersion:2}});
        return;
      }
      if(path==='/api/settings/binance/cancel'){mutations.push(path);await route.fulfill({json:{proposalId:request.postDataJSON()?.proposalId,status:'cancelled'}});return;}
      if(path==='/api/logout'){mutations.push(path);loggedOut=true;await route.fulfill({json:{ok:true,revoked:1}});return;}
      if(path==='/api/invitations'&&request.method()==='POST'){
        assert.equal(request.headers()['x-csrf-token'],'qa-csrf');
        assert.deepEqual(request.postDataJSON(),{email:'invitee@example.test',profileName:'Invitado'});
        mutations.push(path);
        const invitation={invitationId:'22222222-2222-4222-8222-222222222222',recipient:'invitee@example.test',profileName:'Invitado',status:'pending',createdAt:'2026-12-27T12:00:00.000Z',expiresAt:'2026-12-28T12:00:00.000Z'};
        invitations.push(invitation);
        await route.fulfill({status:201,json:{...invitation,token:'qa-invite-secret-token',acceptPath:'/auth/google/start?invitation=qa-invite-secret-token'}});
        return;
      }
      if(path==='/api/invitations/22222222-2222-4222-8222-222222222222/revoke'&&request.method()==='POST'){
        assert.equal(request.headers()['x-csrf-token'],'qa-csrf');
        mutations.push(path);
        const invitation=invitations.find(item=>item.invitationId==='22222222-2222-4222-8222-222222222222');
        if(invitation)invitation.status='revoked';
        await route.fulfill({json:{...invitation,revokedAt:'2026-12-27T12:01:00.000Z'}});
        return;
      }
      if(path==='/api/emergency/pause'&&request.method()==='POST'){
        assert.equal(request.headers()['x-csrf-token'],'qa-csrf');
        mutations.push(path);
        await route.fulfill({json:{paused:true,reason:'Pausa desde móvil',openEntries:0,queuedActivations:0}});
        return;
      }
      if(await commonApi(route,path,request))return;
      unexpected.push(`${request.method()} ${path}`);
      await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});
    });
    await page.goto(server.url,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Configuración',exact:true}).click();
    await page.getByRole('heading',{name:'Configuración',exact:true}).waitFor();
    await page.getByRole('button',{name:/Binance Testnet/}).click();
    await page.getByText('Binance Testnet · UID ••••1234',{exact:true}).waitFor();
    const sessionActions=page.locator('.session-actions');
    await sessionActions.getByRole('button',{name:'Cerrar sesión',exact:true}).waitFor();
    await sessionActions.getByRole('button',{name:'Cerrar todas las sesiones',exact:true}).waitFor();
    // M28: initial summary, grouped sections and every anchor (incl. the new
    // «Estado y copias»); entering Configuración sends no Telegram test.
    const summary=page.locator('.settings-summary');
    await summary.getByText('Sesión temporal',{exact:true}).waitFor();
    await summary.getByText(/Entradas nuevas habilitadas/).waitFor();
    await summary.getByText(/Binance Testnet: activa/).waitFor();
    await summary.getByText(/Cerrar sesión no administra las órdenes ya enviadas/).waitFor();
    for(const heading of ['Identidad y acceso','Binance','Operación','Notificaciones','Mantenimiento']){
      await page.getByRole('heading',{name:heading,exact:true}).waitFor();
    }
    for(const id of ['#summary','#security','#invitations','#connections','#emergency','#telegram','#status-and-backups']){
      assert.equal(await page.locator(id).count(),1,`${id} anchor is rendered for the owner`);
      assert.equal(await page.locator(`.settings-links a[href="${id}"]`).count(),1,`${id} has a nav link`);
    }
    await page.locator('#stop-profiles').waitFor();
    assert.equal(telegramTestCalls,0,'entering Configuración does not trigger Telegram tests');

    await page.getByRole('button',{name:'Reemplazar clave',exact:true}).click();
    const form=page.getByRole('form',{name:'Reemplazar clave de Binance'});
    await form.waitFor();
    // Step 1 of 3: before the server verifies the new account, no review
    // details (environment/continuity/block reason) are presented as checked.
    assert.match(await page.locator('.replacement-steps').innerText(),/Comprobar cuenta\s*→\s*Revisar cambios\s*→\s*Confirmar/);
    assert.equal(await page.locator('.replacement-review').count(),0,'review panel only appears after server verification');
    assert.equal((await page.locator('body').innerText()).includes('Cuenta verificada'),false);
    await form.getByPlaceholder('Nueva API Key').fill('NewKeyUi000000000001');
    await form.getByPlaceholder('Solo se envía al backend').fill('NewSecretUi000000001');
    await form.getByRole('button',{name:'Comprobar cuenta',exact:true}).click();
    const review=page.locator('.replacement-review');
    await review.waitFor();
    await review.getByText('Entorno verificado',{exact:true}).waitFor();
    await review.getByText(/Binance Testnet · UID ••••1234/).waitFor();
    await review.getByText(/Continuidad/).waitFor();
    await review.getByText(/Vence/).waitFor();
    assert.equal(await page.getByRole('form',{name:'Reemplazar clave de Binance'}).count(),0,'check form is replaced by the review step and its secrets are cleared');
    assert.deepEqual(prepareBodies[0],{environment:'testnet',intent:'replace',apiKey:'NewKeyUi000000000001',apiSecret:'NewSecretUi000000001'});
    const stored=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
    assert.equal(stored.includes('NewKeyUi'),false,'API Key is never stored in browser storage');
    assert.equal(stored.includes('NewSecretUi'),false,'Secret is never stored in browser storage');

    await page.getByRole('button',{name:'Confirmar reemplazo',exact:true}).click();
    await page.locator('.test-result').filter({hasText:/Clave reemplazada\. La cuenta y su historial se conservan en Binance Testnet \(versión 2\)/}).waitFor();
    assert.deepEqual(mutations,['/api/settings/binance/prepare','/api/settings/binance/confirm']);

    // Rejection reason is visible and the form is emptied even when preparation fails.
    await page.getByRole('button',{name:'Reemplazar clave',exact:true}).click();
    const retry=page.getByRole('form',{name:'Reemplazar clave de Binance'});
    await retry.getByPlaceholder('Nueva API Key').fill('OtherKeyUi0000000001');
    await retry.getByPlaceholder('Solo se envía al backend').fill('OtherSecretUi00000001');
    await retry.getByRole('button',{name:'Comprobar cuenta',exact:true}).click();
    await page.locator('.test-result').filter({hasText:/pertenece a otra cuenta de Binance/}).waitFor();
    assert.equal(await retry.getByPlaceholder('Nueva API Key').inputValue(),'');
    assert.equal(await retry.getByPlaceholder('Solo se envía al backend').inputValue(),'');
    assert.equal(await page.getByRole('button',{name:'Confirmar reemplazo',exact:true}).count(),0);
    // A rejected substitution keeps the previous connection active.
    await page.getByText('✓ Cuenta activa · Binance Testnet',{exact:true}).waitFor();

    // Pending work appearing at confirm time invalidates the proposal: it is
    // withdrawn through the cancel route and the old connection stays active.
    await page.getByRole('button',{name:'Cancelar reemplazo',exact:true}).click();
    await page.getByRole('button',{name:'Reemplazar clave',exact:true}).click();
    const pendingForm=page.getByRole('form',{name:'Reemplazar clave de Binance'});
    await pendingForm.getByPlaceholder('Nueva API Key').fill('PendingKeyUi000000001');
    await pendingForm.getByPlaceholder('Solo se envía al backend').fill('PendingSecretUi00001');
    await pendingForm.getByRole('button',{name:'Comprobar cuenta',exact:true}).click();
    await page.locator('.replacement-review').waitFor();
    await page.getByRole('button',{name:'Confirmar reemplazo',exact:true}).click();
    await page.locator('.test-result').filter({hasText:/Cambio bloqueado:/}).waitFor();
    await page.locator('.test-result').filter({hasText:/conexión anterior sigue activa/}).waitFor();
    assert.equal(await page.locator('.replacement-review').count(),0,'pending-work proposal is withdrawn');
    assert.ok(mutations.includes('/api/settings/binance/cancel'),'invalidated proposal is withdrawn via the cancel route');
    await page.getByText('✓ Cuenta activa · Binance Testnet',{exact:true}).waitFor();
    await page.locator('.replacement-steps').waitFor();

    // P08: private invitations are created once with CSRF and can be revoked from the owner settings.
    const invitationCard=page.getByRole('region',{name:'Invitaciones privadas'});
    await invitationCard.scrollIntoViewIfNeeded();
    const invitationForm=invitationCard.getByRole('form',{name:'Crear invitación privada'});
    await invitationForm.getByPlaceholder('persona@ejemplo.com').fill('invitee@example.test');
    await invitationForm.getByPlaceholder('Perfil de la persona invitada').fill('Invitado');
    await invitationForm.getByRole('button',{name:'Crear invitación',exact:true}).click();
    const inviteLink=invitationCard.getByLabel('Enlace de invitación');
    await inviteLink.waitFor();
    assert.match(await inviteLink.inputValue(),/\/auth\/google\/start\?invitation=qa-invite-secret-token$/);
    const browserStorage=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
    assert.equal(browserStorage.includes('qa-invite-secret-token'),false,'invitation token is never stored in browser storage');
    await invitationCard.getByRole('button',{name:'Revocar invitación',exact:true}).click();
    await invitationCard.locator('li').filter({hasText:'invitee@example.test'}).filter({hasText:'revocada'}).waitFor();
    assert.ok(mutations.includes('/api/invitations'));
    assert.ok(mutations.includes('/api/invitations/22222222-2222-4222-8222-222222222222/revoke'));

    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await page.getByRole('button',{name:'Menú',exact:true}).click();
    assert.equal(await page.getByRole('navigation',{name:'Secciones'}).getByRole('button').count(),10);
    await page.getByRole('button',{name:'Cerrar menú',exact:true}).click();
    // P07: an authorized mutation also works from the mobile layout with session and CSRF.
    await page.getByRole('button',{name:'Pausar nuevas entradas',exact:true}).click();
    await page.locator('#emergency').getByText('Entradas nuevas pausadas',{exact:false}).waitFor();
    await page.locator('.settings-summary').getByText(/Entradas nuevas pausadas/).waitFor();
    assert.ok(mutations.includes('/api/emergency/pause'));
    await sessionActions.getByRole('button',{name:'Cerrar sesión',exact:true}).click();
    await page.getByRole('link',{name:'Continuar con Google',exact:true}).waitFor();
    assert.ok(mutations.includes('/api/logout'));

    // A remembered guest manages their own security and chat on mobile.
    guest=true;loggedOut=false;
    telegramSaved.configured=false;telegramSaved.chatId='';
    await page.reload();
    await page.locator('.profile-link').click();
    await page.locator('.session-card').getByText('Dispositivo de confianza',{exact:true}).waitFor();
    await page.locator('.settings-summary').getByText(/Dispositivo de confianza/).waitFor();
    assert.equal(await page.locator('.settings-links a[href="#invitations"]').count(),0,'guest sees no dead invitations link');
    assert.equal(await page.locator('#invitations').count(),0,'guest has no rendered invitations section');
    await page.locator('.passkeys-card').getByText(/Permiso temporal de operaciones activo/).waitFor();
    assert.equal(telegramTestCalls,0,'entering Configuración as guest sends no Telegram test');
    await page.getByRole('button',{name:'Bloquear ahora'}).click();
    await page.getByText(/Las próximas operaciones volverán/).waitFor();
    await page.locator('.passkeys-card').getByText(/sin permiso activo/).waitFor();
    assert.equal(locked,true);
    assert.equal(await invitationCard.count(),0);
    const telegram=page.getByRole('region',{name:'Alertas de Telegram'});
    await telegram.getByLabel('Token del bot').fill('1234567:fakeTestTelegramToken00000');
    await telegram.getByLabel('Chat ID').fill('12344321');
    await telegram.getByRole('button',{name:'Enviar código a Telegram'}).click();
    await telegram.getByLabel('Código de Telegram').fill('103240');
    await telegram.getByRole('button',{name:'Confirmar y activar alertas'}).click();
    await telegram.getByText('✓ Telegram activo',{exact:true}).waitFor();
    await telegram.getByText(/Destino vinculado/).waitFor();
    assert.equal((await telegram.innerText()).includes('12344321'),false,'summary shows only the masked chat, never the full chat id');
    assert.equal(telegramTestCalls,0,'pairing/activating sends no test either');
    // Explicit test outcomes are distinguished: confirmed, rejected, unconfirmed.
    telegramTestMode='ok';
    await telegram.getByRole('button',{name:'Enviar mensaje de prueba',exact:true}).click();
    await telegram.getByText(/Prueba enviada y confirmada por Telegram/).waitFor();
    telegramTestMode='rejected';
    await telegram.getByRole('button',{name:'Enviar mensaje de prueba',exact:true}).click();
    await telegram.getByText(/Prueba rechazada por Telegram/).waitFor();
    telegramTestMode='uncertain';
    await telegram.getByRole('button',{name:'Enviar mensaje de prueba',exact:true}).click();
    await telegram.getByText(/Prueba enviada sin confirmar/).waitFor();
    assert.equal(telegramTestCalls,3,'only the explicit test button sends Telegram tests');
    assert.equal((await telegram.innerText()).includes('12344321'),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);assert.deepEqual(rejected,[]);
    await context.close();
  }
  // M28 local access: passkey controls are offered only after availability
  // is confirmed; a failed check shows a retry instead of the forms.
  {
    const context=await browser.newContext({viewport:{width:1440,height:1000}});
    const page=await context.newPage();pageForFailure=page;page.setDefaultTimeout(10_000);
    const errors=[],rejected=[],unexpected=[];
    let passkeysReady=false;
    await installQaExternalGuard(page,server.url,rejected,{allowHosts:['fonts.googleapis.com','fonts.gstatic.com']});
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),path=url.pathname;
      if(path==='/api/session'){await route.fulfill({json:{csrf:'local-csrf',mode:'local',profileId:'personal',profile:{name:'Personal'},contextVersion:'local-context'}});return;}
      if(path==='/api/security/passkeys'){
        if(passkeysReady)await route.fulfill({json:{passkeys:[],recoveryCodesRemaining:0,robotUnlockUntil:0}});
        else await route.fulfill({status:503,json:{code:'QA_PASSKEYS_DOWN',error:'Llaves no disponibles'}});
        return;
      }
      if(await commonApi(route,path,request))return;
      unexpected.push(`${request.method()} ${path}`);
      await route.fulfill({status:404,json:{code:'QA_UNMOCKED_API',error:'Unexpected route'}});
    });
    await page.goto(server.url,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Configuración',exact:true}).click();
    await page.locator('.settings-summary').getByText(/Acceso local/).waitFor();
    await page.getByRole('button',{name:'Reintentar comprobación',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Registrar llave de acceso',exact:true}).count(),0,'local mode offers no passkey controls before availability is confirmed');
    assert.equal(await page.getByRole('button',{name:'Generar códigos de recuperación',exact:true}).count(),0);
    passkeysReady=true;
    await page.getByRole('button',{name:'Reintentar comprobación',exact:true}).click();
    await page.getByRole('button',{name:'Registrar llave de acceso',exact:true}).waitFor();
    assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);assert.deepEqual(rejected,[]);
    await context.close();
  }
  console.log('Profile access QA passed (M28): settings summary/anchors/groups, replace-key Comprobar→Revisar→Confirmar with pending-work withdrawal, rejected substitution keeps previous connection, guest without invitations links, Telegram outcomes without entry tests or full chat, local passkey availability gate, remote login gate, invitation creation/revocation and logout.');
}catch(error){await captureQaFailure(pageForFailure,{script:'profile-access-qa.mjs',error}).catch(()=>{});throw error;}finally{await browser?.close();await server.close();}
