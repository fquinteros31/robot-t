import { existsSync } from 'node:fs';
import { AuthService } from '../server/auth.ts';
import { VPS_DATA } from '../server/vps.ts';

if(process.platform!=='linux'||!process.stdout.isTTY||!process.getuid?.())throw new Error('Se requiere una terminal privada del usuario del servicio.');
const origin=new URL(process.env.SPOT_PUBLIC_ORIGIN);
const path=VPS_DATA+'/access.sqlite';
if(origin.protocol!=='https:'||!existsSync(path)||!process.env.SPOT_OWNER_EMAIL)throw new Error('Inicia el servicio antes del alta.');
process.umask(0o077);
const auth=new AuthService({path,mode:'vps',origin:origin.origin,redirectUri:origin.origin+'/auth/google/callback',ownerEmail:process.env.SPOT_OWNER_EMAIL});
try{
  const enrollment=auth.createEnrollment();
  const url=new URL('/auth/google/start',origin);
  url.searchParams.set('enrollment',enrollment.code);
  console.log('Alta privada de un uso. Vence '+new Date(enrollment.expiresAt).toISOString());
  console.log(url.href);
}finally{auth.close();}
