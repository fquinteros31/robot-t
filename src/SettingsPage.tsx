import {lazy,useEffect,useRef,useState} from 'react';
import {api} from './api';
import {PublicIp} from './PublicIp';
import {SystemStatus} from './SystemStatus';
import {TelegramAlertSettingsCard} from './TelegramAlertSettings';
import type {EmergencyStateController} from './useEmergencyState';
import {DEFAULT_MARKET_OPENING_TIME,isMarketOpeningTime,MARKET_SESSION_CLOSE} from '../shared/market-session';
import {Alert,Icon,date,environmentName,type Settings} from './ui-common';
import {
  buildSettingsSummaryRows,maskAccountLabel,proposalInvalidationReason,REPLACEMENT_STEPS,
  sessionValidityText,settingsNavLinks,type ReplacementProposalSnapshot,
} from './settings-access';

const StopProfilesSettings=lazy(()=>import('./StopProfilesSettings').then(m=>({default:m.StopProfilesSettings})));
const PasskeysSettings=lazy(()=>import('./PasskeysSettings').then(m=>({default:m.PasskeysSettings})));
const InvitationsSettings=lazy(()=>import('./PasskeysSettings').then(m=>({default:m.InvitationsSettings})));
const EmergencyPauseCard=lazy(()=>import('./PasskeysSettings').then(m=>({default:m.EmergencyPauseCard})));

export type SettingsAction=(fn:()=>Promise<unknown>,message?:string)=>Promise<void>;
export interface MarketSessionSettingsProps{openingTime:string;busy:boolean;action:SettingsAction;}
interface BinanceConnectionsProps{settings?:Settings;busy:boolean;action:SettingsAction;}
export interface SettingsPageProps{settings?:Settings;busy:boolean;action:SettingsAction;canInvite:boolean;remote:boolean;profileName?:string;email?:string;remembered?:boolean;emergencyState:EmergencyStateController;onLogout:(all?:boolean)=>Promise<void>;}

interface ReplacementProposal extends ReplacementProposalSnapshot{accountLabel:string;environment:'testnet'|'real';}

export function MarketSessionSettings({openingTime,busy,action}:MarketSessionSettingsProps){
  const [draft,setDraft]=useState(openingTime);
  function save(event:React.FormEvent){
    event.preventDefault();
    if(!isMarketOpeningTime(draft)||draft===openingTime)return;
    void action(()=>api('/settings/market-session',{openingTime:draft},'PUT'),'Hora de apertura guardada.');
  }
  return <section className="settings-card market-session-card" aria-labelledby="market-session-title">
    <h2 id="market-session-title"><Icon name="clock"/>Sesión de mercado</h2>
    <p className="hint">Define desde qué hora de Chile calcular la variación de sesión y la distancia al mínimo en los robots normales. La sesión cierra a las {MARKET_SESSION_CLOSE}.</p>
    <form onSubmit={save}><fieldset disabled={busy}>
      <label className="field">Hora de apertura<input type="time" required max="17:59" value={draft} onChange={event=>setDraft(event.target.value)}/></label>
      <button className="button primary" disabled={!isMarketOpeningTime(draft)||draft===openingTime}>Guardar hora de apertura</button>
    </fieldset></form>
  </section>;
}

function BinanceConnections({settings,busy,action}:BinanceConnectionsProps){
  const [apiKey,setKey]=useState('');const [apiSecret,setSecret]=useState('');const [env,setEnv]=useState<'testnet'|'real'>('testnet');const [result,setResult]=useState('');const [testing,setTesting]=useState(false);const [deleting,setDeleting]=useState(false);
  const [replacing,setReplacing]=useState(false);const [proposal,setProposal]=useState<ReplacementProposal|null>(null);
  const proposalRef=useRef<ReplacementProposal|null>(null);
  const profile=settings?.profiles.find(p=>p.environment===env);
  const connection=settings?.connections?.find(item=>item.environment===env);
  const reconnect=connection?.linked&&!profile?.configured;
  function clearSecrets(){setKey('');setSecret('');}
  function updateProposal(next:ReplacementProposal|null){proposalRef.current=next;setProposal(next);}
  // Withdraw a prepared proposal: clear sensitive fields, forget it locally and
  // remove it on the server through the existing cancel route (best effort).
  function withdrawProposal(message?:string,opts:{keepReplacing?:boolean}={}){
    const current=proposalRef.current;
    updateProposal(null);clearSecrets();
    if(!opts.keepReplacing)setReplacing(false);
    if(message!==undefined)setResult(message);
    if(current)void api('/settings/binance/cancel',{proposalId:current.proposalId},'POST').catch(()=>{});
  }
  function selectProfile(value:'testnet'|'real'){
    if(proposalRef.current)withdrawProposal('',{keepReplacing:false});
    setEnv(value);clearSecrets();setResult('');setDeleting(false);setReplacing(false);updateProposal(null);
  }
  async function test(){setTesting(true);setResult('');try{const r=await api<{message:string}>('/settings/test',apiKey||apiSecret?{apiKey,apiSecret,environment:env}:{environment:env});setResult(`${r.message}${apiSecret?' Vuelve a introducir el Secret si deseas guardar estas credenciales.':''}`);}catch(e){setResult((e as Error).message);}finally{clearSecrets();setTesting(false);}}
  async function save(e:React.FormEvent){e.preventDefault();try{await action(()=>api('/settings',{apiKey,apiSecret,environment:env},'PUT'),'Credenciales cifradas y conexión comprobada.');}finally{clearSecrets();}}
  async function prepareReplace(e:React.FormEvent){
    e.preventDefault();setTesting(true);setResult('');
    const intent=reconnect?'recover':'replace';
    const snapshot={activeBots:profile?.activeBots??false,selectionVersion:profile?.selectionVersion??null};
    try{
      const prepared=await api<{proposalId:string;accountLabel:string;expiresAt:string}>('/settings/binance/prepare',{environment:env,intent,apiKey,apiSecret},'POST');
      // Only now, after the server verified the candidate account, may the UI
      // show the environment, continuity and block details of the review step.
      updateProposal({...prepared,environment:env,intent,...snapshot});
    }catch(error){setResult((error as Error).message);}
    finally{clearSecrets();setTesting(false);}
  }
  async function confirmReplace(){
    const current=proposalRef.current;if(!current)return;setTesting(true);
    let failure:{code?:string;message:string}|undefined;
    try{
      // `action` reports failures itself and does not rethrow, so capture the
      // failure here and classify it once the call settles.
      await action(async()=>{
        try{
          const applied=await api<{credentialVersion:number}>('/settings/binance/confirm',{proposalId:current.proposalId},'POST');
          updateProposal(null);setReplacing(false);
          setResult(`Clave reemplazada. La cuenta y su historial se conservan en ${environmentName[current.environment]} (versión ${applied.credentialVersion}).`);
        }catch(error){failure={code:(error as {code?:string}).code,message:(error as Error).message};throw error;}
      });
      clearSecrets();
      if(failure){
        const pending=failure.code==='PENDING_WORK'||/pendientes|en cola/i.test(failure.message);
        const gone=failure.code==='PROPOSAL_NOT_FOUND'||/no existe|consumida|venci/i.test(failure.message);
        if(pending)withdrawProposal(`Cambio bloqueado: ${failure.message} La propuesta fue retirada; tu conexión anterior sigue activa.`,{keepReplacing:true});
        else if(gone)withdrawProposal('La propuesta venció o ya fue utilizada. Vuelve a comprobar la cuenta.',{keepReplacing:true});
        else setResult(failure.message);
      }
    }finally{setTesting(false);}
  }
  function cancelReplace(){withdrawProposal('');}
  // Expire the proposal client-side at its server-provided deadline.
  useEffect(()=>{
    if(!proposal)return;
    const expires=Date.parse(proposal.expiresAt);if(Number.isNaN(expires))return;
    const timer=setTimeout(()=>withdrawProposal('La propuesta venció. Vuelve a comprobar la cuenta; tu conexión anterior no cambió.',{keepReplacing:true}),Math.max(0,expires-Date.now()));
    return ()=>clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[proposal]);
  // If pending work or the account selection changes after preparation, the
  // proposal captured at «Comprobar cuenta» no longer matches: withdraw it.
  useEffect(()=>{
    const current=proposalRef.current;
    if(current){
      const reason=proposalInvalidationReason(current,{activeBots:profile?.activeBots,selectionVersion:profile?.selectionVersion},Date.now());
      if(reason==='pending-work')withdrawProposal('Cambio bloqueado: apareció trabajo pendiente en este entorno. La propuesta fue retirada; tu conexión anterior sigue activa.',{keepReplacing:true});
      else if(reason==='changed')withdrawProposal('La cuenta seleccionada cambió. La propuesta fue retirada; vuelve a comprobar la cuenta.',{keepReplacing:true});
      else if(reason==='expired')withdrawProposal('La propuesta venció. Vuelve a comprobar la cuenta; tu conexión anterior no cambió.',{keepReplacing:true});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[profile?.activeBots,profile?.selectionVersion]);
  // On profile change or unmount, drop sensitive fields and withdraw the proposal.
  useEffect(()=>{
    const onProfileChanged=()=>withdrawProposal(undefined,{keepReplacing:false});
    window.addEventListener('spot-profile-changed',onProfileChanged);
    return ()=>{
      window.removeEventListener('spot-profile-changed',onProfileChanged);
      const current=proposalRef.current;proposalRef.current=null;
      if(current)void api('/settings/binance/cancel',{proposalId:current.proposalId},'POST').catch(()=>{});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const stepIndex=proposal?1:0;
  return <div className="settings-grid"><section className="settings-card" aria-label="Conexión Binance">
    <h2><Icon name="settings"/>Conexión Binance</h2>
    {settings?.vps&&<p className="test-result" role="status">{settings.vps.realEnabled
      ?`VPS · Topes por perfil de ${settings.vps.maxOrderUsdt} USDT por orden y ${settings.vps.maxExposureUsdt} USDT de exposición. Tu perfil puede tener límites inferiores.`
      :'VPS en ensayo · Solo puedes usar Prueba local y Testnet. Binance Real está deshabilitado en el servidor.'}</p>}
    <p className="hint">Configura Testnet y Real por separado. Las claves se guardan cifradas en el servidor. Puedes copiar su IP para limitar el acceso desde Binance.</p>
    <PublicIp/>
  <div className="segmented">{(['testnet','real'] as const).map(value=>{const configured=settings?.profiles.find(p=>p.environment===value)?.configured;const blocked=value==='real'&&settings?.vps?.realEnabled===false;return <button type="button" key={value} className={env===value?'selected':''} disabled={busy||testing||blocked} onClick={()=>selectProfile(value)}>{environmentName[value]} {blocked?'· Deshabilitada':configured?'· Activa ✓':'· Sin configurar'}</button>;})}</div>
  {profile?.configured||reconnect?<>
    {profile?.configured?<div className="configured active-connection" role="status" aria-label={`Cuenta ${environmentName[env]} activa`}>
      <strong className="active-badge">✓ Cuenta activa · {environmentName[env]}</strong>
      {connection&&<span>Cuenta <strong>{maskAccountLabel(connection.accountLabel)}</strong></span>}
      <span>API Key <strong>Ingresada (oculta)</strong></span>
      <span>Secret <strong>Ingresado (oculto)</strong></span>
    </div>:<p className="test-result">Esta cuenta ya estaba vinculada. Para volver a conectarla, el servidor comprobará que la nueva clave pertenece al mismo usuario antes de confirmar la continuidad de su historial.</p>}
    <p className="hint">Para cambiar la clave, usa «Reemplazar clave». El servidor verificará la cuenta antes de confirmar cualquier cambio; la conexión actual no se toca hasta entonces.</p>
    {profile?.activeBots&&!replacing&&!proposal&&<Alert>Hay robots pendientes, programados o activaciones en cola en {environmentName[env]}. Conserva sus credenciales para mantener el inicio y el monitoreo.</Alert>}
    <div className="settings-actions">{!reconnect&&<button type="button" className="button secondary" disabled={testing||busy} onClick={()=>void test()}>{testing?'Comprobando…':'Probar conexión'}</button>}<button type="button" className="button primary" disabled={testing||busy||replacing} onClick={()=>{setReplacing(true);setResult('');}}>{reconnect?'Volver a conectar':'Reemplazar clave'}</button></div>
    {(replacing||proposal)&&<ol className="replacement-steps" aria-label={`Pasos para reemplazar la clave: ${REPLACEMENT_STEPS.join(' → ')}`}>
      {REPLACEMENT_STEPS.map((label,index)=><li key={label} aria-current={index===stepIndex?'step':undefined} className={index<stepIndex?'is-done':index===stepIndex?'is-current':''}>{index>0&&<span aria-hidden="true"> → </span>}{label}</li>)}
    </ol>}
    {replacing&&!proposal&&<form onSubmit={prepareReplace} aria-label="Reemplazar clave de Binance"><p className="hint">Introduce la nueva clave. El servidor comprobará la cuenta antes de mostrarte los cambios; todavía no se modifica nada y la conexión actual se conserva.</p><fieldset disabled={busy||testing}><label className="field">Nueva API Key de {environmentName[env]}<input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e=>setKey(e.target.value)} placeholder="Nueva API Key" minLength={16} required/></label><label className="field">Nuevo API Secret<input type="password" autoComplete="new-password" spellCheck={false} value={apiSecret} onChange={e=>setSecret(e.target.value)} placeholder="Solo se envía al backend" minLength={16} required/></label><div className="settings-actions"><button type="button" className="button secondary" disabled={testing||busy} onClick={()=>void cancelReplace()}>Cancelar reemplazo</button><button className="button primary" disabled={testing||busy||!apiKey||!apiSecret}>{testing?'Comprobando cuenta…':'Comprobar cuenta'}</button></div></fieldset></form>}
    {proposal&&<div className="inline-confirm replacement-review" role="status" aria-label="Revisar cambios">
      <strong>Revisar cambios</strong>
      <dl className="replacement-review-details">
        <div><dt>Entorno verificado</dt><dd>{environmentName[proposal.environment]}</dd></div>
        <div><dt>Cuenta verificada</dt><dd>{maskAccountLabel(proposal.accountLabel)}</dd></div>
        <div><dt>Continuidad</dt><dd>Si confirmas, la cuenta y su historial se conservan en este entorno.</dd></div>
        <div><dt>Vence</dt><dd>{date(proposal.expiresAt)}</dd></div>
      </dl>
      <span>La clave anterior no se modificó todavía. Si el trabajo pendiente cambia, esta propuesta se retirará.</span>
      <div className="settings-actions"><button type="button" className="button primary" disabled={testing||busy} onClick={()=>void confirmReplace()}>Confirmar reemplazo</button><button type="button" className="button secondary" disabled={testing||busy} onClick={()=>void cancelReplace()}>Cancelar</button></div>
    </div>}
    {result&&<div className="test-result" role="status">{result}</div>}
    {!reconnect&&(deleting?<div className="inline-confirm"><span>¿Eliminar las credenciales de {environmentName[env]}?</span><button className="button danger" disabled={busy||profile?.activeBots} onClick={()=>{void action(()=>api('/settings',{environment:env},'DELETE'),'Credenciales de este entorno eliminadas.');setDeleting(false);}}>Confirmar eliminación</button><button className="button secondary" onClick={()=>setDeleting(false)}>Volver</button></div>:<button className="text-danger" disabled={busy||profile?.activeBots} onClick={()=>setDeleting(true)}>Eliminar credenciales de este entorno</button>)}
  </>:<>
    {profile?.activeBots&&<Alert>Hay robots pendientes, programados o activaciones en cola en {environmentName[env]}. Conserva sus credenciales para mantener el inicio y el monitoreo.</Alert>}
    <form onSubmit={save}><fieldset disabled={busy||testing||profile?.activeBots}><label className="field">API Key de {environmentName[env]}<input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e=>setKey(e.target.value)} placeholder="API Key de este entorno" minLength={16} required/></label><label className="field">API Secret<input type="password" autoComplete="new-password" spellCheck={false} value={apiSecret} onChange={e=>setSecret(e.target.value)} placeholder="Solo se envía al backend" minLength={16} required/></label><div className="settings-actions"><button type="button" className="button secondary" disabled={testing||busy||!apiKey||!apiSecret} onClick={()=>void test()}>{testing?'Comprobando…':'Probar conexión'}</button><button className="button primary">Guardar y conectar</button></div></fieldset></form>{result&&<div className="test-result" role="status">{result}</div>}
  </>}
  </section><div>{settings&&<MarketSessionSettings key={settings.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME} openingTime={settings.marketOpeningTime??DEFAULT_MARKET_OPENING_TIME} busy={busy} action={action}/>}<section className="settings-card"><h2><Icon name="shield"/>Antes de comenzar</h2><ul className="check-list"><li>Usa una API Key con permiso Spot Trading.</li><li>Mantén deshabilitados los retiros.</li><li>Probar conexión consulta permisos de la clave en Real, cuenta Spot y balances, sin enviar órdenes.</li><li>Para inicios programados, mantén el equipo encendido, sin suspensión, y el backend abierto.</li><li>El saldo de reserva reduce el capital disponible, pero no limita el gasto Market.</li></ul><a href="https://testnet.binance.vision/" target="_blank" rel="noreferrer" className="external-link">Crear credenciales Testnet →</a></section><section className="settings-card mode-card"><h2>Prueba y compra real</h2><p>Al crear cada robot puedes elegir Prueba local, Binance Testnet o Compra real. Las cuentas y reservas se mantienen separadas, incluso con robots de distintos modos en ejecución.</p><button className="button secondary" disabled={busy||settings?.environment==='demo'} onClick={()=>void action(()=>api('/environment',{environment:'demo'}),'Mostrando la cuenta de prueba local.')}>Ver cuenta de prueba</button><p className="hint">El selector de cuenta cambia los balances mostrados; no cambia el modo de los robots existentes. Testnet valida órdenes nativas con fondos ficticios y sus propias credenciales.</p></section></div></div>;
}

export function SettingsPage({settings,busy,action,canInvite,remote,profileName,email,remembered,emergencyState,onLogout}:SettingsPageProps){
    const emergencyPaused=emergencyState.read.phase==='ready'
      ?emergencyState.read.value.paused
      :emergencyState.read.phase==='error'?emergencyState.read.last?.paused:undefined;
    const summaryRows=buildSettingsSummaryRows({
      profileName,email,remote,remembered,emergencyPaused,
      connections:settings?.connections,profiles:settings?.profiles,
    });
    return <div className="workspace-settings">
      <div className="page-heading"><div><div className="eyebrow">TU PERFIL</div><h1>Configuración</h1>
        <p>Gestiona tus conexiones, permisos y preferencias de operación.</p>
      </div></div>
      <section id="summary" className="settings-card settings-summary" aria-label="Resumen de tu perfil">
        <h2><Icon name="settings"/>Resumen</h2>
        <dl className="settings-summary-list">
          {summaryRows.map(row=><div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
        <p className="hint">{sessionValidityText(remote,remembered)}</p>
        <p className="hint">El permiso temporal de operaciones es distinto de la vigencia de la sesión: lo activa tu llave de acceso por 1 hora y puedes bloquearlo en «Llaves de acceso».</p>
        <p className="hint">Cerrar sesión no administra las órdenes ya enviadas: no las cancela ni detiene los robots activos. Si necesitas detenerlos, hazlo desde los robots antes de cerrar sesión.</p>
      </section>
      <nav className="settings-links" aria-label="Ir a una sección de configuración">
        {settingsNavLinks(canInvite).map(link=><a key={link.href} href={link.href}>{link.label}</a>)}
      </nav>
      <h2 className="settings-group-heading">Identidad y acceso</h2>
      {remote&&<section className="settings-card session-card">
        <div><h2>{profileName??'Personal'}</h2><span>{email}</span></div>
        <div><strong>{remembered?'Dispositivo de confianza':'Sesión temporal'}</strong>
          <p>{sessionValidityText(true,remembered)}</p>
          {!remembered&&<a href="/auth/google/start?remember=1">Mantener mi sesión con Google en este equipo</a>}
          <p>El permiso temporal de operaciones lo activa tu llave de acceso por 1 hora; es distinto de la vigencia de la sesión. <a href="#security">Ver llaves de acceso</a></p>
          <p>Cerrar sesión no administra las órdenes ya enviadas: no las cancela ni detiene los robots activos.</p></div>
        <span className="session-actions"><button type="button" className="button secondary" onClick={()=>void onLogout(false)}>Cerrar sesión</button><button type="button" className="button secondary" onClick={()=>void onLogout(true)}>Cerrar todas las sesiones</button></span>
      </section>}
      <div className="access-grid">
        <div id="security"><PasskeysSettings/></div>
        {canInvite&&<div id="invitations"><InvitationsSettings/></div>}
      </div>
      <h2 className="settings-group-heading">Binance</h2>
      <div id="connections"><BinanceConnections settings={settings} busy={busy} action={action}/></div>
      <h2 className="settings-group-heading">Operación</h2>
      <div id="emergency"><EmergencyPauseCard state={emergencyState}/></div>
      <StopProfilesSettings profiles={settings?.stopProtectionProfiles??[]} busy={busy} action={action}/>
      <h2 className="settings-group-heading">Notificaciones</h2>
      <div id="telegram"><TelegramAlertSettingsCard/></div>
      <h2 className="settings-group-heading">Mantenimiento</h2>
      <div id="status-and-backups"><SystemStatus/></div>
    </div>;
}
