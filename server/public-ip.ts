import { isIPv4 } from 'node:net';

export function publicIpReader(request:typeof fetch=fetch,now=Date.now){
  let pending:Promise<{ip:string;checkedAt:number}>|undefined;
  let last:{ip:string;checkedAt:number}|undefined;
  return ()=>{
    if(last&&now()-last.checkedAt<5000)return Promise.resolve(last);
    pending??=(async()=>{
      const response=await request('https://api.ipify.org?format=json',{
        signal:AbortSignal.timeout(6000),redirect:'error',cache:'no-store'
      });
      if(!response.ok)throw new Error('No se pudo consultar la IP pública');
      const {ip}=await response.json() as {ip?:string};
      if(typeof ip!=='string'||!isIPv4(ip))throw new Error('Respuesta IPv4 inválida');
      last={ip,checkedAt:now()};
      return last;
    })().finally(()=>{pending=undefined;});
    return pending;
  };
}
