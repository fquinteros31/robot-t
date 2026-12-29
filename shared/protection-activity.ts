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

// B13/D03: expanded protection history retention (the brief list above stays capped at 20).
export const PROTECTION_HISTORY_RETENTION_DAYS=180;
export const PROTECTION_HISTORY_MAX_PER_PROFILE=100_000;
export type ProtectionHistoryKind='price'|'reached'|'tier'|'paused'|'resumed'|'sale';
export type ProtectionHistoryDetails=
  |{kind:'price';level:string;direction:'up'|'down';price:string}
  |{kind:'reached';tierIndex:number;peakPrice:string;buyPrice:string;observedVia:'live'|'history'}
  |{kind:'tier';tierIndex:number;orderId:number;stopPrice?:string;trailingDelta?:number;fallback:boolean;remainingQty?:string}
  |{kind:'paused';reason:'user'|'auto'}
  |{kind:'resumed'}
  |{kind:'sale';orderId:number;price?:string;pnl?:string;percent?:string;feesComplete?:boolean;trailing:boolean;market:boolean;remainingQty?:string};
export type ProtectionHistoryEntry=ProtectionHistoryDetails&{
  id:number;botId:string;seq:number;at:number;receivedAt:number;day:string;symbol:string;environment:Environment;
};
export interface ProtectionHistoryQuery {environment:Environment;symbol:string;from?:string;to?:string;cursor?:string;size:number;markers?:boolean}
export interface ProtectionHistoryRead {
  entries:ProtectionHistoryEntry[];count:number;next?:string;
  markersByDay?:Array<{day:string;count:number}>;
  coverage:{oldestAt?:number;truncated:boolean};
}

export function isProtectionSale(order?:Order,fallback?:boolean){
  return !!order&&(['STOP_LOSS','STOP_LOSS_LIMIT'].includes(order.type)||order.type==='MARKET'&&fallback);
}
