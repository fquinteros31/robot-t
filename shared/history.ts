import { isActiveRun } from './execution-state';
import { chileLocal } from './schedule';
import type { Bot, Environment } from './types';

export function isRepeatAttemptRestart(bot:Bot):boolean {
  if(bot.status==='ATTEMPT_RESTARTED')return true;
  // Recognize attempts recorded by earlier versions, without changing ongoing series.
  return bot.status==='CANCELLED'&&!!bot.config.loop&&['loop-timeout','drop'].includes(bot.entryCancelReason??'')
    &&!bot.userStopRequested&&!bot.generalCancelRequested&&!bot.buyCost&&!bot.exitSubmitted&&!bot.exitOrder
    &&Number(bot.entryOrder?.executedQty??bot.buyQty??0)===0;
}
export const isHistoryRun=(bot:Bot)=>!isRepeatAttemptRestart(bot)&&!isActiveRun(bot);
export interface CancelledHistoryFilter {environment:Environment|'all';day?:string;}
export type HistoryResult='completed'|'cancelled'|'missed'|'error'|'all';
export interface HistoryFilter extends CancelledHistoryFilter { result:HistoryResult; symbol:string; }
export function cancelledHistory(bots:Bot[],filter:CancelledHistoryFilter){
  return bots.filter(bot=>bot.status==='CANCELLED'&&isHistoryRun(bot)
    &&(filter.environment==='all'||bot.environment===filter.environment)
    &&(!filter.day||chileLocal(new Date(bot.finishedAt??bot.updatedAt)).slice(0,10)===filter.day));
}
