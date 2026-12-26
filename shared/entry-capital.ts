import Decimal from 'decimal.js';
import type { BotConfig } from './types';

export const DEFAULT_CAPITAL_FALLBACK_PERCENT=97;

export function hasCapitalFallback(config:BotConfig){
  return config.capitalMode==='amount'&&config.capitalFallbackPercent!==undefined;
}

export function entryBudget(config:BotConfig,free:Decimal.Value,total:Decimal.Value){
  const fixed=new Decimal(config.capital);
  if(config.capitalMode==='percent')return new Decimal(total).mul(config.capital).div(100);
  const percent=config.capitalFallbackPercent;
  if(percent===undefined||fixed.lte(free))return fixed;
  return Decimal.max(0,Decimal.min(free,new Decimal(total).mul(percent).div(100)));
}
