import type { ProtectionAction, StopProtectionProfile } from './stop-protection';
import type { MarketStrategyConfig } from './strategies/config';
import type { StrategyAuthorization, StrategyExecution } from './strategies/transition';

export type Environment = 'demo' | 'testnet' | 'real';
export interface BotConfig {stopProtection?:StopProtectionProfile;marketStrategy?:MarketStrategyConfig;}
export interface ExternalSaleSource {buyOrderId:number;exitOrderId:number;acceptExistingQuantity?:boolean;}
export interface RobotPreset {
  strategyAuthorization?:StrategyAuthorization;
  id:string;identity?:string;revision?:number;sortOrder:number;environment:Environment;config:BotConfig;
  afterSale?:{positionId:string;activationId:string;armedAt:string;config:BotConfig;error?:string;};
  afterSalePositionId?:string|null;
  afterSaleExternal?:ExternalSaleSource|null;
  loopEnabled?:boolean;loopStartingActivationId?:string;loopRetryAt?:string;loopRetryCount?:number;loopError?:string;
  createdAt:string;updatedAt:string;
}
export type ManualProtectionResult=Bot&{repeatAfterSaleStart?:{presetId:string;sortOrder:number};repeatAfterSaleError?:string;};

// Optional groups preserve JSON from current and historical executions.
export interface BotManualProtectionState {
  initialStopRejected?:boolean;
  orderReadRetry?:string;
  manualPosition?:boolean;
  manualSaleWatch?:boolean;
  restoredTrackingFrom?:string;
  manualProtectionAllocation?:{orderId:number;extraQty:string;extraCost:string;};
  stopProtection?:{
    reached:number; applied:number; fallback:boolean; high?:string; seenAt?:number;
    trailingPeak?:{orderId:number;startedAt:number;high:string;historyThrough?:number};
    profileSwitchTier?:number; // Starting tier while the previous profile's exit is still in force.
    profileChangedAt?:number; // Exchange time used to ignore earlier peaks for the new profile.
    alertPrice?:{revision:number;level:string};
    manualStopTier?:number;
    peakPrice?:string; peakAt?:number; peakHistoryThrough?:number; reachedViaHistory?:boolean;
    paused?:string; userPaused?:boolean; retryAt?:number; recoverySince?:number; recoveryAttempts?:number; recovering?:boolean; resumedAfterStop?:boolean;
    pending?:{
      params:Record<string,string>; sentAt:string; previous?:Order; cancelId?:string;
      tier:number; action:ProtectionAction; fallback:boolean; initialHigh:string;
      manualStopTier?:number;
      initialReplacement?:boolean;
      rejected?:boolean;
    };
  };
  priceUpdatedAt?:string;priceError?:string;
  preparation?:{status:'checking'|'ready'|'error';checkedAt?:string;message:string};
}
export interface BotEntryStrategyState {
  nearLowState?:{startedAt:string;checkedAt?:string;low?:string;lowTime?:number;distancePercent?:number;acceptedAt?:string;reason?:string;readRetry?:boolean};
  strategyOpenPrice?:string;entryStrategy?:EntryStrategy;
  pullbackState?:{high:number;armedHigh?:number;invalidated?:boolean;attempted?:boolean;reason?:string};
  pursuitFailed?:boolean;
  routeTransition?:{target?:'pursuit'|'pullback';reason:string};
  entryOrderHistory?:Order[];
  weaknessActivationPrice?:string;weaknessActivatedAt?:string;
  mainEntryCancelled?:boolean;mainEntryCancelReason?:'rise'|'open-drop';
  openingPrice?:string;entrySendAfter?:string;delayedDropReached?:boolean;
  dropWindow?:{time:number;price:number}[];
}
export interface BotExecutionLifecycle {
  id:string;presetId?:string;environment:Environment;config:BotConfig;status:BotStatus;
  scheduledAt?:string;scheduledRetryAt?:string;scheduledRetryCount?:number;
  startDeadlineAt?:string;startedAt?:string;entryAttemptStartedAt?:string;generalStartedAt?:string;
  capitalReserved:string;entryClientId:string;exitClientId:string;
  entryOrder?:Order;exitOrder?:Order;firstEntryOrder?:Order;exitOrderHistory?:Order[];
  entrySubmitted:boolean;entryParams?:Record<string,string>;
  exitSubmitted:boolean;exitParams?:Record<string,string>;
  exitSubmittedAt?:string;entryConfirmedAt?:string;exitConfirmedAt?:string;exitRearmCount?:number;
  entryMissingConfirmation?:{since:number;last:number;count:number};entryFailureCode?:number;
  tradingDisabled:boolean;externalExit?:boolean;
  userStopRequested?:boolean;generalCancelRequested?:boolean;
  entryCancelReason?:'drop'|'rise'|'open-drop'|'deadline'|'loop-timeout';
  pursuitUsed?:boolean;pursuitCancelRequested?:boolean;
  buyQty?:string;sellableQty?:string;exitQty?:string;buyCost?:string;
  averageBuyPrice?:string;averageSellPrice?:string;price?:string;highest?:string;lowest?:string;
  maxPnl?:string;maxPnlPercent?:string;maxDrawdown?:string;
  realizedPnl?:string;realizedPercent?:string;fees?:Record<string,string>;feesUsdt?:string;feesComplete?:boolean;
  remainingQty?:string;error?:string;
  createdAt:string;updatedAt:string;finishedAt?:string;
  dropReferencePrice?:string;dropActivatedAt?:string;cancellationReferencePrice?:string;
}
export interface BotLoopState {
  loopCumulativePnlPercent?:string;loopCountedPnlPercent?:string;loopLossStopped?:boolean;
  loopCumulativePnlUsdt?:string;loopCountedPnlUsdt?:string;
  loopSessionStartPrice?:string;loopRiseStopped?:boolean;loopRiseStoppedAt?:string;
  loopRestartAt?:string;loopSessionId?:string;loopIteration?:number;loopBuyCount?:number;
  loopPurchaseCounted?:boolean;loopLimitReached?:boolean;
  loopReentryLow?:string;
}
// Retired second-opportunity JSON is retained so old children stay monitored and no new BUY is created.
export interface BotLegacyState {
  secondOpportunityOf?:string;secondOpportunityId?:string;secondOpportunityPending?:boolean;
  secondOpportunityRetryAt?:string;secondOpportunityError?:string;
}
export interface Bot extends EntryObservation, BotManualProtectionState, BotEntryStrategyState, BotExecutionLifecycle, BotLoopState, BotLegacyState {
  marketStrategyState?:StrategyExecution;
}

export interface NearLowConfig {lookbackMinutes:number;distancePercent:number;waitSeconds?:number;mode?:'rolling'|'since'|'manual';sinceLocal?:string;initialPrice?:string;}
export interface BotConfig {loopMaxLossPercent?:number;loopReentry?:'lower-low';}
export interface LowPricePoint {time:number;low:string;}
export interface HighPricePoint {time:number;high:string;}
export interface BotConfig {nearLow?:NearLowConfig;}
export interface BotConfig {activationTimeoutSeconds?:number;}
export interface PursuitConfig {activationTimeoutSeconds?:number;}
export type EntryStrategy='main'|'pursuit'|'pullback';
export interface PullbackConfig extends PursuitConfig {minRisePercent:number;maxRisePercent:number;minDropPercent:number;maxDropPercent:number;}
export interface PursuitConfig {weaknessPercent?:number;}
export interface BotConfig {pullback?:PullbackConfig;weaknessPercent?:number;}
export interface BacktestTrade {strategy?:EntryStrategy;}
export type OpenGuardMode='touch'|'at-start';
export interface BotConfig {cancelOpenDropPercent?:number;cancelRiseMode?:OpenGuardMode;cancelOpenDropMode?:OpenGuardMode;}
export interface BotConfig {loopStopRisePercent?:number;}
export interface BotConfig {loopDropReference?:'attempt'|'rolling-high';loopDropWindowMinutes?:number;}
export interface BotConfig {startDelaySeconds?:number;cancelRisePercent?:number;}
export type BotStatus = 'SCHEDULED' | 'SCHEDULE_MISSED' | 'CREATING' | 'ENTRY_PENDING' | 'ENTRY_PARTIALLY_FILLED' | 'ENTRY_FILLED' | 'EXIT_CREATING' | 'MONITORING_ONLY' | 'COMPLETED' | 'ERROR' | 'CANCELLED' | 'ATTEMPT_RESTARTED' | 'WAITING_DROP' | 'WAITING_START' | 'WAITING_SIGNAL';
export interface PursuitConfig {activationMode?:'none'|'percent'|'price';activationValue?:number;entryTrailingPercent:number;exitMode:'stop'|'trailing';exitPercent:number;}
export interface BotConfig {symbol:string;capitalMode:'amount'|'percent';capital:number;capitalFallbackPercent?:number;/** @deprecated Ignored; retained only for older configurations. */reservePercent:number;entryTrailingPercent:number;activationMode:'none'|'percent'|'price';activationValue:number;cancelDropPercent?:number;cancelAfterMinutes?:number;loop?:boolean;loopEntryTimeoutSeconds?:number;loopMaxBuys?:number;loopBuyWaitMinutes?:number;loopActivationDropPercent?:number;exitMode:'stop'|'trailing';exitPercent:number;sellPercent:number;partialConfirmed:boolean;scheduledLocal?:string;pursuitOnly?:boolean;pursuit?:PursuitConfig;secondOpportunity?:PursuitConfig;}
export interface Order {symbol:string;orderId:number;clientOrderId:string;side:'BUY'|'SELL';type:string;status:string;origQty:string;executedQty:string;cummulativeQuoteQty:string;stopPrice?:string;trailingDelta?:number;trailingTime?:number;time?:number;updateTime?:number;orderListId?:number;}
export interface EntryObservation {entryReferencePrice?:string;entryCurrentPrice?:string;entryPriceUpdatedAt?:string;entryMarketError?:string;entryTrackingAt?:string;entryTrackingPrice?:string;entryTrackingPriceSource?:'trade'|'sample';entryObservedLow?:string;entryObservedHigh?:string;}
export interface Fill {id:number;orderId:number;price:string;qty:string;quoteQty:string;commission:string;commissionAsset:string;time:number;}
export interface AccountTrade extends Fill {isBuyer:boolean;}
export interface MarketChanges {h12?:string;h24?:string;h48?:string;h72?:string;session?:string;sessionLowDistance?:string;}
export type ProbabilityClassification='MUY FAVORABLE'|'FAVORABLE'|'NORMAL'|'DÉBIL';
export interface SessionProbability {moneda:string;fecha_sesion:string;probabilidad:number;clasificacion:ProbabilityClassification;retorno_1d:number;retorno_3d:number;racha_roja:number;movimiento_fuerte_5d:boolean;calculatedAt:string;provisional?:boolean;dataThrough?:string;}
export interface RobotPresetView extends RobotPreset {latestRun?:Bot;lastExecutionAt?:string;recentResults?:{id:string;realizedPercent:string;realizedPnl?:string;finishedAt:string;feesComplete?:boolean}[];executing?:boolean;canPlay?:boolean;activationPending?:boolean;activeRun?:Bot;lastRun?:Bot;changes:MarketChanges;marketOpeningTime?:string;marketError?:string;probability?:SessionProbability;probabilityError?:string;}
export interface SymbolInfo {symbol:string;baseAsset:string;quoteAsset:string;status:string;isSpotTradingAllowed:boolean;allowTrailingStop:boolean;orderTypes:string[];filters:Record<string,string|number|boolean>[];}
export interface Account {canTrade:boolean;accountType?:string;permissions?:string[];uid?:string;balances:{asset:string;free:string;locked:string}[];}
export interface Dashboard {
  environment:Environment;connected:boolean;stream:string;error?:string;balanceError?:string;balanceUpdatedAt?:string;balancePending?:boolean;
  usdtTotal?:string;usdtLocked?:string;reserved:string;invested:string;available?:string;openPnl:string;openPnlPercent:string;
  openPositionsCount?:number;openPositionsUnpriced?:number;openPositionsStale?:number;utilization:number;bots:Bot[];
  botsVersion?:string;historyVersion?:string;historyRevision?:number;historyCount?:number;terminalBots?:Bot[];
  deniedEnvironments?:Environment[];backgroundPaused?:boolean;backgroundPauseReason?:string;
}
export type BacktestPrecision='1s'|'1m'|'1h';
export type BacktestDayStatus='completed'|'open'|'cancelled'|'no-entry';
export interface BacktestPoint {time:number;open:number;high:number;low:number;close:number;}
export interface BacktestEvent {time:number;kind:'tracking'|'activation'|'drop'|'timeout'|'pursuit'|'entry'|'exit'|'open'|'cancelled';label:string;price?:number;}
export interface BacktestTrade {secondOpportunityUsed?:boolean;entryTime:number;entryPrice:number;exitTime?:number;exitPrice?:number;pnlPercent:number;maxGainPercent:number;maxDrawdownPercent:number;pursuitUsed:boolean;status:'completed'|'open';}
export interface BacktestDay {date:string;status:BacktestDayStatus;pnlPercent:number;trades:BacktestTrade[];events:BacktestEvent[];}
export interface BacktestSummary {days:number;daysWithEntry:number;completedTrades:number;openTrades:number;wins:number;losses:number;winRate:number;averageDailyPnlPercent:number;averageTradePnlPercent:number;totalPnlPercent:number;compoundedPnlPercent:number;averageMaxGainPercent:number;averageMaxDrawdownPercent:number;}
export interface BacktestRequest {config:BotConfig;dateFrom:string;dateTo:string;startTime:string;endTime:string;includeWeekends:boolean;}
export interface BacktestResult {symbol:string;dateFrom:string;dateTo:string;startTime:string;endTime:string;includeWeekends:boolean;precision:BacktestPrecision;points:BacktestPoint[];days:BacktestDay[];summary:BacktestSummary;requestedDays?:number;missingDates?:string[];source:string;assumptions:string[];}
