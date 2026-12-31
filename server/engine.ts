import { openPositionValuation } from '../shared/open-pnl';
import { nearLowPrice, nearLowStart } from '../shared/near-low';
import { purchaseStopPrice, validateInitialStop, type ManualStopInput } from '../shared/manual-stop';
import { LowHistory, FixedLowHistory, RollingMarketLow } from './low-history';
import { hasEntryStrategyFeatures, observePullback } from '../shared/entry-strategies';
import { canCancelRise } from '../shared/config-dependencies';
import {
  FINAL_BOT_STATUSES as finalBot,
  TERMINAL_ORDER_STATUSES as terminal,
  accountEntryBudget,
  activationDeadline,
  entryCapital,
  initialEntryConfig,
  isActivationTimeoutDue,
  isDropCancellationDue,
  isGeneralDeadlineDue,
  isPursuitDropDue,
  loopRiseMessage,
  nextCheckAt,
  openCancellationReason,
  pendingEntryBudget,
  sessionRiseReached,
  sumFills,
} from '../shared/engine-policy';
import { updateDropWindow } from '../shared/drop-window';
import { diagnostics } from './diagnostics';
import { BackgroundRead } from './background-read';
import { tradingPriority } from './trading-priority';
import { withReadBudget, ReadBudgetError } from './read-budget';
import { ActivationDeadlineError, assertActivationDeadline } from './activation-deadline';
import { isServiceDrainingError, ServiceDrainingError, type ServiceLifecycle } from './service-drain';
import { canRemovePositionTracking, hasUnsentEntryIntent, isActiveRun } from '../shared/execution-state';
import { isRepeatAttemptRestart } from '../shared/history';
import { isTransientError, retryDelay } from './transient-error';
import { chileToUtc, START_GRACE_MS } from '../shared/schedule';
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Account, Bot, BotConfig, EntryStrategy, Dashboard, Fill, Order, RobotPreset, SymbolInfo } from '../shared/types';
import type { Gateway } from './binance';
import { BinanceError } from './binance';
import { checkSpotAccess } from './spot-access';
import { Store } from './store';
import { D, entryParams, quantity, price, bips, filter, floorStep } from './rules';
import { effectiveEntryConfig } from '../shared/config-migration';
import { configuredWatchPolicy, marketStrategyIssues, marketStrategySchema } from '../shared/strategies/config';
import { STRATEGY_DISABLED, transitionStrategy, type StrategyAuthorization } from '../shared/strategies/transition';
import { startWatch, type WatchEvent } from '../shared/strategies/watch';
import { StrategyMonitor } from './strategy-monitor';
import { assertStrategyAuthorization, assertStrategyEnabled } from './strategy-admission';
import { researchSignature } from './strategy-evidence';
import { filterSignature } from './strategy-research';
import { configMarketErrors, protectionMarketErrors } from '../shared/market-limits';
import { canSetManualStop, coinProtectionKey, expandProtectionTiers, gainPrice, lockedProtectionTier, protectionTierSchema, reachedTier, STOP_PROFILES_KEY, stopProtectionProfileSchema, type ManualStopChange, type PositionProfileSelection, type ProtectionAction, type StopProtectionProfile } from '../shared/stop-protection';
import { ProtectionPrices } from './protection-prices';
import { hasWorkingExit, ProtectionOrders, protectionState, recoveryTrailingPercent } from './protection-orders';
import { protectionReachedEvent } from './protection-activity';
import { confirmedBuy, confirmedFills, confirmPositionExits, existingExitParams, positionChoices } from './protection-positions';
import type { ExecutionReport } from './execution-report';
import { purchaseTime, readProtectionPeak, recordTrailingPeak } from './protection-peaks';
import { hasCapitalFallback } from '../shared/entry-capital';
import { accountByScope, identityActive, knownLedgerScope, personalAccountFor } from './profile-identity';
import { assertEntriesAllowed, entriesPaused, isEntryPauseError } from './entry-pause';
import { assertTradingOrderAllowed } from './trading-policy';

export class Engine {
  private balanceReader=new BackgroundRead<{account:Account;updatedAt:string}>(()=>this.now(),1,()=>this.backgroundAllowed());
  private lowHistory:RollingMarketLow;
  private fixedLowHistory:FixedLowHistory;
  private lowWarmup=new BackgroundRead<boolean>(()=>this.now(),4);
  private activating=0;
  private tail:Promise<unknown>=Promise.resolve();private reconciling=false;private rerun=false;private priorities=new Set<string>();private timer?:ReturnType<typeof setInterval>;
  private running=false;
  error?:string;
  lastReconcileAt?:string;
  lastReconcileOk?:boolean;
  lastReconcileDurationMs?:number;
  lastReconcileError?:string;
  private scheduleTimer?:ReturnType<typeof setInterval>;
  private scheduleRunning=false;
  private scheduleWarmup=new BackgroundRead<{info:SymbolInfo;price:string}>(()=>this.now(),4);
  private scheduleAccess=new BackgroundRead<{at:string}>(()=>this.now(),1);
  private pursuitTimer?:ReturnType<typeof setInterval>;
  private pursuitRunning=false;
  private loopTimer?:ReturnType<typeof setInterval>;
  private loopResuming=false;
  private restartingLoops=new Set<string>();
  private preparingPresets=new Map<string,number>();
  private botTails=new Map<string,Promise<void>>();
  private eventChecks=new Map<string,Promise<unknown>>();
  private eventCovered?:Set<string>;
  private protectionOrders:ProtectionOrders;
  private protectionPrices?: ProtectionPrices;
  private protectionTimer?: ReturnType<typeof setInterval>;
  private protectionSymbols = new Map<string,Bot[]>();
  private entryPriceSymbols = new Set<string>();
  private protectionQuotes = new Map<string,{price:string;at:number;exchangeAt:number;version:number;batchHigh:string;batchHighAt:number;next:number;recentLows:Map<number,{low:string;time:number;exchangeAt:number}>}>();
  private peakReadAt=new Map<string,number>();
  private peakReaders=new Set<string>();
  private protectionWorking = new Set<string>();
  private protectionVersions = new Map<string,number>();
  private protectionReads = false;
  private urgentExits = new Map<string,{next:number;attempts:number;working:boolean}>();
  private awaitingBuyReports = new Map<string,(order:Order)=>void>();
  private lifecycle?:ServiceLifecycle;
  private stopped=false;
  constructor(readonly store:Store,public gateway:Gateway,private now:()=>number=Date.now,private allowBackground?:()=>boolean,lifecycle?:ServiceLifecycle){
    this.lifecycle=lifecycle;
    if(identityActive(store.db)){
      const injected=gateway.manualPnlScope;
      if(injected){
        if(!knownLedgerScope(store.db,injected))throw new Error('Cuenta no disponible');
        const account=accountByScope(store.db,injected);
        if(account&&account.environment!==gateway.environment)throw new Error('El motor no corresponde a la cuenta persistida');
      }else{
        const account=personalAccountFor(store.db,gateway.environment);
        if(!account)throw new Error('Cuenta no disponible');
        gateway.manualPnlScope=account.ledgerScope;
      }
    }
    this.protectionOrders=new ProtectionOrders(store,()=>this.gateway,now,bot=>this.botProfileKey(bot));
    const cached=(step:number,interval:'1s'|'1m'|'1h')=>new LowHistory((symbol,start,end)=>{
      if(!this.gateway.lowPrices)throw new Error('Historial de mínimos no disponible');
      return this.gateway.lowPrices(symbol,start,end,interval);
    },step,store.marketLowCache(gateway.environment,step));
    const histories={'1s':cached(1000,'1s'),'1m':cached(60_000,'1m'),'1h':cached(3600_000,'1h')};
    this.lowHistory=new RollingMarketLow(histories['1s'],histories['1m']);
    this.fixedLowHistory=new FixedLowHistory(
      (symbol,start,end,interval)=>histories[interval].read(symbol,start,end),
      store.marketFixedLows(gateway.environment),
    );
  }
  get criticalWorkActive(){return this.activating>0||this.scheduleRunning;}
  private assertEntryAllowed(){assertEntriesAllowed(this.store);}
  private assertTradingLimit(amount:Decimal.Value,excludeBotId?:string){
    return assertTradingOrderAllowed(this.store,{environment:this.gateway.environment,orderUsdt:amount,excludeBotId,profileId:this.profileKey()});
  }
  private stopForTradingLimit(bot:Bot,error:unknown){
    this.stopBeforeBuy(bot,'TRADING_LIMIT_EXCEEDED',this.message(error));
  }
  attachLifecycle(lifecycle?:ServiceLifecycle){this.lifecycle=lifecycle;}
  private get admitting(){return this.lifecycle?.acceptingAdmissions??true;}
  private trackWork<T>(work:Promise<T>):Promise<T>{return this.lifecycle?this.lifecycle.track(work):work;}
  private runTracked<T>(fn:()=>Promise<T>):Promise<T>{return this.lifecycle?this.lifecycle.runTracked(fn):fn();}
  resumeAdmissions(){
    this.prepareScheduled();
    void this.runScheduled().catch(error=>diagnostics.log('warn','SCHEDULE_RESUME_FAILED',{environment:this.gateway.environment},error));
    void this.runLoopRestarts().catch(error=>diagnostics.log('warn','LOOP_RESUME_FAILED',{environment:this.gateway.environment},error));
    this.runUrgentProtection();
    void this.runPursuits().catch(error=>diagnostics.log('warn','PURSUIT_RESUME_FAILED',{environment:this.gateway.environment},error));
  }
  private async exclusiveBotOperation<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    // Honor global maintenance already queued; network I/O then locks only this robot.
    await this.exclusive(async()=>{});
    const result=(this.botTails.get(id)??Promise.resolve()).then(fn,fn);
    const tail=result.then(()=>{},()=>{});this.botTails.set(id,tail);
    void tail.then(()=>{if(this.botTails.get(id)===tail)this.botTails.delete(id);});
    return result;
  }
  historicalMinimum(symbol:string,days:number){
    const end=Math.floor(this.now()/1000)*1000;
    return withReadBudget(15_000,()=>this.fixedLowHistory.read(symbol,end-days*86_400_000,end));
  }
  private backgroundAllowed(){return this.allowBackground?.()??!tradingPriority(this.liveBots(),this.now(),this.criticalWorkActive).paused;}
  private entryTiming(bot:Pick<Bot,'id'|'presetId'|'config'> & {environment?:Bot['environment']},phase:'validation'|'wait'|'send'|'confirmation'|'protection',details:Record<string,unknown>={}){
    const now=this.now(),eventAt=new Date(now).toISOString();
    diagnostics.log('info','ENTRY_TIMING',{eventAt,environment:bot.environment??this.gateway.environment,botId:bot.id,executionId:bot.id,presetId:bot.presetId,symbol:bot.config.symbol,phase,...details});
  }
  healthSnapshot(now=this.now()){
    const priority=tradingPriority(this.liveBots(),now,this.criticalWorkActive);
    const balance=this.balanceReader.peek('usdt');
    const streamAgeMs=typeof this.gateway.streamUpdatedAt==='number'?Math.max(0,now-this.gateway.streamUpdatedAt):undefined;
    const unconfirmedSales=this.liveBots().filter(bot=>bot.exitSubmitted&&(!bot.exitOrder||!['FILLED','CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(bot.exitOrder.status))).length;
    return {
      environment:this.gateway.environment,
      configured:true,
      engineReady:this.running&&!this.error&&this.lastReconcileOk!==false,
      stream:this.gateway.streamStatus,
      streamUpdatedAt:typeof this.gateway.streamUpdatedAt==='number'?new Date(this.gateway.streamUpdatedAt).toISOString():undefined,
      streamAgeMs,
      lastReconcileAt:this.lastReconcileAt,
      lastReconcileOk:this.lastReconcileOk,
      lastReconcileDurationMs:this.lastReconcileDurationMs,
      lastReconcileError:this.lastReconcileError,
      lastBalanceAt:balance?.value?.updatedAt??(Number.isFinite(balance?.readAt)&&balance!.readAt>0?new Date(balance!.readAt).toISOString():undefined),
      lastBalanceError:balance?.error,
      lastBalancePending:balance?.pending??false,
      readsPaused:priority.paused,
      pauseReason:priority.reason,
      unconfirmedSales,
    };
  }
  exclusive<T>(fn:()=>Promise<T>):Promise<T>{const result=this.tail.then(fn,fn);this.tail=result.catch(()=>{});return result;}
  exclusiveBot<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    return this.trackWork(this.exclusiveBotOperation(id,fn));
  }
  private manualPnlSegment?:string;
  start(){
    this.running=true;this.stopped=false;
    const gateway=this.gateway;
    const scope=gateway.manualPnlScope;
    if(scope)for(const bot of this.liveBots())this.store.markManagedOrders(bot);
    gateway.start((clientId,report)=>{
      if(report){
        if(scope&&this.manualPnlSegment&&this.gateway===gateway){
          try{this.store.manualPnl.record(scope,this.manualPnlSegment,report);}
          catch(error){diagnostics.log('warn','MANUAL_PNL_RECORD_FAILED',{environment:gateway.environment},error);}
        }
        if(scope&&gateway.environment==='real'&&report.order.status==='FILLED')this.recordTelegramTrade(report.order);
        this.recordExecutionReport(report);
      }
      void this.reconcile(clientId);
    },connected=>{
      if(!scope||this.gateway!==gateway)return;
      if(!connected){
        if(this.manualPnlSegment){
          try{this.store.manualPnl.disconnect(scope,this.manualPnlSegment,this.now(),'disconnected');}
          catch(error){diagnostics.log('warn','MANUAL_PNL_DISCONNECT_FAILED',{environment:gateway.environment},error);}
          this.manualPnlSegment=undefined;
        }
        return;
      }
      if(this.manualPnlSegment)return;
      try{
        const segment=randomUUID();
        this.store.manualPnl.connect(scope,segment,this.now());
        this.manualPnlSegment=segment;
      }catch(error){diagnostics.log('warn','MANUAL_PNL_START_FAILED',{environment:gateway.environment},error);}
    });
    this.timer=setInterval(()=>{void this.reconcile();},15_000);this.scheduleTimer=setInterval(()=>{this.prepareScheduled();void this.runScheduled();},1000);this.pursuitTimer=setInterval(()=>{this.runUrgentProtection();void this.runPursuits();},1000);this.prepareScheduled();void this.runScheduled();void this.reconcile();this.loopTimer=setInterval(()=>{void this.runLoopRestarts();},1000);queueMicrotask(()=>{void this.runLoopRestarts();});
    this.protectionPrices = new ProtectionPrices(this.gateway.environment,(symbol,value,at)=>this.observeMarketTrade(symbol,value,at));
    this.protectionTimer = setInterval(()=>this.pollStopProtection(),1000);
  }
  private recordTelegramTrade(order:Order,bot?:Bot){
    const scope=this.gateway.manualPnlScope;
    if(!scope||this.gateway.environment!=='real')return;
    try{this.store.telegramTrades.record(scope,order,bot);}
    catch(error){diagnostics.log('warn','TELEGRAM_TRADE_RECORD_FAILED',{symbol:order.symbol},error);}
  }
  private recordTelegramCancellation(bot:Bot,reason?:string){
    const scope=this.gateway.manualPnlScope;
    if(!scope||this.gateway.environment!=='real'||bot.manualPosition||bot.userStopRequested)return;
    try{this.store.telegramTrades.recordCancellation(scope,bot,reason??bot.error??'Cancelado antes de ejecutar la compra.',this.now());}
    catch(error){diagnostics.log('warn','TELEGRAM_CANCEL_RECORD_FAILED',{symbol:bot.config.symbol},error);}
  }
  stop(){
    this.running=false;this.stopped=true;
    const scope=this.gateway.manualPnlScope;
    if(scope&&this.manualPnlSegment){
      try{this.store.manualPnl.disconnect(scope,this.manualPnlSegment,this.now(),'engine-stop');}
      catch(error){diagnostics.log('warn','MANUAL_PNL_DISCONNECT_FAILED',{environment:this.gateway.environment},error);}
    }
    if(this.loopTimer)clearInterval(this.loopTimer);if(this.timer)clearInterval(this.timer);if(this.scheduleTimer)clearInterval(this.scheduleTimer);if(this.pursuitTimer)clearInterval(this.pursuitTimer);if(this.protectionTimer)clearInterval(this.protectionTimer);this.protectionPrices?.close();this.protectionPrices=undefined;this.protectionSymbols.clear();this.entryPriceSymbols.clear();this.protectionQuotes.clear();this.protectionVersions.clear();this.urgentExits.clear();this.manualPnlSegment=undefined;this.gateway.stop();
  }
  manualCapture(){
    const scope=this.gateway.manualPnlScope;
    if(scope)return {scope,capturing:!!this.manualPnlSegment,segment:this.manualPnlSegment,degraded:this.store.manualPnl.degraded(scope)};
  }
  profileKey():string{return this.gateway.manualPnlScope??this.gateway.environment;}
  botProfileKey(bot:Bot):string{return this.store.profileOfBot(bot.id)??'';}
  visibleBot(bot:Bot):boolean{
    const attributed=this.store.profileOfBot(bot.id);
    return attributed===undefined||attributed===this.profileKey();
  }
  manualDailyPnl(day:string){
    const capture=this.manualCapture();
    if(capture)return {...this.store.manualPnl.summary(capture.scope,this.gateway.environment,day,{capturing:capture.capturing,currentSegment:capture.segment}),capturing:capture.capturing,degraded:capture.degraded};
  }
  hasActive(){return this.store.presets().some(p=>p.environment===this.gateway.environment&&p.loopEnabled)||this.liveBots().some(b=>isActiveRun(b));}
  private currentBots(){return this.store.bots().filter(b=>b.environment===this.gateway.environment&&this.visibleBot(b));}
  private liveBots(){return this.store.liveBots().filter(b=>b.environment===this.gateway.environment&&this.visibleBot(b));}
  recordExecutionReport(report:ExecutionReport){
    const {order,fill}=report;
    if(order.side!=='BUY'||!['FILLED','PARTIALLY_FILLED'].includes(order.status))return;
    const bot=this.liveBots().find(candidate=>candidate.entrySubmitted&&candidate.entryClientId===order.clientOrderId);
    if(!bot||bot.tradingDisabled||order.symbol!==bot.config.symbol||order.type!=='STOP_LOSS'||fill.orderId!==order.orderId)return;
    if(bot.entryOrder&&bot.entryOrder.orderId!==order.orderId||bot.entryParams?.quantity&&!D(bot.entryParams.quantity).eq(order.origQty))return;
    if(D(order.executedQty).lte(0)||D(order.executedQty).gt(order.origQty)||D(fill.qty).gt(order.executedQty))return;
    if(order.status==='FILLED'&&!D(order.executedQty).eq(order.origQty))return;
    this.store.fills(bot.environment,order.symbol,[fill],this.botProfileKey(bot));
    if(order.status==='FILLED'){
      this.store.confirmBuyReport(bot.environment,order,this.botProfileKey(bot));
      this.awaitingBuyReports.get(order.clientOrderId)?.(order);
    }
  }

  runUrgentProtection(){
    const candidates=this.liveBots().filter(bot=>!bot.tradingDisabled&&bot.entrySubmitted&&
      (bot.entryOrder?.status==='FILLED'||bot.status==='EXIT_CREATING'));
    const ids=new Set(candidates.map(bot=>bot.id));
    for(const id of this.urgentExits.keys())if(!ids.has(id))this.urgentExits.delete(id);
    for(const candidate of candidates){
      const state=this.urgentExits.get(candidate.id)??{next:0,attempts:0,working:false};
      if(state.working||state.next>this.now()||this.botTails.has(candidate.id))continue;
      this.urgentExits.set(candidate.id,state);
      state.working=true;
      void this.exclusiveBot(candidate.id,async()=>{
        if(this.store.trackingRemoved(candidate.id))return;
        const bot=this.store.bot(candidate.id);
        if(finalBot.has(bot.status)||bot.tradingDisabled)return;
        try{await this.reconcileBot(bot);}catch(error){this.reconciliationFailure(bot,error);}
      }).catch(error=>diagnostics.log('warn','URGENT_PROTECTION_ERROR',{botId:candidate.id},error)).finally(()=>{
        state.working=false;
        state.next=this.now()+Math.min(30_000,2000*2**Math.min(4,state.attempts++));
      });
    }
  }
  private async symbolInfo(symbol:string){
    return this.gateway.symbolInfo?this.gateway.symbolInfo(symbol):(await this.gateway.symbols()).find(info=>info.symbol===symbol);
  }

  private coinProtection(symbol:string){
    const profile=this.store.get<StopProtectionProfile>(coinProtectionKey(this.gateway.environment,symbol));
    return profile?{...profile,tiers:expandProtectionTiers(profile.tiers)}:undefined;
  }

  async protectionChoices(symbol:string) {
    const [choices,metadata]=await Promise.all([
      withReadBudget(25_000,()=>positionChoices(this.gateway,symbol)),
      withReadBudget(5000,()=>this.symbolInfo(symbol)).catch(()=>undefined),
    ]);
    const environment=this.gateway.environment;
    const buys=choices.buys.map(buy=>{
      const tracked=this.store.buyTracking(environment,symbol,buy.orderId,false,this.profileKey());
      const archived=!tracked&&this.store.buyTracking(environment,symbol,buy.orderId,true,this.profileKey());
      const tracking=tracked?(isActiveRun(tracked)?'active':'finished'):archived?'archived':undefined;
      const archivedExitId=archived&&choices.exits.some(exit=>exit.orderId===archived.exitOrder?.orderId)?archived.exitOrder?.orderId:undefined;
      if(!archived)return {...buy,tracking,archivedExitId};
      const previous=new Map((archived.exitOrderHistory??[]).map(exit=>[exit.orderId,exit]));
      if(archived.exitOrder)previous.set(archived.exitOrder.orderId,archived.exitOrder);
      if(archivedExitId!==undefined)previous.delete(archivedExitId);
      // This preview uses recorded fills. The submission checks for newer fills and commissions.
      const sold=[...previous.values()].reduce((sum,order)=>sum.add(order.executedQty),D(0));
      const percent=archivedExitId===undefined?100:archived.config.sellPercent;
      const remaining=D(archived.sellableQty??buy.netQuantity).mul(percent).div(100).sub(sold);
      const grossRemaining=D(archived.buyQty??buy.quantity).mul(percent).div(100).sub(sold);
      return {...buy,tracking,archivedExitId,archivedQuantityUpperBound:Decimal.max(0,remaining).toFixed(),
        archivedGrossQuantityUpperBound:Decimal.max(0,grossRemaining).toFixed(),archivedSellPercent:percent};
    });
    const step=metadata&&filter(metadata,'LOT_SIZE')?.stepSize;
    return {...choices,buys,quantityStep:step===undefined?undefined:String(step),coinProfile:this.coinProtection(symbol)};
  }

  async watchManualSale(input:{symbol:string;buyOrderId:number;existingExitId:number;acceptExistingQuantity?:boolean}){
    const existing=this.store.liveBots().find(bot=>bot.environment===this.gateway.environment&&bot.config.symbol===input.symbol&&bot.manualSaleWatch&&bot.entryOrder?.orderId===input.buyOrderId);
    if(existing)return this.exclusiveBot(existing.id,async()=>{
      const fresh=this.store.bot(existing.id);
      if(fresh.exitOrder?.orderId!==input.existingExitId)throw new Error('Esta compra ya tiene otra venta en observación');
      await this.monitorExit(fresh);return this.store.bot(existing.id);
    });
    return this.addManualProtection({...input,watchOnly:true});
  }
  async addManualProtection(input:ManualStopInput&{symbol:string;buyOrderId:number;profile?:StopProtectionProfile;watchOnly?:boolean}) {
    return this.runTracked(()=>this.exclusive(async()=>{
      if(input.watchOnly?(!input.existingExitId||!!input.profile||input.initialStop!==undefined||input.initialStopPercent!==undefined):!input.profile)throw new Error('El seguimiento de venta requiere una venta existente; la protección por tramos requiere un perfil');
      const {order,fills}=await withReadBudget(25_000,()=>confirmedBuy(this.gateway,input.symbol,input.buyOrderId));
      const environment=this.gateway.environment;
      const tracked=this.store.buyTracking(environment,input.symbol,order.orderId,false,this.profileKey());
      if(tracked){
        if(!isActiveRun(tracked))throw new Error('La compra ya pertenece a una ejecución finalizada. Selecciona otra compra.');
        throw new Error('La compra ya está en seguimiento. Revisa la posición o el robot que la gestiona.');
      }
      const archived=this.store.buyTracking(environment,input.symbol,order.orderId,true,this.profileKey());
      if(archived&&input.watchOnly)throw new Error('El seguimiento de esta compra está archivado. Usa Agregar compra manual en Asegurar tramos.');
      const archivedExits=archived?await this.archivedProtectionExits(archived):undefined;
      if(archivedExits?.open&&input.existingExitId!==archivedExits.open.orderId)
        throw new Error('Selecciona la venta que sigue abierta para esta compra');
      const info=await this.symbolInfo(input.symbol);
      if(!info||info.status!=='TRADING'||!info.isSpotTradingAllowed||info.quoteAsset!=='USDT')throw new Error('Moneda Spot USDT no disponible');
      const netQty=D(order.executedQty).sub(fills.reduce((total,fill)=>total.add(fill.commissionAsset===info.baseAsset?fill.commission:0),D(0)));
      const cost=D(order.cummulativeQuoteQty).add(fills.reduce((total,fill)=>total.add(fill.commissionAsset==='USDT'?fill.commission:0),D(0)));
      const now=new Date(this.now()).toISOString();
      const bot:Bot={id:randomUUID(),environment,manualPosition:true,manualSaleWatch:input.watchOnly||undefined,
        config:{symbol:input.symbol,capitalMode:'amount',capital:cost.toNumber(),reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false,stopProtection:input.watchOnly?undefined:this.coinProtection(input.symbol)??input.profile},
        status:'MONITORING_ONLY',capitalReserved:'0',entryClientId:order.clientOrderId,exitClientId:'',entryOrder:order,entrySubmitted:true,exitSubmitted:false,tradingDisabled:true,
        buyQty:order.executedQty,buyCost:cost.toFixed(),sellableQty:netQty.toFixed(),averageBuyPrice:D(order.cummulativeQuoteQty).div(order.executedQty).toFixed(),
        createdAt:now,updatedAt:now,startedAt:now,stopProtection:protectionState(),
      };
      this.store.attributeBot(bot.id,this.profileKey());
      if(archived){
        // Keep the archived ID retired. A fresh ID prevents old callbacks from updating this position.
        bot.restoredTrackingFrom=archived.id;
        bot.exitOrderHistory=archivedExits?.history;
        if(archivedExits?.open){
          bot.exitOrder=archivedExits.open;
          bot.config.sellPercent=archived.config.sellPercent;
        }
        bot.stopProtection!.peakHistoryThrough=Math.ceil((this.gateway.marketNow?.()??this.now())/1000)*1000;
        if(archived.manualProtectionAllocation&&archived.sellableQty&&archived.buyCost){
          bot.manualProtectionAllocation=archived.manualProtectionAllocation;
          bot.sellableQty=archived.sellableQty;bot.buyCost=archived.buyCost;bot.config.capital=Number(bot.buyCost);
        }
      }
      await this.activateProtection(bot,input,info,fills);
      return this.store.bot(bot.id);
    }));
  }

  private async archivedProtectionExits(archived:Bot):Promise<{history:Order[];open?:Order}>{
    if(!canRemovePositionTracking(archived)||!archived.exitOrder)throw new Error('El seguimiento anterior está archivado y su salida requiere revisión.');
    const previous=archived.exitOrder;
    const symbol=archived.config.symbol;
    const current=await withReadBudget(5000,()=>this.gateway.orderById
      ?this.gateway.orderById(symbol,previous.orderId)
      :this.gateway.order(symbol,previous.clientOrderId,previous.orderId));
    if(!current||current.orderId!==previous.orderId||current.symbol!==symbol||current.side!=='SELL'||
      current.status==='FILLED'||!terminal.has(current.status)&&!hasWorkingExit(current))
      throw new Error('Binance no confirma una cantidad pendiente en la venta anterior. Revisa esa venta antes de retomar el seguimiento.');
    const open=hasWorkingExit(current)?current:undefined;
    const history=new Map((archived.exitOrderHistory??[]).map(exit=>[exit.orderId,exit]));
    if(open)history.delete(open.orderId);else history.set(current.orderId,current);
    return {history:[...history.values()],open};
  }

  async resumeProtection(id:string,input:ManualStopInput&{profile?:StopProtectionProfile}) {
    return this.exclusiveBot(id,async()=>{
      const bot=this.store.bot(id);
      if(bot.environment!==this.gateway.environment||bot.status!=='MONITORING_ONLY'||!bot.entryOrder||!bot.buyCost)throw new Error('La posición ya no está disponible');
      if(bot.stopProtection?.pending)throw new Error('Espera a que Binance confirme el último reemplazo');
      if(!bot.config.stopProtection&&!input.profile)throw new Error('Elige un perfil de tramos');
      if(bot.exitOrder){
        const previous=bot.exitOrder;
        const order=this.gateway.orderById?await this.gateway.orderById(bot.config.symbol,previous.orderId):await this.gateway.order(bot.config.symbol,previous.clientOrderId,previous.orderId);
        if(!order||order.orderId!==previous.orderId||order.symbol!==previous.symbol||order.side!=='SELL')throw new Error('Binance no confirma el estado de la venta anterior');
        bot.exitOrder=order;bot.exitClientId=order.clientOrderId;
        if(order.status==='FILLED'){await this.monitorExit(bot);return this.store.bot(id);}
        if(hasWorkingExit(order)&&input.existingExitId!==order.orderId)throw new Error('Selecciona la venta activa de esta posición para continuar');
      }
      const info=await this.symbolInfo(bot.config.symbol);
      if(!info||info.status!=='TRADING')throw new Error('Moneda Spot no disponible');
      const fills=await withReadBudget(25_000,()=>confirmedFills(this.gateway,bot.entryOrder!));
      bot.config.stopProtection??=this.coinProtection(bot.config.symbol)??input.profile;
      // Promote the same observer into tranche management; keep its identity and sale link.
      bot.manualSaleWatch=undefined;
      bot.stopProtection??=protectionState();
      // After adopting a manual change, continue from the last confirmed tier.
      bot.stopProtection.reached=Math.max(bot.stopProtection.applied,bot.stopProtection.profileSwitchTier??-1);
      bot.stopProtection.fallback=false;
      bot.stopProtection.reachedViaHistory=false;
      bot.stopProtection.peakHistoryThrough=Math.ceil((this.gateway.marketNow?.()??this.now())/1000)*1000;
      bot.stopProtection.resumedAfterStop=true;
      await this.activateProtection(bot,input,info,fills);
      const resumed=this.store.bot(id);
      this.store.save(resumed,undefined,undefined,[],this.botProfileKey(resumed),[{kind:'resumed',at:this.now(),data:{kind:'resumed'}}]);
      return this.store.bot(id);
    });
  }

  async pauseProtection(id:string) {
    return this.exclusiveBot(id,async()=>{
      const bot=this.store.bot(id);
      if(!bot.config.stopProtection||bot.environment!==this.gateway.environment||finalBot.has(bot.status))throw new Error('La posición ya no está disponible');
      const state=bot.stopProtection??=protectionState();
      if(state.pending)throw new Error('Espera a que Binance confirme el cambio de protección');
      const wasPaused=!!state.userPaused;
      state.recovering=false;
      state.userPaused=true;
      state.paused='Seguimiento pausado. Se conserva la última orden de venta.';
      this.store.save(bot,'STOP_PROTECTION_PAUSED_BY_USER',undefined,[],undefined,wasPaused?[]:[{kind:'paused',at:this.now(),data:{kind:'paused',reason:'user'}}]);
      return bot;
    });
  }

  async setManualProtectionStop(id:string,change:ManualStopChange){
    return this.exclusiveBot(id,async()=>{
      const bot=this.store.bot(id),previous=bot.exitOrder;
      if(bot.environment!==this.gateway.environment||!canSetManualStop(bot)||!previous)
        throw new Error('Para editar el stop, la posición debe estar en seguimiento con una venta protectora individual sin ejecuciones.');
      if(previous.orderId!==change.exitOrderId)throw new Error('La protección cambió. Abre el editor de nuevo para revisar el stop actual.');
      const action:Exclude<ProtectionAction,{mode:'market'}>=change.mode==='trailing'
        ?{mode:'trailing',percent:change.trailingPercent}
        :{mode:'stop',level:purchaseStopPrice(bot.averageBuyPrice!,change.stopPercent)};
      this.activating++;
      try{
        const info=await withReadBudget(5000,()=>this.symbolInfo(bot.config.symbol));
        if(!info||info.status!=='TRADING')throw new Error('Moneda Spot no disponible');
        if(!info.orderTypes.includes('STOP_LOSS')&&this.gateway.environment!=='demo')throw new Error('Este par no admite el tipo de stop solicitado.');
        const order=await withReadBudget(5000,()=>this.protectionOrders.lookup(bot,previous));
        if(!order||order.symbol!==bot.config.symbol||order.side!=='SELL'||order.status!=='NEW'||order.type!==previous.type||
          (order.orderListId??-1)>=0||!D(order.executedQty).isZero()||!D(order.origQty).eq(previous.origQty))
          throw new Error('Binance no confirma la misma venta activa. Revisa la protección actual antes de editarla.');
        const market=await withReadBudget(5000,()=>this.gateway.ticker(bot.config.symbol));
        if(!D(market).isFinite()||D(market).lte(0))throw new Error('Precio actual no disponible.');
        if(action.mode==='stop')validateInitialStop(action.level,market);
        if(!canSetManualStop(this.store.bot(id)))throw new Error('La posición cambió mientras se comprobaba el stop.');
        await this.protectionOrders.manualStop(bot,order,action,market,info);
        const updated=this.store.bot(id);
        if(updated.exitOrder?.orderId!==change.exitOrderId&&updated.exitOrder?.status==='FILLED')return updated;
        if(!updated.stopProtection?.pending&&(!hasWorkingExit(updated.exitOrder)||updated.exitOrder?.orderId===change.exitOrderId))
          throw new Error(updated.error??'Binance no confirmó el stop personalizado. Revisa la protección actual.');
        return updated;
      }finally{this.activating--;}
    });
  }

  async setPositionProtectionProfile(id:string,profile:StopProtectionProfile){
    return this.exclusiveBot(id,async()=>{
      const bot=this.store.bot(id),previous=bot.config.stopProtection;
      if(bot.environment!==this.gateway.environment||bot.status!=='MONITORING_ONLY'||!bot.buyCost||!previous)
        throw new Error('La posición ya no está disponible para editar sus tramos.');
      if(bot.stopProtection?.pending||bot.stopProtection?.recovering)throw new Error('Espera a que se confirme la protección antes de editar los tramos.');
      if(previous.id!==profile.id)throw new Error('Los tramos cambiaron. Vuelve a abrir el editor.');
      const locked=lockedProtectionTier(bot);
      for(let index=0;index<=locked;index++){
        const original=previous.tiers[index];
        if(JSON.stringify(original?protectionTierSchema.parse(original):null)!==JSON.stringify(profile.tiers[index]??null))
          throw new Error(`El tramo ${index+1} ya fue alcanzado. Aún puedes editar los tramos siguientes.`);
      }
      const info=await withReadBudget(5000,()=>this.symbolInfo(bot.config.symbol));
      if(!info||info.status!=='TRADING')throw new Error('Moneda Spot no disponible.');
      const errors=protectionMarketErrors(profile,info);
      if(errors.length)throw new Error(errors.join(' · '));
      const custom={id:randomUUID(),name:`${bot.config.symbol} · personalizado`,tiers:profile.tiers};
      bot.config.stopProtection=custom;
      this.store.save(bot,'STOP_PROTECTION_COIN_PROFILE_SAVED',{key:coinProtectionKey(bot.environment,bot.config.symbol),value:custom});
      // Keep the preset in sync so following loop cycles inherit these tranches;
      // skip if the preset was meanwhile pointed at a different profile.
      if(bot.presetId){
        const presetId=bot.presetId,previousId=previous.id;
        try{this.store.updatePresetState(presetId,fresh=>fresh.config.stopProtection?.id===previousId?{...fresh,config:{...fresh.config,stopProtection:structuredClone(custom)}}:fresh);}catch{/* Preset deleted; the coin profile above still carries the tranches. */}
      }
      return bot;
    });
  }

  async selectPositionProtectionProfile(id:string,selection:PositionProfileSelection){
    return this.exclusiveBot(id,async()=>{
      const bot=this.store.bot(id),previous=bot.config.stopProtection,buy=bot.averageBuyPrice;
      if(bot.environment!==this.gateway.environment||bot.status!=='MONITORING_ONLY'||!buy||!previous||
        bot.manualSaleWatch||!hasWorkingExit(bot.exitOrder))
        throw new Error('Para cambiar de perfil, la posición debe tener una venta activa.');
      if(bot.stopProtection?.pending||bot.stopProtection?.recovering)
        throw new Error('Espera a que se confirme la protección antes de cambiar de perfil.');
      if(previous.id!==selection.expectedProfileId)throw new Error('Los tramos cambiaron. Vuelve a abrir el editor.');
      const load=()=>{
        const profile=this.store.get<StopProtectionProfile[]>(STOP_PROFILES_KEY)?.find(row=>row.id===selection.profileId);
        if(!profile)throw new Error('El perfil de tramos ya no está disponible.');
        return stopProtectionProfileSchema.parse({...profile,tiers:expandProtectionTiers(profile.tiers)});
      };
      const profile=load();
      const info=await withReadBudget(5000,()=>this.symbolInfo(bot.config.symbol));
      if(!info||info.status!=='TRADING')throw new Error('Moneda Spot no disponible.');
      const errors=protectionMarketErrors(profile,info);
      if(errors.length)throw new Error(errors.join(' · '));
      const market=await withReadBudget(5000,()=>this.gateway.ticker(bot.config.symbol));
      if(!D(market).isFinite()||D(market).lte(0))throw new Error('Precio actual no disponible.');
      if(JSON.stringify(load())!==JSON.stringify(profile))throw new Error('El perfil cambió. Vuelve a abrir el editor.');
      if(this.store.trackingRemoved(id))throw new Error('La posición dejó de estar en seguimiento.');
      const fresh=this.store.bot(id);
      if(fresh.status!=='MONITORING_ONLY'||fresh.config.stopProtection?.id!==previous.id||
        fresh.exitOrder?.orderId!==bot.exitOrder?.orderId||!hasWorkingExit(fresh.exitOrder)||
        fresh.stopProtection?.pending||fresh.stopProtection?.recovering)
        throw new Error('La protección cambió. Vuelve a abrir el editor.');
      const state=fresh.stopProtection??=protectionState();
      const previousTier=previous.tiers[lockedProtectionTier(fresh)];
      const changedAt=this.gateway.marketNow?.()??this.now();
      const quote=this.protectionQuotes.get(fresh.config.symbol),afterBuy=purchaseTime(fresh);
      const observed=quote&&quote.batchHighAt>=afterBuy&&quote.batchHighAt<=changedAt?quote.batchHigh:market;
      const peak=Decimal.max(market,observed,state.peakPrice??market,previousTier?gainPrice(buy,previousTier.rise):market);
      const baseline=reachedTier(profile,buy,peak.toFixed());
      fresh.config.stopProtection={...profile,id:randomUUID()};
      state.reached=baseline;
      state.applied=-1;
      state.profileSwitchTier=baseline;
      state.profileChangedAt=changedAt;
      state.reachedViaHistory=false;
      if(state.manualStopTier!==undefined)state.manualStopTier=baseline;
      if(!state.peakPrice||peak.gt(state.peakPrice)){
        state.peakPrice=peak.toFixed();
        state.peakAt=changedAt;
      }
      this.store.save(fresh,'STOP_PROTECTION_POSITION_PROFILE_SELECTED');
      return fresh;
    });
  }

  private async activateProtection(bot:Bot,input:ManualStopInput,info:SymbolInfo,fills:Fill[]) {
    if(input.initialStop!==undefined&&input.initialStopPercent!==undefined)throw new Error('Elige precio o porcentaje para el stop inicial');
    if(input.acceptExistingQuantity&&input.existingExitId===undefined)throw new Error('Selecciona el stop existente para aceptar su cantidad');
    if(input.replaceExistingExit&&(!input.existingExitId||input.acceptExistingQuantity||bot.manualSaleWatch||!this.gateway.replaceExit))
      throw new Error('Selecciona una venta compatible y elige un stop fijo para reemplazarla.');
    const errors=bot.config.stopProtection?protectionMarketErrors(bot.config.stopProtection,info):[];
    if(errors.length)throw new Error(errors.join(' · '));
    const current=await withReadBudget(5000,()=>this.gateway.ticker(info.symbol));
    const {amount,selected}=await withReadBudget(25_000,()=>confirmPositionExits(this.store,this.gateway,bot,info,current,fills,input.existingExitId,input.acceptExistingQuantity,input.replaceExistingExit));
    if(this.store.trackingRemoved(bot.id))throw new Error('La posición dejó de estar en seguimiento');
    if(selected&&!input.replaceExistingExit){
      const last=bot.exitOrder;
      if(this.store.liveBots().some(run=>run.id!==bot.id&&run.environment===bot.environment&&run.config.symbol===info.symbol&&run.exitOrder?.orderId===selected.orderId))throw new Error('La venta se agregó a otra posición');
      const sameOrder=last?.orderId===selected.orderId;
      this.protectionOrders.attach(bot,selected,existingExitParams(selected),true,sameOrder?bot.stopProtection?.high:undefined,
        sameOrder?bot.stopProtection?.manualStopTier:undefined);
      return;
    }
    if(bot.manualSaleWatch)throw new Error('El seguimiento solo observa una venta existente; no crea nuevas protecciones');
    const level=input.initialStopPercent===undefined?input.initialStop:purchaseStopPrice(bot.averageBuyPrice!,input.initialStopPercent);
    if(!level)throw new Error('Indica el precio o porcentaje del stop inicial para esta posición');
    const market=await withReadBudget(5000,()=>this.gateway.ticker(info.symbol));
    if(this.store.trackingRemoved(bot.id))throw new Error('La posición dejó de estar en seguimiento');
    if(selected&&this.store.liveBots().some(run=>run.id!==bot.id&&run.environment===bot.environment&&run.config.symbol===info.symbol&&run.exitOrder?.orderId===selected.orderId))throw new Error('La venta se agregó a otra posición');
    validateInitialStop(level,market);
    await this.protectionOrders.initialStop(bot,amount,level,market,info,input.replaceExistingExit?selected:undefined);
  }

  readonly strategyMonitor = new StrategyMonitor();

  strategySignal(config:BotConfig){
    const now=this.now();
    return this.strategyMonitor.decision(config,now,this.gateway.marketNow?.()??now);
  }

  observeMarketTrade(symbol:string,value:string,exchangeAt:number) {
    const exchangeNow=this.gateway.marketNow?.();
    const at=exchangeNow===undefined?exchangeAt:this.now()+Math.min(0,exchangeAt-exchangeNow);
    if(Number.isFinite(exchangeAt)&&Math.abs(exchangeAt-(exchangeNow??this.now()))<=5000)
      this.strategyMonitor.observeTrade(symbol,Number(value),exchangeAt,at);
    this.observeProtectionPrice(symbol,value,at,exchangeAt);
  }

  observeProtectionPrice(symbol:string,value:string,at=this.now(),exchangeAt=at+(this.gateway.marketNow?.()??this.now())-this.now()) {
    if (!(this.protectionSymbols.has(symbol)||this.entryPriceSymbols.has(symbol)) || !Number.isFinite(exchangeAt) || !Number.isFinite(at) || Math.abs(at-this.now())>5000 || !D(value).isFinite() || D(value).lte(0)) return;
    const old = this.protectionQuotes.get(symbol);
    if (old && exchangeAt < old.exchangeAt) {
      // Delayed trades can add a peak without replacing the latest execution quote.
      if(this.protectionSymbols.has(symbol)&&D(value).gt(old.batchHigh)){
        old.batchHigh=value;old.batchHighAt=exchangeAt;old.version++;
        this.dispatchProtectionPrice(symbol);
      }
      return;
    }
    const recentLows=old?.recentLows??new Map<number,{low:string;time:number;exchangeAt:number}>();
    if(this.entryPriceSymbols.has(symbol)){
      const second=Math.floor(at/1000)*1000,existing=recentLows.get(second);
      if(!existing||D(value).lte(existing.low))recentLows.set(second,{low:value,time:at,exchangeAt});
      for(const time of recentLows.keys())if(time<second-5000)recentLows.delete(time);
    }
    const keepHigh=old&&D(old.batchHigh).gt(value);
    this.protectionQuotes.set(symbol,{price:value,at,exchangeAt,version:(old?.version??0)+1,batchHigh:keepHigh?old.batchHigh:value,
      batchHighAt:keepHigh?old.batchHighAt:exchangeAt,next:old?.next??0,recentLows});
    if(this.protectionSymbols.has(symbol))this.dispatchProtectionPrice(symbol);
  }

  private async entryQuote(symbol:string,maxAge=1500):Promise<{price:string;at:number;exchangeAt:number}>{
    const quote=this.protectionQuotes.get(symbol);
    if(quote&&this.now()-quote.at<=maxAge)return quote;
    const at=this.now();
    let value:string;
    try{value=await withReadBudget(8_000,()=>this.gateway.ticker(symbol));}
    catch(error){
      const recovered=this.protectionQuotes.get(symbol);
      if(recovered&&recovered.at>=at&&this.now()-recovered.at<=maxAge)return recovered;
      throw error;
    }
    const newest=this.protectionQuotes.get(symbol);
    if(newest&&newest.at>=at&&this.now()-newest.at<=maxAge)return newest;
    // A price read that took too long cannot reuse an old observation.
    if(this.now()-at>5000)throw new ReadBudgetError();
    this.observeProtectionPrice(symbol,value,at);
    return {price:value,at,exchangeAt:at+(this.gateway.marketNow?.()??this.now())-this.now()};
  }

  private dispatchProtectionPrice(symbol:string) {
    const quote = this.protectionQuotes.get(symbol);
    if (!quote || this.now()-quote.at>5000 || quote.next>this.now()) return;
    const candidates=this.protectionSymbols.get(symbol)??[];
    const high=quote.batchHigh;
    const highAt=quote.batchHighAt;
    quote.next=this.now()+250;
    let waiting=false;
    for (const candidate of candidates) {
      const due=!!candidate.stopProtection?.pending||!!candidate.stopProtection?.recovering;
      if (!due && this.protectionVersions.get(candidate.id)===quote.version) continue;
      if (this.protectionWorking.has(candidate.id)) { waiting=true; continue; }
      this.protectionVersions.set(candidate.id,quote.version);
      this.protectionWorking.add(candidate.id);
      void this.exclusiveBot(candidate.id,async()=>{
        if(this.store.trackingRemoved(candidate.id))return;
        const bot=this.store.bot(candidate.id);
        if(finalBot.has(bot.status))return;
        const latest=this.protectionQuotes.get(symbol)??quote;
        const afterBuy=purchaseTime(bot);
        const peaks=[{price:high,time:highAt},{price:latest.batchHigh,time:latest.batchHighAt},{price:latest.price,time:latest.exchangeAt}]
          .filter(point=>point.time>=afterBuy);
        const peak=peaks.reduce((best,point)=>!best||D(point.price).gte(best.price)?point:best,undefined as {price:string;time:number}|undefined);
        if(this.now()-latest.at>5000){
          if(peak&&this.protectionOrders.recordPeak(bot,peak.price,peak.time,'live')){const event=protectionReachedEvent(bot,'live');this.store.save(bot,'STOP_TIER_REACHED',undefined,[],undefined,event?[event]:[]);}
          return;
        }
        const oldOrder=bot.exitOrder?.orderId;
        const recovering=!!bot.stopProtection?.recovering&&(bot.stopProtection.retryAt??0)<=this.now();
        if(recovering)this.activating++;
        try{
          await this.protectionOrders.step(bot,latest.price,peak?.price??latest.price,latest.at,()=>this.symbolInfo(symbol),async()=>{
            const latest=this.protectionQuotes.get(symbol);
            return latest&&this.now()-latest.at<750?latest.price:withReadBudget(5000,()=>this.gateway.ticker(symbol));
          },peak?.time??latest.exchangeAt,latest.exchangeAt);
        }finally{if(recovering)this.activating--;}
        if(bot.exitOrder?.status==='FILLED'||oldOrder!==bot.exitOrder?.orderId)await this.monitorExit(bot);
      }).catch(error=>{
        diagnostics.log('warn','STOP_PROTECTION_ERROR',{botId:candidate.id,symbol,environment:candidate.environment},error);
        if(this.store.trackingRemoved(candidate.id))return;
        const bot=this.store.bot(candidate.id);
        if(finalBot.has(bot.status))return;
        bot.priceError=this.message(error);
        this.store.save(bot);
      }).finally(()=>{this.protectionWorking.delete(candidate.id);});
    }
    if(!waiting){quote.batchHigh=quote.price;quote.batchHighAt=quote.exchangeAt;}
  }

  private pollProtectionPeaks(groups:Map<string,Bot[]>) {
    const gateway=this.gateway;
    if(!gateway.highPrices)return;
    const now=this.now(),end=Math.floor(((gateway.marketNow?.()??now)-1000)/1000)*1000;
    for(const symbol of this.peakReadAt.keys())if(!groups.has(symbol))this.peakReadAt.delete(symbol);
    for(const [symbol,bots] of groups){
      if(this.peakReaders.size>=2)break;
      if(this.peakReaders.has(symbol)||(this.peakReadAt.get(symbol)??0)>now)continue;
      const candidates=bots.flatMap(bot=>{
        const state=bot.stopProtection;
        const remaining=bot.config.stopProtection?.tiers.some((tier,i)=>tier&&i>(state?.reached??-1));
        const from=Math.max(Math.ceil(purchaseTime(bot)/1000)*1000,state?.peakHistoryThrough??0,
          state?.profileChangedAt===undefined?0:Math.floor(state.profileChangedAt/1000)*1000+1000);
        const tierFrom=remaining&&!state?.paused&&(!bot.userStopRequested||state?.resumedAfterStop)&&
          Number.isFinite(from)&&from<end?from:undefined;
        const order=bot.exitOrder,startedAt=order?.trailingTime,peak=state?.trailingPeak;
        const historyThrough=peak&&peak.orderId===order?.orderId&&peak.startedAt===startedAt?peak.historyThrough:undefined;
        const edge=startedAt&&startedAt>0?Math.max(Math.ceil(startedAt/1000)*1000,historyThrough??0):Infinity;
        const trailingFrom=order&&['NEW','PARTIALLY_FILLED'].includes(order.status)&&
          Number(order.trailingDelta??bot.exitParams?.trailingDelta)&&edge<end?edge:undefined;
        return tierFrom===undefined&&trailingFrom===undefined?[]:[{bot,tierFrom,trailingFrom}];
      });
      if(!candidates.length)continue;
      this.peakReadAt.set(symbol,now+45_000);
      this.peakReaders.add(symbol);
      // Partition overlapping windows so each completed candle is requested only once per symbol.
      const begins=[...new Set(candidates.flatMap(item=>[item.tierFrom,item.trailingFrom])
        .filter((from):from is number=>from!==undefined))].sort((a,b)=>b-a);
      void withReadBudget(24_000,async()=>{
        const maxima=new Map<number,{high:string;time:number}>();
        let upper=end,maximum:{high:string;time:number}|undefined;
        for(const from of begins){
          const point=await readProtectionPeak(from,upper,(a,b,interval)=>gateway.highPrices!(symbol,a,b,interval));
          if(point&&(!maximum||D(point.high).gt(maximum.high)))maximum=point;
          if(maximum)maxima.set(from,maximum);
          upper=from;
        }
        return maxima;
      }).then(async maxima=>{
        if(this.gateway!==gateway)return;
        for(const {bot:candidate,tierFrom,trailingFrom} of candidates)await this.exclusiveBot(candidate.id,async()=>{
          if(this.store.trackingRemoved(candidate.id))return;
          const bot=this.store.bot(candidate.id),state=bot.stopProtection;
          if(finalBot.has(bot.status)||!state)return;
          let savedTrailing=false,advanced=false;
          const trailing=trailingFrom===undefined?undefined:maxima.get(trailingFrom);
          if(trailing&&candidate.exitOrder?.orderId===bot.exitOrder?.orderId&&
            candidate.exitOrder?.trailingTime===bot.exitOrder?.trailingTime&&(state.trailingPeak?.historyThrough??0)<end){
            recordTrailingPeak(bot,trailing.high,trailing.time,end);
            savedTrailing=state.trailingPeak?.historyThrough===end;
          }
          const peak=tierFrom===undefined?undefined:maxima.get(tierFrom);
          const savedTier=!!peak&&!state.paused&&(state.peakHistoryThrough??0)<end&&
            candidate.entryOrder?.orderId===bot.entryOrder?.orderId&&candidate.stopProtection?.profileChangedAt===state.profileChangedAt;
          if(peak&&savedTier){
            advanced=this.protectionOrders.recordPeak(bot,peak.high,peak.time,'history');
            state.peakHistoryThrough=end;
          }
          if(!savedTrailing&&!savedTier)return;
          const reachedEvent=advanced?protectionReachedEvent(bot,'history'):undefined;
          this.store.save(bot,advanced?'STOP_TIER_RECOVERED_FROM_HISTORY':undefined,undefined,[],undefined,reachedEvent?[reachedEvent]:[]);
          if(advanced)this.protectionVersions.delete(bot.id);
        });
      }).catch(error=>diagnostics.log('warn','STOP_PEAK_HISTORY_ERROR',{symbol,environment:gateway.environment},error))
        .finally(()=>this.peakReaders.delete(symbol));
    }
  }

  pollStopProtection() {
    const groups=new Map<string,Bot[]>();
    const entries=new Set<string>();
    const strategies=new Set<string>();
    for(const bot of this.liveBots()){
      if(bot.marketStrategyState&&isActiveRun(bot))strategies.add(bot.config.symbol);
      if(bot.config.loop&&bot.config.nearLow&&!bot.tradingDisabled&&!bot.userStopRequested&&
        (bot.status==='WAITING_DROP'||bot.entrySubmitted&&!bot.buyCost))entries.add(bot.config.symbol);
      if((!bot.config.stopProtection&&!bot.stopProtection?.recovering&&!bot.stopProtection?.pending)||!bot.buyCost||!bot.tradingDisabled)continue;
      const group=groups.get(bot.config.symbol)??[];
      group.push(bot);groups.set(bot.config.symbol,group);
    }
    this.protectionSymbols=groups;
    this.entryPriceSymbols=entries;
    for(const preset of this.store.presets())if(preset.config.marketStrategy&&preset.environment===this.gateway.environment&&
      (preset.loopEnabled||this.strategyMonitor.canObserve(preset.environment,preset.config.marketStrategy.kind)))strategies.add(preset.config.symbol);
    this.strategyMonitor.watch(strategies);
    for(const symbol of strategies)entries.add(symbol);
    for(const preset of this.store.presets()){
      if(preset.loopEnabled&&preset.environment===this.gateway.environment&&preset.config.loopReentry)entries.add(preset.config.symbol);
    }
    const watched=new Set([...groups.keys(),...entries]);
    const ids=new Set([...groups.values()].flatMap(bots=>bots.map(bot=>bot.id)));
    for(const id of this.protectionVersions.keys())if(!ids.has(id))this.protectionVersions.delete(id);
    for(const symbol of this.protectionQuotes.keys())if(!watched.has(symbol))this.protectionQuotes.delete(symbol);
    this.protectionPrices?.watch(watched);
    this.pollProtectionPeaks(groups);
    const stale:string[]=[];
    for(const symbol of watched){
      if(groups.has(symbol))this.dispatchProtectionPrice(symbol);
      const seen=this.protectionQuotes.get(symbol)?.at;
      if(seen===undefined||this.now()-seen>=(this.gateway.environment==='demo'?1000:3500))stale.push(symbol);
    }
    if(this.protectionReads||!stale.length)return;
    this.protectionReads=true;
    const started=this.now();
    const gateway=this.gateway;
    void withReadBudget(6000,()=>gateway.prices?gateway.prices(stale):Promise.all(stale.map(async symbol=>({symbol,price:await gateway.ticker(symbol)}))))
      .then(rows=>{if(this.now()-started>4500||this.gateway!==gateway)return;for(const row of rows)this.observeProtectionPrice(row.symbol,row.price,started);})
      .catch(error=>diagnostics.log('warn','STOP_PROTECTION_PRICE_ERROR',{environment:gateway.environment},error))
      .finally(()=>{this.protectionReads=false;});
  }
  private remainingReserve(b:Bot){if(b.buyCost||b.exitOrder||finalBot.has(b.status)||(b.status==='ERROR'&&!b.entrySubmitted))return D(0);return Decimal.max(0,entryCapital(b).sub(b.entryOrder?.cummulativeQuoteQty??0));}
  async dashboard():Promise<Dashboard>{
    return this.dashboardFor(await this.gateway.account());
  }
  dashboardSnapshot(rows?:Bot[]):Dashboard{
    const balance=this.balanceReader.read('usdt',async()=>{
      const account=await this.gateway.account();
      // Display only USDT; never enumerate wallet assets or load their histories/prices.
      return {account:{...account,balances:account.balances.filter(row=>row.asset==='USDT')},updatedAt:new Date(this.now()).toISOString()};
    },15_000);
    return {...this.dashboardFor(balance.value?.account,rows),connected:!!balance.value&&!balance.error,balanceError:balance.error,balancePending:balance.pending,balanceUpdatedAt:balance.value?.updatedAt};
  }
  private dashboardFor(account?:Account,rows?:Bot[]):Dashboard{
    const usdt=account?.balances.find(b=>b.asset==='USDT')??{free:'0',locked:'0'};const bots=rows?rows.filter(b=>b.environment===this.gateway.environment&&this.visibleBot(b)):this.currentBots();
    const reserved=bots.reduce((s,b)=>s.add(this.remainingReserve(b)),D(0));
    let invested=D(0),valuedInvested=D(0),pnl=D(0),openPositionsCount=0,openPositionsUnpriced=0,openPositionsStale=0;
    for(const bot of bots){
      const valuation=openPositionValuation(bot);
      if(!valuation)continue;
      openPositionsCount++;
      invested=invested.add(valuation.invested);
      if(valuation.market){
        valuedInvested=valuedInvested.add(valuation.invested);
        pnl=pnl.add(valuation.market.pnl);
        if(bot.priceError)openPositionsStale++;
      }else{
        openPositionsUnpriced++;
      }
    }
    const total=D(usdt.free).add(usdt.locked);const base=total.add(invested);
    return {environment:this.gateway.environment,connected:!!account,stream:this.gateway.streamStatus,error:this.error,usdtTotal:account?total.toFixed():undefined,usdtLocked:account?usdt.locked:undefined,reserved:reserved.toFixed(),invested:invested.toFixed(),available:account?usdt.free:undefined,openPnl:pnl.toFixed(),openPnlPercent:valuedInvested.gt(0)?pnl.div(valuedInvested).mul(100).toFixed(2):'0',openPositionsCount,openPositionsUnpriced,openPositionsStale,utilization:base.gt(0)?Math.min(100,reserved.add(invested).div(base).mul(100).toNumber()):0,bots};
  }
  effectiveStrategyConfig(config:BotConfig):BotConfig {
    if(!config.marketStrategy)return config;
    marketStrategySchema.parse(config.marketStrategy);
    const issues=marketStrategyIssues(config);
    if(issues.length)throw new Error(issues.map(issue=>issue.message).join(' · '));
    const selected=this.store.get<StopProtectionProfile[]>(STOP_PROFILES_KEY)?.find(profile=>profile.id===config.stopProtection?.id);
    const stopProtection=this.coinProtection(config.symbol)??selected;
    if(!stopProtection)throw new Error('Selecciona un perfil de protección por tramos vigente.');
    return {...config,stopProtection};
  }
  async preview(config:BotConfig,account?:Account){
    config=this.effectiveStrategyConfig(config);
    const scheduledAt=config.scheduledLocal?chileToUtc(config.scheduledLocal):undefined;
    if(scheduledAt&&Date.parse(scheduledAt)<=this.now())throw new Error('El inicio programado debe ser una fecha y hora futuras de Chile');
    account??=await this.gateway.account();
    const target=accountEntryBudget(config,account),reserved=target;
    const info=await this.symbolInfo(config.symbol);if(!info)throw new Error('SÍMBOLO NO COMPATIBLE: no existe como Spot USDT habilitado');const current=await this.gateway.ticker(config.symbol);
    const errors=configMarketErrors(config,info);if(errors.length)throw new Error(errors.join(' · '));
    const params=entryParams(scheduledAt?{...initialEntryConfig(config),activationMode:'none',activationValue:0}:initialEntryConfig(config),info,current,target.toFixed());
    for(const next of [config.pursuit,config.pullback])if(next)entryParams({...config,...next,activationMode:'none',activationValue:0},info,current,target.toFixed());
    return {target:target.toFixed(),reserved:reserved.toFixed(),price:current,quantity:params.quantity,activationPrice:params.stopPrice,estimatedSellQty:D(params.quantity).mul('0.999').mul(config.sellPercent).div(100).toFixed(),params,scheduledAt,marketDigest:filterSignature(info),
      ...(config.marketStrategy?{freeUsdt:account.balances.find(balance=>balance.asset==='USDT')?.free??'0',stopProtection:config.stopProtection?.name}:{})};
  }
  private registerFixedSchedule(config:BotConfig,requestId:string,presetId?:string):Bot{
    this.assertEntryAllowed();
    const existing=this.store.findBot(requestId);
    if(existing){if(existing.environment!==this.gateway.environment||JSON.stringify({...existing.config,reservePercent:0})!==JSON.stringify(config))throw new Error('La solicitud ya existe con otra configuración');return existing;}
    if(!this.admitting)throw new ServiceDrainingError();
    const scheduledAt=chileToUtc(config.scheduledLocal!);
    if(Date.parse(scheduledAt)<=this.now())throw new Error('El inicio programado debe ser una fecha y hora futuras de Chile');
    if(config.loop&&presetId){if(!this.store.preset(presetId).loopEnabled)throw new Error('El loop fue detenido; no se iniciará otra compra');if(this.liveBots().some(b=>b.presetId===presetId&&isActiveRun(b)))throw new Error('La repetición ya tiene una entrada o posición activa');}
    const token=requestId.replaceAll('-',''),now=new Date(this.now()).toISOString();
    const reserved=D(config.capital).toFixed();
    this.assertTradingLimit(reserved,requestId);
    const bot:Bot={id:requestId,presetId,environment:this.gateway.environment,config,status:'SCHEDULED',scheduledAt,capitalReserved:reserved,entryClientId:`rb${token}`,exitClientId:`rs${token}`,entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now};
    this.store.attributeBot(bot.id,this.profileKey());
    if(config.loop){bot.loopCumulativePnlPercent='0';bot.loopCumulativePnlUsdt='0';bot.loopSessionId=requestId;bot.loopIteration=1;bot.loopBuyCount=0;}
    // A scheduled BUY is validated against fresh permissions, balance and market data at its due time.
    this.store.save(bot,'ROBOT_SCHEDULED');return bot;
  }
  async create(config:BotConfig,requestId:string,presetId?:string,generalStartedAt?:string,repeatSession?:{id:string;buys:number;cycle?:number;startPrice?:string;pnlPercent?:string;pnlUsdt?:string},startDeadlineAt?:string,secondOpportunityOf?:string,authorization?:StrategyAuthorization,priorRun?:Bot):Promise<Bot>{
    if(!this.store.findBot(requestId)&&!this.admitting)throw new ServiceDrainingError();
    if(config.marketStrategy)return this.trackWork(this.createStrategyRun(config,requestId,presetId,startDeadlineAt,authorization,priorRun));
    return this.trackWork(this.createOperation(config,requestId,presetId,generalStartedAt,repeatSession,startDeadlineAt,secondOpportunityOf));
  }
  private async createStrategyRun(config:BotConfig,id:string,presetId?:string,deadline?:string,authorization?:StrategyAuthorization,priorRun?:Bot) {
    return this.exclusive(async()=>{
      const existing=this.store.findBot(id);
      if(existing?.marketStrategyState&&existing.environment===this.gateway.environment&&this.visibleBot(existing)&&
          existing.marketStrategyState.authorization.reviewId===authorization?.reviewId)return existing;
      if(existing||this.store.trackingRemoved(id))throw new Error('Esta ejecución ya existe.');
      const preset=presetId?this.store.preset(presetId):undefined;
      config=this.effectiveStrategyConfig(config);
      if(!preset||preset.environment!==this.gateway.environment)throw new Error('La estrategia necesita un preset de la cuenta seleccionada.');
      assertStrategyEnabled(this.strategyMonitor.canActivate(this.gateway.environment,config.marketStrategy!.kind));
      assertStrategyAuthorization(authorization,preset,config,this.profileKey(),this.now());
      this.assertEntryAllowed();
      assertActivationDeadline(deadline,this.now());
      if(!this.admitting)throw new ServiceDrainingError();
      if(this.liveBots().some(bot=>bot.config.symbol===config.symbol&&isActiveRun(bot)))throw new Error('Ya hay una ejecución activa para este par.');
      const at=this.now(), policy=configuredWatchPolicy(config);
      const prior=priorRun?.marketStrategyState;
      const previousEpisode=!prior&&config.marketStrategy!.kind!=='range'?this.currentBots()
        .filter(bot=>bot.marketStrategyState?.watch.strategyId===config.marketStrategy!.kind&&bot.config.symbol===config.symbol)
        .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt))[0]?.marketStrategyState?.watch:undefined;
      const watch=prior?transitionStrategy(prior,{kind:'setup',at,decision:authorization.decision},policy).execution.watch:
        startWatch(authorization.decision,at,policy,previousEpisode);
      if(watch?.phase!=='armed')throw new Error('La estrategia no reúne las condiciones para vigilar una entrada.');
      this.assertTradingLimit(config.capital,id);
      const token=id.replaceAll('-',''), now=new Date(at).toISOString();
      const bot:Bot={id,presetId,environment:this.gateway.environment,config,status:'WAITING_SIGNAL',
        capitalReserved:D(config.capital).toFixed(),entryClientId:`rb${token}`,exitClientId:`rs${token}`,
        entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now,
        startDeadlineAt:deadline,loopSessionId:config.loop?prior?.sessionId??id:undefined,loopBuyCount:watch.buys,
        loopCumulativePnlPercent:config.loop&&!priorRun?'0':priorRun?.loopCumulativePnlPercent,
        loopCumulativePnlUsdt:config.loop&&!priorRun?'0':priorRun?.loopCumulativePnlUsdt,
        loopIteration:config.loop?(priorRun?.loopIteration??0)+1:undefined,
        marketStrategyState:{authorization,armedAt:at,armedMarketAt:this.gateway.marketNow?.()??at,sessionId:prior?.sessionId??id,watch}};
      this.strategyMonitor.track(config.symbol);
      this.store.attributeBot(id,this.profileKey());
      this.store.save(bot,'MARKET_STRATEGY_ARMED');
      return bot;
    });
  }

  private strategyEvent(bot:Bot,event:WatchEvent) {
    if(!bot.marketStrategyState)return;
    const prior=bot.marketStrategyState;
    bot.marketStrategyState=transitionStrategy(prior,event,configuredWatchPolicy(bot.config)).execution;
    if(prior.watch.phase!==bot.marketStrategyState.watch.phase)
      diagnostics.log('info','MARKET_STRATEGY_TRANSITION',{botId:bot.id,presetId:bot.presetId,environment:bot.environment,
        family:prior.watch.strategyId,strategyVersion:prior.watch.revision,phase:bot.marketStrategyState.watch.phase,
        reason:bot.marketStrategyState.lastReason,signalAgeMs:event.at-prior.authorization.decision.decidedAt});
    return bot.marketStrategyState;
  }

  private observeStrategy(bot:Bot) {
    const at=this.now(),symbol=bot.config.symbol;
    const state=bot.marketStrategyState!;
    const marketAt=this.gateway.marketNow?.()??at;
    const {quote,minutes,healthy,minuteGapAt}=this.strategyMonitor.take(symbol,at,marketAt);
    const armedMarketAt=state.armedMarketAt??state.armedAt;
    let minuteCursor=state.lastProcessedBarAt??Math.floor(armedMarketAt/60_000)*60_000;
    let missingMinute=minuteGapAt!==undefined&&minuteGapAt>armedMarketAt;
    for(const {bar,at:closedAt} of minutes){
      if(closedAt<=minuteCursor||closedAt>marketAt)continue;
      if(closedAt-minuteCursor>60_000)missingMinute=true;
      minuteCursor=closedAt;
      const eventAt=Math.max(bot.marketStrategyState!.watch.lastAt,closedAt+at-marketAt);
      this.strategyEvent(bot,{kind:'minute-close',at:eventAt,barAt:closedAt,price:Number(bar.c)});
    }
    if(quote&&quote.at<=at){
      const observedAt=Math.max(bot.marketStrategyState!.watch.lastAt,quote.at);
      if(quote.at>=state.armedAt||state.watch.phase!=='armed'){
        for(const price of [quote.low,quote.high])if(state.watch.phase!=='armed')
          this.strategyEvent(bot,{kind:'price',at:observedAt,price});
        if(state.watch.phase==='armed'){
          const rule=state.watch.rule;
          const hardBreak=rule.kind==='range'?(quote.low<Number(rule.floor)*(1-rule.breakBufferPct/100)||
            quote.high>Number(rule.ceiling)*(1+rule.breakBufferPct/100)):quote.low<Number(rule.low);
          if(hardBreak)this.strategyEvent(bot,{kind:'price',at:observedAt,price:quote.low<Number(rule.kind==='range'?rule.floor:rule.low)?quote.low:quote.high});
          this.strategyEvent(bot,{kind:'price',at:observedAt,price:quote.price});
        }
      }
      this.strategyMonitor.resetExtremes(symbol,quote.at);
    }
    const enabled=this.strategyMonitor.canActivate(bot.environment,bot.config.marketStrategy!.kind);
    if(bot.userStopRequested||bot.generalCancelRequested||!enabled||entriesPaused(this.store))
      this.strategyEvent(bot,{kind:'stop',at});
    else if(!healthy||missingMinute||at-(quote?.at??state.armedAt)>5000||quote?.gapAt!==undefined&&quote.gapAt>=state.armedAt)
      this.strategyEvent(bot,{kind:'data-lost',at});
    else this.strategyEvent(bot,{kind:'clock',at});
    if(bot.marketStrategyState!.watch.blocked)this.disableLoop(bot);
    return healthy&&!missingMinute&&quote&&quote.at<=at&&at-quote.at<=2000&&quote.at>=state.armedAt?quote:undefined;
  }

  private async reconcileStrategy(bot:Bot) {
    if(!bot.marketStrategyState){
      if(!bot.entrySubmitted&&!bot.buyCost&&!bot.exitSubmitted)return this.stopBeforeBuy(bot,'MARKET_STRATEGY_UNSUPPORTED',STRATEGY_DISABLED);
      this.disableLoop(bot);
      if(bot.tradingDisabled){if(bot.exitOrder||bot.stopProtection?.pending)await this.monitorExit(bot);return;}
      const entry=await this.queryEntry(bot);
      if(entry){this.verify(bot,entry,'BUY');await this.settleUserStop(bot,entry);}
      return;
    }
    const cancelRequested=bot.marketStrategyState.cancelRequestedAt;
    const quote=this.observeStrategy(bot);
    const state=bot.marketStrategyState;
    this.store.save(bot,cancelRequested===undefined&&state.cancelRequestedAt!==undefined?'MARKET_STRATEGY_CANCEL_PENDING':undefined);
    if(bot.tradingDisabled){if(bot.exitOrder||bot.stopProtection?.pending)await this.monitorExit(bot);return;}
    if(bot.entrySubmitted){
      const entry=await this.queryEntry(bot);
      if(!entry){await this.settleMissingEntry(bot);return;}
      this.verify(bot,entry,'BUY');
      bot.entryOrder=entry;bot.orderReadRetry=undefined;
      this.store.order(bot.environment,entry,this.botProfileKey(bot));
      this.recordLoopPurchase(bot,entry);
      if(!terminal.has(entry.status)&&D(entry.executedQty).gt(0)&&!state.cancelRequestedAt){
        this.strategyEvent(bot,{kind:'stop',at:this.now()});
        this.disableLoop(bot);
        this.store.save(bot,'MARKET_STRATEGY_PARTIAL_CANCEL_REMAINDER');
      }
      if(terminal.has(entry.status)||bot.marketStrategyState.cancelRequestedAt)await this.settleUserStop(bot,entry);
      return;
    }
    if(state.watch.phase==='stopped')return this.stopBeforeBuy(bot,'MARKET_STRATEGY_STOPPED',state.lastReason);
    if(!quote||state.watch.phase!=='armed')return;
    await this.exclusive(async()=>{
      const preset=bot.presetId?this.store.preset(bot.presetId):undefined;
      let effective:BotConfig|undefined, account:Account, info:SymbolInfo|undefined, open:Order[]|undefined;
      try{
        effective=preset&&this.effectiveStrategyConfig(preset.config);
        [account,info,open]=await Promise.all([withReadBudget(8000,()=>checkSpotAccess(this.gateway)),
          withReadBudget(5000,()=>this.symbolInfo(bot.config.symbol)),
          withReadBudget(5000,async()=>this.gateway.openOrders?.(bot.config.symbol))]);
      }catch(error){
        if(this.store.bot(bot.id).tradingDisabled)return;
        bot.entryMarketError=this.message(error);
        this.observeStrategy(bot);
        this.store.save(bot);
        return;
      }
      const latest=this.store.bot(bot.id);
      if(latest.tradingDisabled||latest.entrySubmitted)return;
      bot.userStopRequested=latest.userStopRequested;
      const current=this.observeStrategy(bot);
      if(!current||bot.marketStrategyState?.watch.phase!=='armed'){this.store.save(bot);return;}
      try{
        if(!effective||!preset||!info||filterSignature(info)!==state.authorization.marketDigest||
            researchSignature(this.effectiveStrategyConfig(this.store.preset(preset.id).config))!==researchSignature(effective))
          throw new Error('Cambió la configuración, la protección o los filtros. Vuelve a revisar.');
        assertStrategyAuthorization(state.authorization,this.store.preset(preset.id),effective,this.profileKey(),this.now());
        const signal=this.strategySignal(effective);
        if(signal?.signal!=='ready'||!signal.rule||researchSignature(signal.rule)!==researchSignature(state.authorization.decision.rule))
          throw new Error('Cambió la señal de entrada. Actualiza y vuelve a revisar.');
        this.assertEntryAllowed();
        assertActivationDeadline(bot.startDeadlineAt,this.now());
        if(!this.admitting||bot.config.loop&&!this.store.preset(preset.id).loopEnabled)throw new Error('La entrada fue detenida.');
        if(!open||open.length||this.liveBots().some(other=>other.id!==bot.id&&other.config.symbol===bot.config.symbol&&isActiveRun(other)))
          throw new Error('Hay otra orden o exposición para el mismo par, o no pudo comprobarse.');
        const errors=configMarketErrors(effective,info);
        if(errors.length)throw new Error(errors.join(' · '));
        const target=accountEntryBudget(effective,account);
        this.assertTradingLimit(target,bot.id);
        price(D(current.price).mul(D(1).sub(D(effective.exitPercent).div(100))),info);
        bot.entryParams={...entryParams(effective,info,String(current.price),target.toFixed()),newClientOrderId:bot.entryClientId};
        if(state.authorization.quantity&&!D(bot.entryParams.quantity).eq(state.authorization.quantity))
          throw new Error('La cantidad negociable cambió. Actualiza el monto y revisa de nuevo.');
      }catch(error){
        this.strategyEvent(bot,{kind:'stop',at:this.now()});
        this.stopBeforeBuy(bot,'MARKET_STRATEGY_PRE_SEND_REJECTED',this.message(error));
        return;
      }
      const at=this.now();
      const pending=this.strategyEvent(bot,{kind:'buy-sent',at});
      if(pending?.watch.phase!=='pending'){this.store.save(bot);return;}
      bot.startedAt=new Date(at).toISOString();bot.entryAttemptStartedAt=bot.startedAt;bot.entrySubmitted=true;
      bot.entryReferencePrice=String(current.price);bot.entryCurrentPrice=String(current.price);bot.entryMarketError=undefined;
      this.store.save(bot,'MARKET_STRATEGY_ENTRY_SENT');
      try{
        const entry=await this.gateway.place(bot.entryParams!);
        this.verify(bot,entry,'BUY');bot.entryOrder=entry;bot.status='ENTRY_PENDING';
        this.store.order(bot.environment,entry,this.botProfileKey(bot));
        this.store.save(bot,'MARKET_STRATEGY_ENTRY_ACCEPTED');
      }catch(error){this.failEntry(bot,error,'MARKET_STRATEGY_ENTRY_ERROR');}
    });
  }

  private async restartStrategy(preset:RobotPreset,previous:Bot) {
    const state=previous.marketStrategyState;
    if(!state||state.watch.phase!=='watching'||!this.strategyMonitor.canActivate(preset.environment,preset.config.marketStrategy!.kind)||
      this.checkLoopLoss(previous,previous.config.loopMaxLossPercent)){this.disableLoop(previous);return;}
    this.observeStrategy(previous);
    this.store.save(previous);
    if(previous.marketStrategyState?.watch.phase!=='watching')return;
    if(this.now()<state.watch.cooldownUntil)return;
    const config=this.effectiveStrategyConfig(preset.config);
    if(state.authorization.configDigest!==researchSignature(config)||state.authorization.revision!==(preset.revision??0)){
      this.disableLoop(previous);return;
    }
    const decision=this.strategySignal(config);
    if(!decision||decision.signal!=='ready')return;
    if(transitionStrategy(previous.marketStrategyState,{kind:'setup',at:this.now(),decision},configuredWatchPolicy(config)).execution.watch.phase!=='armed')return;
    await this.create(config,randomUUID(),preset.id,undefined,undefined,undefined,undefined,
      {...state.authorization,decision,approvedAt:this.now(),expiresAt:decision.validUntil,quantity:undefined},previous);
  }

  private async createOperation(config:BotConfig,requestId:string,presetId?:string,generalStartedAt?:string,repeatSession?:{id:string;buys:number;cycle?:number;startPrice?:string;pnlPercent?:string;pnlUsdt?:string},startDeadlineAt?:string,secondOpportunityOf?:string):Promise<Bot>{
    this.activating++;
    try{return await this.createRun(config,requestId,presetId,generalStartedAt,repeatSession,startDeadlineAt,secondOpportunityOf);}
    finally{this.activating--;}
  }
  private async createRun(config:BotConfig,requestId:string,presetId?:string,generalStartedAt?:string,repeatSession?:{id:string;buys:number;cycle?:number;startPrice?:string;pnlPercent?:string;pnlUsdt?:string},startDeadlineAt?:string,secondOpportunityOf?:string):Promise<Bot>{
    this.assertEntryAllowed();
    const validationStarted=this.now();
    config={...config,nearLow:config.loop?config.nearLow:undefined,reservePercent:0,secondOpportunity:undefined,cancelDropPercent:config.pursuit?config.cancelDropPercent:undefined};
    if(config.stopProtection){
      const saved=this.store.findBot(requestId);
      const general=this.store.get<StopProtectionProfile[]>(STOP_PROFILES_KEY)?.find(profile=>profile.id===config.stopProtection?.id);
      // A repeat cycle starts from the edition chosen by the caller (restartLoop
      // already picked preset vs. previous run); the per-coin profile must not override it.
      config.stopProtection=saved?.config.stopProtection??(repeatSession?(general??config.stopProtection):(this.coinProtection(config.symbol)??general??config.stopProtection));
    }
    // LEGACY: second opportunity was retired. Keep rejecting new children; already-sent
    // legacy children remain in liveBots and keep their protection and exit monitoring.
    if(secondOpportunityOf)throw new Error('La segunda oportunidad fue eliminada; no se crearán entradas adicionales.');
    if(this.store.trackingRemoved(requestId))throw new Error('El seguimiento de esta ejecución fue eliminado; no se puede volver a iniciar con el mismo ID');
    if(config.scheduledLocal&&config.capitalMode==='amount'&&!generalStartedAt&&!repeatSession)return this.registerFixedSchedule(config,requestId,presetId);
    if(presetId)this.preparingPresets.set(presetId,(this.preparingPresets.get(presetId)??0)+1);try{return await this.exclusive(async()=>{
    if(this.store.trackingRemoved(requestId))throw new Error('El seguimiento de esta ejecución fue eliminado; no se puede volver a iniciar con el mismo ID');
    const existing=this.store.findBot(requestId);if(existing){if(existing.environment!==this.gateway.environment||JSON.stringify({...existing.config,reservePercent:0})!==JSON.stringify(config))throw new Error('La solicitud ya existe con otra configuración');return existing;}
    if(secondOpportunityOf){const parent=this.store.bot(secondOpportunityOf);if(!parent.secondOpportunityPending||parent.pursuitUsed||parent.userStopRequested||parent.generalCancelRequested||this.generalDeadlineDue(parent))throw new Error('Segunda oportunidad detenida o fuera del plazo general');}
    assertActivationDeadline(startDeadlineAt,this.now());
    if(config.loop&&presetId&&this.liveBots().some(b=>b.presetId===presetId&&isActiveRun(b)))throw new Error('La repetición ya tiene una entrada o posición activa');
    if(config.loop&&config.loopMaxBuys&&repeatSession&&repeatSession.buys>=config.loopMaxBuys)throw new Error('Máximo de compras alcanzado; no se iniciará otra entrada');
    const account=await withReadBudget(25_000,()=>checkSpotAccess(this.gateway));
    if(config.loop&&presetId&&!this.store.preset(presetId).loopEnabled)throw new Error('El loop fue detenido; no se iniciará otra compra');
    const preview=await this.preview(config,account);
    if(secondOpportunityOf){const parent=this.store.bot(secondOpportunityOf);if(!parent.secondOpportunityPending||parent.pursuitUsed||parent.userStopRequested||parent.generalCancelRequested||this.generalDeadlineDue(parent))throw new Error('Segunda oportunidad detenida o fuera del plazo general');}
    assertActivationDeadline(startDeadlineAt,this.now());
    if(generalStartedAt&&config.cancelAfterMinutes&&this.now()>=Date.parse(generalStartedAt)+config.cancelAfterMinutes*60_000)throw new Error('Plazo general agotado; no se iniciará otro ciclo');
    if(config.loop&&presetId&&!this.store.preset(presetId).loopEnabled)throw new Error('El loop fue detenido durante la validación; no se enviará otra compra');
    this.assertEntryAllowed();
    if(!this.admitting)throw new ServiceDrainingError();
    this.assertTradingLimit(preview.target,requestId);
    const token=requestId.replaceAll('-','');const now=new Date(this.now()).toISOString();const bot:Bot={id:requestId,presetId,environment:this.gateway.environment,config,status:preview.scheduledAt?'SCHEDULED':'CREATING',scheduledAt:preview.scheduledAt,capitalReserved:preview.reserved,entryClientId:`rb${token}`,exitClientId:`rs${token}`,entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now};
    this.store.attributeBot(bot.id,this.profileKey());
    if(config.loop){bot.loopCumulativePnlUsdt=repeatSession?repeatSession.pnlUsdt:'0';bot.loopCumulativePnlPercent=repeatSession?.pnlPercent??'0';bot.loopSessionId=repeatSession?.id??requestId;bot.loopIteration=(repeatSession?.cycle??0)+1;bot.loopBuyCount=repeatSession?.buys??0;if(!preview.scheduledAt)bot.loopSessionStartPrice=repeatSession?.startPrice??preview.price;}
    bot.secondOpportunityOf=secondOpportunityOf;bot.startDeadlineAt=startDeadlineAt;bot.strategyOpenPrice=preview.price;bot.entryStrategy='main';bot.entryReferencePrice=preview.price;bot.entryCurrentPrice=preview.price;bot.entryPriceUpdatedAt=now;
    if(preview.scheduledAt){this.store.save(bot,'ROBOT_SCHEDULED');return bot;}
    if(config.loop&&this.checkLoopRise(bot,preview.price)){this.stopBeforeBuy(bot,'LOOP_SESSION_RISE_STOPPED',loopRiseMessage(bot));return this.store.bot(bot.id);}
    if(!config.loop&&config.startDelaySeconds!==undefined&&!config.pursuitOnly){this.beginDelayedStart(bot,preview.price,now,generalStartedAt);if(config.nearLow||!config.startDelaySeconds)await this.waitForStart(bot);return this.store.bot(bot.id);}
    if(config.pursuitOnly||config.loopActivationDropPercent!==undefined||config.loop&&config.nearLow){bot.cancellationReferencePrice=preview.price;bot.status='WAITING_DROP';bot.startedAt=now;bot.generalStartedAt=generalStartedAt??now;bot.entryAttemptStartedAt=now;bot.dropReferencePrice=preview.price;if(config.loop&&config.nearLow)bot.nearLowState={startedAt:now};this.store.save(bot,config.pursuitOnly?'PURSUIT_ONLY_WAITING_DROP':'LOOP_WAITING_ACTIVATION_DROP');if(config.loop&&config.nearLow)await this.waitForDrop(bot);return bot;}
    bot.entryParams={...preview.params,newClientOrderId:bot.entryClientId};this.store.save(bot,'ROBOT_CREATED');
    if(this.cancelExpiredStart(bot))return this.store.bot(bot.id);
    const checkAt=nextCheckAt(this.now());
    this.entryTiming(bot,'validation',{durationMs:Math.max(0,this.now()-validationStarted),nextCheckAt:checkAt});
    const sendStarted=this.now();
    try{
      // Durable intent BEFORE network I/O. Never blindly replay after a timeout/crash.
      bot.startedAt=new Date(this.now()).toISOString();bot.generalStartedAt=generalStartedAt??bot.startedAt;bot.cancellationReferencePrice=preview.price;bot.entryAttemptStartedAt=bot.startedAt;bot.entrySubmitted=true;this.seedWeakness(bot);this.store.save(bot,'ENTRY_SENT');
      bot.entryOrder=await this.gateway.place({...preview.params,newClientOrderId:bot.entryClientId});this.verify(bot,bot.entryOrder,'BUY');this.store.order(bot.environment,bot.entryOrder,this.botProfileKey(bot));bot.status='ENTRY_PENDING';this.store.save(bot,'ENTRY_ACCEPTED');
      const sentAt=this.now();this.entryTiming(bot,'send',{durationMs:Math.max(0,sentAt-sendStarted),orderId:bot.entryOrder.orderId,nextCheckAt:nextCheckAt(sentAt)});
      await this.reconcileBot(bot);
      this.entryTiming(bot,'confirmation',{durationMs:Math.max(0,this.now()-sentAt),status:bot.status,nextCheckAt:nextCheckAt(this.now())});
    }catch(e){this.failEntry(bot,e,'ENTRY_ERROR');}
    return this.store.bot(bot.id);
  });}finally{if(presetId){const remaining=(this.preparingPresets.get(presetId)??1)-1;if(remaining)this.preparingPresets.set(presetId,remaining);else this.preparingPresets.delete(presetId);}}}
  private cancelExpiredStart(bot:Bot){
    if(!bot.startDeadlineAt||bot.startedAt||bot.entrySubmitted||this.now()<Date.parse(bot.startDeadlineAt))return false;
    bot.status='CANCELLED';bot.tradingDisabled=true;bot.entryParams=undefined;bot.finishedAt=new Date(this.now()).toISOString();bot.error=new ActivationDeadlineError().message;
    this.store.save(bot,'ACTIVATION_DEADLINE_EXPIRED');this.disableLoop(bot);return true;
  }
  prepareScheduled(){
    const now=this.now();
    const candidates=this.liveBots().filter(bot=>bot.status==='SCHEDULED'&&!bot.userStopRequested&&Date.parse(bot.scheduledAt!)>now&&Date.parse(bot.scheduledAt!)<=now+90_000);
    if(!candidates.length)return;
    const access=this.scheduleAccess.read('permissions',async()=>{
      await withReadBudget(8_000,()=>checkSpotAccess(this.gateway),4_000);return {at:new Date(this.now()).toISOString()};
    },20_000);
    for(const bot of candidates){
      const symbol=bot.config.symbol;
      if(bot.config.loop&&bot.config.nearLow&&bot.config.nearLow.mode!=='manual')this.lowWarmup.read(symbol+'|'+(bot.config.nearLow.mode==='since'?bot.config.nearLow.sinceLocal:bot.config.nearLow.lookbackMinutes),async()=>{const end=Math.floor(this.now()/1000)*1000;await withReadBudget<unknown>(8_000,()=>bot.config.nearLow!.mode==='since'?this.fixedLowHistory.read(symbol,nearLowStart(bot.config.nearLow!,end),end):this.lowHistory.minimum(symbol,nearLowStart(bot.config.nearLow!,end),end));return true;},15_000);
      const metadata=this.scheduleWarmup.read(symbol,async()=>{
        const started=this.now();
        try{
          const [info,current]=await withReadBudget(8_000,()=>Promise.all([this.symbolInfo(symbol),this.gateway.ticker(symbol)]),4_000);
          if(!info)throw new Error('Moneda no disponible en Spot USDT');
          diagnostics.log('info','SCHEDULE_METADATA_PREPARED',{environment:this.gateway.environment,symbol,durationMs:this.now()-started,available:true});return {info,price:current};
        }catch(error){diagnostics.log('warn','SCHEDULE_PREPARATION_ERROR',{environment:this.gateway.environment,symbol,durationMs:this.now()-started},error);throw error;}
      },15_000);
      const error=access.error??metadata.error;
      let message=error??'Comprobando conexión, permisos, filtros y precio antes del inicio';
      let status:'checking'|'ready'|'error'=error?'error':'checking';
      if(!error&&access.value&&metadata.value){
        try{
          const errors=configMarketErrors(bot.config,metadata.value.info);
          if(errors.length)throw new Error(errors.join('; '));
          if(!hasCapitalFallback(bot.config))entryParams(initialEntryConfig(bot.config),metadata.value.info,metadata.value.price,entryCapital(bot).toFixed());
          status='ready';message='Comprobaciones previas correctas. Se validará de nuevo al iniciar.';
        }
        catch(reason){status='error';message=this.message(reason);}
      }
      const readAt=Math.min(this.scheduleAccess.lastReadAt('permissions'),this.scheduleWarmup.lastReadAt(symbol));
      const preparation={status,message,...(Number.isFinite(readAt)?{checkedAt:new Date(readAt).toISOString()}:{})};
      if(JSON.stringify(preparation)!==JSON.stringify(bot.preparation)){
        if(this.stopped)continue;
        // No await between rechecking the state and writing: a cancelled run stays cancelled.
        const fresh=this.store.bot(bot.id);if(fresh.status!=='SCHEDULED'||fresh.userStopRequested)continue;
        fresh.preparation=preparation;this.store.save(fresh);diagnostics.log('info','SCHEDULE_PREFLIGHT',{botId:bot.id,symbol,...preparation});
      }
    }
  }
  async runScheduled(){
    if(this.scheduleRunning||!this.admitting||entriesPaused(this.store))return;
    return this.runTracked(()=>this.runScheduledWork());
  }
  private async runScheduledWork(){
    if(this.scheduleRunning||entriesPaused(this.store))return;
    const ready=(bot:Bot)=>bot.status==='SCHEDULED'&&Date.parse(bot.scheduledAt!)<=this.now()&&(!bot.scheduledRetryAt||Date.parse(bot.scheduledRetryAt)<=this.now()||this.now()-Date.parse(bot.scheduledAt!)>START_GRACE_MS);
    const candidates=this.liveBots().filter(ready).sort((a,b)=>Date.parse(a.scheduledAt!)-Date.parse(b.scheduledAt!));
    if(!candidates.length)return;
    this.scheduleRunning=true;let needsReconcile=false;
    const queuedAt=this.now();
    type ReadResult<T>={ok:true;value:T;at:number}|{ok:false;error:unknown};
    const read=async<T>(stage:string,symbol:string|undefined,load:()=>Promise<T>):Promise<ReadResult<T>>=>{
      const started=this.now();
      try{const value=await withReadBudget(25_000,load);diagnostics.log('info','SCHEDULE_READ',{environment:this.gateway.environment,stage,symbol,durationMs:this.now()-started,ok:true});return {ok:true,value,at:this.now()};}
      catch(error){diagnostics.log('warn','SCHEDULE_READ',{environment:this.gateway.environment,stage,symbol,durationMs:this.now()-started,ok:false},error);return {ok:false,error};}
    };
    // Start independent read-only work before waiting for the engine's mutation lock.
    // Expired starts must not initiate any network I/O. Never reuse display balances.
    const eligible=candidates.filter(bot=>this.now()-Date.parse(bot.scheduledAt!)<=START_GRACE_MS);
    let access=eligible.length?read('permissions-and-account',undefined,()=>checkSpotAccess(this.gateway)):undefined;
    const openings=new Map<string,Promise<string>>();
    const prepared=new Map<string,Promise<[ReadResult<SymbolInfo|undefined>,ReadResult<string>]>>();
    const prepare=(symbol:string)=>{
      let pending=prepared.get(symbol);
      if(!pending){pending=Promise.all([read('filters',symbol,()=>this.symbolInfo(symbol)),read('price',symbol,()=>this.gateway.ticker(symbol))]);prepared.set(symbol,pending);}
      return pending;
    };
    for(const candidate of eligible.slice(0,8))prepare(candidate.config.symbol);
    try{
      const due=candidates;
      diagnostics.log('info','SCHEDULE_DISPATCH',{environment:this.gateway.environment,count:due.length,queueWaitMs:this.now()-queuedAt});
      const start=async(candidate:Bot)=>{
        if(!this.admitting||entriesPaused(this.store))return;
        let bot=this.store.bot(candidate.id);if(!ready(bot))return;
        let stage='espera del motor';
        const validatingAt=this.now();
        const validationUntil=performance.now()+25_000;
        const remainingValidation=()=>{const remaining=validationUntil-performance.now();if(remaining<=0)throw new ReadBudgetError();return remaining;};
        if(this.now()-Date.parse(bot.scheduledAt!)>START_GRACE_MS){
          bot.status='SCHEDULE_MISSED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();
          bot.error=`Inicio omitido: pasó más de un minuto de la hora programada (${Math.round((this.now()-Date.parse(bot.scheduledAt!))/1000)} segundos de atraso). No se envió ninguna orden; reserva liberada.${bot.error?` Último motivo: ${bot.error}`:''}`;
          this.store.save(bot,'SCHEDULE_MISSED');this.disableLoop(bot);return;
        }
        try{
          const inputs=prepare(bot.config.symbol);
          stage='permisos y cuenta';
          access??=read('permissions-and-account',undefined,()=>checkSpotAccess(this.gateway));
          const permission=await withReadBudget(remainingValidation(),()=>access!);if(!permission.ok)throw permission.error;
          const account=permission.value;
          stage='filtros y precio de la moneda';
          const [detail,quote]=await withReadBudget(remainingValidation(),()=>inputs);if(!detail.ok)throw detail.error;if(!quote.ok)throw quote.error;
          const info=detail.value;
          if(!info)throw new Error('Símbolo no disponible al iniciar');
          const errors=configMarketErrors(bot.config,info);if(errors.length)throw new Error(errors.join('; '));
          // The lock or another validation may have delayed this robot after its quote.
          if(this.now()-quote.at>5_000)stage='actualización del precio tras la espera';
          let current=this.now()-quote.at>5_000?await withReadBudget(Math.min(8_000,remainingValidation(),Math.max(1,Date.parse(bot.scheduledAt!)+START_GRACE_MS-this.now())),()=>this.gateway.ticker(info.symbol)):quote.value;
          let opening:string|undefined;
          if((!bot.config.loop&&bot.config.startDelaySeconds!==undefined&&!bot.config.pursuitOnly)||(!bot.config.loop&&!!bot.config.pullback)||(bot.config.loop&&(bot.config.loopStopRisePercent!==undefined||bot.config.nearLow))){
            stage='open del segundo programado';const key=bot.config.symbol+'|'+bot.scheduledAt;
            let pending=openings.get(key);if(!pending){pending=this.gateway.openingPrice?this.gateway.openingPrice(bot.config.symbol,Date.parse(bot.scheduledAt!)):Promise.resolve(quote.value);openings.set(key,pending);}
            opening=await withReadBudget(remainingValidation(),()=>pending!);
          }
          const quotedAt=this.now();
          if(!this.admitting||entriesPaused(this.store))return;
          await this.exclusiveBot(bot.id,async()=>{
          if(this.store.trackingRemoved(bot.id))return;
          bot=this.store.bot(bot.id);if(!ready(bot))return;if(this.retireLegacyNearLow(bot))return;
          if(!this.admitting||entriesPaused(this.store))return;
          if(hasCapitalFallback(bot.config))stage='saldo disponible antes del envío';
          const freshAccount=hasCapitalFallback(bot.config)
            ?await withReadBudget(remainingValidation(),()=>this.gateway.account()):account;
          const target=accountEntryBudget(bot.config,freshAccount);
          if(this.now()-quotedAt>5_000){
            stage='precio actualizado al obtener turno';
            current=await withReadBudget(Math.min(8_000,remainingValidation(),Math.max(1,Date.parse(bot.scheduledAt!)+START_GRACE_MS-this.now())),()=>this.gateway.ticker(info.symbol));
          }
          const params=entryParams(initialEntryConfig(bot.config),info,current,target.toFixed());
          if(this.now()-Date.parse(bot.scheduledAt!)>START_GRACE_MS)throw new Error(`La validación demoró más de un minuto; no se envió la entrada. Última etapa: ${stage}`);
          bot.capitalReserved=target.toFixed();bot.config={...bot.config,reservePercent:0};
          bot.strategyOpenPrice=opening??current;bot.entryStrategy='main';bot.entryReferencePrice=current;bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();
          if(this.store.bot(bot.id).userStopRequested){this.requestStop(bot.id);return;}
          bot.error=undefined;bot.scheduledRetryAt=undefined;bot.scheduledRetryCount=undefined;
          if(bot.config.loop){bot.loopSessionStartPrice??=opening??current;if(this.checkLoopRise(bot,current)){this.stopBeforeBuy(bot,'SCHEDULED_LOOP_SESSION_RISE_STOPPED',loopRiseMessage(bot));return;}}
          if(!this.admitting||entriesPaused(this.store))return;
          if(bot.config.loop&&bot.presetId&&!this.store.presets().some(p=>p.id===bot.presetId&&p.environment===bot.environment&&p.loopEnabled))throw new Error('El loop fue detenido durante la validación programada; no se enviará otra compra');
          if(!bot.config.loop&&!bot.config.pursuitOnly&&bot.config.startDelaySeconds!==undefined&&opening!==undefined){this.beginDelayedStart(bot,opening,bot.scheduledAt!);await this.waitForStart(bot);return;}
          if(bot.config.pursuitOnly||bot.config.loopActivationDropPercent!==undefined||bot.config.loop&&bot.config.nearLow){bot.cancellationReferencePrice=current;bot.status='WAITING_DROP';bot.startedAt=new Date(this.now()).toISOString();bot.generalStartedAt=bot.startedAt;bot.entryAttemptStartedAt=bot.startedAt;bot.dropReferencePrice=current;if(bot.config.loop&&bot.config.nearLow)bot.nearLowState={startedAt:bot.scheduledAt!};this.store.save(bot,bot.config.pursuitOnly?'SCHEDULED_PURSUIT_ONLY_WAITING_DROP':'SCHEDULED_LOOP_WAITING_ACTIVATION_DROP');if(bot.config.loop&&bot.config.nearLow)await this.waitForDrop(bot);return;}
          // Persist each distinct BUY intent before sending. Lost replies are reconciled, never replayed.
          const validationMs=this.now()-validatingAt;
          diagnostics.log('info','SCHEDULE_READY',{environment:this.gateway.environment,botId:bot.id,presetId:bot.presetId,executionId:bot.id,symbol:bot.config.symbol,phase:'validation',validationMs,durationMs:validationMs,queueWaitMs:validatingAt-queuedAt,lateMs:this.now()-Date.parse(bot.scheduledAt!),nextCheckAt:nextCheckAt(this.now())});
          if(entriesPaused(this.store))return;
          try{this.assertTradingLimit(target,bot.id);}catch(error){this.stopForTradingLimit(bot,error);return;}
          bot.entryParams={...params,newClientOrderId:bot.entryClientId};bot.entrySubmitted=true;this.seedWeakness(bot);bot.status='CREATING';bot.startedAt=new Date(this.now()).toISOString();bot.generalStartedAt=bot.startedAt;bot.cancellationReferencePrice=current;bot.entryAttemptStartedAt=bot.startedAt;this.store.save(bot,'SCHEDULED_ENTRY_SENT');needsReconcile=true;
          stage='envío de la entrada';
          const sendStarted=this.now();
          try{
            bot.entryOrder=await this.gateway.place(bot.entryParams);this.verify(bot,bot.entryOrder,'BUY');this.store.order(bot.environment,bot.entryOrder,this.botProfileKey(bot));this.recordLoopPurchase(bot,bot.entryOrder);bot.entryConfirmedAt=new Date(this.now()).toISOString();bot.status='ENTRY_PENDING';this.store.save(bot,'ENTRY_ACCEPTED');
            const sentAt=this.now();this.entryTiming(bot,'send',{durationMs:Math.max(0,sentAt-sendStarted),orderId:bot.entryOrder.orderId,nextCheckAt:nextCheckAt(sentAt)});
            if(bot.entryOrder.status==='FILLED'||bot.userStopRequested){try{await this.reconcileBot(bot);this.entryTiming(bot,'confirmation',{durationMs:Math.max(0,this.now()-sentAt),status:bot.status,nextCheckAt:nextCheckAt(this.now())});}catch(error){this.reconciliationFailure(bot,error);}}
          }catch(error){this.failEntry(bot,error,'SCHEDULE_START_ERROR','Inicio programado: ');return;}
          // A confirmed purchase is protected without waiting for other robots' reads or POSTs.
          });
        }catch(e){
          diagnostics.log('warn','SCHEDULE_START_FAILED',{environment:this.gateway.environment,botId:bot.id,presetId:bot.presetId,executionId:bot.id,symbol:bot.config.symbol,stage,phase:'validation',durationMs:this.now()-validatingAt,validationMs:this.now()-validatingAt,lateMs:this.now()-Date.parse(bot.scheduledAt!),entrySubmitted:bot.entrySubmitted,nextCheckAt:nextCheckAt(this.now())},e);
          if(isEntryPauseError(e)||entriesPaused(this.store)){
            diagnostics.log('info','SCHEDULE_ENTRY_PAUSED',{environment:this.gateway.environment,botId:bot.id,presetId:bot.presetId,symbol:bot.config.symbol,phase:'validation'});
            return;
          }
          if(!bot.entrySubmitted&&this.now()-Date.parse(bot.scheduledAt!)>START_GRACE_MS){bot.status='SCHEDULE_MISSED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=`Inicio omitido: la validación superó el minuto de tolerancia. No se envió ninguna orden; reserva liberada. Motivo: ${this.message(e)}`;this.store.save(bot,'SCHEDULE_MISSED');this.disableLoop(bot);}
          else if(!bot.entrySubmitted&&isTransientError(e)){
            bot.scheduledRetryCount=(bot.scheduledRetryCount??0)+1;
            bot.scheduledRetryAt=new Date(Math.min(this.now()+retryDelay(bot.scheduledRetryCount),Date.parse(bot.scheduledAt!)+START_GRACE_MS)).toISOString();
            bot.error=`Inicio programado: ${this.message(e)}. Se reintentará antes del límite de un minuto; no se envió ninguna orden.`;
            this.store.save(bot,'SCHEDULE_START_RETRY');
          }else this.failEntry(bot,e,'SCHEDULE_START_ERROR','Inicio programado: ');
        }
      };
      // Bound request concurrency without making every start wait for preceding order monitoring.
      let next=0;
      await Promise.all(Array.from({length:Math.min(8,due.length)},async()=>{while(next<due.length)await start(due[next++]);}));
    }finally{this.scheduleRunning=false;}
    if(needsReconcile&&this.timer)queueMicrotask(()=>{void this.reconcile();});
  }
  private verify(bot:Bot,order:Order,side:'BUY'|'SELL'){
    const typeAllowed=side==='SELL'&&bot.externalExit?['STOP_LOSS','STOP_LOSS_LIMIT'].includes(order.type):order.type==='STOP_LOSS'||side==='SELL'&&!!bot.config.stopProtection&&bot.exitParams?.type==='MARKET'&&order.type==='MARKET';
    if(order.symbol!==bot.config.symbol||order.side!==side||!typeAllowed||order.clientOrderId!==(side==='BUY'?bot.entryClientId:bot.exitClientId)||side==='SELL'&&bot.externalExit&&bot.exitOrder&&order.orderId!==bot.exitOrder.orderId)throw new Error('La orden reconciliada no coincide con el robot; requiere revisión manual');
  }
  private message(e:unknown){return e instanceof Error?e.message:'Error inesperado';}
  private failEntry(bot:Bot,e:unknown,kind:string,prefix=''){diagnostics.log('error',kind,{botId:bot.id,presetId:bot.presetId,environment:bot.environment,symbol:bot.config.symbol,status:bot.status,entrySubmitted:bot.entrySubmitted,clientOrderId:bot.entryClientId},e);
    if(e instanceof BinanceError)bot.entryFailureCode=e.code;
    if(bot.entryStrategy==='pullback'&&!bot.entryOrder&&!bot.buyCost&&!bot.exitSubmitted&&e instanceof BinanceError&&!e.ambiguous&&[-1021,-1022,-2014,-2015,-1013,-1100,-1101,-1102,-1111,-1121,-2010].includes(e.code)){
      bot.pullbackState!.invalidated=true;bot.pullbackState!.reason=`Pullback rechazado sin compra: ${this.message(e)}`;
      bot.entrySubmitted=false;bot.entryParams=undefined;bot.mainEntryCancelled=true;
      if(bot.config.pursuit&&!bot.pursuitUsed&&!bot.pursuitFailed){bot.status='WAITING_SIGNAL';bot.error=bot.pullbackState!.reason;this.store.save(bot,'PULLBACK_REJECTED_WAITING_DEEP');return;}
    }
    if(!bot.entryOrder&&!bot.buyCost&&!bot.exitSubmitted&&e instanceof BinanceError&&!e.ambiguous&&[-1021,-1022,-2014,-2015,-1013,-1100,-1101,-1102,-1111,-1121].includes(e.code)){bot.entrySubmitted=false;bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=`${prefix}Entrada rechazada: ${this.message(e)}. No se creó una compra.`;this.store.save(bot,'ENTRY_REJECTED_BEFORE_ACCEPTANCE');this.disableLoop(bot);this.recordTelegramCancellation(bot,bot.error);return;}
    if(!bot.entryOrder&&!bot.buyCost&&!bot.exitSubmitted&&e instanceof BinanceError&&e.code===-2010&&!e.ambiguous){bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=`${prefix}Cancelado por Binance: saldo disponible insuficiente o la cuenta rechazó la compra.`;this.store.save(bot,'ENTRY_CANCELLED_INSUFFICIENT_FUNDS');this.disableLoop(bot);this.recordTelegramCancellation(bot,bot.error);return;}
    bot.status='ERROR';bot.error=`${prefix}${this.message(e)}`;this.store.save(bot,kind);
  }
  private async queryEntry(bot:Bot){
    // FILLED is final. Re-reading a confirmed purchase must not delay its pending protection.
    if(bot.entryOrder?.status==='FILLED'&&bot.entryConfirmedAt)return bot.entryOrder;
    const id=bot.entryClientId;
    const reported=()=>bot.entrySubmitted?this.store.buyReport(bot.environment,id,this.botProfileKey(bot)):undefined;
    try{
      let order=reported();
      if(!order){
        const wakeup=new Promise<Order>(resolve=>this.awaitingBuyReports.set(id,resolve));
        const rest=this.gateway.order(bot.config.symbol,id,bot.entryOrder?.orderId,bot.entryAttemptStartedAt);
        order=await Promise.race([rest,wakeup]);
      }
      const latest=reported()??order;
      if(latest){bot.entryMissingConfirmation=undefined;bot.entryConfirmedAt=new Date(this.now()).toISOString();}
      return latest;
    }catch(e){bot.entryMissingConfirmation=undefined;this.store.save(bot);throw e;}
    finally{this.awaitingBuyReports.delete(id);}
  }
  private async settleMissingEntry(bot:Bot){
    const stopping=bot.userStopRequested||bot.generalCancelRequested||bot.loopRiseStopped||bot.marketStrategyState?.cancelRequestedAt!==undefined;
    if(!stopping)return false;
    bot.status=bot.buyCost?'EXIT_CREATING':'ERROR';bot.error='Detención pendiente: se está comprobando la entrada en Binance. No se enviarán nuevas compras.';this.store.save(bot);
    if(bot.entryOrder||bot.buyQty||bot.buyCost||bot.exitSubmitted||bot.exitOrder)return false;
    const now=this.now(),sentAt=bot.entryAttemptStartedAt??bot.startedAt;
    if(!sentAt||now-Date.parse(sentAt)<60_000||!this.gateway.confirmEntryAbsent)return false;
    const previous=bot.entryMissingConfirmation;
    if(previous&&now-previous.last<10_000)return false;
    try{
      if(!await this.gateway.confirmEntryAbsent(bot.config.symbol,bot.entryClientId,sentAt)){bot.entryMissingConfirmation=undefined;this.store.save(bot);return false;}
    }catch(e){bot.entryMissingConfirmation=undefined;this.store.save(bot);throw e;}
    bot.entryMissingConfirmation={since:previous?.since??now,last:now,count:(previous?.count??0)+1};
    if(bot.entryMissingConfirmation.count>=3&&now-bot.entryMissingConfirmation.since>=30_000){
      bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(now).toISOString();bot.error=undefined;bot.pursuitCancelRequested=false;
      this.disableLoop(bot);this.store.save(bot,'USER_STOP_ENTRY_CONFIRMED_ABSENT');return true;
    }
    bot.status='ERROR';bot.error='Detención en verificación: Binance no encuentra la entrada ni en el historial. Se confirmará automáticamente; no se enviarán nuevas compras.';
    this.store.save(bot,'USER_STOP_ENTRY_ABSENCE_CHECK');return false;
  }
  private async observeEntry(bot:Bot,order?:Order,observed?:string){
    // Only fresh readings may trigger drop cancellation; ticker failures are surfaced separately.
    try{
      const shared=this.protectionQuotes.get(bot.config.symbol);
      const proximityOnly=bot.config.loop&&bot.config.nearLow&&!hasEntryStrategyFeatures(bot.config,false)&&!bot.config.loopStopRisePercent;
      const current=observed??(shared&&this.now()-shared.at<=1500?shared.price:proximityOnly?undefined:await this.gateway.ticker(bot.config.symbol));
      if(!current)return;
      bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();bot.entryMarketError=undefined;
      if(order&&typeof order.trailingTime==='number'&&order.trailingTime>0){
        if(!bot.entryTrackingAt){
          bot.entryTrackingAt=new Date(order.trailingTime).toISOString();
          let reference:string|undefined;
          if(!proximityOnly)try{reference=await this.gateway.trackingReference?.(bot.config.symbol,order.trailingTime);}catch{/* Fall back to an explicitly sampled reference. */}
          bot.entryTrackingPrice=reference??current;bot.entryTrackingPriceSource=reference?'trade':'sample';
          bot.entryObservedLow=bot.entryTrackingPrice;bot.entryObservedHigh=bot.entryTrackingPrice;
        }
        bot.entryObservedLow=Decimal.min(bot.entryObservedLow??current,current).toFixed();
        bot.entryObservedHigh=Decimal.max(bot.entryObservedHigh??current,current).toFixed();
      }
    }catch(e){diagnostics.log('warn','ROBOT_PRICE_ERROR',{botId:bot.id,symbol:bot.config.symbol,environment:bot.environment},e);bot.entryMarketError=`Precio no actualizado: ${this.message(e)}`;}
    this.store.save(bot);
  }
  private reconciliationPriority(bot:Bot){
    if(!bot.tradingDisabled&&(bot.buyCost||bot.entryOrder?.status==='FILLED'||bot.status==='EXIT_CREATING'))return 0;
    if(this.priorities.has(bot.entryClientId)||this.priorities.has(bot.exitClientId))return 1;
    return bot.tradingDisabled?3:2;
  }
  private reconciliationFailure(bot:Bot,error:unknown){
    diagnostics.log('error','ROBOT_ERROR',{botId:bot.id,presetId:bot.presetId,environment:bot.environment,symbol:bot.config.symbol,status:bot.status,entrySubmitted:bot.entrySubmitted,entryStatus:bot.entryOrder?.status,exitSubmitted:bot.exitSubmitted,exitStatus:bot.exitOrder?.status,userStopRequested:bot.userStopRequested},error);
    const needsExit=!bot.tradingDisabled&&(!!bot.buyCost||!!bot.entryOrder&&terminal.has(bot.entryOrder.status)&&D(bot.entryOrder.executedQty).gt(0));
    if(bot.status==='WAITING_DROP'&&bot.config.nearLow&&!bot.entrySubmitted&&isTransientError(error)){
      bot.nearLowState??={startedAt:new Date(this.now()).toISOString()};
      bot.nearLowState.readRetry=true;
      bot.error='No se pudo completar una lectura de Binance para la cercanía al mínimo. Se volverá a intentar antes de enviar la compra.';
      this.store.save(bot,'NEAR_LOW_READ_RETRY');
      return;
    }
    if(!needsExit&&bot.entrySubmitted&&bot.entryOrder&&['NEW','PARTIALLY_FILLED'].includes(bot.entryOrder.status)&&
        isTransientError(error)&&!(error instanceof BinanceError&&error.ambiguous)){
      bot.status=bot.entryOrder.status==='NEW'?'ENTRY_PENDING':'ENTRY_PARTIALLY_FILLED';
      bot.error=undefined;
      bot.orderReadRetry='No se pudo actualizar el estado de la compra en Binance. Se volverá a consultar la misma orden automáticamente.';
      this.store.save(bot,'ENTRY_ORDER_READ_RETRY');
      return;
    }
    bot.error=needsExit?`POSICIÓN SIN PROTECCIÓN CONFIRMADA: ${this.message(error)}`:this.message(error);
    if(!bot.tradingDisabled&&!['WAITING_DROP','WAITING_START','WAITING_SIGNAL'].includes(bot.status))bot.status=needsExit?'EXIT_CREATING':'ERROR';
    this.store.save(bot,'RECONCILIATION_ERROR');
  }
  async reconcile(clientId?:string){
    if(clientId)this.priorities.add(clientId);
    if(clientId&&this.reconciling){
      const affected=this.liveBots().find(bot=>bot.entryClientId===clientId||bot.exitClientId===clientId);
      if(affected&&!this.eventChecks.has(affected.id)){
        // This pass already delegates this robot to its independent event lane.
        // Do not query it again before monitoring the remaining ordinary robots.
        this.eventCovered?.add(affected.id);
        this.priorities.delete(affected.entryClientId);this.priorities.delete(affected.exitClientId);
        const work=this.exclusiveBot(affected.id,async()=>{
          if(this.store.trackingRemoved(affected.id))return;const bot=this.store.bot(affected.id);if(finalBot.has(bot.status))return;
          try{await this.reconcileBot(bot);}catch(error){this.reconciliationFailure(bot,error);}
        });
        this.eventChecks.set(affected.id,work);
        void work.catch(error=>diagnostics.log('error','EVENT_RECONCILIATION_ERROR',{botId:affected.id},error)).finally(()=>this.eventChecks.delete(affected.id));
      }
      return;
    }
    if(this.reconciling){this.rerun=true;return;}
    this.reconciling=true;
    const reconcileStarted=this.now();
    const eventCovered=new Set<string>();this.eventCovered=eventCovered;
    try{
      const bots=this.liveBots().filter(isActiveRun);
      // Re-evaluate between robots so stream events arriving during a slow read are not lost.
      while(bots.length){
        bots.sort((a,b)=>this.reconciliationPriority(a)-this.reconciliationPriority(b));
        const candidate=bots.shift()!;
        if(eventCovered.has(candidate.id))continue;
        this.priorities.delete(candidate.entryClientId);this.priorities.delete(candidate.exitClientId);
        await this.exclusiveBot(candidate.id,async()=>{
          if(this.store.trackingRemoved(candidate.id))return;
          const bot=this.store.bot(candidate.id);if(finalBot.has(bot.status))return;
          try{await this.reconcileBot(bot);}catch(error){this.reconciliationFailure(bot,error);}
        });
      }
      // Drop events for unknown/finalized orders, retaining events received after a bot was checked.
      const activeIds=new Set(this.liveBots().flatMap(bot=>[bot.entryClientId,bot.exitClientId]));
      for(const id of this.priorities)if(!activeIds.has(id))this.priorities.delete(id);
      // Order reconciliation needs no wallet-wide heartbeat. The display refreshes USDT separately.
      this.error=undefined;this.lastReconcileOk=true;this.lastReconcileError=undefined;
    }catch(error){diagnostics.log('error','ENGINE_ERROR',{environment:this.gateway.environment},error);this.error=this.message(error);this.lastReconcileOk=false;this.lastReconcileError=this.message(error);}
    finally{
      this.lastReconcileAt=new Date(this.now()).toISOString();this.lastReconcileDurationMs=Math.max(0,this.now()-reconcileStarted);
      this.eventCovered=undefined;this.reconciling=false;if(this.rerun){this.rerun=false;queueMicrotask(()=>{void this.reconcile();});}
    }
  }
  private async reconcileBot(bot:Bot){
    if(this.cancelExpiredStart(bot))return;
    if(this.retireLegacyNearLow(bot))return;
    const latest=this.store.bot(bot.id);if(latest.userStopRequested)bot.userStopRequested=true;if(latest.generalCancelRequested)bot.generalCancelRequested=true;if(latest.loopRiseStopped){bot.loopRiseStopped=true;bot.loopRiseStoppedAt=latest.loopRiseStoppedAt;}
    if(bot.config.marketStrategy){await this.reconcileStrategy(bot);return;}
    if(bot.config.loop&&bot.entrySubmitted&&bot.entryCancelReason==='loop-timeout'){bot.pursuitCancelRequested=false;bot.entryCancelReason=undefined;this.store.save(bot,'LEGACY_ENTRY_TIMEOUT_DISABLED');}
    if(bot.status==='WAITING_DROP'&&bot.config.loop&&bot.config.nearLow&&!bot.entrySubmitted){await this.waitForDrop(bot);return;}
    let strategyQuote:string|undefined,priceReadFailed=false;
    const hasPriceStrategies=hasEntryStrategyFeatures(bot.config,false);
    if((bot.routeTransition||!bot.entrySubmitted&&hasPriceStrategies)&&!bot.tradingDisabled&&bot.status!=='SCHEDULED'){const result=await this.manageEntryStrategies(bot);if(result.handled)return;strategyQuote=result.price;priceReadFailed=!!result.priceReadFailed;}
    if(bot.status==='WAITING_START'){await this.waitForStart(bot,strategyQuote);return;}
    if(bot.status==='WAITING_DROP'){await this.waitForDrop(bot);return;}
    if(bot.status==='SCHEDULED')return;
    if(this.generalDeadlineDue(bot)&&!bot.generalCancelRequested){bot.generalCancelRequested=true;this.disableLoop(bot);this.store.save(bot,'GENERAL_CANCELLATION_REQUESTED');}
    if(bot.entryOrder)this.recordLoopPurchase(bot,bot.entryOrder);
    if(bot.tradingDisabled){if(bot.exitOrder||bot.stopProtection?.pending)await this.monitorExit(bot);return;}
    let entry=await this.queryEntry(bot);
    bot.orderReadRetry=undefined;
    if(!entry){
      if(!bot.entrySubmitted&&(bot.userStopRequested||bot.generalCancelRequested||bot.loopRiseStopped)){bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();this.store.save(bot,'UNSENT_ENTRY_CANCELLED');return;}
      if(bot.entrySubmitted&&(bot.userStopRequested||bot.generalCancelRequested||bot.loopRiseStopped)){await this.settleMissingEntry(bot);return;}
      if(bot.entrySubmitted){bot.status='ERROR';bot.error='Entrada enviada sin confirmación. No se reenviará: revisa Binance y los eventos.';this.store.save(bot);}
      else if(bot.entryParams){
        if(!this.recoverableEntry(bot))return;
        if(bot.config.loopStopRisePercent){
          const current=await withReadBudget(8_000,()=>this.gateway.ticker(bot.config.symbol));
          if(!this.recoverableEntry(bot))return;
          if(this.checkLoopRise(bot,current)){
            this.stopBeforeBuy(bot,'UNSENT_LOOP_SESSION_RISE_STOPPED',loopRiseMessage(bot));
            return;
          }
        }
        if(hasCapitalFallback(bot.config)){
          const [account,info]=await withReadBudget(25_000,()=>Promise.all([checkSpotAccess(this.gateway),this.symbolInfo(bot.config.symbol)]));
          if(!this.recoverableEntry(bot))return;
          if(!info||!bot.entryReferencePrice)throw new Error('No se pudo validar el monto de la entrada pendiente');
          const target=accountEntryBudget(bot.config,account);
          const config=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');
          const stopPrice=bot.entryParams.stopPrice;
          const replayConfig:BotConfig={...config,activationMode:stopPrice?'price':'none',activationValue:stopPrice?Number(stopPrice):0};
          const {quantity}=entryParams(replayConfig,info,bot.entryReferencePrice,target.toFixed());
          bot.entryParams={...bot.entryParams,quantity};
          bot.capitalReserved=target.toFixed();
        }
        // Recheck durable state after the last read, then persist intent before sending.
        if(!this.recoverableEntry(bot))return;
        if(!this.admitting||entriesPaused(this.store))return;
        try{this.assertTradingLimit(bot.capitalReserved,bot.id);}catch(error){this.stopForTradingLimit(bot,error);return;}
        bot.startedAt??=new Date(this.now()).toISOString();bot.entryAttemptStartedAt??=bot.startedAt;bot.entrySubmitted=true;this.seedWeakness(bot);this.store.save(bot,'ENTRY_SENT_AFTER_RESTART');
        bot.entryOrder=await this.gateway.place(bot.entryParams);this.verify(bot,bot.entryOrder,'BUY');bot.status='ENTRY_PENDING';this.store.save(bot,'ENTRY_ACCEPTED');
      }
      return;
    }
    this.verify(bot,entry,'BUY');bot.entryOrder=entry;this.store.order(bot.environment,entry,this.botProfileKey(bot));this.recordLoopPurchase(bot,entry);
    if(this.store.bot(bot.id).userStopRequested)bot.userStopRequested=true;
    if(bot.userStopRequested||bot.generalCancelRequested||bot.loopRiseStopped){await this.settleUserStop(bot,entry);return;}
    // Resolve the native order before consulting market data for optional entry guards.
    if(!terminal.has(entry.status)&&bot.entrySubmitted&&hasPriceStrategies){
      const result=await this.manageEntryStrategies(bot);
      if(result.handled)return;
      if(bot.loopRiseStopped){await this.settleUserStop(bot,entry);return;}
      strategyQuote=result.price;priceReadFailed=!!result.priceReadFailed;
    }
    if(bot.pursuitCancelRequested&&terminal.has(entry.status)&&D(entry.executedQty).gt(0)){bot.pursuitCancelRequested=false;bot.status='ENTRY_FILLED';this.store.save(bot,'POLICY_CANCEL_PURCHASE_CONFIRMED');await this.protect(bot);return;}
    if(!terminal.has(entry.status)&&!priceReadFailed)await this.observeEntry(bot,entry,strategyQuote);
    if(entry.status==='PARTIALLY_FILLED'){bot.pursuitCancelRequested=false;bot.entryCancelReason=undefined;}
    if((bot.pursuitCancelRequested||openCancellationReason(bot,'touch')||isDropCancellationDue(bot))&&D(entry.executedQty).isZero()&&(entry.status==='NEW'||(entry.status==='CANCELED'&&bot.pursuitCancelRequested))){
      bot.pursuitCancelRequested=true;bot.entryCancelReason??=isDropCancellationDue(bot)?'drop':openCancellationReason(bot,'touch')??'drop';this.store.save(bot,'ENTRY_POLICY_CANCEL_REQUESTED');
      if(entry.status!=='CANCELED'){
        try{await this.gateway.cancel(bot.config.symbol,bot.entryClientId);}catch{/* Query the exchange to resolve cancellation/fill races and lost replies. */}
        entry=await this.gateway.order(bot.config.symbol,bot.entryClientId,bot.entryOrder?.orderId,bot.entryAttemptStartedAt);
        if(!entry)throw new Error('Persecución: cancelación sin confirmar; no se enviará la segunda entrada');
        this.verify(bot,entry,'BUY');bot.entryOrder=entry;this.store.order(bot.environment,entry,this.botProfileKey(bot));this.recordLoopPurchase(bot,entry);
      }
      if(entry.status==='CANCELED'&&D(entry.executedQty).isZero()){
        if(bot.config.pursuit&&!bot.pursuitUsed&&bot.entryCancelReason==='drop'&&!this.generalDeadlineDue(bot)){await this.startPursuit(bot);return;}
        if((bot.config.pursuit&&!bot.pursuitUsed||bot.config.pullback&&!bot.pullbackState?.invalidated&&!bot.pullbackState?.attempted)&&['rise','open-drop'].includes(bot.entryCancelReason??'')&&!this.generalDeadlineDue(bot)){this.cancelMainEntry(bot,bot.entryCancelReason as 'rise'|'open-drop');return;}
        const restart=bot.config.loop&&!bot.userStopRequested&&!bot.generalCancelRequested&&['drop','loop-timeout'].includes(bot.entryCancelReason??'');
        bot.status=restart?'ATTEMPT_RESTARTED':'CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=restart?undefined:bot.entryCancelReason==='open-drop'?`Compra principal cancelada por caída de ${bot.config.cancelOpenDropPercent}% desde el open.`:bot.entryCancelReason==='rise'?`Entrada cancelada por subida fuerte de ${bot.config.cancelRisePercent}% desde el open.`:bot.entryCancelReason==='drop'?`Entrada cancelada por caída de ${bot.config.cancelDropPercent}% desde el precio inicial.`:bot.entryCancelReason==='loop-timeout'?`Entrada cancelada al completar ${bot.config.loopEntryTimeoutSeconds!/60} minutos sin compra.`:'Entrada cancelada por plazo general agotado.';this.store.save(bot,restart?'LOOP_ENTRY_ATTEMPT_RESTARTED':'ENTRY_CANCELLED_BY_POLICY');
        if(bot.config.loop&&bot.presetId&&bot.entryCancelReason!=='deadline'&&!this.generalDeadlineDue(bot))queueMicrotask(()=>{void this.restartLoop(bot.presetId!);});else this.disableLoop(bot);return;
      }
      if(terminal.has(entry.status)&&D(entry.executedQty).gt(0)){bot.pursuitCancelRequested=false;bot.status='ENTRY_FILLED';this.store.save(bot,'DROP_CANCEL_PURCHASE_CONFIRMED');await this.protect(bot);return;}
    }
    if(entry.status==='FILLED'){
      bot.status='ENTRY_FILLED';this.store.save(bot);
      await this.protect(bot);
      if(bot.tradingDisabled)await this.monitorExit(bot);
    }else if(entry.status==='PARTIALLY_FILLED'){bot.status='ENTRY_PARTIALLY_FILLED';bot.error=undefined;this.store.save(bot,'ENTRY_PARTIAL');}
    else if(terminal.has(entry.status)){
      if(bot.entryStrategy==='pullback'&&D(entry.executedQty).isZero()){
        bot.pullbackState!.invalidated=true;bot.pullbackState!.reason=`Pullback terminado sin compra (${entry.status})`;
        bot.routeTransition={reason:bot.pullbackState!.reason};this.store.save(bot,'PULLBACK_TERMINAL_WITHOUT_BUY');await this.transitionEntry(bot);return;
      }
      if(D(entry.executedQty).gt(0)){
        this.disableLoop(bot);
        bot.status='ENTRY_FILLED';bot.error=undefined;this.store.save(bot,'EXTERNAL_ENTRY_PARTIAL_CONFIRMED');
        await this.protect(bot);
        if(bot.tradingDisabled)await this.monitorExit(bot);
        return;
      }
      else {bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=['REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(entry.status)?`Entrada ${entry.status} por Binance. Es posible que el saldo disponible fuera insuficiente cuando se activó la compra.`:undefined;this.disableLoop(bot);}
      this.store.save(bot,'ENTRY_TERMINATED');
    }else {bot.status='ENTRY_PENDING';bot.error=undefined;this.store.save(bot);}
  }
  private beginDelayedStart(bot:Bot,opening:string,startedAt:string,generalStartedAt=startedAt){
    bot.openingPrice=opening;bot.cancellationReferencePrice=opening;bot.dropReferencePrice=opening;bot.entryReferencePrice=opening;
    bot.startedAt=startedAt;bot.generalStartedAt=generalStartedAt;bot.entrySendAfter=new Date(Date.parse(startedAt)+(bot.config.nearLow?0:bot.config.startDelaySeconds??0)*1000).toISOString();
    if(bot.config.nearLow)bot.nearLowState??={startedAt};
    bot.status='WAITING_START';bot.entryParams=undefined;this.store.save(bot,'START_DELAY_ARMED');
    this.entryTiming(bot,'wait',{waitMs:Math.max(0,Date.parse(bot.entrySendAfter)-this.now()),nextCheckAt:bot.entrySendAfter});
  }
  private seedWeakness(bot:Bot){
    const config=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');
    if((config.weaknessPercent||config.activationTimeoutSeconds)&&!bot.entryParams?.stopPrice&&bot.entryCurrentPrice){bot.weaknessActivationPrice=bot.entryCurrentPrice;bot.weaknessActivatedAt=new Date(this.now()).toISOString();}
  }
  private weaknessDue(bot:Bot,current:string){
    if(!bot.entrySubmitted)return false;
    const config=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');if(!config.weaknessPercent&&!config.activationTimeoutSeconds)return false;
    if(!bot.weaknessActivationPrice){
      const target=bot.entryParams?.stopPrice??bot.entryOrder?.stopPrice;
      if(bot.entryTrackingPrice||(bot.entryOrder?.trailingTime??-1)>0||!target||D(current).gte(target)){
        bot.weaknessActivationPrice=bot.entryTrackingPrice??current;bot.weaknessActivatedAt=bot.entryTrackingAt??new Date(this.now()).toISOString();
      }
    }
    return !!config.weaknessPercent&&!!bot.weaknessActivationPrice&&D(current).mul(100).lte(D(bot.weaknessActivationPrice).mul(D(100).sub(config.weaknessPercent)));
  }
  private activationTimeoutDue(bot:Bot){return isActivationTimeoutDue(bot,this.now());}
  private async expireActivatedEntry(bot:Bot){
    const reason='Tiempo sin compra agotado desde la activación del Trailing BUY';
    if(bot.entryStrategy==='pullback'){bot.pullbackState!.invalidated=true;bot.pullbackState!.reason=reason;}
    else if(bot.pursuitUsed||bot.entryStrategy==='pursuit')bot.pursuitFailed=true;
    else bot.mainEntryCancelled=true;
    bot.routeTransition={reason};this.store.save(bot,'ENTRY_ACTIVATION_TIMEOUT');await this.transitionEntry(bot);
  }
  private async manageEntryStrategies(bot:Bot):Promise<{handled:boolean;price?:string;priceReadFailed?:boolean}>{
    if(this.retireLegacyNearLow(bot))return {handled:true};
    if(bot.userStopRequested||bot.generalCancelRequested||this.generalDeadlineDue(bot)||bot.entryOrder?.status==='FILLED'||bot.buyCost)return {handled:false};
    if(bot.routeTransition){await this.transitionEntry(bot);return {handled:true};}
    // Once the activation clock is known, cancel even if the public quote feed fails.
    if(this.activationTimeoutDue(bot)){await this.expireActivatedEntry(bot);return {handled:true};}
    const deadline=activationDeadline(bot);let current:string;
    try{current=await withReadBudget(Math.min(8_000,Math.max(1,(deadline??Infinity)-this.now())),async()=>bot.config.nearLow?(await this.entryQuote(bot.config.symbol)).price:this.gateway.ticker(bot.config.symbol));}
    catch(error){
      if(this.activationTimeoutDue(bot)){await this.expireActivatedEntry(bot);return {handled:true};}
      if(!bot.entrySubmitted||!isTransientError(error))throw error;
      bot.entryMarketError='Precio no actualizado. Se volverá a consultar automáticamente.';
      this.store.save(bot,'ENTRY_STRATEGY_PRICE_RETRY');
      return {handled:false,priceReadFailed:true};
    }
    if(bot.config.loopStopRisePercent&&this.checkLoopRise(bot,current))return {handled:false,price:current};
    bot.strategyOpenPrice??=bot.openingPrice??bot.dropReferencePrice??bot.cancellationReferencePrice??bot.entryReferencePrice??current;
    bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();bot.entryMarketError=undefined;
    let pullbackReady=false;
    if(bot.config.pullback&&!bot.config.loop){bot.pullbackState??={high:Number(bot.strategyOpenPrice)};pullbackReady=observePullback(bot.config.pullback,Number(bot.strategyOpenPrice),Number(current),bot.pullbackState);}
    const weakness=this.weaknessDue(bot,current);
    if(this.activationTimeoutDue(bot)){await this.expireActivatedEntry(bot);return {handled:true,price:current};}
    const invalidPullback=bot.entrySubmitted&&bot.entryStrategy==='pullback'&&bot.pullbackState?.invalidated;
    this.store.save(bot);
    const filled=!!bot.entryOrder&&D(bot.entryOrder.executedQty).gt(0);
    const deepReady=!bot.config.loop&&!!bot.config.pursuit&&!bot.pursuitUsed&&!bot.pursuitFailed&&D(current).mul(100).lte(D(bot.strategyOpenPrice).mul(D(100).sub(bot.config.cancelDropPercent!)));
    let target:'pursuit'|'pullback'|undefined;
    if(!filled&&deepReady&&bot.entryStrategy!=='pursuit')target='pursuit';
    else if(!filled&&pullbackReady&&(bot.entryStrategy!=='pursuit'||bot.pursuitFailed&&!bot.entrySubmitted)&&bot.entryStrategy!=='pullback')target='pullback';
    if(weakness||invalidPullback||target){
      const reason=weakness?'Pérdida de fuerza desde el precio de activación':invalidPullback?bot.pullbackState?.reason??'Pullback invalidado':target==='pursuit'?'Caída desde apertura alcanzada':'Corrección desde máximo alcanzada';
      if(weakness||invalidPullback){
        if(bot.entryStrategy==='pullback'){bot.pullbackState!.invalidated=true;bot.pullbackState!.reason=reason;}
        else if(bot.pursuitUsed||bot.entryStrategy==='pursuit')bot.pursuitFailed=true;
        else bot.mainEntryCancelled=true;
        // A failed route is not retried. Another independent route may become eligible later.
        if(!deepReady||bot.entryStrategy==='pursuit')target=undefined;else target='pursuit';
      }
      bot.routeTransition={target,reason};this.store.save(bot,'ENTRY_ROUTE_TRANSITION_REQUESTED');await this.transitionEntry(bot);return {handled:true,price:current};
    }
    if(!bot.entrySubmitted&&(bot.status==='WAITING_SIGNAL'||bot.config.pursuitOnly||bot.mainEntryCancelled)){
      const canObserveDeep=!!bot.config.pursuit&&!bot.pursuitUsed&&!bot.pursuitFailed;
      const canObservePullback=!!bot.config.pullback&&!bot.pullbackState?.invalidated&&!bot.pullbackState?.attempted;
      if(!canObserveDeep&&!canObservePullback){this.stopBeforeBuy(bot,'ENTRY_ROUTES_EXHAUSTED','No quedan rutas de entrada habilitadas.');this.disableLoop(bot);}
      else if(!bot.entrySubmitted){bot.status='WAITING_SIGNAL';this.store.save(bot);}
      return {handled:true,price:current};
    }
    return {handled:false,price:current};
  }
  private async transitionEntry(bot:Bot){
    const transition=bot.routeTransition;if(!transition)return;
    if(bot.entrySubmitted){
      let order=await this.queryEntry(bot);
      if(!order){bot.status='ERROR';bot.error='No se pudo confirmar la BUY anterior. No se enviará otra compra.';this.store.save(bot,'ENTRY_TRANSITION_UNCONFIRMED');return;}
      this.verify(bot,order,'BUY');
      if(!terminal.has(order.status)){try{await this.gateway.cancel(bot.config.symbol,bot.entryClientId);}catch{/* Resolve accepted cancellation or simultaneous fills by querying. */}order=await this.gateway.order(bot.config.symbol,bot.entryClientId,order.orderId,bot.entryAttemptStartedAt);}
      if(!order||!terminal.has(order.status)){bot.status='ERROR';bot.error='Cancelación de BUY sin confirmar; no se enviará otra entrada.';this.store.save(bot,'ENTRY_TRANSITION_UNCONFIRMED');return;}
      this.verify(bot,order,'BUY');bot.entryOrder=order;this.store.order(bot.environment,order,this.botProfileKey(bot));
      if(D(order.executedQty).gt(0)){bot.routeTransition=undefined;this.disableLoop(bot);bot.status='ENTRY_FILLED';this.store.save(bot,'ENTRY_TRANSITION_PURCHASE_CONFIRMED');await this.protect(bot);return;}
      bot.entryOrderHistory=[...(bot.entryOrderHistory??[]),order];bot.firstEntryOrder??=order;
      bot.entryOrder=undefined;bot.entrySubmitted=false;bot.entryParams=undefined;bot.entryConfirmedAt=undefined;
    }
    const latest=this.store.bot(bot.id);
    if(latest.userStopRequested||latest.generalCancelRequested||this.generalDeadlineDue(bot)){bot.routeTransition=undefined;bot.userStopRequested=latest.userStopRequested;this.stopBeforeBuy(bot,'ENTRY_TRANSITION_STOPPED');return;}
    bot.mainEntryCancelled=true;bot.weaknessActivationPrice=undefined;bot.weaknessActivatedAt=undefined;
    bot.entryTrackingAt=undefined;bot.entryTrackingPrice=undefined;bot.entryTrackingPriceSource=undefined;bot.entryObservedLow=undefined;bot.entryObservedHigh=undefined;
    bot.status='WAITING_SIGNAL';this.store.save(bot,'ENTRY_PREVIOUS_ROUTE_CONFIRMED_CLOSED');
    if(!transition.target){bot.routeTransition=undefined;const remaining=!!bot.config.pursuit&&!bot.pursuitUsed&&!bot.pursuitFailed||!!bot.config.pullback&&!bot.pullbackState?.invalidated&&!bot.pullbackState?.attempted;if(!remaining){this.stopBeforeBuy(bot,'ENTRY_ROUTES_EXHAUSTED',transition.reason);return;}this.store.save(bot,'ENTRY_ROUTE_RETIRED');return;}
    if(!this.admitting)return;
    if(transition.target==='pursuit'){
      bot.routeTransition=undefined;this.store.save(bot,'PURSUIT_ROUTE_SELECTED');await this.startPursuit(bot);return;
    }
    // The previous order is confirmed closed. A failed read can safely return to
    // observing both routes rather than locking out the deep rebound.
    bot.routeTransition=undefined;this.store.save(bot,'PULLBACK_VALIDATION_STARTED');
    this.activating++;try{
    const {info,current,account}=await withReadBudget(25_000,async()=>{const info=await this.symbolInfo(bot.config.symbol);if(!info)throw new Error('Símbolo no disponible');const account=await checkSpotAccess(this.gateway);const current=await this.gateway.ticker(bot.config.symbol);return {info,current,account};});
    observePullback(bot.config.pullback!,Number(bot.strategyOpenPrice),Number(current),bot.pullbackState!);
    const fresh=this.store.bot(bot.id);
    if(fresh.userStopRequested||fresh.generalCancelRequested||this.generalDeadlineDue(bot)){bot.routeTransition=undefined;bot.userStopRequested=fresh.userStopRequested;this.stopBeforeBuy(bot,'PULLBACK_STOPPED_BEFORE_SEND');return;}
    if(bot.pullbackState!.invalidated){bot.routeTransition=undefined;this.store.save(bot,'PULLBACK_INVALIDATED_BEFORE_SEND');return;}
    if(!this.admitting||entriesPaused(this.store)){bot.routeTransition=transition;bot.status='WAITING_SIGNAL';this.store.save(bot);return;}
    bot.entryStrategy='pullback';bot.entryClientId=`rk${bot.id.replaceAll('-','')}`;bot.entryReferencePrice=current;bot.entryCurrentPrice=current;
    const target=pendingEntryBudget(bot,account);
    try{this.assertTradingLimit(target,bot.id);}catch(error){this.stopForTradingLimit(bot,error);return;}
    try{bot.entryParams={...entryParams(effectiveEntryConfig(bot.config,false,true),info,current,target.toFixed()),newClientOrderId:bot.entryClientId};}
    catch(error){bot.pullbackState!.invalidated=true;bot.pullbackState!.reason=`Pullback no enviado: ${this.message(error)}`;bot.error=bot.pullbackState!.reason;this.store.save(bot,'PULLBACK_INVALID_PARAMETERS');return;}
    if(hasCapitalFallback(bot.config))bot.capitalReserved=target.toFixed();
    bot.pullbackState!.attempted=true;bot.routeTransition=undefined;bot.entrySubmitted=true;this.seedWeakness(bot);bot.entryAttemptStartedAt=new Date(this.now()).toISOString();bot.status='CREATING';bot.error=undefined;this.store.save(bot,'PULLBACK_ENTRY_SENT');
    try{bot.entryOrder=await this.gateway.place(bot.entryParams);this.verify(bot,bot.entryOrder,'BUY');this.store.order(bot.environment,bot.entryOrder,this.botProfileKey(bot));bot.status='ENTRY_PENDING';this.store.save(bot,'PULLBACK_ENTRY_ACCEPTED');await this.reconcileBot(bot);}catch(error){this.failEntry(bot,error,'PULLBACK_ENTRY_ERROR');}
    }finally{this.activating--;}
  }

  private recoverableEntry(bot:Bot){
    const saved=this.store.findBot(bot.id);
    if(!saved||!isActiveRun(saved)||!hasUnsentEntryIntent(saved)||saved.entryClientId!==bot.entryClientId
      ||saved.entryOrder||saved.buyCost||saved.exitOrder||saved.exitSubmitted)return false;
    if(this.cancelExpiredStart(saved))return false;
    const loopStopped=saved.config.loop&&saved.presetId&&!this.store.presets().some(p=>p.id===saved.presetId&&p.environment===saved.environment&&p.loopEnabled);
    if(saved.userStopRequested||saved.generalCancelRequested||saved.loopRiseStopped||loopStopped||this.generalDeadlineDue(saved)){
      this.stopBeforeBuy(saved,'UNSENT_ENTRY_CANCELLED');
      return false;
    }
    return true;
  }
  private stopBeforeBuy(bot:Bot,kind:string,error?:string){
    bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.entryParams=undefined;bot.error=error;this.disableLoop(bot);this.store.save(bot,kind);
    if(kind!=='USER_STOP_ENTRY_CONFIRMED_ABSENT')this.recordTelegramCancellation(bot,error??kind);
  }
  private cancelMainEntry(bot:Bot,reason:'rise'|'open-drop'){
    if(hasEntryStrategyFeatures(bot.config)&&bot.entrySubmitted&&bot.entryOrder&&terminal.has(bot.entryOrder.status)&&D(bot.entryOrder.executedQty).isZero()){
      bot.entryOrderHistory=[...(bot.entryOrderHistory??[]),bot.entryOrder];bot.firstEntryOrder??=bot.entryOrder;
      bot.entrySubmitted=false;bot.entryOrder=undefined;bot.entryParams=undefined;bot.entryConfirmedAt=undefined;
      bot.weaknessActivationPrice=undefined;bot.weaknessActivatedAt=undefined;
    }
    bot.mainEntryCancelled=true;bot.mainEntryCancelReason=reason;
    const message=reason==='rise'?'subida desde el open':'caída desde el open';bot.error=`Compra principal cancelada por ${message} (${reason==='rise'?bot.config.cancelRisePercent:bot.config.cancelOpenDropPercent}%).`;
    if((bot.config.pursuit&&!bot.pursuitUsed)||(bot.config.pullback&&!bot.pullbackState?.invalidated&&!bot.pullbackState?.attempted)){bot.status=bot.config.pullback?'WAITING_SIGNAL':'WAITING_DROP';bot.dropReferencePrice=bot.openingPrice??bot.cancellationReferencePrice??bot.entryReferencePrice;bot.pursuitCancelRequested=false;this.store.save(bot,'MAIN_CANCELLED_WAITING_PURSUIT');}
    else this.stopBeforeBuy(bot,'MAIN_ENTRY_OPEN_GUARD_CANCELLED',bot.error);
  }
  private startStopped(bot:Bot,current:string){
    const latest=this.store.bot(bot.id);bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();bot.entryMarketError=undefined;
    if(latest.userStopRequested||latest.generalCancelRequested||this.generalDeadlineDue(bot)){bot.userStopRequested=latest.userStopRequested;bot.generalCancelRequested=latest.generalCancelRequested||this.generalDeadlineDue(bot);this.stopBeforeBuy(bot,'UNSENT_START_STOPPED');return true;}
    this.store.save(bot);return false;
  }
  private retireLegacyNearLow(bot:Bot){
    if(bot.config.loop||!bot.config.nearLow||bot.entrySubmitted||bot.mainEntryCancelled||bot.buyCost||bot.tradingDisabled)return false;
    bot.mainEntryCancelled=true;bot.error='La cercanía al mínimo ahora pertenece a repetición. Esta entrada normal pendiente se detuvo sin comprar; configura un robot de repetición para usarla.';
    if(bot.status!=='SCHEDULED'&&(bot.config.pursuit&&!bot.pursuitUsed||bot.config.pullback&&!bot.pullbackState?.invalidated&&!bot.pullbackState?.attempted)){bot.status='WAITING_SIGNAL';bot.entryParams=undefined;this.store.save(bot,'LEGACY_NORMAL_NEAR_LOW_RETIRED');}
    else this.stopBeforeBuy(bot,'LEGACY_NORMAL_NEAR_LOW_RETIRED',bot.error);
    return true;
  }
  private retireNearLow(bot:Bot,reason:string){
    bot.nearLowState!.acceptedAt=undefined;bot.nearLowState!.reason=reason;bot.error=reason;bot.entryParams=undefined;
    this.stopBeforeBuy(bot,'NEAR_LOW_CANCELLED',reason);
  }
  private async checkNearLow(bot:Bot,current:string,force=false){
    const config=bot.config.nearLow!;const state=bot.nearLowState??={startedAt:new Date(this.now()).toISOString()};
    const fixed=config.mode==='since'||config.mode==='manual';
    const sessionStart=Date.parse(bot.generalStartedAt??bot.startedAt??state.startedAt);
    const deadline=(config.waitSeconds===undefined?Infinity:Date.parse(state.startedAt)+config.waitSeconds*1000);
    if((config.waitSeconds??0)>0&&this.now()>deadline){this.retireNearLow(bot,'Venció la espera de cercanía; repetición detenida sin enviar otra compra.');return false;}
    if(!force&&config.waitSeconds!==0&&this.now()<deadline&&state.checkedAt&&state.low&&state.lowTime!==undefined&&(fixed||state.lowTime>=nearLowStart(config,this.now()))&&!nearLowPrice(current,state.low,config.distancePercent))return false;
    try{
      const end=Math.floor(this.now()/1000)*1000;
      const start=nearLowStart(config,end,sessionStart);
      const budget=Math.min(25_000,(config.waitSeconds??0)>0?Math.max(1,deadline-this.now()):25_000);
      const history=await withReadBudget(budget,async()=>{
        if(config.mode==='manual'){
          const seed=D(config.initialPrice!);
          const opening=bot.loopSessionStartPrice??current;
          const historical=start<end?await this.fixedLowHistory.read(bot.config.symbol,start,end):opening;
          return {low:Decimal.min(seed,opening,historical,state.low??seed).toFixed(),time:start};
        }
        return fixed?{low:await this.fixedLowHistory.read(bot.config.symbol,start,end),time:start}
          :this.lowHistory.minimum(bot.config.symbol,start,end);
      });
      const observed=await this.entryQuote(bot.config.symbol,750);
      const quote=observed.price;
      let {low,time:lowTime}=history;
      if(D(quote).lte(low)){low=quote;lowTime=observed.at;}
      const recentStart=config.mode==='manual'?sessionStart:end;
      for(const point of this.protectionQuotes.get(bot.config.symbol)?.recentLows.values()??[]){
        if(point.time>=recentStart&&point.time<=observed.at&&D(point.low).lte(low)){low=point.low;lowTime=point.time;}
      }
      if(this.now()-end>5000||this.now()-observed.at>5000)throw new Error('La lectura del mínimo quedó desactualizada durante la consulta; se validará de nuevo');
      state.readRetry=undefined;
      bot.entryCurrentPrice=quote;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();state.low=low;state.lowTime=lowTime;state.checkedAt=bot.entryPriceUpdatedAt;state.distancePercent=D(quote).div(low).sub(1).mul(100).toNumber();
      if(this.startStopped(bot,quote))return false;
      if((config.waitSeconds??0)>0&&this.now()>deadline){this.retireNearLow(bot,'Venció la espera máxima durante la validación del mínimo.');return false;}
      if(nearLowPrice(quote,low,config.distancePercent)){state.acceptedAt=state.checkedAt;state.reason=undefined;bot.error=undefined;this.store.save(bot,'NEAR_LOW_MATCHED');return true;}
      state.acceptedAt=undefined;
      if(config.waitSeconds===0||this.now()>=deadline){this.retireNearLow(bot,'No se alcanzó la cercanía al mínimo; repetición detenida sin compra.');return false;}
      bot.error=undefined;this.store.save(bot,'NEAR_LOW_WAITING');return false;
    }catch(error){
      if(config.waitSeconds===0||this.now()>=deadline){this.retireNearLow(bot,`No se pudo validar el mínimo dentro del plazo: ${this.message(error)}`);return false;}
      state.acceptedAt=undefined;state.readRetry=true;bot.error=`Esperando historial válido del mínimo: ${this.message(error)}`;this.store.save(bot,'NEAR_LOW_READ_RETRY');return false;
    }
  }
  private async waitForStart(bot:Bot,observedQuote?:string){
    if(this.retireLegacyNearLow(bot))return;
    if(bot.userStopRequested||bot.generalCancelRequested||this.generalDeadlineDue(bot)){this.startStopped(bot,bot.entryCurrentPrice??bot.openingPrice!);return;}
    if(!this.admitting||entriesPaused(this.store))return;
    const current=observedQuote??await withReadBudget(8_000,()=>this.gateway.ticker(bot.config.symbol));
    if(this.startStopped(bot,current))return;
    if(isPursuitDropDue(bot,current)){await this.startPursuit(bot);return;}
    const touched=openCancellationReason(bot,'touch');if(touched){this.cancelMainEntry(bot,touched);return;}
    if(this.now()<Date.parse(bot.entrySendAfter!))return;
    const atStart=openCancellationReason(bot,'at-start');if(atStart){this.cancelMainEntry(bot,atStart);return;}
    this.activating++;
    try{
      const {info,quote,account}=await withReadBudget(25_000,async()=>{const info=await this.symbolInfo(bot.config.symbol);if(!info)throw new Error('Símbolo no disponible');const account=await checkSpotAccess(this.gateway);const quote=await this.gateway.ticker(bot.config.symbol);return {info,quote,account};});
      if(this.startStopped(bot,quote))return;
      if(isPursuitDropDue(bot,quote)){await this.startPursuit(bot);return;}
      const guard=openCancellationReason(bot,'touch')??openCancellationReason(bot,'at-start');if(guard){this.cancelMainEntry(bot,guard);return;}
      if(!this.admitting||entriesPaused(this.store))return;
      const rawActivation=bot.config.activationMode==='percent'?D(bot.openingPrice!).mul(D(1).add(D(bot.config.activationValue).div(100))):D(bot.config.activationValue);
      const activation=bot.config.activationMode==='none'?D(0):D(price(rawActivation,info,bot.config.activationMode==='percent'?'up':'down'));
      const config=bot.config.activationMode==='none'||activation.lte(quote)?{...bot.config,activationMode:'none' as const,activationValue:0}:{...bot.config,activationMode:'price' as const,activationValue:activation.toNumber()};
      const target=pendingEntryBudget(bot,account);
      try{this.assertTradingLimit(target,bot.id);}catch(error){this.stopForTradingLimit(bot,error);return;}
      bot.entryParams={...entryParams(config,info,quote,target.toFixed()),newClientOrderId:bot.entryClientId};
      if(hasCapitalFallback(bot.config))bot.capitalReserved=target.toFixed();
      if(entriesPaused(this.store))return;
      this.entryTiming(bot,'wait',{durationMs:Math.max(0,this.now()-Date.parse(bot.startedAt??new Date(this.now()).toISOString())),nextCheckAt:new Date(this.now()).toISOString()});
      bot.entryAttemptStartedAt=new Date(this.now()).toISOString();bot.entrySubmitted=true;this.seedWeakness(bot);bot.status='CREATING';bot.error=undefined;this.store.save(bot,'DELAYED_ENTRY_SENT');
      const sendStarted=this.now();
      try{bot.entryOrder=await this.gateway.place(bot.entryParams);this.verify(bot,bot.entryOrder,'BUY');this.store.order(bot.environment,bot.entryOrder,this.botProfileKey(bot));bot.status='ENTRY_PENDING';this.store.save(bot,'DELAYED_ENTRY_ACCEPTED');const sentAt=this.now();this.entryTiming(bot,'send',{durationMs:Math.max(0,sentAt-sendStarted),orderId:bot.entryOrder.orderId,nextCheckAt:nextCheckAt(sentAt)});await this.reconcileBot(bot);this.entryTiming(bot,'confirmation',{durationMs:Math.max(0,this.now()-sentAt),status:bot.status,nextCheckAt:nextCheckAt(this.now())});}catch(error){this.failEntry(bot,error,'DELAYED_ENTRY_ERROR');}
    }finally{this.activating--;}
  }
  private async waitForDrop(bot:Bot){
    if(bot.loopRiseStopped){this.stopBeforeBuy(bot,'RESTORED_LOOP_SESSION_RISE_STOPPED',loopRiseMessage(bot));return;}
    const stopUnsent=()=>{bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=undefined;this.disableLoop(bot);this.store.save(bot,'UNSENT_DROP_WAIT_STOPPED');};
    if(bot.userStopRequested||bot.generalCancelRequested||this.generalDeadlineDue(bot)){if(this.generalDeadlineDue(bot))bot.generalCancelRequested=true;stopUnsent();return;}
    if(!this.admitting||entriesPaused(this.store))return;
    if(!bot.config.loop&&(bot.config.pursuitOnly||bot.mainEntryCancelled)){
      const current=await withReadBudget(8_000,()=>this.gateway.ticker(bot.config.symbol));bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();bot.entryMarketError=undefined;this.store.save(bot);
      const latest=this.store.bot(bot.id);if(latest.userStopRequested||latest.generalCancelRequested||this.generalDeadlineDue(bot)){bot.userStopRequested=latest.userStopRequested;bot.generalCancelRequested=latest.generalCancelRequested||this.generalDeadlineDue(bot);stopUnsent();return;}
      if(D(current).lte(D(bot.dropReferencePrice!).mul(D(1).sub(D(bot.config.cancelDropPercent!).div(100)))))await this.startPursuit(bot);
      return;
    }
    if(bot.config.nearLow){bot.nearLowState??={startedAt:bot.startedAt!};if((bot.config.nearLow.waitSeconds??0)>0&&this.now()>Date.parse(bot.nearLowState.startedAt)+(bot.config.nearLow.waitSeconds??Infinity)*1000){this.retireNearLow(bot,'Venció la espera de cercanía; repetición detenida sin compra.');return;}}
    const rolling=bot.config.loopDropReference==='rolling-high';
    const reference=(current:string)=>{if(rolling){bot.dropWindow??=[{time:Date.parse(bot.startedAt!),price:Number(bot.dropReferencePrice)}];bot.dropReferencePrice=String(updateDropWindow(bot.dropWindow,this.now(),Number(current),(bot.config.loopDropWindowMinutes??5)*60_000));}return bot.config.loopActivationDropPercent===undefined?D(current):D(bot.dropReferencePrice!).mul(D(1).add(D(bot.config.loopActivationDropPercent).div(100)));};
    const expired=()=>!bot.config.nearLow&&!rolling&&!!bot.config.loopEntryTimeoutSeconds&&this.now()>=Date.parse(bot.startedAt!)+bot.config.loopEntryTimeoutSeconds*1000;
    const restart=()=>{bot.status='ATTEMPT_RESTARTED';bot.tradingDisabled=true;bot.entryCancelReason='loop-timeout';bot.finishedAt=new Date(this.now()).toISOString();bot.error=undefined;this.store.save(bot,'LOOP_DROP_WAIT_ATTEMPT_RESTARTED');if(bot.presetId)queueMicrotask(()=>{void this.restartLoop(bot.presetId!);});};
    if(!bot.config.loopStopRisePercent&&expired()){restart();return;}
    const current=bot.config.nearLow?(await this.entryQuote(bot.config.symbol)).price:await this.gateway.ticker(bot.config.symbol);if(this.checkLoopRise(bot,current)){this.stopBeforeBuy(bot,'WAITING_LOOP_SESSION_RISE_STOPPED',loopRiseMessage(bot));return;}const trigger=reference(current);bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();bot.entryMarketError=undefined;this.store.save(bot);
    if(bot.userStopRequested||this.generalDeadlineDue(bot)){if(this.generalDeadlineDue(bot))bot.generalCancelRequested=true;stopUnsent();return;}
    if(expired()){restart();return;}
    if(D(current).gt(trigger)){if(bot.config.nearLow&&this.now()>=Date.parse(bot.nearLowState!.startedAt)+(bot.config.nearLow.waitSeconds??Infinity)*1000)this.retireNearLow(bot,'Venció la espera sin cumplir caída y cercanía al mínimo.');return;}
    const near=bot.config.nearLow;
    const previousLow=bot.nearLowState?.low;
    let prioritized=!near||!!previousLow&&nearLowPrice(current,previousLow,near.distancePercent);
    if(prioritized)this.activating++;
    try{
    if(near&&!await this.checkNearLow(bot,current))return;
    if(!prioritized){this.activating++;prioritized=true;}
    const info=await this.symbolInfo(bot.config.symbol);if(!info)throw new Error('Símbolo no disponible para activar después de caída');
    const account=await checkSpotAccess(this.gateway);
    let activationPrice=bot.config.nearLow?bot.entryCurrentPrice!:await this.gateway.ticker(bot.config.symbol);
    // The drop must still be present after validation; an expired attempt never sends a BUY.
    const latest=this.store.bot(bot.id);if(latest.userStopRequested||this.generalDeadlineDue(bot)){bot.userStopRequested=latest.userStopRequested;if(this.generalDeadlineDue(bot))bot.generalCancelRequested=true;stopUnsent();return;}
    if(this.checkLoopRise(bot,activationPrice)){this.stopBeforeBuy(bot,'VALIDATION_LOOP_SESSION_RISE_STOPPED',loopRiseMessage(bot));return;}
    if(expired()){restart();return;}
    if(!bot.config.nearLow){const confirmedTrigger=reference(activationPrice);this.store.save(bot);if(D(activationPrice).gt(confirmedTrigger))return;}
    if(bot.config.nearLow){if(!await this.checkNearLow(bot,activationPrice,true))return;activationPrice=bot.entryCurrentPrice!;if(this.store.bot(bot.id).userStopRequested||this.generalDeadlineDue(bot)){stopUnsent();return;}if(this.checkLoopRise(bot,activationPrice)){this.stopBeforeBuy(bot,'NEAR_LOW_RISE_STOPPED',loopRiseMessage(bot));return;}if(D(activationPrice).gt(reference(activationPrice)))return;}
    if(!this.admitting||entriesPaused(this.store))return;
    const target=pendingEntryBudget(bot,account);
    try{this.assertTradingLimit(target,bot.id);}catch(error){this.stopForTradingLimit(bot,error);return;}
    bot.entryParams={...entryParams(bot.config,info,activationPrice,target.toFixed()),newClientOrderId:bot.entryClientId};bot.cancellationReferencePrice=activationPrice;bot.entryReferencePrice=activationPrice;bot.entryCurrentPrice=activationPrice;bot.dropActivatedAt=new Date(this.now()).toISOString();
    if(hasCapitalFallback(bot.config))bot.capitalReserved=target.toFixed();
    this.entryTiming(bot,'wait',{durationMs:Math.max(0,this.now()-Date.parse(bot.startedAt??bot.dropActivatedAt)),nextCheckAt:new Date(this.now()).toISOString()});
    bot.dropWindow=undefined;bot.entryAttemptStartedAt=bot.dropActivatedAt;bot.entrySubmitted=true;this.seedWeakness(bot);bot.status='CREATING';bot.error=undefined;this.store.save(bot,'DROP_ACTIVATION_ENTRY_SENT');
    const sendStarted=this.now();
    try{bot.entryOrder=await this.gateway.place(bot.entryParams);this.verify(bot,bot.entryOrder,'BUY');this.store.order(bot.environment,bot.entryOrder,this.botProfileKey(bot));bot.status='ENTRY_PENDING';this.store.save(bot,'DROP_ACTIVATION_ENTRY_ACCEPTED');const sentAt=this.now();this.entryTiming(bot,'send',{durationMs:Math.max(0,sentAt-sendStarted),orderId:bot.entryOrder.orderId,nextCheckAt:nextCheckAt(sentAt)});await this.reconcileBot(bot);this.entryTiming(bot,'confirmation',{durationMs:Math.max(0,this.now()-sentAt),status:bot.status,nextCheckAt:nextCheckAt(this.now())});}catch(error){this.failEntry(bot,error,'DROP_ACTIVATION_ENTRY_ERROR');}
    }finally{if(prioritized)this.activating--;}
  }
  private checkLoopRise(bot:Bot,current:string){
    if(bot.loopRiseStopped)return true;
    if(!bot.config.loop||!bot.config.loopStopRisePercent||!bot.loopSessionStartPrice)return false;
    if(!sessionRiseReached(current,bot.loopSessionStartPrice,bot.config.loopStopRisePercent))return false;
    bot.loopRiseStopped=true;bot.loopRiseStoppedAt=new Date(this.now()).toISOString();bot.error=loopRiseMessage(bot);
    // Persist the stop intent first so recovery still cancels a pending BUY after a crash.
    this.store.save(bot,'LOOP_SESSION_RISE_LIMIT_REACHED');this.disableLoop(bot);return true;
  }
  private generalDeadlineDue(bot:Bot){return isGeneralDeadlineDue(bot,this.now());}
  async runPursuits(){
    const candidates=this.liveBots().filter(b=>b.marketStrategyState&&isActiveRun(b)&&(b.marketStrategyState.watch.phase!=='holding'||!!b.config.loop)||
      (!b.tradingDisabled&&(b.status==='WAITING_START'||b.status==='WAITING_DROP'||b.userStopRequested||b.pursuitCancelRequested||b.generalCancelRequested||(!b.config.loop&&(!b.pursuitUsed&&(canCancelRise(b.config)&&(b.config.cancelRisePercent||b.config.cancelOpenDropPercent)||b.config.cancelDropPercent))&&b.entrySubmitted&&!b.buyCost))||(!b.generalCancelRequested&&this.generalDeadlineDue(b))||(b.config.loopStopRisePercent&&b.loopSessionStartPrice&&!b.loopRiseStopped&&b.status!=='SCHEDULED')||b.loopRiseStopped&&!b.tradingDisabled||(b.routeTransition||hasEntryStrategyFeatures(b.config,false))&&!b.tradingDisabled&&b.status!=='SCHEDULED'));
    if(this.pursuitRunning||!candidates.length)return;
    this.pursuitRunning=true;
    let next=0;
    const poll=async(candidate:Bot)=>this.exclusiveBot(candidate.id,async()=>{
        if(this.store.trackingRemoved(candidate.id))return;
        const bot=this.store.bot(candidate.id);if(finalBot.has(bot.status))return;
        try{
          if(bot.config.marketStrategy){
            if(bot.marketStrategyState?.watch.phase==='holding'&&bot.tradingDisabled){this.observeStrategy(bot);this.store.save(bot);}
            else await this.reconcileBot(bot);
            return;
          }
          if(bot.status==='WAITING_DROP'&&bot.config.loop&&bot.config.nearLow&&!bot.entrySubmitted){await this.reconcileBot(bot);return;}
          if((bot.routeTransition||hasEntryStrategyFeatures(bot.config,false))&&!bot.tradingDisabled&&bot.status!=='SCHEDULED'){
            if(bot.entryOrder?.status==='FILLED'||bot.userStopRequested||bot.generalCancelRequested||this.generalDeadlineDue(bot)){await this.reconcileBot(bot);return;}
            const result=await this.manageEntryStrategies(bot);if(result.handled)return;
            if(bot.loopRiseStopped||bot.status==='WAITING_DROP'||openCancellationReason(bot,'touch'))await this.reconcileBot(bot);
            else if(bot.status==='WAITING_START')await this.waitForStart(bot,result.price);
            return;
          }
          if(bot.config.loopStopRisePercent&&bot.loopSessionStartPrice&&bot.status!=='WAITING_DROP'&&!bot.userStopRequested&&!bot.generalCancelRequested&&!this.generalDeadlineDue(bot)){
            if(!bot.loopRiseStopped){
              try{
                const current=bot.config.nearLow?(await this.entryQuote(bot.config.symbol)).price:await withReadBudget(8_000,()=>this.gateway.ticker(bot.config.symbol));
                bot.entryMarketError=undefined;
                this.checkLoopRise(bot,current);
              }catch(error){
                if(!bot.entrySubmitted||!isTransientError(error))throw error;
                bot.entryMarketError='Precio no actualizado para el límite de subida. Se volverá a consultar automáticamente.';
              }
              this.store.save(bot);
            }
            if(bot.loopRiseStopped)await this.reconcileBot(bot);return;
          }
          if(bot.status==='WAITING_START'||bot.status==='WAITING_DROP'||bot.userStopRequested){await this.reconcileBot(bot);return;}
          if(!this.generalDeadlineDue(bot)&&!bot.generalCancelRequested&&!bot.pursuitCancelRequested){
            // Routine drop polling reads public prices; signed order reconciliation only runs at a trigger.
            if(bot.entryOrder&&D(bot.entryOrder.executedQty).gt(0))return;
            await this.observeEntry(bot,bot.entryOrder);if(!openCancellationReason(bot,'touch')&&!isDropCancellationDue(bot))return;
            bot.pursuitCancelRequested=true;bot.entryCancelReason=isDropCancellationDue(bot)?'drop':openCancellationReason(bot,'touch')??'drop';this.store.save(bot,bot.entryCancelReason==='rise'?'ENTRY_RISE_DETECTED':'ENTRY_DROP_DETECTED');
          }
          await this.reconcileBot(bot);
        }catch(e){this.reconciliationFailure(bot,e);}
    });
    try{await Promise.all(Array.from({length:Math.min(8,candidates.length)},async()=>{while(next<candidates.length)await poll(candidates[next++]);}));}finally{this.pursuitRunning=false;}
  }
  private async startPursuit(bot:Bot){
    if(!this.admitting||entriesPaused(this.store))return;
    this.activating++;try{await this.startPursuitRun(bot);}finally{this.activating--;}
  }
  private async startPursuitRun(bot:Bot){
    const {info,current,account}=await withReadBudget(25_000,async()=>{
      const info=await this.symbolInfo(bot.config.symbol);if(!info)throw new Error('Persecución: símbolo no disponible');
      let current=await this.gateway.ticker(info.symbol);
      const account=await checkSpotAccess(this.gateway);
      current=await this.gateway.ticker(info.symbol);
      return {info,current,account};
    });
    const target=pendingEntryBudget(bot,account);
    try{this.assertTradingLimit(target,bot.id);}catch(error){this.stopForTradingLimit(bot,error);return;}
    if(bot.config.pursuitOnly||!bot.entrySubmitted){
      const latest=this.store.bot(bot.id);
      if(latest.userStopRequested||latest.generalCancelRequested||this.generalDeadlineDue(bot)){bot.userStopRequested=latest.userStopRequested;bot.generalCancelRequested=latest.generalCancelRequested||this.generalDeadlineDue(bot);bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=undefined;this.store.save(bot,'PURSUIT_ONLY_WAIT_STOPPED');return;}
      if(!bot.delayedDropReached&&D(current).gt(D(bot.strategyOpenPrice??bot.dropReferencePrice!).mul(D(1).sub(D(bot.config.cancelDropPercent!).div(100)))))return;
      bot.dropActivatedAt=new Date(this.now()).toISOString();
    }

    const params=entryParams(effectiveEntryConfig(bot.config,true),info,current,target.toFixed());
    if(this.store.bot(bot.id).userStopRequested){bot.userStopRequested=true;if(!bot.entrySubmitted){this.stopBeforeBuy(bot,'UNSENT_PURSUIT_STOPPED');return;}await this.settleUserStop(bot,bot.entryOrder!);return;}
    if(this.generalDeadlineDue(bot)){bot.generalCancelRequested=true;this.disableLoop(bot);this.store.save(bot,'GENERAL_CANCELLATION_REQUESTED');if(!bot.entrySubmitted){this.stopBeforeBuy(bot,'UNSENT_PURSUIT_DEADLINE');return;}await this.settleUserStop(bot,bot.entryOrder!);return;}
    if(!this.admitting||entriesPaused(this.store))return;
    bot.entryStrategy='pursuit';bot.weaknessActivationPrice=undefined;bot.weaknessActivatedAt=undefined;bot.firstEntryOrder??=bot.entryOrder;bot.pursuitUsed=true;bot.pursuitCancelRequested=false;bot.entryCancelReason=undefined;bot.entryClientId=`rp${bot.id.replaceAll('-','')}`;
    bot.entryOrder=undefined;bot.entrySubmitted=false;bot.entryParams={...params,newClientOrderId:bot.entryClientId};
    if(hasCapitalFallback(bot.config))bot.capitalReserved=target.toFixed();
    bot.entryReferencePrice=current;bot.entryCurrentPrice=current;bot.entryPriceUpdatedAt=new Date(this.now()).toISOString();
    bot.entryTrackingAt=undefined;bot.entryTrackingPrice=undefined;bot.entryTrackingPriceSource=undefined;bot.entryObservedLow=undefined;bot.entryObservedHigh=undefined;
    bot.status='CREATING';bot.error=undefined;this.store.save(bot,'PURSUIT_ENTRY_PREPARED');
    bot.entryAttemptStartedAt=new Date(this.now()).toISOString();bot.entrySubmitted=true;this.seedWeakness(bot);this.store.save(bot,'PURSUIT_ENTRY_SENT');
    try{bot.entryOrder=await this.gateway.place(bot.entryParams);this.verify(bot,bot.entryOrder,'BUY');this.store.order(bot.environment,bot.entryOrder,this.botProfileKey(bot));
      bot.status='ENTRY_PENDING';this.store.save(bot,'PURSUIT_ENTRY_ACCEPTED');await this.reconcileBot(bot);
    }catch(e){this.failEntry(bot,e,'PURSUIT_ENTRY_ERROR','Segunda entrada: ');}
  }
  private async protect(bot:Bot){
    const protectionStarted=this.now();
    if(bot.entryOrder)this.recordLoopPurchase(bot,bot.entryOrder);
    if(bot.tradingDisabled)return;
    // The durable exit intent is written before POST. An unsent exit needs no ID lookup.
    if(bot.exitSubmitted){
      const existing=await this.gateway.order(bot.config.symbol,bot.exitClientId,bot.exitOrder?.orderId,bot.exitSubmittedAt);
      if(existing){this.acceptExit(bot,existing);return;}
      // The exchange must confirm absence from recent order history before a fresh intent is allowed.
      if(!bot.exitOrder&&bot.exitSubmittedAt&&this.now()-Date.parse(bot.exitSubmittedAt)>=60_000&&
        await this.gateway.confirmEntryAbsent?.(bot.config.symbol,bot.exitClientId,bot.exitSubmittedAt)){
        bot.exitClientId='rs'+randomUUID().replaceAll('-','');
        bot.exitSubmitted=false;
        bot.exitSubmittedAt=undefined;
        this.store.save(bot,'EXIT_ABSENT_CONFIRMED');
        return;
      }
      bot.status='EXIT_CREATING';bot.error='POSICIÓN SIN PROTECCIÓN CONFIRMADA: salida enviada sin confirmación. Se consulta su ID; nunca se reenvía automáticamente.';this.store.save(bot);return;
    }
    const exitConfig=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');
    const entry=bot.entryOrder!;
    const cached=this.store.orderFills(bot.environment,bot.config.symbol,entry.orderId,this.botProfileKey(bot));
    const [info,fills,account]=await Promise.all([
      this.symbolInfo(bot.config.symbol),
      confirmedFills(this.gateway,entry,cached),
      this.gateway.account(),
    ]);
    if(!info)throw new Error('Símbolo no disponible: posición sin protección');
    this.store.fills(bot.environment,info.symbol,fills,this.botProfileKey(bot));
    const baseFee=fills.filter(f=>f.commissionAsset===info.baseAsset).reduce((s,f)=>s.add(f.commission),D(0));
    const quoteFee=fills.filter(f=>f.commissionAsset==='USDT').reduce((s,f)=>s.add(f.commission),D(0));
    bot.buyQty=entry.executedQty;bot.sellableQty=D(entry.executedQty).sub(baseFee).toFixed();bot.buyCost=D(entry.cummulativeQuoteQty).add(quoteFee).toFixed();bot.averageBuyPrice=D(entry.cummulativeQuoteQty).div(entry.executedQty).toFixed();
    const balance=account.balances.find(b=>b.asset===info.baseAsset);const free=balance?.free??'0';
    const target=D(bot.sellableQty).mul(bot.config.sellPercent).div(100);
    const lot=filter(info,'LOT_SIZE');if(!lot)throw new Error('LOT_SIZE no disponible para proteger la posición');
    const tradable=floorStep(target,String(lot.stepSize));
    // Compare tradeable lots, not fractional dust that Binance cannot sell.
    if(D(free).lt(tradable)){
      const open=this.gateway.openOrders?await this.gateway.openOrders(info.symbol):[];
      const sells=open.filter(order=>order.side==='SELL');
      const external=sells.length===1?sells[0]:undefined;
      const lastBuyFill=Math.max(...fills.map(fill=>fill.time));
      if(external&&['STOP_LOSS','STOP_LOSS_LIMIT'].includes(external.type)&&['NEW','PARTIALLY_FILLED'].includes(external.status)&&D(external.origQty).eq(tradable)&&external.time!==undefined&&external.time>=lastBuyFill&&D(balance?.locked??0).gte(D(external.origQty).sub(external.executedQty))){
        const stop=exitConfig.exitMode==='stop'?price(D(bot.averageBuyPrice).mul(D(1).sub(D(exitConfig.exitPercent).div(100))),info):undefined;
        bot.exitParams={symbol:info.symbol,side:'SELL',type:'STOP_LOSS',quantity:tradable,newClientOrderId:bot.exitClientId,...(stop?{stopPrice:stop}:{trailingDelta:bips(exitConfig.exitPercent,info,'SELL')})};
        bot.exitClientId=external.clientOrderId;bot.exitOrder=external;bot.exitQty=external.origQty;bot.remainingQty=D(bot.sellableQty).sub(external.origQty).toFixed();bot.exitSubmitted=true;bot.exitSubmittedAt=new Date(external.time).toISOString();bot.exitConfirmedAt=new Date(this.now()).toISOString();bot.externalExit=true;bot.tradingDisabled=true;bot.status='MONITORING_ONLY';
        bot.error=external.type==='STOP_LOSS_LIMIT'?`Venta externa ${external.orderId} protege ${external.origQty} ${info.baseAsset}, pero es STOP_LOSS_LIMIT a ${external.stopPrice}: no es el Stop Loss Market de ${exitConfig.exitPercent}% configurado. El robot la vigila sin crear otra venta.`:`Venta externa ${external.orderId} detectada para ${external.origQty} ${info.baseAsset}. El robot la vigila sin crear otra venta.`;
        this.store.save(bot,'EXTERNAL_SELL_DETECTED');this.store.order(bot.environment,external,this.botProfileKey(bot));return;
      }
      throw new Error(sells.length?`POSICIÓN SIN PROTECCIÓN DEL ROBOT: hay ${sells.length} venta(s) externa(s) abierta(s) en ${info.symbol} que bloquean el saldo. No se enviará otra SELL.`:'POSICIÓN SIN PROTECCIÓN: saldo libre inferior a la cantidad comprada asignada y no hay una SELL abierta que la cubra. Revisa movimientos externos.');
    }
    let stop=exitConfig.exitMode==='stop'?price(D(bot.averageBuyPrice).mul(D(1).sub(D(exitConfig.exitPercent).div(100))),info):undefined;
    let market:string|undefined;
    let trail=exitConfig.exitPercent;
    if(stop&&bot.initialStopRejected){
      market=(await this.entryQuote(info.symbol,750)).price;
      const backup=recoveryTrailingPercent(trail,info);
      if(D(market).lte(stop)&&backup!==undefined){stop=undefined;trail=backup;}
    }
    const reference=stop??market??await this.gateway.ticker(info.symbol);
    const exitQty=quantity(Decimal.min(target,free),info,reference);bot.exitQty=exitQty;bot.remainingQty=D(bot.sellableQty).sub(exitQty).toFixed();
    const params:Record<string,string>={symbol:info.symbol,side:'SELL',type:'STOP_LOSS',quantity:exitQty,newClientOrderId:bot.exitClientId};
    if(stop)params.stopPrice=stop;else params.trailingDelta=bips(trail,info,'SELL');
    bot.exitParams=params;bot.status='EXIT_CREATING';bot.error=undefined;this.store.save(bot,'BUY_FILLED');
    this.recordTelegramTrade(entry,bot);
    bot.exitSubmitted=true;bot.exitSubmittedAt=new Date(this.now()).toISOString();this.store.save(bot,'EXIT_SENT');
    const sendStarted=this.now();
    try{
      const order=await this.gateway.place(params);this.acceptExit(bot,order);
      const sentAt=this.now();this.entryTiming(bot,'send',{durationMs:Math.max(0,sentAt-sendStarted),orderId:order.orderId,nextCheckAt:nextCheckAt(sentAt)});
      this.entryTiming(bot,'protection',{durationMs:Math.max(0,sentAt-protectionStarted),status:bot.status,orderId:order.orderId,nextCheckAt:nextCheckAt(sentAt)});
    }catch(e){
      // A definite rejection means no order was accepted; the same protection may retry.
      // Unknown transport outcomes keep the durable intent and ONLY query the ID.
      if(e instanceof BinanceError&&!e.ambiguous){
        bot.exitSubmitted=false;
        if(params.stopPrice&&e.code===-2010)bot.initialStopRejected=true;
      }
      diagnostics.log('error','ROBOT_EXIT_ERROR',{botId:bot.id,presetId:bot.presetId,executionId:bot.id,environment:bot.environment,symbol:bot.config.symbol,clientOrderId:bot.exitClientId,phase:'protection',durationMs:Math.max(0,this.now()-protectionStarted),nextCheckAt:nextCheckAt(this.now())},e);bot.status='EXIT_CREATING';bot.error=`POSICIÓN SIN PROTECCIÓN: ${this.message(e)}`;this.store.save(bot,'EXIT_ERROR');
    }
  }
  private acceptExit(bot:Bot,order:Order){
    this.verify(bot,order,'SELL');
    bot.exitOrder=order;bot.exitQty=order.origQty;bot.exitSubmitted=true;bot.exitConfirmedAt=new Date(this.now()).toISOString();bot.externalExit=false;bot.tradingDisabled=true;bot.status='MONITORING_ONLY';bot.error=undefined;
    if(bot.config.stopProtection)bot.stopProtection??=protectionState();
    bot.initialStopRejected=undefined;
    if(bot.stopProtection){
      bot.stopProtection.recovering=false;
      bot.stopProtection.recoveryAttempts=undefined;
      bot.stopProtection.recoverySince=undefined;
    }
    // Atomic persistence of accepted order + disabled flag: no further automatic trading.
    this.store.save(bot,'EXIT_ACCEPTED_ROBOT_DISABLED');this.store.order(bot.environment,order,this.botProfileKey(bot));
  }
  private recordLoopPurchase(bot:Bot,entry:Order){
    if(!bot.config.loop||bot.loopPurchaseCounted||!D(entry.executedQty).gt(0))return;
    bot.loopSessionId??=bot.id;bot.loopBuyCount=(bot.loopBuyCount??0)+1;bot.loopPurchaseCounted=true;
    if(bot.config.loopMaxBuys&&bot.loopBuyCount>=bot.config.loopMaxBuys){bot.loopLimitReached=true;this.disableLoop(bot);}
    this.store.save(bot,'REPEAT_PURCHASE_COUNTED');
  }
  private disableLoop(bot:Bot){
    if(!bot.config.loop||!bot.presetId)return;
    try{const preset=this.store.preset(bot.presetId);if(preset.loopEnabled){preset.loopEnabled=false;preset.loopRetryAt=undefined;preset.loopRetryCount=undefined;preset.loopError=undefined;this.store.savePreset(preset,'ROBOT_LOOP_STOPPED');}}catch{/* The execution remains safely finalized even if its preset was deleted. */}
  }
  private oldLoopPnl(bot:Bot,excludeId?:string){return this.store.bots().filter(b=>b.id!==excludeId&&b.environment===bot.environment&&b.loopSessionId===(bot.loopSessionId??bot.id)&&b.status==='COMPLETED').reduce((sum,b)=>sum.add(b.loopCountedPnlPercent??b.realizedPercent??0),D(0)).toFixed();}
  private checkLoopLoss(bot:Bot,limit=bot.config.loopMaxLossPercent){
    if(!bot.config.loop)return false;
    if(bot.loopCumulativePnlPercent===undefined){bot.loopCumulativePnlPercent=this.oldLoopPnl(bot);this.store.save(bot,'LOOP_PNL_RESTORED');}
    if(!limit)return false;
    if(bot.loopLossStopped||D(bot.loopCumulativePnlPercent??0).lte(D(limit).neg())){
      bot.loopLossStopped=true;bot.loopRestartAt=undefined;bot.error=`Repetición detenida: resultado neto acumulado ${bot.loopCumulativePnlPercent??0}% alcanzó el límite de pérdida de ${limit}%.`;
      this.disableLoop(bot);this.store.save(bot,'LOOP_MAX_LOSS_REACHED');return true;
    }
    if(bot.status==='COMPLETED'&&bot.feesComplete===false){this.disableLoop(bot);bot.error='Repetición detenida: falta valorar comisiones para validar el límite de pérdidas.';this.store.save(bot,'LOOP_LOSS_FEES_UNCONFIRMED');return true;}
    return false;
  }
  private async restartLoop(presetId:string){
    if(this.restartingLoops.has(presetId))return;
    this.restartingLoops.add(presetId);
    try{await this.restartLoopOnce(presetId);}finally{this.restartingLoops.delete(presetId);}
  }
  private async previousBuyLow(bot:Bot){
    if(bot.loopReentryLow)return bot.loopReentryLow;
    const order=bot.entryOrder;
    if(!order)return;
    if(this.gateway.observedBuyLow)return this.gateway.observedBuyLow(order);
    const start=order.trailingTime;
    const filledAt=order.updateTime??Date.parse(bot.entryConfirmedAt??'');
    if(!start||start<0||!Number.isFinite(filledAt)||filledAt<start)return;
    const first=Math.ceil(start/1000)*1000;
    const end=Math.floor(filledAt/1000)*1000;
    // Neither boundary candle can identify the order of trades inside the second.
    const low=first<end?await this.fixedLowHistory.read(bot.config.symbol,first,end):undefined;
    const opening=bot.entryTrackingPriceSource==='trade'?bot.entryTrackingPrice:
      await this.gateway.trackingReference?.(bot.config.symbol,start).catch(()=>undefined);
    const samples=[low,opening,bot.entryObservedLow].filter((value):value is string=>!!value&&Number.isFinite(Number(value))&&Number(value)>0);
    return samples.length?Decimal.min(...samples).toFixed():undefined;
  }
  private async loopBreakReady(preset:RobotPreset,previous:Bot){
    let reference:string|undefined;
    let quote:Awaited<ReturnType<Engine['entryQuote']>>|undefined;
    try{
      reference=await withReadBudget(8000,()=>this.previousBuyLow(previous));
      if(reference)quote=await this.entryQuote(preset.config.symbol);
    }catch(error){
      diagnostics.log('warn','LOOP_REENTRY_READ_PENDING',{symbol:preset.config.symbol,environment:preset.environment},error);
    }
    const fresh=this.store.preset(preset.id);
    const latest=this.store.latestPresetRun(preset.id,this.gateway.environment,this.profileKey());
    if(!fresh.loopEnabled||fresh.revision!==preset.revision||latest?.id!==previous.id||latest.userStopRequested||
       entriesPaused(this.store)||!this.admitting)return false;
    if(reference&&!latest.loopReentryLow){
      latest.loopReentryLow=reference;
      this.store.save(latest,'LOOP_REENTRY_LOW_CAPTURED');
    }
    if(!reference||!quote){
      const loopError=reference?'Repetición en espera de una cotización reciente para verificar la ruptura.':
        'Repetición en espera de un mínimo verificable del trailing BUY anterior.';
      this.store.savePreset({...fresh,loopError,loopRetryAt:new Date(this.now()+5000).toISOString()},'LOOP_REENTRY_READ_PENDING');
      return false;
    }
    if(fresh.loopError?.startsWith('Repetición en espera')){
      this.store.savePreset({...fresh,loopError:undefined,loopRetryAt:undefined});
    }
    const soldAt=Date.parse(previous.finishedAt??'');
    if(!Number.isFinite(soldAt))return false;
    if(quote.exchangeAt>soldAt&&D(quote.price).lt(reference))return true;
    // Retain a brief break seen between loop polls without arming on an old candle.
    for(const tick of this.protectionQuotes.get(preset.config.symbol)?.recentLows.values()??[]){
      if(tick.exchangeAt>soldAt&&tick.time>=this.now()-1500&&D(tick.low).lt(reference))return true;
    }
    return false;
  }
  private async restartLoopOnce(presetId:string){
    if(!this.admitting||entriesPaused(this.store))return;
    if(this.preparingPresets.has(presetId))return;
    const preset=this.store.presets().find(preset=>preset.id===presetId);
    if(!preset)return;
    if(!preset.loopEnabled||!preset.config.loop||preset.environment!==this.gateway.environment)return;
    const active=this.liveBots().some(b=>b.presetId===presetId&&isActiveRun(b));
    if(active)return;
    const previous=this.store.latestPresetRun(preset.id,this.gateway.environment,this.profileKey());
    if(preset.config.marketStrategy){if(previous)await this.restartStrategy(preset,previous);return;}
    // An old cancellation of an already submitted BUY must not launch another BUY on upgrade.
    if(previous?.loopLossStopped){this.disableLoop(previous);return;}
    if(previous&&this.checkLoopLoss(previous,preset.config.loopMaxLossPercent))return;
    if(previous?.loopRiseStopped){this.disableLoop(previous);return;}
    if(previous?.entrySubmitted&&previous.entryCancelReason==='loop-timeout'){this.disableLoop(previous);return;}
    if(previous&&preset.config.loopMaxBuys&&(previous.loopBuyCount??0)>=preset.config.loopMaxBuys){this.disableLoop(previous);return;}
    if(previous&&(previous.generalCancelRequested||this.generalDeadlineDue({...previous,config:preset.config}))){this.disableLoop(previous);return;}
    if(preset.loopRetryAt&&this.now()<Date.parse(preset.loopRetryAt))return;
    if(previous?.loopSessionStartPrice&&preset.config.loopStopRisePercent){
      try{
        const current=await withReadBudget(8_000,()=>this.gateway.ticker(preset.config.symbol));
        const fresh=this.store.preset(preset.id),latest=this.store.latestPresetRun(preset.id,this.gateway.environment,this.profileKey());
        if(!fresh.loopEnabled||latest?.id!==previous.id)return;
        if(this.checkLoopRise({...latest,config:{...latest.config,loopStopRisePercent:preset.config.loopStopRisePercent}},current))return;
        if(fresh.loopError?.startsWith('Validación de subida de sesión:')){fresh.loopError=undefined;fresh.loopRetryAt=undefined;fresh.loopRetryCount=undefined;this.store.savePreset(fresh);}
      }catch(error){
        const fresh=this.store.preset(preset.id);if(!fresh.loopEnabled)return;
        fresh.loopRetryCount=(fresh.loopRetryCount??0)+1;fresh.loopRetryAt=new Date(this.now()+retryDelay(fresh.loopRetryCount)).toISOString();fresh.loopError=`Validación de subida de sesión: ${this.message(error)}. No se iniciará otra compra sin validar.`;this.store.savePreset(fresh,'LOOP_SESSION_RISE_READ_RETRY');return;
      }
    }
    if(previous?.status==='COMPLETED'){
      if(preset.config.loopReentry==='lower-low'){
        if(!await this.loopBreakReady(preset,previous))return;
      }else{
        const resumeAt=previous.loopRestartAt??(previous.finishedAt&&preset.config.loopBuyWaitMinutes?new Date(Date.parse(previous.finishedAt)+preset.config.loopBuyWaitMinutes*60_000).toISOString():undefined);
        if(resumeAt&&this.now()<Date.parse(resumeAt))return;
      }
    }
    if(!this.admitting||entriesPaused(this.store))return;
    // The next cycle is born from the preset as currently edited, tranches included
    // (position-level tranche edits are synced back into the preset, see
    // setPositionProtectionProfile). The running cycle keeps its own snapshot.
    try{await this.create({...preset.config,scheduledLocal:undefined},randomUUID(),preset.id,previous?.generalStartedAt??previous?.startedAt,previous?{id:previous.loopSessionId??previous.id,buys:previous.loopBuyCount??0,cycle:previous.loopIteration??1,startPrice:previous.loopSessionStartPrice,pnlPercent:previous.loopCumulativePnlPercent,pnlUsdt:previous.loopCumulativePnlUsdt}:undefined);const fresh=this.store.preset(presetId);if(fresh.loopRetryAt||fresh.loopError){fresh.loopRetryAt=undefined;fresh.loopRetryCount=undefined;fresh.loopError=undefined;this.store.savePreset(fresh,'ROBOT_LOOP_CONNECTION_RECOVERED');}}
    catch(e){
      if(isServiceDrainingError(e)||isEntryPauseError(e)||entriesPaused(this.store))return;
      diagnostics.log('error','LOOP_RESTART_ERROR',{presetId,environment:this.gateway.environment},e);if(this.liveBots().some(b=>b.presetId===presetId&&isActiveRun(b)))return;const fresh=this.store.preset(presetId);if(!fresh.loopEnabled)return;if(isTransientError(e)){fresh.loopRetryCount=(fresh.loopRetryCount??0)+1;fresh.loopRetryAt=new Date(this.now()+retryDelay(fresh.loopRetryCount)).toISOString();fresh.loopError=`Conexión temporalmente no disponible: ${this.message(e)}. Se reintentará automáticamente antes de enviar otra compra.`;this.store.savePreset(fresh,'ROBOT_LOOP_RETRY_SCHEDULED');return;}fresh.loopEnabled=false;fresh.loopError=this.message(e);fresh.loopRetryAt=undefined;this.store.savePreset(fresh,'ROBOT_LOOP_RESTART_FAILED');this.store.event(null,`LOOP_ERROR: ${this.message(e)}`);}
  }
  async runLoopRestarts(){
    if(this.loopResuming||entriesPaused(this.store))return;
    return this.runTracked(async()=>{
      if(this.loopResuming)return;
      this.loopResuming=true;
      try{this.retireSecondOpportunities();if(this.admitting)await this.resumeLoops();}finally{this.loopResuming=false;}
    });
  }
  private retireSecondOpportunities(){
    // LEGACY: clear only pending markers; never delete historical children or their orders.
    for(const bot of this.store.secondOpportunityBots().filter(bot=>bot.environment===this.gateway.environment&&this.visibleBot(bot))){bot.secondOpportunityPending=false;bot.secondOpportunityRetryAt=undefined;bot.secondOpportunityError=undefined;this.store.save(bot,'SECOND_OPPORTUNITY_RETIRED');}
  }
  private async resumeLoops(){
    if(!this.admitting||entriesPaused(this.store))return;
    const queue=this.store.get<Array<{id:string;status:string;startDeadlineAt?:string}>>('activation-queue')??[];
    for(const preset of this.store.presets().filter(p=>p.environment===this.gateway.environment&&p.loopEnabled&&p.config.loop)){
      if(!this.admitting)return;
      if(this.preparingPresets.has(preset.id))continue;
      const ownerId=preset.loopStartingActivationId;
      if(ownerId){
        const starter=this.store.findBot(ownerId);
        if(starter){
          this.store.updatePresetState(preset.id,fresh=>fresh.loopStartingActivationId===ownerId?{...fresh,loopStartingActivationId:undefined}:fresh);
          if(starter.status!=='COMPLETED'&&!isRepeatAttemptRestart(starter))continue;
        }else{
          const job=queue.find(entry=>entry.id===ownerId);
          const expired=!!(job?.startDeadlineAt&&this.now()>=Date.parse(job.startDeadlineAt));
          if(job&&(job.status==='queued'||job.status==='running')&&!expired)continue;
          this.store.updatePresetState(preset.id,fresh=>fresh.loopStartingActivationId===ownerId?{...fresh,loopEnabled:false,loopStartingActivationId:undefined,loopRetryAt:undefined,loopError:fresh.loopError??'La activación inicial de la repetición no llegó a crear una orden. Puedes iniciarla de nuevo con Play.'}:fresh,'ROBOT_LOOP_ORPHAN_FLAG_CLEARED');
          continue;
        }
      }
      const latest=this.store.latestPresetRun(preset.id,this.gateway.environment,this.profileKey());
      if(latest&&(latest.status==='COMPLETED'||isRepeatAttemptRestart(latest)))await this.restartLoop(preset.id);
      else if(!latest||!isActiveRun(latest)){this.store.updatePresetState(preset.id,fresh=>({...fresh,loopEnabled:false,loopStartingActivationId:undefined,loopRetryAt:undefined,loopError:fresh.loopError??'La repetición no tiene una entrada pendiente ni un ciclo que reanudar. Puedes iniciar otra activación con Play.'}),'ROBOT_LOOP_ORPHAN_FLAG_CLEARED');}
    }
  }
  private async monitorExit(bot:Bot){
    if(bot.stopProtection?.pending){
      if((bot.stopProtection.retryAt??0)>this.now())return;
      await this.protectionOrders.reconcile(bot);
      if(bot.stopProtection.pending)return;
    }
    if(!bot.tradingDisabled||!bot.exitOrder)return;
    const order=this.gateway.orderById
      ? await this.gateway.orderById(bot.config.symbol,bot.exitOrder.orderId)
      : await this.gateway.order(bot.config.symbol,bot.exitClientId,bot.exitOrder?.orderId,bot.exitSubmittedAt);
    if(!order)throw new Error('Salida no encontrada: revisión manual; el robot continúa desactivado');
    if(order.orderId!==bot.exitOrder.orderId)throw new Error('Binance devolvió otra venta; se seguirá verificando la protección');
    if(terminal.has(order.status))bot.exitClientId=order.clientOrderId;
    this.verify(bot,order,'SELL');this.protectionOrders.observeOrder(bot,order);bot.exitOrder=order;bot.exitConfirmedAt=new Date(this.now()).toISOString();this.store.order(bot.environment,order,this.botProfileKey(bot));
    if(order.status==='FILLED'){
      const exits=[...(bot.exitOrderHistory??[]),order];
      const buy=bot.entryOrder;
      if(!buy||buy.side!=='BUY'||buy.symbol!==bot.config.symbol
        ||new Set(exits.map(exit=>exit.orderId)).size!==exits.length
        ||exits.some(exit=>exit.side!=='SELL'||exit.symbol!==bot.config.symbol||exit.orderId===buy.orderId)){
        throw new Error('Las órdenes ejecutadas no coinciden con la posición. Revisa la conciliación.');
      }
      const load=(tradeOrder:Order)=>confirmedFills(this.gateway,tradeOrder,this.store.orderFills(bot.environment,tradeOrder.symbol,tradeOrder.orderId,this.botProfileKey(bot)));
      const [buyFills,...exitFills]=await Promise.all([load(buy),...exits.filter(exit=>D(exit.executedQty).gt(0)).map(load)]);
      const fills=exitFills.flat();
      const allFills=[...buyFills,...fills];
      if(new Set(allFills.map(fill=>fill.id)).size!==allFills.length)throw new Error('Hay ejecuciones duplicadas. Esperando conciliación antes de registrar el resultado.');
      this.store.fills(bot.environment,bot.config.symbol,buyFills,this.botProfileKey(bot));
      this.store.fills(bot.environment,bot.config.symbol,fills,this.botProfileKey(bot));
      const fees:Record<string,string>={};for(const f of allFills)fees[f.commissionAsset]=D(fees[f.commissionAsset]??0).add(f.commission).toFixed();bot.fees=fees;
      bot.feesComplete=Object.keys(fees).every(asset=>asset==='USDT'||asset===bot.config.symbol.slice(0,-4));
      let otherFees=D(0),otherFeesComplete=true;if(bot.config.loopMaxLossPercent||bot.config.stopProtection){for(const asset of Object.keys(fees).filter(a=>a!=='USDT'&&a!==bot.config.symbol.slice(0,-4))){try{otherFees=otherFees.add(D(fees[asset]).mul(await withReadBudget(8_000,()=>this.gateway.ticker(asset+'USDT'))));}catch{otherFeesComplete=false;break;}}bot.feesComplete=otherFeesComplete;}
      const soldQty=sumFills(fills,'qty'),soldQuote=sumFills(fills,'quoteQty');
      const fraction=soldQty.div(bot.sellableQty!);const cost=D(bot.buyCost!).mul(fraction);const sellFee=fills.filter(f=>f.commissionAsset==='USDT').reduce((s,f)=>s.add(f.commission),D(0));
      const sellBaseFee=fills.filter(f=>f.commissionAsset===bot.config.symbol.slice(0,-4)).reduce((s,f)=>s.add(f.commission),D(0));
      bot.averageSellPrice=soldQuote.div(soldQty).toFixed();
      bot.realizedPnl=soldQuote.sub(sellFee).sub(cost).sub(sellBaseFee.mul(bot.averageSellPrice)).sub(otherFees).toFixed();bot.realizedPercent=cost.gt(0)?D(bot.realizedPnl).div(cost).mul(100).toFixed(2):'0';
      bot.feesUsdt=D(fees.USDT??0).add(D(fees[bot.config.symbol.slice(0,-4)]??0).mul(bot.averageBuyPrice!)).add(otherFees).toFixed();
      bot.remainingQty=Decimal.max(0,D(bot.sellableQty!).sub(soldQty).sub(sellBaseFee)).toFixed();bot.status='COMPLETED';const lastFillTime=fills.reduce((latest,fill)=>Math.max(latest,fill.time),0);const completedAt=Number.isFinite(lastFillTime)&&lastFillTime>0&&lastFillTime<=this.now()?lastFillTime:this.now();bot.finishedAt=new Date(completedAt).toISOString();if(bot.config.loop&&!bot.config.loopReentry&&bot.config.loopBuyWaitMinutes&&!bot.loopLimitReached&&!bot.loopRiseStopped)bot.loopRestartAt=new Date(completedAt+bot.config.loopBuyWaitMinutes*60_000).toISOString();bot.error=undefined;bot.secondOpportunityPending=false;
      if(bot.config.loop){if(bot.loopCumulativePnlPercent===undefined)bot.loopCumulativePnlPercent=this.oldLoopPnl(bot,bot.id);const pct=cost.gt(0)?D(bot.realizedPnl).div(cost).mul(100):D(0);bot.loopCumulativePnlPercent=D(bot.loopCumulativePnlPercent??0).sub(bot.loopCountedPnlPercent??0).add(pct).toFixed();bot.loopCountedPnlPercent=pct.toFixed();bot.loopCumulativePnlUsdt=D(bot.loopCumulativePnlUsdt??0).sub(bot.loopCountedPnlUsdt??0).add(bot.realizedPnl).toFixed();bot.loopCountedPnlUsdt=bot.realizedPnl;}
      if(bot.marketStrategyState?.watch.phase==='holding'){
        const strategy=this.strategyEvent(bot,{kind:'position-closed',at:this.now(),netPct:Number(bot.realizedPercent??0)});
        if(strategy?.watch.phase!=='watching')this.disableLoop(bot);
      }
      this.store.save(bot,'SELL_FILLED_COMPLETED');
      if(bot.config.loop)this.checkLoopLoss(bot);
      this.recordTelegramTrade({...order,cummulativeQuoteQty:soldQuote.toFixed()},bot);
      if(bot.config.loop&&bot.presetId)queueMicrotask(()=>{void this.restartLoop(bot.presetId!);});return;
    }
    if(terminal.has(order.status)){
      if(this.protectionOrders.startRecovery(bot)){this.store.save(bot);return;}
      this.disableLoop(bot);
      bot.error=`POSICIÓN SIN PROTECCIÓN: salida ${order.status}. El seguimiento está detenido.`;
    }else if(!bot.externalExit)bot.error=undefined;
    // Statistics are read-only and never drive a trading decision.
    if(bot.config.stopProtection||!this.backgroundAllowed()){this.store.save(bot);return;}
    try{
      const p=await this.gateway.ticker(bot.config.symbol);bot.price=p;bot.priceUpdatedAt=new Date(this.now()).toISOString();bot.priceError=undefined;
      bot.highest=Decimal.max(bot.highest??bot.averageBuyPrice??p,p).toFixed();bot.lowest=Decimal.min(bot.lowest??bot.averageBuyPrice??p,p).toFixed();bot.maxDrawdown=Decimal.max(bot.maxDrawdown??0,D(bot.highest).sub(p).div(bot.highest).mul(100)).toFixed(2);bot.maxPnl=D(bot.highest).mul(bot.sellableQty!).sub(bot.buyCost!).toFixed();bot.maxPnlPercent=D(bot.maxPnl).div(bot.buyCost!).mul(100).toFixed(2);
    }catch(error){bot.priceError=this.message(error);diagnostics.log('warn','POSITION_PRICE_ERROR',{botId:bot.id,environment:bot.environment,symbol:bot.config.symbol},error);}
    this.store.save(bot);
  }
  async reprotect(id:string){return this.exclusiveBot(id,async()=>{
    const bot=this.store.bot(id);
    if(bot.config.stopProtection)throw new Error('Usa Retomar seguimiento en Asegurar tramos para esta posición');
    if(bot.environment!==this.gateway.environment)throw new Error('El robot pertenece a otro entorno');
    if(bot.status!=='MONITORING_ONLY'||!bot.tradingDisabled||!bot.exitOrder||!bot.buyCost)throw new Error('No hay una venta cancelada confirmada que se pueda volver a proteger');
    const previous=await this.gateway.order(bot.config.symbol,bot.exitClientId,bot.exitOrder.orderId,bot.exitSubmittedAt);
    if(!previous)throw new Error('No se pudo confirmar la venta anterior en Binance; no se creará otra');
    this.verify(bot,previous,'SELL');bot.exitOrder=previous;bot.exitConfirmedAt=new Date(this.now()).toISOString();this.store.order(bot.environment,previous,this.botProfileKey(bot));
    if(previous.status==='FILLED'){await this.monitorExit(bot);return this.store.bot(id);}
    if(!['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH'].includes(previous.status))throw new Error('La venta anterior sigue activa o sin confirmar; no se creará otra');
    const remaining=D(previous.origQty).sub(previous.executedQty);
    if(!remaining.gt(0))throw new Error('No queda cantidad de la venta anterior que volver a proteger');
    const previousFills=await this.gateway.fills(bot.config.symbol,previous.orderId);
    if(!sumFills(previousFills,'qty').eq(previous.executedQty)||!sumFills(previousFills,'quoteQty').eq(previous.cummulativeQuoteQty))throw new Error('Las ejecuciones de la venta anterior aún no están completas; no se creará otra');
    if(!this.gateway.openOrders)throw new Error('No se pueden verificar otras ventas abiertas para esta moneda');
    const open=await this.gateway.openOrders(bot.config.symbol);
    if(open.some(order=>order.side==='SELL'))throw new Error('Hay otra venta abierta para esta moneda; revísala antes de crear protección');
    const info=await this.symbolInfo(bot.config.symbol);
    if(!info)throw new Error('La moneda no está disponible para crear la protección');
    const account=await this.gateway.account(),free=D(account.balances.find(balance=>balance.asset===info.baseAsset)?.free??0);
    const current=await this.gateway.ticker(info.symbol);
    const exitQty=quantity(remaining,info,current);
    if(free.lt(exitQty))throw new Error('Saldo libre inferior a la cantidad pendiente de proteger; revisa movimientos externos');
    const generation=(bot.exitRearmCount??0)+1;
    const clientId=`rs${bot.id.replaceAll('-','').slice(0,26)}r${generation.toString(36)}`;
    const params:Record<string,string>={...bot.exitParams,symbol:info.symbol,side:'SELL',type:'STOP_LOSS',quantity:exitQty,newClientOrderId:clientId};
    if(!params.stopPrice&&!params.trailingDelta)throw new Error('Faltan los parámetros de la venta anterior; revisión manual requerida');
    const priorHistory=bot.exitOrderHistory??[],priorParams=bot.exitParams,priorSubmittedAt=bot.exitSubmittedAt,priorExitQty=bot.exitQty,priorExternal=bot.externalExit;
    bot.exitOrderHistory=[...priorHistory,previous];bot.exitRearmCount=generation;
    bot.exitClientId=clientId;bot.exitOrder=undefined;bot.exitQty=exitQty;bot.exitParams=params;
    bot.exitSubmitted=true;bot.exitSubmittedAt=new Date(this.now()).toISOString();bot.externalExit=false;bot.tradingDisabled=false;bot.status='EXIT_CREATING';bot.error='Reprotección enviada; esperando confirmación de Binance.';
    this.store.save(bot,'EXIT_REPROTECTION_SENT');
    try{const order=await this.gateway.place(params);this.acceptExit(bot,order);}
    catch(error){
      if(error instanceof BinanceError&&!error.ambiguous){
        bot.exitClientId=previous.clientOrderId;bot.exitOrder=previous;bot.exitOrderHistory=priorHistory;
        bot.exitParams=priorParams;bot.exitSubmittedAt=priorSubmittedAt;bot.exitQty=priorExitQty;bot.exitSubmitted=true;bot.externalExit=priorExternal;
        bot.tradingDisabled=true;bot.status='MONITORING_ONLY';
      }
      bot.error=`POSICIÓN SIN PROTECCIÓN: ${this.message(error)}`;this.store.save(bot,'EXIT_REPROTECTION_ERROR');
    }
    return this.store.bot(id);
  });}
  private async settleUserStop(bot:Bot,entry:Order){
    if(!terminal.has(entry.status)){
      if(bot.marketStrategyState){
        const at=this.now(),last=bot.marketStrategyState.lastCancelAttemptAt;
        if(last!==undefined&&at-last<3000)return;
        bot.marketStrategyState.lastCancelAttemptAt=at;
        this.store.save(bot,'MARKET_STRATEGY_CANCEL_SENT');
      }
      try{await this.gateway.cancel(bot.config.symbol,bot.entryClientId);}catch{/* Confirm the outcome independently, including a simultaneous fill. */}
      const confirmed=await this.gateway.order(bot.config.symbol,bot.entryClientId,bot.entryOrder?.orderId,bot.entryAttemptStartedAt);
      if(!confirmed)throw new Error('Cancelación de entrada sin confirmar; el loop está detenido y se seguirá consultando Binance');
      this.verify(bot,confirmed,'BUY');entry=confirmed;
    }
    bot.entryOrder=entry;this.store.order(bot.environment,entry,this.botProfileKey(bot));
    if(!terminal.has(entry.status))throw new Error('La entrada aún no confirma su cancelación; el loop está detenido y se reintentará');
    bot.pursuitCancelRequested=false;
    if(D(entry.executedQty).gt(0)){
      if(bot.marketStrategyState)this.strategyEvent(bot,{kind:'buy-filled',at:this.now()});
      // Protect any completed purchase; an existing SELL is queried and kept intact.
      bot.status='ENTRY_FILLED';this.store.save(bot,'USER_STOP_PURCHASE_CONFIRMED');
      await this.protect(bot);
    }else{
      if(bot.marketStrategyState)this.strategyEvent(bot,{kind:'buy-cancelled',at:this.now()});
      bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=undefined;
      if(bot.loopRiseStopped)bot.error=loopRiseMessage(bot);
      if(bot.generalCancelRequested)bot.error=`Entrada cancelada por plazo general de ${bot.config.cancelAfterMinutes} minutos agotado.`;
      this.store.save(bot,'USER_STOP_ENTRY_CANCELLED');
    }
  }
  requestStop(id:string){
    const bot=this.store.bot(id);if(bot.environment!==this.gateway.environment)throw new Error('El robot pertenece a otro entorno');
    this.disableLoop(bot);bot.userStopRequested=true;bot.secondOpportunityPending=false;bot.pursuitCancelRequested=false;
    if(bot.marketStrategyState)this.strategyEvent(bot,{kind:'stop',at:this.now()});
    if(bot.stopProtection){
      bot.stopProtection.resumedAfterStop=false;
      if(!bot.stopProtection.pending)bot.stopProtection.recovering=false;
    }
    if(bot.secondOpportunityId&&this.store.hasBot(bot.secondOpportunityId))this.requestStop(bot.secondOpportunityId);
    if(!bot.entrySubmitted&&!bot.buyCost&&!bot.exitSubmitted&&!bot.exitOrder){bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=undefined;}
    this.store.save(bot,'ROBOT_STOP_REQUESTED_BY_USER');return bot;
  }
  async cancel(id:string){this.requestStop(id);return this.exclusiveBot(id,async()=>{
    const bot=this.store.bot(id);
    if(bot.environment!==this.gateway.environment)throw new Error('El robot pertenece a otro entorno');
    this.disableLoop(bot);
    bot.userStopRequested=true;bot.pursuitCancelRequested=false;this.store.save(bot,'ROBOT_STOP_REQUESTED_BY_USER');
    if(finalBot.has(bot.status)||bot.tradingDisabled)return bot;
    if(!bot.entrySubmitted){bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=new Date(this.now()).toISOString();bot.error=undefined;this.store.save(bot,'SCHEDULE_CANCELLED');return bot;}
    try{
      const current=await this.queryEntry(bot);if(!current){await this.settleMissingEntry(bot);return this.store.bot(id);}
      this.verify(bot,current,'BUY');await this.settleUserStop(bot,current);
    }catch(e){diagnostics.log('error','ROBOT_ERROR',{botId:bot.id,presetId:bot.presetId,environment:bot.environment,symbol:bot.config.symbol,status:bot.status,entrySubmitted:bot.entrySubmitted,userStopRequested:bot.userStopRequested},e);bot.error=this.message(e);bot.status=bot.buyCost?'EXIT_CREATING':'ERROR';this.store.save(bot,'USER_STOP_PENDING_CONFIRMATION');throw e;}
    return this.store.bot(id);
  });}
}
