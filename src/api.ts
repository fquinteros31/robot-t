import { diagnosticsSession, reportDiagnostic } from './diagnostics';
import { isNetworkFailure, requestErrorMessage } from '../shared/request-errors';
let token='';
let sessionVersion=0;
let sessionPromise:Promise<void>|undefined;
function aborted(signal:AbortSignal):Error{
  const reason=signal.reason;
  if(reason&&typeof reason==='object'&&'name' in reason)return reason as Error;
  const error=new Error(typeof reason==='string'?reason:'La operación fue cancelada.');
  error.name='AbortError';return error;
}
type ApiError=Error & {code?:string;requestId?:string;status?:number};
function withApiMetadata(error:unknown,message:string):ApiError{
  const result=new Error(message) as ApiError;
  if(error instanceof Error){
    result.name=error.name;
    const source=error as Error & {code?:unknown;requestId?:unknown;status?:unknown};
    if(typeof source.code==='string')result.code=source.code;
    if(typeof source.requestId==='string')result.requestId=source.requestId;
    if(typeof source.status==='number')result.status=source.status;
    result.cause=error;
  }
  return result;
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
    throw new Error(`El servicio devolvió una respuesta inválida${status}. ${method==='GET'?'Revisa que el servidor siga encendido.':'Comprueba el estado del robot antes de repetir la acción.'}`);
  }
}
async function session(){sessionPromise??=fetch('/api/session',{credentials:'same-origin',signal:AbortSignal.timeout(20_000)}).then(async r=>{if(!r.ok)throw new Error('No se pudo iniciar la sesión');const data=await responseData<{csrf:string}>(r,'GET');if(!data||typeof data.csrf!=='string'||!data.csrf.trim())throw new Error('No se pudo iniciar la sesión: respuesta inválida del servicio');token=data.csrf;sessionVersion++;diagnosticsSession(token);}).finally(()=>{sessionPromise=undefined;});return sessionPromise;}
export async function api<T>(path:string,body?:unknown,method=body===undefined?'GET':'POST',onMarketWarning?:(warning?:string)=>void,signal?:AbortSignal):Promise<T>{
  for(let attempt=0;;attempt++){
    let requestId:string|undefined,status:number|undefined;const started=performance.now();
    try{
      if(signal?.aborted)throw aborted(signal);
      if(!token)await session();
      if(signal?.aborted)throw aborted(signal);
      const timeout=method==='GET'?20_000:path==='/backtest'||path==='/presets/play-many'?undefined:120_000;
      const timeoutSignal=timeout?AbortSignal.timeout(timeout):undefined;
      const requestSignal=signal&&timeoutSignal?AbortSignal.any([signal,timeoutSignal]):signal??timeoutSignal;
      const send=()=>fetch(`/api${path}`,{method,credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRF-Token':token},...(requestSignal?{signal:requestSignal}:{}),...(body!==undefined?{body:JSON.stringify(body)}:{})});
      const sentVersion=sessionVersion;
      let r=await send();requestId=r.headers.get('X-Request-Id')??undefined;status=r.status;
      if(signal?.aborted)throw aborted(signal);
      let data=await responseData<T>(r,method);
      // Renew and retry mutations ONLY on explicit LOCAL_SESSION_EXPIRED emitted before execution.
      const shouldRenewSession=method==='GET'
        ?(r.status===401||r.status===403&&data?.code==='LOCAL_SESSION_EXPIRED')
        :((r.status===401||r.status===403)&&data?.code==='LOCAL_SESSION_EXPIRED');
      if(shouldRenewSession){
        reportDiagnostic('LOCAL_SESSION_RENEWAL',{path,method,status,requestId});
        if(sessionVersion===sentVersion)await session();
        if(signal?.aborted)throw aborted(signal);
        r=await send();requestId=r.headers.get('X-Request-Id')??undefined;status=r.status;
        if(signal?.aborted)throw aborted(signal);
        data=await responseData<T>(r,method);
      }
      if(!r.ok){
        const err=new Error(typeof data?.error==='string'?data.error:`No se pudo completar la solicitud (HTTP ${r.status})`) as Error & {code?:string;requestId?:string;status?:number};
        err.code=data?.code;err.requestId=requestId;err.status=r.status;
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
