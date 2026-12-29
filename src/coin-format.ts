import { coinDayHasClosings, type CoinDay } from '../shared/coin-stats';
import { displayUsdt } from './format-number';

const number=new Intl.NumberFormat('es-CL',{maximumFractionDigits:12});
export const precise=(v?:string|number)=>v===undefined?'—':number.format(Number(v));
export const exactAmount=(value:number)=>(value>0?'+':'')+precise(value);
export const compactAmount=(value:number,signed=false)=>
  value===0?'0':(signed&&value>0?'+':'')+displayUsdt(value);
export const amount=(value:number)=>compactAmount(value,true);
export const tone=(v:number)=>v<0?'negative':v>0?'positive':'';
export const shortDay=(day:string)=>day.split('-').reverse().join('/');
// Textual state of a series day: a day without closings never reads as a
// valid 0, unlike a day with closings whose net happens to be 0.
export const dayStateLabel=(day:Pick<CoinDay,'count'|'hasClosings'>)=>
  coinDayHasClosings(day)?(day.count===1?'1 resultado':day.count+' resultados'):'Sin cierres';
