import type { Bot, RobotPresetView } from './types';
export function hasUnsentEntryIntent(bot:Bot){
  return !bot.tradingDisabled&&!bot.entrySubmitted&&!!bot.entryParams;
}

export function isActiveRun(bot:Bot){
  if(['COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED'].includes(bot.status))return false;
  return !(bot.status==='ERROR'&&!hasUnsentEntryIntent(bot)&&!bot.entrySubmitted&&!bot.entryOrder&&!bot.buyCost&&!bot.exitSubmitted&&!bot.exitOrder);
}
export function requiresPositionReview(bot:Bot){
  if(bot.stopProtection?.pending||bot.stopProtection?.recovering)return false;
  return bot.status==='MONITORING_ONLY'&&bot.tradingDisabled&&!!bot.exitOrder&&['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(bot.exitOrder.status);
}
export function canRemovePositionTracking(bot:Bot){
  if(requiresPositionReview(bot))return true;
  const state=bot.stopProtection,order=bot.exitOrder;
  const paused=state?.userPaused||bot.userStopRequested&&!state?.resumedAfterStop;
  return bot.status==='MONITORING_ONLY'&&bot.tradingDisabled&&!!bot.config.stopProtection&&
    !!bot.buyCost&&!!bot.entryOrder&&!!paused&&!state?.pending&&!state?.recovering&&
    !!order&&['NEW','PARTIALLY_FILLED'].includes(order.status);
}
// Presentation only: keep reconciliation and duplicate-entry guards using isActiveRun.
export const isDashboardActiveRun=(bot:Bot)=>isActiveRun(bot)&&!requiresPositionReview(bot);
export function presetExecuting(preset:RobotPresetView){
  if(preset.afterSale)return true;
  if(preset.executing===undefined&&preset.activeRun?.tradingDisabled&&preset.activeRun.exitOrder&&['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(preset.activeRun.exitOrder.status))return false;
  return preset.executing??Boolean(preset.loopEnabled||preset.activationPending||preset.activeRun&&!(preset.activeRun.userStopRequested&&preset.activeRun.tradingDisabled));
}
