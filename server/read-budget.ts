import { AsyncLocalStorage } from 'node:async_hooks';

export class ReadBudgetError extends Error {
  constructor(){super('Se agotó el tiempo total de validación de lectura; no se enviará una entrada sin validar.');}
}
const budgets=new AsyncLocalStorage<{until:number;attemptMs:number}>();
export function remainingReadMs(){const budget=budgets.getStore();return budget?Math.max(0,budget.until-performance.now()):Infinity;}
export function readAttemptMs(){const budget=budgets.getStore(),remaining=remainingReadMs();if(remaining<=0)throw new ReadBudgetError();return Math.max(1,Math.min(12_000,budget?.attemptMs??12_000,remaining));}
export async function withReadBudget<T>(milliseconds:number,work:()=>Promise<T>,attemptMs=6_000):Promise<T>{
 const parent=budgets.getStore(),until=Math.min(parent?.until??Infinity,performance.now()+milliseconds);
 return budgets.run({until,attemptMs:Math.min(parent?.attemptMs??Infinity,attemptMs)},async()=>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([Promise.resolve().then(work),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new ReadBudgetError()),Math.max(1,until-performance.now()));})]);}
  finally{if(timer)clearTimeout(timer);}
 });
}
