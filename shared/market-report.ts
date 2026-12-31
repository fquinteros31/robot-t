import type { Environment, Bot, BotConfig } from './types';
import { tradeContext, type describeMarket, type DropStudy, type MarketBar, type ReferenceLevels } from './market-analysis';
import { effectiveEntryConfig } from './config-migration';
import { realizedSummary } from './history-stats';

export type ReportScope = Environment | 'market';
export interface ReportRequest extends ReferenceLevels {
  symbol: string;
  environment: ReportScope;
  days: 1 | 3 | 7;
  cutoff?: string;
  costPerSide: number;
  seconds: boolean;
  save: boolean;
}

export interface ReportFile {
  id: string;
  symbol: string;
  end: number;
  created: number;
  days: number;
}

export interface MarketReport extends ReferenceLevels {
  version: 1;
  symbol: string;
  environment: ReportScope;
  created: number;
  days: ReportRequest['days'];
  start: number;
  end: number;
  costPerSide: number;
  warnings: string[];
  market: ReturnType<typeof describeMarket>;
  drops: DropStudy[];
  history?: ReturnType<typeof reportHistory>;
  minutes: MarketBar[];
  seconds?: MarketBar[];
  btcCloses?: number[];
}

export interface GeneratedReport {
  report: MarketReport;
  file?: ReportFile;
  saveError?: string;
}

// Keep the parameters that explain the entry and exit. Exclude account,
// preset, order and protection profile identifiers from the shared case.
function behavior(config: BotConfig) {
  return {
    loop: !!config.loop, entryTrailingPercent: config.entryTrailingPercent,
    activationMode: config.activationMode, activationValue: config.activationValue,
    exitMode: config.exitMode, exitPercent: config.exitPercent, sellPercent: config.sellPercent,
    tiers: config.stopProtection?.tiers,
    startDelaySeconds: config.startDelaySeconds, cancelRisePercent: config.cancelRisePercent,
    cancelRiseMode: config.cancelRiseMode, cancelOpenDropPercent: config.cancelOpenDropPercent,
    cancelOpenDropMode: config.cancelOpenDropMode, cancelAfterMinutes: config.cancelAfterMinutes,
    cancelDropPercent: config.cancelDropPercent, pursuitOnly: config.pursuitOnly,
    pursuit: config.pursuit, pullback: config.pullback, nearLow: config.nearLow,
    weaknessPercent: config.weaknessPercent, activationTimeoutSeconds: config.activationTimeoutSeconds,
    loopDropReference: config.loopDropReference, loopDropWindowMinutes: config.loopDropWindowMinutes,
    loopActivationDropPercent: config.loopActivationDropPercent, loopEntryTimeoutSeconds: config.loopEntryTimeoutSeconds,
    loopMaxLossPercent: config.loopMaxLossPercent, loopMaxBuys: config.loopMaxBuys,
    loopBuyWaitMinutes: config.loopBuyWaitMinutes, loopReentry: config.loopReentry, loopStopRisePercent: config.loopStopRisePercent,
  };
}

export function reportHistory(bots: Bot[], minutes: MarketBar[] = []) {
  const sessions = new Map<string, number>();
  const previousSale = new Map<string, number>();
  const configs: ReturnType<typeof behavior>[] = [];
  const byConfig = new Map<string, number>();
  const groups: Bot[][] = [];
  const closed = bots.filter(bot => bot.status === 'COMPLETED' && !bot.manualPosition);
  let streak = 0, longestLossStreak = 0;
  const trades = closed.map(bot => {
    const session = bot.loopSessionId ?? bot.id;
    if (!sessions.has(session)) sessions.set(session, sessions.size + 1);
    const config = behavior(bot.config);
    const key = JSON.stringify(config);
    if (!byConfig.has(key)) {
      byConfig.set(key, configs.push(config));
      groups.push([]);
    }
    const configNumber = byConfig.get(key)!;
    groups[configNumber - 1].push(bot);
    const exitTime = Date.parse(bot.finishedAt ?? bot.updatedAt);
    const entryTime = bot.entryOrder?.updateTime;
    const previous = bot.presetId ? previousSale.get(bot.presetId) : undefined;
    if (bot.presetId) previousSale.set(bot.presetId, exitTime);
    const gapSeconds = previous !== undefined && entryTime && entryTime >= previous
      ? Math.floor((entryTime - previous) / 1000) : undefined;
    streak = Number(bot.realizedPnl) < 0 ? streak + 1 : 0;
    longestLossStreak = Math.max(longestLossStreak, streak);
    const effective = effectiveEntryConfig(bot.config, bot.pursuitUsed, bot.entryStrategy === 'pullback');
    return {
      session: sessions.get(session)!, config: configNumber,
      strategy: bot.entryStrategy ?? (bot.pursuitUsed ? 'pursuit' : 'main'),
      start: bot.startedAt ?? bot.createdAt, entryTime, exitTime, gapSeconds,
      buy: bot.averageBuyPrice, sell: bot.averageSellPrice, costUsdt: bot.buyCost,
      context15m: tradeContext(minutes, entryTime, Number(bot.averageBuyPrice), exitTime, Number(bot.averageSellPrice)),
      trailingBuyPct: effective.entryTrailingPercent, exitMode: effective.exitMode, exitPct: effective.exitPercent,
      lowReference: bot.nearLowState?.low, distancePct: bot.nearLowState?.distancePercent,
      dropReference: bot.dropReferencePrice, activated: bot.dropActivatedAt,
      entryObservedLow: bot.entryObservedLow, entryObservedHigh: bot.entryObservedHigh,
      peak: bot.stopProtection?.peakPrice, appliedTier: bot.stopProtection && bot.stopProtection.applied + 1,
      lossLimitReached: !!bot.loopLossStopped, cumulativePct: bot.loopCumulativePnlPercent,
      netUsdt: bot.realizedPnl, netPct: bot.realizedPercent, feesComplete: bot.feesComplete,
    };
  });
  const quick = closed.filter((_, i) => (trades[i].gapSeconds ?? Infinity) < 300);
  return {
    total: realizedSummary(closed), quickReentries: realizedSummary(quick), longestLossStreak,
    lossStops: trades.filter(t => t.lossLimitReached).length,
    withoutTier: trades.filter(t => t.appliedTier === 0).length,
    configurations: configs, byConfiguration: groups.map(realizedSummary), trades,
  };
}
