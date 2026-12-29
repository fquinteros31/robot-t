import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { RemoteAccessConfig } from './access-mode';
import { setPolicyConfirmationPending } from './entry-pause';
import { applyInstallationLimits, MAX_POLICY_USDT } from './trading-policy';
import type { Store } from './store';

export const VPS_DATA='/var/lib/robot-t';
export const VPS_KEYS='/var/lib/robot-t-keys';
const installation=new WeakMap<Store,{realEnabled:boolean;maxOrderUsdt?:number;maxExposureUsdt?:number}>();
export function vpsInfo(store:Store){return installation.get(store);}

// Caddy overwrites this address. No proxy chains or user-provided forwarded lists.
export function loginThrottle(now=Date.now){
  const attempts=new Map<string,number>();
  let start=now();
  return (ip:string)=>{
    const current=now();
    if(current-start>=60_000){attempts.clear();start=current;}
    if(!attempts.has(ip)&&attempts.size>=4096)return false;
    const count=(attempts.get(ip)??0)+1;
    attempts.set(ip,count);
    return count<=20;
  };
}
const approvalSchema=z.object({
  origin:z.string().url(), allowReal:z.literal(true),
  maxOrderUsdt:z.number().positive().max(MAX_POLICY_USDT),
  maxExposureUsdt:z.number().positive().max(MAX_POLICY_USDT),
}).strict();

/**
 * Marca la confirmación de la política de instalación como pendiente cuando
 * cambia la versión aprobada del perfil (perfil nuevo o límites cambiados).
 * Devuelve true solo cuando esta llamada dejó la política pendiente.
 */
export function markVpsLivePolicyPending(store:Store,version:string,now?:number):boolean{
  if(store.get('vps-live-policy')===version)return false;
  setPolicyConfirmationPending(store,{reason:'Confirma con tu llave la reanudación tras revisar el entorno y los límites del VPS.',now});
  store.set('vps-live-policy',version);
  return true;
}

export function parseLiveApproval(raw:unknown,origin:string){
  const approval=approvalSchema.parse(raw);
  if(approval.origin!==origin||approval.maxExposureUsdt<approval.maxOrderUsdt){
    throw new Error('Revisa el origen y los topes aprobados para Real.');
  }
  return approval;
}

export function vpsSettings(remote:RemoteAccessConfig){
  const uid=process.getuid?.();
  if(process.platform!=='linux'||!uid)throw new Error('El VPS requiere un usuario Linux sin privilegios.');
  process.umask(0o077);
  const ownerEmail=z.email().parse(process.env.SPOT_OWNER_EMAIL).toLowerCase();
  if(remote.issuer!=='https://accounts.google.com'||remote.redirectUri!==remote.publicOrigin+'/auth/google/callback'){
    throw new Error('Configuración de acceso Google inválida.');
  }
  if(process.env.SPOT_PRIVATE_ENROLLMENT==='1')throw new Error('Usa el alta privada desde la consola SSH.');
  for(const path of [VPS_DATA,VPS_KEYS,'/var/log/robot-t']){
    const info=lstatSync(path);
    if(!info.isDirectory()||info.uid!==uid||(info.mode&0o077)!==0)throw new Error('Directorio privado inválido: '+path);
  }
  if(!existsSync('dist/index.html'))throw new Error('Falta la interfaz compilada.');
  const file='/etc/robot-t/live.json';
  const live=existsSync(file)?parseLiveApproval(readApproval(file),remote.publicOrigin):undefined;
  return {
    ownerEmail,live,
    configureStore(store:Store){
      if(!store.usesProfileIdentity())throw new Error('Se requiere migración previa del perfil.');
      installation.set(store,live?{realEnabled:true,maxOrderUsdt:live.maxOrderUsdt,maxExposureUsdt:live.maxExposureUsdt}:{realEnabled:false});
      if(!live){
        if(store.get('credentials-real')||store.get('credentials'))throw new Error('Hay credenciales existentes. Revisa la autorización Real antes del arranque.');
        return;
      }
      applyInstallationLimits(store,live);
      // A new profile or a changed installation policy needs a local, per-profile confirmation.
      // Se registra como política pendiente independiente: ni la pausa manual
      // ni el bloqueo de instalación la sustituyen, y reanudarla con llave no
      // acredita la instalación.
      const version=JSON.stringify([live.origin,live.maxOrderUsdt,live.maxExposureUsdt]);
      markVpsLivePolicyPending(store,version);
    },
    allowCredentials(environment:string){
      if(environment==='real'&&!live)throw new Error('Binance Real está deshabilitado en el VPS de ensayo. Usa Testnet o Prueba local.');
    },
  };
}

function readApproval(file:string):unknown{
  const info=lstatSync(file);
  if(!info.isFile()||info.uid!==0||(info.mode&0o022)!==0)throw new Error('La autorización Real debe pertenecer a root y estar protegida contra escritura.');
  return JSON.parse(readFileSync(file,'utf8'));
}
