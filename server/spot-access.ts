import type { Gateway } from './binance';
import { diagnostics } from './diagnostics';

// Read-only validation: key permissions and account permissions are independent.
// Spot Testnet has no /sapi endpoints; never send its credentials to production.
export async function checkSpotAccess(gateway:Gateway){
  const read=async<T>(stage:string,work:()=>Promise<T>)=>{
    const started=performance.now();
    diagnostics.log('info','SPOT_ACCESS_READ',{environment:gateway.environment,stage,phase:'started'});
    try{const value=await work();diagnostics.log('info','SPOT_ACCESS_READ',{environment:gateway.environment,stage,phase:'finished',ok:true,durationMs:Math.round(performance.now()-started)});return value;}
    catch(error){diagnostics.log('warn','SPOT_ACCESS_READ',{environment:gateway.environment,stage,phase:'finished',ok:false,durationMs:Math.round(performance.now()-started)},error);throw error;}
  };
  const checkKey=async()=>{if(gateway.environment==='real'){
    if(!gateway.apiRestrictions)throw new Error('No se pudieron comprobar los permisos de la API Key');
    const restrictions=await gateway.apiRestrictions();
    if(restrictions.enableReading!==true)throw new Error('La API Key no tiene permiso de lectura (Enable Reading)');
    if(restrictions.enableSpotAndMarginTrading!==true)throw new Error('La API Key no tiene permiso de trading Spot. Activa Enable Spot & Margin & Stock Trading en Binance');
  }};
  // Independent read-only checks must not consume their timeout budgets in series.
  const [,account]=await Promise.all([read('key-permissions',checkKey),read('account',()=>gateway.account())]);
  const permissions=Array.isArray(account.permissions)?account.permissions.filter((p):p is string=>typeof p==='string'):[];
  const accountType=typeof account.accountType==='string'?account.accountType:undefined;
  // Binance identifies the account with accountType as well as permissions.
  // Missing or empty permissions alone do not prove Spot is disabled.
  if(accountType!=='SPOT'&&!permissions.includes('SPOT')){
    const details=`accountType=${accountType??'no informado'}, permissions=${permissions.length?permissions.join(', '):'vacío o no informado'}`;
    if(!accountType&&!permissions.length)throw new Error(`No se pudo confirmar que la cuenta de Binance sea Spot (${details}). Comprueba el perfil Real/Testnet y vuelve a probar la conexión`);
    throw new Error(`La cuenta de Binance no está habilitada para Spot según la respuesta de Binance (${details})`);
  }
  if(account.canTrade!==true)throw new Error('La cuenta de Binance tiene el trading deshabilitado (canTrade = false)');
  return account;
}
