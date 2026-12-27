import { safeLogValue } from '../shared/log-redaction';
let csrf='',sending=false;
const queue:Record<string,unknown>[]=[];const recent=new Map<string,number>();
export function diagnosticsSession(value:string){if(typeof window==='undefined')return;csrf=value;void flush();}
export function clearDiagnosticsSession(){csrf='';queue.splice(0);}
async function flush(){
  if(sending||!csrf||!queue.length)return;sending=true;
  const batch=queue.splice(0,20);let delivered=false;
  try{
    const response=await fetch('/api/diagnostics/client',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({entries:batch}),signal:AbortSignal.timeout(5000)});
    if(!response.ok)queue.unshift(...batch);else delivered=true;
  }catch{queue.unshift(...batch);}finally{queue.splice(50);sending=false;if(delivered&&queue.length)void flush();}
}
export function reportDiagnostic(event:string,details:Record<string,unknown>,error?:unknown){
  if(typeof window==='undefined')return;
  const key=JSON.stringify([event,details.path,details.status,error instanceof Error?error.message:details.message]);const now=Date.now();
  if(now-(recent.get(key)??0)<30_000)return;recent.set(key,now);
  if(recent.size>100)recent.delete(recent.keys().next().value!);
  queue.push(safeLogValue({event,time:new Date().toISOString(),...details,...(error!==undefined?{error}:{})}) as Record<string,unknown>);queue.splice(50);void flush();
}
export function installBrowserDiagnostics(){
  window.addEventListener('error',event=>reportDiagnostic('BROWSER_ERROR',{message:event.message,file:event.filename,line:event.lineno,column:event.colno},event.error));
  window.addEventListener('unhandledrejection',event=>reportDiagnostic('BROWSER_UNHANDLED_REJECTION',{},event.reason));
}
