import Decimal from 'decimal.js';
import { chileToUtc } from './schedule';
import type { NearLowConfig } from './types';
export const MAX_NEAR_LOW_HISTORY_DAYS=90;
export function nearLowStart(config:NearLowConfig,now:number,sessionStart=now){
 if(config.mode==='since')return Date.parse(chileToUtc(config.sinceLocal??''));
 if(config.mode==='manual')return Math.ceil(sessionStart/1000)*1000;
 return Math.floor(now/1000)*1000-config.lookbackMinutes*60_000;
}
export function nearLowPrice(current:string|number,low:string|number,percent:number){
 const p=new Decimal(current),l=new Decimal(low);
 return p.isFinite()&&p.gt(0)&&l.isFinite()&&l.gt(0)&&Number.isFinite(percent)&&percent>=0&&p.mul(100).lte(l.mul(new Decimal(100).add(percent)));
}
// Monotonic queue: historical lows expire as the window moves; no future prices.
export class RollingLow {
 private points:{time:number;price:number}[]=[];private head=0;
 add(time:number,price:number){
  if(!Number.isFinite(time)||!Number.isFinite(price)||price<=0)throw new Error('Precio inválido para calcular el mínimo');
  while(this.points.length>this.head&&this.points.at(-1)!.price>=price)this.points.pop();
  this.points.push({time,price});
 }
 minimum(since:number){
  return this.minimumPoint(since)?.price;
 }
 minimumPoint(since:number){
  while(this.head<this.points.length&&this.points[this.head].time<since)this.head++;
  if(this.head>4096){this.points=this.points.slice(this.head);this.head=0;}
  return this.points[this.head];
 }
}
