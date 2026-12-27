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
export interface CoinStats {
  since?:number;
  capturing?:boolean;
  degraded?:boolean;
  coverage?:CaptureCoverage;
  count:number;
  page:number;
  activity:ProtectionActivityEntry[];
  movements:CoinMovement[];
  days:{day:string;net:number;accumulated:number;count:number}[];
  sources:Record<CoinSource,{net:number;count:number}>;
  summary:{
    net:number;cost:number;percent?:number;gains:number;losses:number;wins:number;losing:number;flat:number;
    completed:number;pending:number;incompleteFees:number;interrupted:number;missingCost:number;
    cancelled:number;missed:number;errors:number;maxDrop:number;
  };
}
