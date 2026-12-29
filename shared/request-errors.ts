export function isNetworkFailure(error:unknown){
  return error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError'||error instanceof TypeError&&/fetch|network|load failed/i.test(error.message));
}
export function requestErrorMessage(error:unknown,readOnly=true):string{
  if(error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError'||/signal timed out/i.test(error.message)))return readOnly?'La consulta tardó demasiado. Se volverá a intentar automáticamente.':'El servicio tardó demasiado en responder. Comprueba el estado del robot antes de repetir la acción.';
  if(isNetworkFailure(error))return readOnly?'No se pudo conectar con el servicio. Revisa que siga encendido.':'Se perdió la conexión con el servicio. Comprueba el estado del robot antes de repetir la acción.';
  return error instanceof Error?error.message:'No se pudo completar la solicitud';
}

/**
 * M42: códigos de error estables por familia y decisión del cliente.
 *
 * La decisión se deriva solo del `code` (y, sin código, del nombre del error
 * y del método). El texto traducido que acompaña a un código es solo
 * presentación: cambiar ese texto no debe cambiar la acción, la familia ni
 * si hace falta conciliar consultando por identificador.
 */
export const API_ERROR_CODE_PATTERN=/^[A-Z][A-Z0-9_]{2,63}$/;

export const OPTIMIZATION_NOT_FOUND_CODE='OPTIMIZATION_NOT_FOUND';
export const ACTIVATION_OPERATION_NOT_FOUND_CODE='ACTIVATION_OPERATION_NOT_FOUND';
export const APPROVAL_ALREADY_USED_CODE='APPROVAL_ALREADY_USED';

export type ApiErrorFamily=
  |'auth'|'session'|'approval'|'activation'|'optimization'|'preset'
  |'settings'|'trading'|'validation'|'rate-limit'|'network'|'timeout'
  |'cancelled'|'server'|'unknown';

export type ApiErrorAction=
  |'discard-saved-id'|'consult-by-id'|'renew-session'|'reapprove'
  |'retry-read'|'reconcile'|'cancelled'|'show';

export interface ApiErrorDecision {
  code?:string;
  family:ApiErrorFamily;
  action:ApiErrorAction;
  /** La consulta/lectura asociada es segura de repetir (no el envío original). */
  idempotent:boolean;
  /** Repetir automáticamente la misma solicitud es seguro. */
  retryable:boolean;
  /** No se puede afirmar el resultado: hay que consultar el estado por su ID. */
  requiresReconciliation:boolean;
  consultById?:string;
}

export interface ApiErrorEnvelope {
  code?:string;
  error?:string;
  requestId?:string;
  approvalId?:string;
}

export interface ApiErrorContext {
  method?:string;
  path?:string;
  operationId?:string;
}

const ERROR_FAMILIES:Record<string,ApiErrorFamily>={
  AUTH_REQUIRED:'auth',SESSION_EXPIRED:'auth',INVALID_CSRF:'auth',
  INVALID_CONTROL_TOKEN:'auth',PROFILE_MISMATCH:'auth',INVALID_HOST:'auth',INVALID_ORIGIN:'auth',
  LOCAL_SESSION_EXPIRED:'session',SESSION_CONTEXT_CHANGED:'session',PROFILE_CONTEXT_CHANGED:'session',
  APPROVAL_REQUIRED:'approval',APPROVAL_CANCELLED:'approval',APPROVAL_FAILED:'approval',
  APPROVAL_ALREADY_USED:'approval',APPROVAL_NOT_FOUND:'approval',REAL_CONFIRMATION_REQUIRED:'approval',
  ACTIVATION_OPERATION_NOT_FOUND:'activation',ACTIVATION_CONFLICT:'activation',
  OPTIMIZATION_NOT_FOUND:'optimization',BACKTEST_CANCELLED:'optimization',
  BACKTEST_QUEUE_FULL:'optimization',BACKTEST_BUDGET_EXCEEDED:'optimization',
  PRESET_CONFLICT:'preset',PRESET_REVISION_REQUIRED:'preset',HISTORY_CHANGED:'preset',
  PENDING_WORK:'settings',PROPOSAL_NOT_FOUND:'settings',INVITATIONS_UNAVAILABLE:'settings',
  INVITATION_FORBIDDEN:'settings',TELEGRAM_PAIRING_REQUIRED:'trading',ENTRY_PAUSED:'trading',
  VALIDATION_ERROR:'validation',PAYLOAD_TOO_LARGE:'validation',UNKNOWN_ACTION:'validation',
  RATE_LIMIT_EXCEEDED:'rate-limit',RATE_LIMIT_TELEMETRY:'rate-limit',RATE_LIMIT_SAFETY:'rate-limit',
  TRADING_PRIORITY:'rate-limit',
  SERVICE_DRAINING:'server',REQUEST_ERROR:'server',INVALID_RESPONSE:'server',API_NOT_FOUND:'server',
  BACKUP_ALREADY_RUNNING:'server',
  AUTH_PROVIDER_UNAVAILABLE:'auth',
};

const ERROR_ACTIONS:Record<string,ApiErrorAction>={
  OPTIMIZATION_NOT_FOUND:'discard-saved-id',
  ACTIVATION_OPERATION_NOT_FOUND:'consult-by-id',
  APPROVAL_ALREADY_USED:'consult-by-id',
  AUTH_REQUIRED:'renew-session',SESSION_EXPIRED:'renew-session',
  LOCAL_SESSION_EXPIRED:'renew-session',INVALID_CSRF:'renew-session',
  APPROVAL_REQUIRED:'reapprove',
  SESSION_CONTEXT_CHANGED:'reconcile',
};

/** Presentación canónica en español por código; solo se usa si no llega texto del servidor. */
const ERROR_PRESENTATION:Record<string,string>={
  OPTIMIZATION_NOT_FOUND:'Búsqueda no encontrada. El servicio pudo reiniciarse o la búsqueda ya fue retirada. Los precios guardados se conservan por separado. Puedes iniciar una nueva búsqueda.',
  ACTIVATION_OPERATION_NOT_FOUND:'La solicitud todavía no figura en el servicio.',
  APPROVAL_ALREADY_USED:'Esta confirmación ya fue utilizada. La acción no se repitió; consulta el recibo con el mismo ID.',
  APPROVAL_NOT_FOUND:'La confirmación no existe o no corresponde a esta sesión.',
  AUTH_REQUIRED:'Inicia sesión para continuar.',
  SESSION_EXPIRED:'La sesión venció. Vuelve a iniciar sesión con Google.',
  LOCAL_SESSION_EXPIRED:'La sesión local venció. Se intentará restablecer automáticamente.',
  INVALID_RESPONSE:'El servicio devolvió una respuesta inválida.',
  BACKTEST_CANCELLED:'La prueba fue cancelada.',
  BACKTEST_QUEUE_FULL:'Hay demasiadas pruebas en cola. Espera a que termine una y vuelve a intentarlo.',
  BACKTEST_BUDGET_EXCEEDED:'La prueba supera el presupuesto de trabajo. Reduce el rango o los parámetros e inténtalo de nuevo.',
  ENTRY_PAUSED:'Las entradas nuevas están pausadas.',
  SERVICE_DRAINING:'El servicio está en mantenimiento. Inténtalo de nuevo al terminar.',
};

export function presentationForApiCode(code:string|undefined):string|undefined{
  return code?ERROR_PRESENTATION[code]:undefined;
}

/** Extrae el código estable de un error sin mirar nunca su texto traducido. */
export function apiErrorCode(error:unknown):string|undefined{
  if(!error||typeof error!=='object')return undefined;
  const code=(error as {code?:unknown}).code;
  return typeof code==='string'&&API_ERROR_CODE_PATTERN.test(code)?code:undefined;
}

function stringProp(error:unknown,name:string):string|undefined{
  if(!error||typeof error!=='object')return undefined;
  const value=(error as Record<string,unknown>)[name];
  return typeof value==='string'&&value.trim()?value:undefined;
}

function familyForPath(path?:string):ApiErrorFamily|undefined{
  if(!path)return undefined;
  if(path.includes('/activations')||path.includes('/activation-operations'))return 'activation';
  if(path.includes('/backtest'))return 'optimization';
  if(path.includes('/presets')||path.includes('/history'))return 'preset';
  if(path.includes('/emergency'))return 'trading';
  if(path.includes('/settings')||path.includes('/security')||path.includes('/invitations'))return 'settings';
  if(path.includes('/session')||path.includes('/auth'))return 'auth';
  return undefined;
}

export function errorFamilyForCode(code:string|undefined,path?:string):ApiErrorFamily{
  if(code&&ERROR_FAMILIES[code])return ERROR_FAMILIES[code];
  return familyForPath(path)??'unknown';
}

/**
 * Decisión del cliente ante un fallo. Dos errores con el mismo código y
 * distinto texto producen exactamente la misma decisión; el mensaje visible
 * se resuelve aparte (`requestErrorMessage` o el texto del servidor).
 */
export function classifyApiError(error:unknown,context:ApiErrorContext={}):ApiErrorDecision{
  const method=(context.method??'GET').toUpperCase();
  const readOnly=method==='GET'||method==='HEAD';
  const code=apiErrorCode(error);
  const consultById=context.operationId??stringProp(error,'approvalId')??stringProp(error,'operationId');
  if(code){
    const action=ERROR_ACTIONS[code]??'show';
    const requiresReconciliation=action==='consult-by-id'||action==='reconcile';
    return {
      ...(
        action==='consult-by-id'&&consultById?{consultById}:{}
      ),
      code,
      family:errorFamilyForCode(code,context.path),
      action,
      // Consultar por ID o descartar un ID guardado son lecturas seguras;
      // el envío original (activación/aprobación) no se repite nunca solo.
      idempotent:action==='discard-saved-id'||action==='consult-by-id'||readOnly,
      retryable:action==='discard-saved-id'||(action==='consult-by-id'&&readOnly),
      requiresReconciliation,
    };
  }
  const name=error instanceof Error?error.name:'';
  if(name==='TimeoutError'||error instanceof Error&&/signal timed out/i.test(error.message)){
    return timeoutDecision(readOnly);
  }
  if(name==='AbortError'){
    return {family:'cancelled',action:'cancelled',idempotent:true,retryable:false,requiresReconciliation:false};
  }
  if(isNetworkFailure(error)){
    return readOnly
      ?{family:'network',action:'retry-read',idempotent:true,retryable:true,requiresReconciliation:false}
      :{family:'network',action:'reconcile',idempotent:false,retryable:false,requiresReconciliation:true,...(consultById?{consultById}:{})};
  }
  return {
    family:errorFamilyForCode(undefined,context.path),
    action:'show',
    idempotent:readOnly,
    retryable:false,
    requiresReconciliation:false,
  };
}

function timeoutDecision(readOnly:boolean):ApiErrorDecision{
  return readOnly
    ?{family:'timeout',action:'retry-read',idempotent:true,retryable:true,requiresReconciliation:false}
    :{family:'timeout',action:'reconcile',idempotent:false,retryable:false,requiresReconciliation:true};
}

/**
 * Adaptador runtime del sobre de error del servidor `{code,error,requestId}`.
 * Devuelve null si el cuerpo no es un objeto con al menos código o texto:
 * un cuerpo inválido nunca se interpreta como error (ni como éxito) tipado.
 * Nunca copia cuerpos, rutas ni credenciales: solo esos cuatro campos.
 */
export function decodeApiErrorEnvelope(value:unknown):ApiErrorEnvelope|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const record=value as Record<string,unknown>;
  const code=typeof record.code==='string'&&API_ERROR_CODE_PATTERN.test(record.code)?record.code:undefined;
  const error=typeof record.error==='string'&&record.error.trim()?record.error:undefined;
  const requestId=typeof record.requestId==='string'&&/^[A-Za-z0-9-]{1,64}$/.test(record.requestId)?record.requestId:undefined;
  let approvalId=typeof record.approvalId==='string'&&record.approvalId.trim()?record.approvalId:undefined;
  if(!approvalId&&record.receipt&&typeof record.receipt==='object'&&!Array.isArray(record.receipt)){
    const receiptApprovalId=(record.receipt as Record<string,unknown>).approvalId;
    if(typeof receiptApprovalId==='string'&&receiptApprovalId.trim())approvalId=receiptApprovalId;
  }
  if(!code&&!error)return null;
  return {
    ...(code?{code}:{}),
    ...(error?{error}:{}),
    ...(requestId?{requestId}:{}),
    ...(approvalId?{approvalId}:{}),
  };
}
