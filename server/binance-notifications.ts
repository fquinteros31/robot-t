import { createHash } from 'node:crypto';
import { BinanceError, type Gateway } from './binance';
import type { Store } from './store';

const minute=60_000;
type Issue='blocked'|'limit'|'denied'|'permission'|'key'|'signature'|'clock'|'forbidden'|'region'|'offline'|'other';
interface Incident {
  issue:Issue;
  since:number;
  failures:number;
  successes:number;
  notified?:Issue;
  attempted?:boolean;
  accessRejected?:boolean;
}
interface State {
  scope:string;
  incident?:Incident;
  ipHash?:string;
  ipCheckedAt?:number;
  checkedPermissions?:number;
  throttleSeen?:number;
  orderSeen?:number;
  orderSent?:number;
  lastOrdinaryAlert?:number;
  retryAt?:number;
}
const descriptions:Record<Issue,string>={
  blocked:'Binance bloqueó temporalmente la IP por exceso de solicitudes (HTTP 418). Respeta la pausa indicada por Binance. Cambiar la lista blanca no resuelve este bloqueo.',
  limit:'Se alcanzó un límite de solicitudes. El robot respetará la pausa. Esto no confirma un bloqueo de IP.',
  denied:'Binance rechazó el acceso (-2015). Puede ser la clave, la IP autorizada o los permisos de la API.',
  permission:'Binance indica que la cuenta o la clave carece de permisos de lectura u operación Spot. Revisa los permisos sin habilitar retiros.',
  key:'Binance rechazó el formato de la clave (-2014). Revisa las credenciales del entorno.',
  signature:'Firma rechazada (-1022). Verifica que la clave y el secreto correspondan.',
  clock:'Binance rechazó la hora de la solicitud (-1021). Revisa la sincronización del reloj del servidor.',
  forbidden:'Acceso rechazado por HTTP 403. Puede deberse a un filtro de seguridad. No confirma que falte autorizar la IP.',
  region:'El servicio respondió HTTP 451. Comprueba la disponibilidad de Binance en la ubicación del servidor.',
  offline:'No se pudo confirmar la conexión con Binance. Puede ser un problema de red o del servicio. No hay evidencia de que debas cambiar la lista blanca.',
  other:'Falló la consulta de cuenta. Revisa el diagnóstico de Binance en el panel.',
};
function classify(error:unknown):Issue {
  if(!(error instanceof BinanceError))return 'offline';
  if(error.httpStatus===418)return 'blocked';
  if(error.httpStatus===429)return 'limit';
  if(error.httpStatus===451)return 'region';
  if(error.code===-2015)return 'denied';
  if(error.httpStatus===403)return 'forbidden';
  switch(error.code){
    case -2014:return 'key';
    case -1022:return 'signature';
    case -1021:return 'clock';
    case -1003:return 'limit';
    case -1001:case -1006:case -1007:case -1008:return 'offline';
    default:return error.httpStatus && error.httpStatus>=500?'offline':'other';
  }
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
type Options={
  store:Pick<Store,'get'|'set'>;
  gateway:Gateway;
  revision:string;
  current:()=>boolean;
  publicIp:()=>Promise<{ip:string}>;
  send:(text:string)=>Promise<void>;
  now?:()=>number;
};

// Run only from the profile scheduler. No order submission, cancellation or replay.
export async function checkBinance({store,gateway,revision,current,publicIp,send,now=Date.now}:Options){
  if(gateway.environment==='demo'||!current())return;
  const key='telegram_binance_health_'+gateway.environment;
  const scope=digest(JSON.stringify([revision,gateway.manualPnlScope,gateway.environment]));
  const saved=store.get<State>(key);
  const state:State=saved?.scope===scope?structuredClone(saved):{scope};
  const at=now();
  const label=gateway.environment==='real'?'Binance Real':'Binance Testnet';
  let issue:Issue|undefined;
  let code:number|undefined;
  const throttle=gateway.lastThrottle;
  if(throttle&&(throttle.until>at||throttle.until>(state.throttleSeen??0))){
    issue=throttle.status===418?'blocked':'limit';
    state.throttleSeen=throttle.until;
  }else{
    try{
      const account=await gateway.account();
      if(!current())return;
      if(!account.canTrade)issue='permission';
      else if(gateway.environment==='real'&&gateway.apiRestrictions&&
        (state.incident||state.checkedPermissions===undefined||at-state.checkedPermissions>=5*minute)){
        const flags=await gateway.apiRestrictions();
        if(!flags.enableReading||!flags.enableSpotAndMarginTrading)issue='permission';
        else state.checkedPermissions=at;
      }
    }catch(error){
      issue=classify(error);
      if(error instanceof BinanceError&&Number.isInteger(error.code))code=error.code;
      if(gateway.lastThrottle&&gateway.lastThrottle.until>at){
        issue=gateway.lastThrottle.status===418?'blocked':'limit';
        state.throttleSeen=gateway.lastThrottle.until;
      }
    }
  }
  if(!current())return;
  const ip=async()=>{
    try{return (await publicIp()).ip;}catch{return undefined;}
  };
  // Record a fingerprint only after a successful signed check. IP discovery
  // is advisory and its failure must never be mistaken for a Binance outage.
  if(!issue&&(state.ipCheckedAt===undefined||at-state.ipCheckedAt>=15*minute||state.incident)){
    const address=await ip();
    if(address){state.ipHash=digest(address);state.ipCheckedAt=at;}
  }
  if(!current())return;
  let message:string|undefined;
  let commit:(()=>void)|undefined;
  const canSend=at>=(state.retryAt??0);
  if(issue){
    const incident=state.incident??={issue,since:at,failures:0,successes:0};
    incident.successes=0;
    incident.failures++;
    incident.issue=issue;
    if(['denied','permission','forbidden','key','signature','region'].includes(issue))incident.accessRejected=true;
    const ordinary=issue==='offline'||issue==='other';
    const escalate=issue==='blocked'&&incident.notified!=='blocked'||
      incident.notified==='offline'&&incident.accessRejected&&!ordinary;
    const quiet=ordinary&&state.lastOrdinaryAlert!==undefined&&at-state.lastOrdinaryAlert<10*minute;
    if(canSend&&(!incident.notified||escalate)&&!quiet&&(!ordinary||incident.failures>=2)){
      message='⚠️ '+label+' · '+descriptions[issue];
      if(issue==='other'&&code!==undefined)message+=' Código '+code+'.';
      if(issue==='denied'){
        const address=await ip();
        if(address){
          const changed=state.ipHash&&state.ipHash!==digest(address);
          message+='\nIPv4 pública observada: '+address+'. '+(changed
            ?'Cambió desde la última comprobación válida. Comprueba si corresponde a tu servidor antes de autorizarla.'
            :'Verifica la lista de IP permitidas y los permisos Spot antes de hacer cambios.');
        }
      }
      const reported=issue;
      incident.attempted=true;
      commit=()=>{incident.notified=reported;if(ordinary)state.lastOrdinaryAlert=at;};
    }
  }else if(state.incident){
    const incident=state.incident;
    incident.successes++;
    if(!incident.attempted)delete state.incident;
    else if(incident.successes>=2&&canSend){
      message='✅ '+label+' · Acceso a la cuenta restablecido tras dos comprobaciones correctas. Incidente detectado hace '+Math.max(1,Math.round((at-incident.since)/minute))+' min.';
      if((incident.notified??incident.issue)==='offline'&&!incident.accessRejected)message+=' Parece una intermitencia. No hay indicios de que necesites cambiar la lista de IP.';
      if(!incident.notified)message+=' No se pudo confirmar la entrega del aviso inicial.';
      commit=()=>{delete state.incident;};
    }
  }
  const order=gateway.lastOrderFailure;
  if(order&&order.at>(state.orderSeen??-1)){
    if(at-order.at>15*minute||state.orderSent!==undefined&&at-state.orderSent<15*minute||
       issue&&!order.uncertain&&[-1001,-1003,-2015,-2014,-1022,-1021].includes(order.code)){
      state.orderSeen=order.at;
    }else if(!message&&canSend){
      const detail=order.uncertain?'Resultado de orden incierto. Revisa las órdenes en Binance antes de repetir cualquier operación.'
        :order.code===-2015?'Binance rechazó una operación. Revisa clave, IP y permisos de trading.'
        :'Binance rechazó una operación de orden. Revisa el estado del robot, el saldo y los filtros del par.';
      message='⚠️ '+label+' · '+detail+' Código '+order.code+'.';
      commit=()=>{state.orderSeen=order.at;state.orderSent=at;};
    }
  }
  if(!current())return;
  if(message&&commit){
    try{await send(message);commit();delete state.retryAt;}
    catch{state.retryAt=at+5*minute;}
  }
  if(current()&&JSON.stringify(state)!==JSON.stringify(saved))store.set(key,state);
}
