import { displayNumber } from './format-number';

export const backtestNumber=(value:number,digits=2)=>displayNumber(value,digits,digits);
export const signedPercent=(value:number)=>`${value>0?'+':''}${backtestNumber(value)}%`;
export function eventTime(time:number){return new Date(time).toLocaleTimeString('es-CL',{timeZone:'America/Santiago',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});}
export const dayStatusName={completed:'Finalizado',open:'Posición abierta',cancelled:'Cancelado','no-entry':'Sin entrada'} as const;
