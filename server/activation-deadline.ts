import { chileToUtc, todayChileSchedule } from '../shared/schedule';

export class ActivationDeadlineError extends Error {
  constructor(){super('Reintento cancelado: venció la hora máxima antes de iniciar. No se envió ninguna compra.');}
}
export function assertActivationDeadline(deadline?:string,now=Date.now()){
  if(deadline&&now>=Date.parse(deadline))throw new ActivationDeadlineError();
}
export function retryDeadline(time?:string,now=new Date()){
  if(!time)return undefined;
  const deadline=chileToUtc(todayChileSchedule(time,now));
  if(Date.parse(deadline)<=now.getTime())throw new Error('La hora máxima debe ser una hora futura de hoy en Chile');
  return deadline;
}
