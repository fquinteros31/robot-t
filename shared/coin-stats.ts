import type { ProtectionActivityEntry } from './protection-activity';
import type { CaptureCoverage } from './manual-daily-pnl';
import type { Bot } from './types';

export type CoinOrigin='both'|'manual'|'robot';
export type CoinSource='manual'|'observed'|'tiers'|'robot';
export const coinSource=(bot:Bot):CoinSource=>!bot.manualPosition?'robot':bot.manualSaleWatch?'observed':'tiers';
export const matchesOrigin=(source:CoinSource,origin:CoinOrigin)=>
  origin==='both'||(origin==='robot'?source==='robot':source!=='robot');
export const coinPageSize=25;
export interface CoinMovement {
  time:number;
  source:CoinSource;
  kind:'BUY'|'SELL'|'COMPLETED'|'CANCELLED'|'SCHEDULE_MISSED'|'ERROR';
  quantity?:string;
  buyPrice?:string;
  sellPrice?:string;
  cost?:string;
  net?:string;
  incompleteFees?:boolean;
  interrupted?:boolean;
}
export interface CoinDay {
  day:string;
  net:number;
  accumulated:number;
  count:number;
  // Absent on older payloads. False marks a calendar day in the requested
  // range with no counted closing: net stays 0 and accumulated carries the
  // previous balance for compatibility, so it must never be read as a valid
  // zero-result day. Absent means count>0 (see coinDayHasClosings).
  hasClosings?:boolean;
}
export interface CoinMissingDayRange {from:string;to:string;days:number}
// Enumerated series cover the whole requested range up to this many days.
// Longer ranges keep only days with closings in `days` and report every
// unclosed stretch compactly in `missingDayRanges` instead.
export const coinDaySeriesMaxDays=3662;
export const coinDayHasClosings=(day:Pick<CoinDay,'count'|'hasClosings'>):boolean=>day.hasClosings??day.count>0;
const coinDayTime=(day:string)=>Date.parse(day+'T12:00:00Z');
export const isCoinDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(coinDayTime(day))
  &&new Date(coinDayTime(day)).toISOString().slice(0,10)===day;
export const addCoinDays=(day:string,delta:number)=>{
  const date=new Date(coinDayTime(day));date.setUTCDate(date.getUTCDate()+delta);
  return date.toISOString().slice(0,10);
};
export const coinDaySpanDays=(from:string,to:string)=>{
  if(!isCoinDay(from)||!isCoinDay(to)||from>to)return 0;
  return Math.round((coinDayTime(to)-coinDayTime(from))/86_400_000)+1;
};
export const enumerateCoinDays=(from:string,to:string):string[]=>{
  const span=coinDaySpanDays(from,to);
  return span?Array.from({length:span},(_,i)=>addCoinDays(from,i)):[];
};
export interface CoinStats {
  since?:number;
  capturing?:boolean;
  degraded?:boolean;
  coverage?:CaptureCoverage;
  count:number;
  page:number;
  activity:ProtectionActivityEntry[];
  movements:CoinMovement[];
  days:CoinDay[];
  // Only for ranges longer than coinDaySeriesMaxDays, where `days` is not
  // enumerated: every consecutive stretch without counted closings.
  missingDayRanges?:CoinMissingDayRange[];
  sources:Record<CoinSource,{net:number;count:number}>;
  summary:{
    net:number;cost:number;percent?:number;gains:number;losses:number;wins:number;losing:number;flat:number;
    completed:number;pending:number;incompleteFees:number;interrupted:number;missingCost:number;
    cancelled:number;missed:number;errors:number;maxDrop:number;
  };
}
