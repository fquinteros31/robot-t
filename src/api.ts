import { MAX_CSV_IMPORT_BYTES, estimateJsonBytes } from '../shared/preset-import';
import { clearDiagnosticsSession, diagnosticsSession, reportDiagnostic } from './diagnostics';
import { decodeApiErrorEnvelope, isNetworkFailure, requestErrorMessage } from '../shared/request-errors';
import { currentProfileContextVersion, currentProfileEpoch, currentProfileScope, setProfileContextVersion, updateProfileScope } from './profile-scope';
let token='';
let sessionVersion=0;
let sessionPromise:Promise<void>|undefined;

export type ClientAccessMode='local'|'local-google'|'vps';
export interface ClientSessionState {
  status:'unknown'|'authenticated'|'unauthenticated';
  mode?:ClientAccessMode;
  csrf?:string;
  screenId?:string;
  profileId?:string;
  profileName?:string;
  email?:string;
  remembered?:boolean;
  canInvite?:boolean;
}
let clientSession:ClientSessionState={status:'unknown'};
const sessionListeners=new Set<(state:ClientSessionState)=>void>();
function publishSession(state:ClientSessionState){
  clientSession=state;
  for(const listener of [...sessionListeners]){try{listener(state);}catch{/* Session listeners must never break the request. */}}
}
export function getClientSession(){return clientSession;}
export function subscribeClientSession(listener:(state:ClientSessionState)=>void){
  sessionListeners.add(listener);
  return ()=>{sessionListeners.delete(listener);};
}
export function markClientLoggedOut(){
  token='';
  clearDiagnosticsSession();
  sessionVersion++;
  publishSession({status:'unauthenticated',mode:clientSession.mode,profileId:clientSession.profileId,profileName:clientSession.profileName,email:clientSession.email});
}
export async function refreshClientSession(){
  token='';
  await session();
}

function aborted(signal:AbortSignal):Error{
  const reason=signal.reason;
  if(reason&&typeof reason==='object'&&'name' in reason)return reason as Error;
  const error=new Error(typeof reason==='string'?reason:'La operación fue cancelada.');
  error.name='AbortError';return error;
}
type ApiError=Error & {code?:string;requestId?:string;status?:number;approvalId?:string};
function withApiMetadata(error:unknown,message:string):ApiError{
  const result=new Error(message) as ApiError;
  if(error instanceof Error){
    result.name=error.name;
    const source=error as Error & {code?:unknown;requestId?:unknown;status?:unknown;approvalId?:unknown};
    if(typeof source.code==='string')result.code=source.code;
    if(typeof source.requestId==='string')result.requestId=source.requestId;
    if(typeof source.status==='number')result.status=source.status;
    if(typeof source.approvalId==='string')result.approvalId=source.approvalId;
    result.cause=error;
  }
  return result;
}
interface ContextSnapshot {profile:string;epoch:number;sessionVersion:number;contextVersion:string}
export function snapshotContext():ContextSnapshot{
  return {profile:currentProfileScope(),epoch:currentProfileEpoch(),sessionVersion,contextVersion:currentProfileContextVersion()};
}
function sessionContextChangedError(requestId?:string):ApiError{
  const error=new Error('Cambió la sesión. Revisa la operación y vuelve a confirmar') as ApiError;
  error.code='SESSION_CONTEXT_CHANGED';error.status=409;error.requestId=requestId;
  return error;
}
export function assertContextUnchanged(base:ContextSnapshot,requestId:string|undefined,signal?:AbortSignal){
  if(signal?.aborted)throw aborted(signal);
  const now=snapshotContext();
  if(now.profile!==base.profile||now.epoch!==base.epoch||now.sessionVersion!==base.sessionVersion||now.contextVersion!==base.contextVersion){
    throw sessionContextChangedError(requestId);
  }
}
function wait(ms:number,signal?:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    if(signal?.aborted){reject(aborted(signal));return;}
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},ms);
    const onAbort=()=>{clearTimeout(timer);reject(aborted(signal!));};
    signal?.addEventListener('abort',onAbort,{once:true});
  });
}
async function responseData<T>(response:Response,method:string):Promise<T & {error?:string;code?:string}>{
  if(response.status===204)return undefined as unknown as T & {error?:string;code?:string};
  try{return await response.json();}catch(error){
    if(isNetworkFailure(error))throw error;
    const status=response.ok?'':` (HTTP ${response.status})`;
    const invalid=new Error(`El servicio devolvió una respuesta inválida${status}. ${method==='GET'?'Revisa que el servidor siga encendido.':'Comprueba el estado del robot antes de repetir la acción.'}`) as ApiError;
    invalid.code='INVALID_RESPONSE';invalid.status=response.status;
    throw invalid;
  }
}
interface SessionFields {
  csrf?:string;profileId?:string;contextVersion?:string;mode?:ClientAccessMode;
  screenId?:string;email?:string;remembered?:boolean;canInvite?:boolean;profileName?:string;
}
/** M42: adapta la sesión recibida campo a campo; un tipo inesperado se ignora, no se afirma. */
function decodeSessionFields(value:unknown):SessionFields{
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  const record=value as Record<string,unknown>;
  const text=(field:unknown)=>typeof field==='string'&&field.trim()?field:undefined;
  const mode=typeof record.mode==='string'&&(['local','local-google','vps'] as readonly string[]).includes(record.mode)?record.mode as ClientAccessMode:undefined;
  const profile=record.profile&&typeof record.profile==='object'&&!Array.isArray(record.profile)?record.profile as Record<string,unknown>:undefined;
  return {
    ...(text(record.csrf)?{csrf:text(record.csrf)}:{}),
    ...(text(record.profileId)?{profileId:text(record.profileId)}:{}),
    ...(text(record.contextVersion)?{contextVersion:text(record.contextVersion)}:{}),
    ...(mode?{mode}:{}),
    ...(text(record.screenId)?{screenId:text(record.screenId)}:{}),
    ...(text(record.email)?{email:text(record.email)}:{}),
    ...(typeof record.remembered==='boolean'?{remembered:record.remembered}:{}),
    ...(typeof record.canInvite==='boolean'?{canInvite:record.canInvite}:{}),
    ...(profile&&text(profile.name)?{profileName:text(profile.name)}:{}),
  };
}
async function session(){
  sessionPromise??=fetch('/api/session',{credentials:'same-origin',signal:AbortSignal.timeout(20_000)}).then(async r=>{
    let data:unknown;
    try{data=await responseData<unknown>(r,'GET');}
    catch(error){
      if(r.status===401){publishSession({status:'unauthenticated',mode:clientSession.mode});}
      throw error;
    }
    const fields=decodeSessionFields(data);
    const envelope=decodeApiErrorEnvelope(data);
    if(!r.ok){
      if(r.status===401){
        publishSession({status:'unauthenticated',mode:fields.mode??clientSession.mode,profileId:clientSession.profileId,profileName:clientSession.profileName,email:clientSession.email});
        const error=new Error(envelope?.error??'Inicia sesión para continuar.') as ApiError;
        error.code=envelope?.code??'AUTH_REQUIRED';error.status=401;
        throw error;
      }
      const failure=new Error('No se pudo iniciar la sesión') as ApiError;
      if(envelope?.code)failure.code=envelope.code;
      failure.status=r.status;
      throw failure;
    }
    if(!fields.csrf)throw new Error('No se pudo iniciar la sesión: respuesta inválida del servicio');
    updateProfileScope(fields.profileId);
    setProfileContextVersion(fields.contextVersion);
    token=fields.csrf;sessionVersion++;
    publishSession({status:'authenticated',mode:fields.mode??'local',csrf:fields.csrf,screenId:fields.screenId,profileId:fields.profileId,profileName:fields.profileName,email:fields.email,remembered:fields.remembered,canInvite:fields.canInvite});
    diagnosticsSession(token);
  }).finally(()=>{sessionPromise=undefined;});
  return sessionPromise;
}
function describeApprovalSummary(summary:unknown):string|undefined{
  if(!summary||typeof summary!=='object'||Array.isArray(summary))return undefined;
  const value=summary as {action?:unknown;environment?:unknown;resources?:unknown;warnings?:unknown;details?:unknown};
  const lines:string[]=[];
  if(typeof value.action==='string'&&value.action.trim())lines.push(value.action);
  if(typeof value.environment==='string'&&value.environment.trim())lines.push(`Entorno: ${value.environment}`);
  if(Array.isArray(value.resources)){
    for(const item of value.resources.slice(0,12)){
      if(!item||typeof item!=='object')continue;
      const row=item as Record<string,unknown>;
      const parts:string[]=[];
      if(typeof row.symbol==='string')parts.push(row.symbol);
      if(typeof row.environment==='string')parts.push(row.environment);
      if(typeof row.capital==='number')parts.push(`${row.capital} ${row.capitalMode==='amount'?'USDT':'%'}`);
      if(row.loop===true)parts.push(row.unlimitedRepetition===true?'Repetición sin límite de compras':typeof row.loopMaxBuys==='number'?`Máximo ${row.loopMaxBuys} compras`:'Repetición');
      if(typeof row.scheduledLocal==='string')parts.push(`Horario ${row.scheduledLocal} Chile`);
      if(row.afterSale===true)parts.push('Después de la venta');
      if(parts.length)lines.push('• '+parts.join(' · '));
    }
    if(Array.isArray(value.resources)&&value.resources.length>12)lines.push(`• … y ${value.resources.length-12} más`);
  }
  if(Array.isArray(value.warnings)){
    for(const warning of value.warnings)if(typeof warning==='string'&&warning.trim())lines.push(`Aviso: ${warning}`);
  }
  if(value.details&&typeof value.details==='object'&&!Array.isArray(value.details)){
    const skipped=new Set(['ids','presets','expected','confirmedReal','operationId','proposalId','registrationId','pairingId','revision','id']);
    const labels:Record<string,string>={
      email:'Correo',profileName:'Perfil',count:'Cantidad',label:'Nombre',stepPercent:'Paso del P/L (%)',intent:'Cambio',
      capital:'Capital',sortOrder:'Orden',maxOrderUsdt:'Máximo por orden (USDT)',maxExposureUsdt:'Exposición máxima (USDT)',
      symbol:'Moneda',scheduledLocal:'Inicio en Chile',loop:'Repetición',loopMaxBuys:'Máximo de compras',
      entryTrailingPercent:'Trailing de entrada (%)',sellPercent:'Venta (%)',exitPercent:'Salida (%)',
      environment:'Entorno',config:'Configuración',preset:'Robot',maxStartTime:'Hora límite',retryNow:'Reintentar ahora',
    };
    const parts:string[]=[];
    const details=value.details as Record<string,unknown>;
    const preset=details.preset&&typeof details.preset==='object'?details.preset as Record<string,unknown>:details;
    const config=preset.config&&typeof preset.config==='object'?preset.config as Record<string,unknown>:undefined;
    if(config&&typeof config.symbol==='string'){
      lines.push('Robot · '+config.symbol+' · '+String(config.capital)+(config.capitalMode==='amount'?' USDT':' %'));
      if(config.loop)lines.push(config.loopMaxBuys?'Máximo de compras · '+String(config.loopMaxBuys):'Repetición sin límite de compras');
    }
    try{
      for(const [key,item] of Object.entries(details)){
        if(skipped.has(key)||item===undefined||item===null||item==='••••'||key==='environment'&&item===value.environment)continue;
        const text=typeof item==='string'?item:typeof item==='number'||typeof item==='boolean'?String(item):Array.isArray(item)?`${item.length} elementos`:(()=>{try{return JSON.stringify(item);}catch{return '…';}})();
        parts.push((labels[key]??key)+' · '+(text.length>180?text.slice(0,180)+'…':text));
        if(parts.length>=14){parts.push('…');break;}
      }
    }catch{/* Ignore malformed optional details. */}
    if(parts.length)lines.push(...parts);
  }
  if(!lines.length)return undefined;
  lines.push('La acción no se ejecutará hasta confirmar con tu llave de acceso.');
  return lines.join('\n');
}
export async function api<T>(path:string,body?:unknown,method=body===undefined?'GET':'POST',onMarketWarning?:(warning?:string)=>void,signal?:AbortSignal):Promise<T>{
  let requestBody=body;
  let approvalPayload:Record<string,unknown>|undefined;
  let approvalContext:ContextSnapshot|undefined;
  let lastRequestId:string|undefined;
  for(let attempt=0;;attempt++){
    let requestId:string|undefined,status:number|undefined;const started=performance.now();
    try{
      if(signal?.aborted)throw aborted(signal);
      if(!token)await session();
      if(signal?.aborted)throw aborted(signal);
      if(approvalContext)assertContextUnchanged(approvalContext,lastRequestId,signal);
      const timeout=method==='GET'?20_000:path==='/backtest'||path==='/presets/play-many'?undefined:120_000;
      const timeoutSignal=timeout?AbortSignal.timeout(timeout):undefined;
      const requestSignal=signal&&timeoutSignal?AbortSignal.any([signal,timeoutSignal]):signal??timeoutSignal;
      const send=()=>fetch(`/api${path}`,{method,credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRF-Token':token,...(currentProfileContextVersion()?{'X-Spot-Context':currentProfileContextVersion()}:{})},...(requestSignal?{signal:requestSignal}:{}),...(requestBody!==undefined?{body:JSON.stringify(requestBody)}:{})});
      const sentVersion=sessionVersion;
      let sentEpoch=currentProfileEpoch();
      let sentContext=snapshotContext();
      let r=await send();requestId=r.headers.get('X-Request-Id')??undefined;lastRequestId=requestId;status=r.status;
      if(signal?.aborted)throw aborted(signal);
      if(!approvalPayload&&snapshotContext().epoch!==sentContext.epoch){const changed=new Error('El perfil o la sesión cambió mientras se completaba la lectura.');changed.name='AbortError';throw changed;}
      let data=await responseData<T>(r,method);
      let envelope=decodeApiErrorEnvelope(data);
      if(!approvalPayload&&approvalContext)assertContextUnchanged(approvalContext,requestId,signal);
      const approvalChallenge=r.status===428&&envelope?.code==='APPROVAL_REQUIRED'?(data as {approval?:{approvalId?:string;options?:unknown;summary?:unknown}}).approval:undefined;
      if(approvalChallenge?.approvalId&&approvalChallenge.options&&!approvalPayload&&typeof window!=='undefined'&&typeof navigator!=='undefined'&&navigator.credentials){
        approvalContext=snapshotContext();
        assertContextUnchanged(approvalContext,requestId,signal);
        const summary=describeApprovalSummary(approvalChallenge.summary);
        if(summary&&typeof window.confirm==='function'&&!window.confirm(summary)){
          const cancelled=new Error('No se confirmó la acción. No se ejecutó.') as Error&{code?:string;status?:number;requestId?:string};
          cancelled.code='APPROVAL_CANCELLED';cancelled.status=403;cancelled.requestId=requestId;
          throw cancelled;
        }
        assertContextUnchanged(approvalContext,requestId,signal);
        try{
          const {startAuthentication}=await import('@simplewebauthn/browser');
          assertContextUnchanged(approvalContext,requestId,signal);
          const assertion=await startAuthentication({optionsJSON:approvalChallenge.options as never});
          assertContextUnchanged(approvalContext,requestId,signal);
          approvalPayload={approvalId:approvalChallenge.approvalId,approvalResponse:assertion};
          requestBody={...(body&&typeof body==='object'&&!Array.isArray(body)?body as Record<string,unknown>:{}),...approvalPayload};
          reportDiagnostic('PASSKEY_CONFIRMATION',{path,method,approvalId:approvalChallenge.approvalId});
          if(path==='/presets/import'&&estimateJsonBytes(requestBody)>MAX_CSV_IMPORT_BYTES){
            const tooLarge=new Error('La importación con confirmación supera el límite de 512 KiB. Reduce el tamaño del archivo y vuelve a intentarlo; no se envió ninguna fila.') as Error&{code?:string;status?:number};
            tooLarge.code='PAYLOAD_TOO_LARGE';tooLarge.status=413;
            throw tooLarge;
          }
          continue;
        }catch(error){
          const code=(error as {code?:unknown})?.code;
          if(code==='PAYLOAD_TOO_LARGE'||code==='SESSION_CONTEXT_CHANGED')throw error;
          if(signal?.aborted)throw aborted(signal);
          const rejected=new Error('No se confirmó con la llave de acceso. La acción no se ejecutó.') as Error&{code?:string;status?:number;requestId?:string};
          rejected.code='APPROVAL_FAILED';rejected.status=403;rejected.requestId=requestId;
          throw rejected;
        }
      }
      const remote=clientSession.mode==='local-google'||clientSession.mode==='vps';
      // A remembered device may refresh a read. Never automatically resubmit a remote mutation.
      const renewRead=remote&&clientSession.remembered&&method==='GET'&&r.status===401&&envelope?.code==='AUTH_REQUIRED';
      const needsRenewal=renewRead||!remote&&(method==='GET'
        ?(r.status===401||r.status===403&&envelope?.code==='LOCAL_SESSION_EXPIRED')
        :((r.status===401||r.status===403)&&envelope?.code==='LOCAL_SESSION_EXPIRED'));
      // Una aprobación nunca se renueva ni se reenvía bajo una sesión nueva.
      if(needsRenewal&&approvalPayload)throw sessionContextChangedError(requestId);
      const shouldRenewSession=needsRenewal&&!approvalPayload;
      if(shouldRenewSession){
        if(!remote)reportDiagnostic('LOCAL_SESSION_RENEWAL',{path,method,status,requestId});
        if(sessionVersion===sentVersion)await session();
        else{sentEpoch=currentProfileEpoch();sentContext=snapshotContext();}
        if(currentProfileEpoch()!==sentEpoch)throw new DOMException('Cambió el perfil.','AbortError');
        if(signal?.aborted)throw aborted(signal);
        r=await send();requestId=r.headers.get('X-Request-Id')??undefined;status=r.status;
        if(signal?.aborted)throw aborted(signal);
        if(currentProfileEpoch()!==sentEpoch){const changed=new Error('El perfil o la sesión cambió mientras se completaba la lectura.');changed.name='AbortError';throw changed;}
        data=await responseData<T>(r,method);
        envelope=decodeApiErrorEnvelope(data);
      }
      if(!r.ok){
        if(remote&&r.status===401&&sessionVersion===sentVersion){
          if(clientSession.remembered&&method!=='GET'){
            await session();
            throw new Error('Se renovó tu sesión. Revisa los datos y vuelve a confirmar la acción.');
          }
          markClientLoggedOut();
        }
        const err=new Error(envelope?.error??`No se pudo completar la solicitud (HTTP ${r.status})`) as ApiError;
        err.code=envelope?.code;err.requestId=requestId??envelope?.requestId;err.status=r.status;
        if(envelope?.approvalId)err.approvalId=envelope.approvalId;
        throw err;
      }
      const warning=r.headers.get('X-Spot-Market-Warning');let decodedWarning=warning??undefined;
      if(warning){try{decodedWarning=decodeURIComponent(warning);}catch{/* A malformed advisory must not turn a completed action into a failure. */}}
      onMarketWarning?.(decodedWarning);diagnosticsSession(token);return data;
    }catch(error){
      if(signal?.aborted){
        reportDiagnostic('API_CLIENT_ERROR',{path,method,status,requestId,attempt,durationMs:Math.round(performance.now()-started),retry:false,cancelled:true},error);
        throw aborted(signal);
      }
      reportDiagnostic('API_CLIENT_ERROR',{path,method,status,requestId,attempt,durationMs:Math.round(performance.now()-started),retry:method==='GET'&&attempt===0&&isNetworkFailure(error)},error);
      if(method==='GET'&&attempt===0&&isNetworkFailure(error)){await wait(250,signal);continue;}
      throw withApiMetadata(error,requestErrorMessage(error,method==='GET'));
    }
  }
}
