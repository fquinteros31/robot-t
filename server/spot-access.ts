import type { ApiRestrictions, Gateway } from './binance';
import { diagnostics } from './diagnostics';
import { canonicalUid, type VerifiedIdentity } from './profile-identity';
import type { Account } from '../shared/types';

export interface KeyRestrictionEvaluation {
  ok:boolean;
  problems:string[];
  missing:string[];
  unsafe:string[];
}

const REQUIRED_TRUE:ReadonlyArray<keyof ApiRestrictions>=['enableReading','enableSpotAndMarginTrading','ipRestrict'];
const REQUIRED_FALSE:ReadonlyArray<keyof ApiRestrictions>=[
  'enableWithdrawals','enableInternalTransfer','permitsUniversalTransfer',
  'enableMargin','enableFutures','enableVanillaOptions','enablePortfolioMarginTrading','enableFixApiTrade',
];

/** Basic policy matches the explicit indicators required to trade Spot without withdrawal or extra permissions. */
export function basicKeyPolicy(restrictions: Partial<ApiRestrictions>): boolean {
  return REQUIRED_TRUE.every(key=>restrictions[key]===true)&&REQUIRED_FALSE.every(key=>restrictions[key]===false);
}

/**
 * Evaluates Binance key restrictions. In Real del VPS every indicator must be explicit:
 * missing fields never fall back to account.canWithdraw or other unrelated account flags.
 */
export function evaluateKeyRestrictions(restrictions: ApiRestrictions|undefined, options:{requireExplicitReal?:boolean}={}): KeyRestrictionEvaluation {
  const problems:string[]=[];
  const missing:string[]=[];
  const unsafe:string[]=[];
  if(!restrictions||typeof restrictions!=='object'){
    return {ok:false,problems:['No se pudieron comprobar los permisos de la API Key'],missing:['apiRestrictions'],unsafe:[]};
  }
  if(restrictions.enableReading!==true)problems.push('La API Key no tiene permiso de lectura (Enable Reading)'+(options.requireExplicitReal&&restrictions.enableReading===undefined?' [enableReading no informado]':''));
  if(restrictions.enableSpotAndMarginTrading!==true)problems.push('La API Key no tiene permiso de trading Spot. Activa Enable Spot & Margin & Stock Trading en Binance'+(options.requireExplicitReal&&restrictions.enableSpotAndMarginTrading===undefined?' [enableSpotAndMarginTrading no informado]':''));
  if(options.requireExplicitReal){
    for(const key of REQUIRED_TRUE){
      const value=restrictions[key];
      if(value===undefined||value===null){
        missing.push(String(key));
        if(key!=='enableReading'&&key!=='enableSpotAndMarginTrading')problems.push(`La API Key no declara ${String(key)} (no informado); se requiere true`);
      }else if(value!==true){
        unsafe.push(String(key));
        if(key!=='enableReading'&&key!=='enableSpotAndMarginTrading')problems.push(`La API Key no cumple ${String(key)}=true`);
      }
    }
    for(const key of REQUIRED_FALSE){
      const value=restrictions[key];
      if(value===undefined||value===null){missing.push(String(key));problems.push(`La API Key no declara ${String(key)} (no informado); se requiere false`);}
      else if(value!==false){unsafe.push(String(key));problems.push(`La API Key tiene ${String(key)}=true y no está permitida para operar`);}
    }
  }
  return {ok:problems.length===0,problems,missing,unsafe};
}

/**
 * Reads the account identity (verified Binance UID) without checking trading
 * permissions. A successful identity read never authorizes purchases by itself.
 */
export async function readAccountIdentity(gateway:Gateway):Promise<VerifiedIdentity&{account:Account}>{
  if(gateway.environment==='demo')throw new Error('La identidad de cuenta solo está disponible para Testnet o Real');
  const account=await gateway.account();
  const uid=canonicalUid(account.uid);
  return {environment:gateway.environment,uid,account};
}

// Read-only validation: key permissions and account permissions are independent.
// Spot Testnet has no /sapi endpoints; never send its credentials to production.
export async function checkSpotAccess(gateway:Gateway,options:{requireExplicitRestrictions?:boolean}={}){
  const read=async<T>(stage:string,work:()=>Promise<T>)=>{
    const started=performance.now();
    diagnostics.log('info','SPOT_ACCESS_READ',{environment:gateway.environment,stage,phase:'started'});
    try{const value=await work();diagnostics.log('info','SPOT_ACCESS_READ',{environment:gateway.environment,stage,phase:'finished',ok:true,durationMs:Math.round(performance.now()-started)});return value;}
    catch(error){diagnostics.log('warn','SPOT_ACCESS_READ',{environment:gateway.environment,stage,phase:'finished',ok:false,durationMs:Math.round(performance.now()-started)},error);throw error;}
  };
  const requireExplicit=options.requireExplicitRestrictions??gateway.keyPolicy==='vps-real-strict';
  const checkKey=async()=>{if(gateway.environment==='real'){
    if(!gateway.apiRestrictions)throw new Error('No se pudieron comprobar los permisos de la API Key');
    const restrictions=await gateway.apiRestrictions();
    const evaluation=evaluateKeyRestrictions(restrictions,{requireExplicitReal:requireExplicit});
    if(!evaluation.ok)throw new Error(evaluation.problems.join(' · '));
  }};
  // Independent read-only checks must not consume their timeout budgets in series.
  const [,account]=await Promise.all([read('key-permissions',checkKey),read('account',()=>gateway.account())]);
  if(account.uid!==undefined){
    try{canonicalUid(account.uid);}
    catch(error){throw new Error(error instanceof Error?error.message:'UID de Binance inválido');}
  }
  const permissions=Array.isArray(account.permissions)?account.permissions.filter((p):p is string=>typeof p==='string'):[];
  const accountType=typeof account.accountType==='string'?account.accountType:undefined;
  // Binance identifies the account with accountType as well as permissions.
  // Missing or empty permissions alone do not prove Spot is disabled.
  if(accountType!=='SPOT'&&!permissions.includes('SPOT')){
    const details=`accountType=${accountType??'no informado'}, permissions=${permissions.length?permissions.join(', '):'vacío o no informado'}`;
    if(!accountType&&!permissions.length)throw new Error(`No se pudo confirmar que la cuenta de Binance sea Spot (${details}). Comprueba el perfil Real/Testnet y vuelve a probar la conexión`);
    throw new Error(`La cuenta de Binance no está habilitada para Spot según la respuesta de Binance (${details})`);
  }
  // account.canWithdraw is a separate account capability and is never treated as key enableWithdrawals.
  if(account.canTrade!==true)throw new Error('La cuenta de Binance tiene el trading deshabilitado (canTrade = false)');
  return account;
}
