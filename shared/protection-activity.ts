import type { Environment, Order } from './types';

export const PROTECTION_ACTIVITY_LIMIT=20;
export const DEFAULT_PROTECTION_ALERT_PERCENT=5;
export const MIN_PROTECTION_ALERT_PERCENT=0.01;
export const MAX_PROTECTION_ALERT_PERCENT=100;

type ActivityDetails=
  | {kind:'tier';tier:number;orderId:number;stopPrice?:string;trailingDelta?:number;fallback:boolean}
  | {kind:'price';level:string;direction:'up'|'down';price:string}
  | {kind:'sale';orderId:number;price?:string;pnl?:string;percent?:string;feesComplete?:boolean;trailing:boolean;market:boolean};

export type ProtectionMovement=ActivityDetails&{at:number};
export type ProtectionActivityEntry=ProtectionMovement&{id:number;symbol:string;environment:Environment};
export interface ProtectionActivitySnapshot {stepPercent:number;entries:ProtectionActivityEntry[]}

export function isProtectionSale(order?:Order,fallback?:boolean){
  return !!order&&(['STOP_LOSS','STOP_LOSS_LIMIT'].includes(order.type)||order.type==='MARKET'&&fallback);
}
