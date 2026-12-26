import type { Bot, BotConfig } from './types';
import { chileStartTime } from './schedule';
import { normalizeSymbol } from './symbol';

export type RobotKind='single'|'repeat';
export const robotKind=(config:Pick<BotConfig,'loop'>):RobotKind=>config.loop?'repeat':'single';
export function presetIdentity(config:Pick<BotConfig,'symbol'|'scheduledLocal'|'loop'>){
  const base=`${normalizeSymbol(config.symbol)}|${config.scheduledLocal?chileStartTime(config.scheduledLocal):'INMEDIATO'}`;
  return config.loop?`${base}|REPETICION`:base;
}
export const newestRunFirst=(a:Bot,b:Bot)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)||(b.loopIteration??0)-(a.loopIteration??0);
