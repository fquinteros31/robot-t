import type { ProtectionAction, StopProtectionProfile } from './stop-protection';

export type Environment = 'demo' | 'testnet' | 'real';
export interface BotConfig {stopProtection?:StopProtectionProfile;}
export interface RobotPreset {afterSale?:{positionId:string;activationId:string;armedAt:string;config:BotConfig;error?:string;};}
export interface RobotPreset {afterSalePositionId?:string|null;}
export interface ExternalSaleSource {buyOrderId:number;exitOrderId:number;acceptExistingQuantity?:boolean;}
export interface RobotPreset {afterSaleExternal?:ExternalSaleSource|null;}
export type ManualProtectionResult=Bot&{repeatAfterSaleStart?:{presetId:string;sortOrder:number};repeatAfterSaleError?:string;};
export interface Bot {
  initialStopRejected?:boolean;
  orderReadRetry?:string;
  manualPosition?:boolean;
  manualSaleWatch?:boolean;
  restoredTrackingFrom?:string;
  manualProtectionAllocation?:{orderId:number;extraQty:string;extraCost:string;};
  stopProtection?:{
    reached:number; applied:number; fallback:boolean; high?:string; seenAt?:number;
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
}
export interface NearLowConfig {lookbackMinutes:number;distancePercent:number;waitSeconds?:number;mode?:'rolling'|'since'|'manual';sinceLocal?:string;initialPrice?:string;}
export interface BotConfig {loopMaxLossPercent?:number;}
export interface Bot {loopCumulativePnlPercent?:string;loopCountedPnlPercent?:string;loopLossStopped?:boolean;loopCumulativePnlUsdt?:string;loopCountedPnlUsdt?:string;}
export interface LowPricePoint {time:number;low:string;}
export interface HighPricePoint {time:number;high:string;}
export interface BotConfig {nearLow?:NearLowConfig;}
export interface Bot {nearLowState?:{startedAt:string;checkedAt?:string;low?:string;lowTime?:number;distancePercent?:number;acceptedAt?:string;reason?:string;readRetry?:boolean};}
export interface BotConfig {activationTimeoutSeconds?:number;}
export interface PursuitConfig {activationTimeoutSeconds?:number;}
export type EntryStrategy='main'|'pursuit'|'pullback';
export interface PullbackConfig extends PursuitConfig {minRisePercent:number;maxRisePercent:number;minDropPercent:number;maxDropPercent:number;}
export interface PursuitConfig {weaknessPercent?:number;}
export interface BotConfig {pullback?:PullbackConfig;weaknessPercent?:number;}
export interface Bot {strategyOpenPrice?:string;entryStrategy?:EntryStrategy;pullbackState?:{high:number;armedHigh?:number;invalidated?:boolean;attempted?:boolean;reason?:string};pursuitFailed?:boolean;routeTransition?:{target?:'pursuit'|'pullback';reason:string};entryOrderHistory?:Order[];weaknessActivationPrice?:string;weaknessActivatedAt?:string;}
export interface BacktestTrade {strategy?:EntryStrategy;}
export type OpenGuardMode='touch'|'at-start';
export interface BotConfig {cancelOpenDropPercent?:number;cancelRiseMode?:OpenGuardMode;cancelOpenDropMode?:OpenGuardMode;}
export interface Bot {mainEntryCancelled?:boolean;mainEntryCancelReason?:'rise'|'open-drop';}
export interface BotConfig {loopStopRisePercent?:number;}
export interface Bot {loopSessionStartPrice?:string;loopRiseStopped?:boolean;loopRiseStoppedAt?:string;}
export interface BotConfig {loopDropReference?:'attempt'|'rolling-high';loopDropWindowMinutes?:number;}
export interface Bot {dropWindow?:{time:number;price:number}[];}
export interface BotConfig {startDelaySeconds?:number;cancelRisePercent?:number;}
export interface Bot {openingPrice?:string;entrySendAfter?:string;delayedDropReached?:boolean;}
export type BotStatus = 'SCHEDULED' | 'SCHEDULE_MISSED' | 'CREATING' | 'ENTRY_PENDING' | 'ENTRY_PARTIALLY_FILLED' | 'ENTRY_FILLED' | 'EXIT_CREATING' | 'MONITORING_ONLY' | 'COMPLETED' | 'ERROR' | 'CANCELLED' | 'ATTEMPT_RESTARTED' | 'WAITING_DROP' | 'WAITING_START' | 'WAITING_SIGNAL';
export interface PursuitConfig {activationMode?:'none'|'percent'|'price';activationValue?:number;entryTrailingPercent:number;exitMode:'stop'|'trailing';exitPercent:number;}
export interface BotConfig {symbol:string;capitalMode:'amount'|'percent';capital:number;capitalFallbackPercent?:number;/** @deprecated Ignored; retained only for older configurations. */reservePercent:number;entryTrailingPercent:number;activationMode:'none'|'percent'|'price';activationValue:number;cancelDropPercent?:number;cancelAfterMinutes?:number;loop?:boolean;loopEntryTimeoutSeconds?:number;loopMaxBuys?:number;loopBuyWaitMinutes?:number;loopActivationDropPercent?:number;exitMode:'stop'|'trailing';exitPercent:number;sellPercent:number;partialConfirmed:boolean;scheduledLocal?:string;pursuitOnly?:boolean;pursuit?:PursuitConfig;secondOpportunity?:PursuitConfig;}
export interface Order {symbol:string;orderId:number;clientOrderId:string;side:'BUY'|'SELL';type:string;status:string;origQty:string;executedQty:string;cummulativeQuoteQty:string;stopPrice?:string;trailingDelta?:number;trailingTime?:number;time?:number;updateTime?:number;orderListId?:number;}
export interface EntryObservation {entryReferencePrice?:string;entryCurrentPrice?:string;entryPriceUpdatedAt?:string;entryMarketError?:string;entryTrackingAt?:string;entryTrackingPrice?:string;entryTrackingPriceSource?:'trade'|'sample';entryObservedLow?:string;entryObservedHigh?:string;}
export interface Fill {id:number;orderId:number;price:string;qty:string;quoteQty:string;commission:string;commissionAsset:string;time:number;}
export interface AccountTrade extends Fill {isBuyer:boolean;}
export interface Holding {asset:string;free:string;locked:string;quantity:string;symbol?:string;price?:string;value?:string;averageCost?:string;cost?:string;pnl?:string;pnlPercent?:string;note?:string;}
export interface Portfolio {environment:Environment;updatedAt:string;holdings:Holding[];valuedTotal:string;unpricedAssets:number;knownCostValue:string;knownCostPnl:string;costedAssets:number;}
export interface MarketChanges {h12?:string;h24?:string;h48?:string;h72?:string;session?:string;sessionLowDistance?:string;}
export interface RobotPreset {id:string;identity?:string;revision?:number;sortOrder:number;environment:Environment;config:BotConfig;loopEnabled?:boolean;loopStartingActivationId?:string;loopRetryAt?:string;loopRetryCount?:number;loopError?:string;createdAt:string;updatedAt:string;}
export type ProbabilityClassification='MUY FAVORABLE'|'FAVORABLE'|'NORMAL'|'DÉBIL';
export interface SessionProbability {moneda:string;fecha_sesion:string;probabilidad:number;clasificacion:ProbabilityClassification;retorno_1d:number;retorno_3d:number;racha_roja:number;movimiento_fuerte_5d:boolean;calculatedAt:string;provisional?:boolean;dataThrough?:string;}
export interface RobotPresetView extends RobotPreset {latestRun?:Bot;lastExecutionAt?:string;recentResults?:{id:string;realizedPercent:string;realizedPnl?:string;finishedAt:string;feesComplete?:boolean}[];executing?:boolean;canPlay?:boolean;activationPending?:boolean;activeRun?:Bot;lastRun?:Bot;changes:MarketChanges;marketOpeningTime?:string;marketError?:string;probability?:SessionProbability;probabilityError?:string;}
export interface SymbolInfo {symbol:string;baseAsset:string;quoteAsset:string;status:string;isSpotTradingAllowed:boolean;allowTrailingStop:boolean;orderTypes:string[];filters:Record<string,string|number|boolean>[];}
export interface Bot {startDeadlineAt?:string;exitOrderHistory?:Order[];exitRearmCount?:number;exitSubmittedAt?:string;entryConfirmedAt?:string;exitConfirmedAt?:string;externalExit?:boolean;}
export interface Bot extends EntryObservation {secondOpportunityOf?:string;secondOpportunityId?:string;secondOpportunityPending?:boolean;secondOpportunityRetryAt?:string;secondOpportunityError?:string;dropReferencePrice?:string;dropActivatedAt?:string;loopRestartAt?:string;loopSessionId?:string;loopIteration?:number;loopBuyCount?:number;loopPurchaseCounted?:boolean;loopLimitReached?:boolean;cancellationReferencePrice?:string;generalStartedAt?:string;generalCancelRequested?:boolean;entryCancelReason?:'drop'|'rise'|'open-drop'|'deadline'|'loop-timeout';userStopRequested?:boolean;id:string;presetId?:string;environment:Environment;config:BotConfig;status:BotStatus;scheduledAt?:string;scheduledRetryAt?:string;scheduledRetryCount?:number;startedAt?:string;entryAttemptStartedAt?:string;capitalReserved:string;entryClientId:string;exitClientId:string;entryOrder?:Order;exitOrder?:Order;pursuitUsed?:boolean;pursuitCancelRequested?:boolean;firstEntryOrder?:Order;entryMissingConfirmation?:{since:number;last:number;count:number};entryFailureCode?:number;entrySubmitted:boolean;entryParams?:Record<string,string>;exitSubmitted:boolean;exitParams?:Record<string,string>;tradingDisabled:boolean;buyQty?:string;sellableQty?:string;exitQty?:string;buyCost?:string;averageBuyPrice?:string;averageSellPrice?:string;price?:string;highest?:string;lowest?:string;maxPnl?:string;maxPnlPercent?:string;maxDrawdown?:string;realizedPnl?:string;realizedPercent?:string;fees?:Record<string,string>;feesUsdt?:string;feesComplete?:boolean;remainingQty?:string;error?:string;createdAt:string;updatedAt:string;finishedAt?:string;}
export interface Account {canTrade:boolean;accountType?:string;permissions?:string[];balances:{asset:string;free:string;locked:string}[];}
export interface Bot {priceUpdatedAt?:string;priceError?:string;}
export interface Bot {preparation?:{status:'checking'|'ready'|'error';checkedAt?:string;message:string};}
export interface Dashboard {botsVersion?:string;deniedEnvironments?:Environment[];backgroundPaused?:boolean;backgroundPauseReason?:string;}
export interface Dashboard {environment:Environment;connected:boolean;stream:string;error?:string;balanceError?:string;balanceUpdatedAt?:string;balancePending?:boolean;usdtTotal?:string;usdtLocked?:string;reserved:string;invested:string;available?:string;openPnl:string;openPnlPercent:string;openPositionsCount?:number;openPositionsUnpriced?:number;openPositionsStale?:number;utilization:number;bots:Bot[];}
export type BacktestPrecision='1s'|'1m'|'1h';
export type BacktestDayStatus='completed'|'open'|'cancelled'|'no-entry';
export interface BacktestPoint {time:number;open:number;high:number;low:number;close:number;}
export interface BacktestEvent {time:number;kind:'tracking'|'activation'|'drop'|'timeout'|'pursuit'|'entry'|'exit'|'open'|'cancelled';label:string;price?:number;}
export interface BacktestTrade {secondOpportunityUsed?:boolean;entryTime:number;entryPrice:number;exitTime?:number;exitPrice?:number;pnlPercent:number;maxGainPercent:number;maxDrawdownPercent:number;pursuitUsed:boolean;status:'completed'|'open';}
export interface BacktestDay {date:string;status:BacktestDayStatus;pnlPercent:number;trades:BacktestTrade[];events:BacktestEvent[];}
export interface BacktestSummary {days:number;daysWithEntry:number;completedTrades:number;openTrades:number;wins:number;losses:number;winRate:number;averageDailyPnlPercent:number;averageTradePnlPercent:number;totalPnlPercent:number;compoundedPnlPercent:number;averageMaxGainPercent:number;averageMaxDrawdownPercent:number;}
export interface BacktestRequest {config:BotConfig;dateFrom:string;dateTo:string;startTime:string;endTime:string;includeWeekends:boolean;}
export interface BacktestResult {symbol:string;dateFrom:string;dateTo:string;startTime:string;endTime:string;includeWeekends:boolean;precision:BacktestPrecision;points:BacktestPoint[];days:BacktestDay[];summary:BacktestSummary;requestedDays?:number;missingDates?:string[];source:string;assumptions:string[];}
