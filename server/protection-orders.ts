import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import type { Bot, Order, SymbolInfo } from '../shared/types';
import { effectiveEntryConfig } from '../shared/config-migration';
import { trailingRange } from '../shared/market-limits';
import { gainPrice, reachedTier, trailingFloor, type ProtectionAction, type ProtectionTier } from '../shared/stop-protection';
import { BinanceError, type Gateway } from './binance';
import { bips, D, filter, floorStep, price, quantity } from './rules';
import type { Store } from './store';
import { confirmedFills, confirmPositionExits, existingExitParams } from './protection-positions';
import { protectionReachedEvent } from './protection-activity';
import { purchaseTime, recordTrailingPeak } from './protection-peaks';

type State = NonNullable<Bot['stopProtection']>;
type Pending = NonNullable<State['pending']>;
export const hasWorkingExit = (order?:Order) => !!order && ['NEW','PARTIALLY_FILLED'].includes(order.status);
export const protectionState = ():State => ({reached:-1, applied:-1, fallback:false});
const managedTypes = ['STOP_LOSS','STOP_LOSS_LIMIT','MARKET'];
const recoverable = new Set(['CANCELED','REJECTED','EXPIRED','EXPIRED_IN_MATCH']);
function proposedFloor(params:Record<string,string>,current:string){
  if(params.stopPrice)return D(params.stopPrice);
  if(params.trailingDelta)return trailingFloor(current,Number(params.trailingDelta)/100);
}
function tierCanImprove(tier:ProtectionTier,buy:string,floor:Decimal,info:SymbolInfo){
  if(tier.mode==='trailing')return true;
  try{return D(price(gainPrice(buy,tier.gain),info,'up')).gt(floor);}
  catch{return false;}
}
function protectionCandidates(tier:ProtectionTier,buy:string,market:string,info:SymbolInfo,canApplyStop:boolean,hasFallback:boolean):ProtectionAction[]{
  if(tier.mode==='trailing')return [{mode:'trailing',percent:tier.percent}];
  const level=gainPrice(buy,tier.gain).toFixed();
  let trigger:string;
  try{trigger=price(level,info,'up');}
  catch{return [];}
  if(D(market).gt(trigger))return canApplyStop?[{mode:'stop',level}]:[];
  return tier.fallback&&!hasFallback?[tier.fallback]:[];
}
export function recoveryTrailingPercent(configured:number,info:SymbolInfo){
  const range=trailingRange(info,'SELL');
  return range?Math.min(range.max,Math.max(range.min,Number(D(configured).toDecimalPlaces(2)))):undefined;
}
export function autoProtectionPaused(bot:Bot){
  const state=bot.stopProtection;
  return !!(state?.userPaused||state?.paused?.startsWith('Seguimiento pausado.')||bot.userStopRequested&&!state?.resumedAfterStop);
}

export class ProtectionOrders {
  constructor(private store:Store, private gateway:()=>Gateway, private now:()=>number, private profileForBot?:(bot:Bot)=>string) {}
  private profileKey(bot:Bot){return this.profileForBot?.(bot)??this.store.botProfileKey(bot.id);}

  recordPeak(bot:Bot,high:string,at:number,source:'live'|'history'){
    const profile=bot.config.stopProtection;
    if(!profile||!bot.averageBuyPrice||!Number.isFinite(at)||at<purchaseTime(bot)||autoProtectionPaused(bot))return false;
    const state=bot.stopProtection??=protectionState();
    if(state.paused)return false;
    // Earlier prices establish the starting tier, but cannot trigger a new exit.
    if(state.profileChangedAt!==undefined&&at<=state.profileChangedAt)return false;
    if(!state.peakPrice||D(high).gt(state.peakPrice)){state.peakPrice=high;state.peakAt=at;}
    const reached=reachedTier(profile,bot.averageBuyPrice,high);
    if(reached>state.reached){
      state.reached=reached;
      state.reachedViaHistory=source==='history';
      return true;
    }
    if(source==='live'&&reached>=0&&reached===state.reached)state.reachedViaHistory=false;
    return false;
  }

  private requireOrder(bot:Bot, order:Order, clientId:string, expected?:Record<string,string>) {
    if (order.symbol !== bot.config.symbol || order.side !== 'SELL' || order.clientOrderId !== clientId || !managedTypes.includes(order.type) ||
        expected && (order.type !== expected.type || !D(order.origQty).eq(expected.quantity))) {
      throw new Error('La venta confirmada no coincide con la posición o la cantidad enviada');
    }
  }

  rememberOrder(bot:Bot, order:Order) {
    bot.exitOrderHistory ??= [];
    const existing = bot.exitOrderHistory.findIndex(previous => previous.orderId === order.orderId);
    if (existing >= 0) bot.exitOrderHistory[existing] = order;
    else bot.exitOrderHistory.push(order);
    this.store.order(bot.environment,order,this.profileKey(bot));
  }

  attach(bot:Bot, order:Order, params:Record<string,string>, external:boolean, high?:string, manualStopTier?:number) {
    this.requireOrder(bot, order, params.newClientOrderId);
    if (bot.exitOrder && bot.exitOrder.orderId !== order.orderId) this.rememberOrder(bot, bot.exitOrder);
    bot.exitOrder = order;
    bot.exitClientId = order.clientOrderId;
    bot.exitParams = params;
    bot.exitQty = order.origQty;
    bot.exitSubmitted = true;
    bot.exitConfirmedAt = new Date(this.now()).toISOString();
    bot.externalExit = external;
    bot.tradingDisabled = true;
    bot.status = 'MONITORING_ONLY';
    bot.error = undefined;
    const state = bot.stopProtection!;
    if(state.trailingPeak?.orderId!==order.orderId||state.trailingPeak?.startedAt!==order.trailingTime)state.trailingPeak=undefined;
    this.recordGatewayTrailingPeak(bot);
    state.high = high;
    state.manualStopTier = manualStopTier;
    state.pending = undefined;
    state.retryAt = undefined;
    state.recovering = false;
    state.recoverySince = undefined;
    state.recoveryAttempts = undefined;
    state.paused = undefined;
    state.userPaused = false;
    this.store.order(bot.environment,order,this.profileKey(bot));
    this.store.save(bot,'STOP_PROTECTION_EXIT_CONFIRMED');
  }

  observeOrder(bot:Bot, order:Order) {
    if (!bot.config.stopProtection) return;
    const state = bot.stopProtection ??= protectionState();
    if (state.pending || state.recovering || state.paused || order.status === 'FILLED') return;
    if (hasWorkingExit(order)&&bot.exitOrder?.orderId === order.orderId && (
      !D(order.stopPrice || 0).eq(bot.exitOrder.stopPrice || 0) ||
      (order.trailingDelta ?? 0) !== (bot.exitOrder.trailingDelta ?? 0) || !D(order.origQty).eq(bot.exitOrder.origQty)
    )) state.paused = 'La protección cambió fuera del robot.';
    if (state.paused) this.store.save(bot,'STOP_PROTECTION_PAUSED',undefined,[],undefined,[{kind:'paused',at:this.now(),data:{kind:'paused',reason:'auto'}}]);
  }

  startRecovery(bot:Bot) {
    if(bot.manualSaleWatch)return false;
    const order=bot.exitOrder;
    if(!order||!recoverable.has(order.status)||!bot.entryOrder||!bot.buyCost||!bot.sellableQty||autoProtectionPaused(bot))return false;
    const state=bot.stopProtection??=protectionState();
    if(state.pending||state.recovering)return true;
    state.paused=undefined;
    state.recovering=true;
    state.recoverySince=this.now();
    state.retryAt=this.now();
    bot.error='Salida sin protección confirmada. El robot está verificando cuánto queda para restaurarla.';
    this.store.save(bot,'EXIT_AUTO_RECOVERY_STARTED');
    return true;
  }

  private async restore(bot:Bot,info:SymbolInfo,current:string) {
    const state=bot.stopProtection!;
    const gateway=this.gateway();
    const previous=bot.exitOrder!;
    const buy=bot.entryOrder!;
    const buys=await confirmedFills(gateway,buy,this.store.orderFills(bot.environment,buy.symbol,buy.orderId,this.profileKey(bot)));
    const verified=await confirmPositionExits(this.store,gateway,bot,info,current,buys,'auto');
    if(this.store.trackingRemoved(bot.id)||autoProtectionPaused(this.store.bot(bot.id)))return;
    if(verified.selected){
      const selected=verified.selected;
      const claimed=this.store.liveBots().some(other=>other.id!==bot.id&&other.environment===bot.environment&&
        other.config.symbol===info.symbol&&other.exitOrder?.orderId===selected.orderId);
      if(claimed)throw new Error('La venta ya pertenece a otra posición');
      this.attach(bot,selected,existingExitParams(selected),true);
      return;
    }
    const exit=effectiveEntryConfig(bot.config,bot.pursuitUsed,bot.entryStrategy==='pullback');
    const index=state.reached;
    const tier=bot.config.stopProtection?.tiers[index];
    const previousFixed=previous.stopPrice&&D(previous.stopPrice).gt(0);
    const beforeDelta=Number(previous.trailingDelta??(previousFixed?0:bot.exitParams?.trailingDelta)??0)/100;
    const stop=previous.stopPrice&&D(previous.stopPrice).gt(0)&&!beforeDelta?previous.stopPrice:undefined;
    const initialLevel=gainPrice(bot.averageBuyPrice!,-exit.exitPercent).toFixed();
    const original:ProtectionAction=beforeDelta>0?{mode:'trailing',percent:beforeDelta}:stop?{mode:'stop',level:stop}:
      exit.exitMode==='trailing'?{mode:'trailing',percent:exit.exitPercent}:{mode:'stop',level:initialLevel};
    const retained=state.profileSwitchTier!==undefined;
    const desired=tier&&index>(state.profileSwitchTier??-1)&&(state.manualStopTier===undefined||index>state.manualStopTier)
      ?protectionCandidates(tier,bot.averageBuyPrice!,current,info,true,false).filter(action=>action.mode!=='market'):[];
    const reserve=recoveryTrailingPercent(exit.exitPercent,info);
    const preferPrevious=retained||state.manualStopTier!==undefined;
    const originalChoice={action:original,index:state.applied,fallback:state.fallback,manualStopTier:state.manualStopTier};
    const tierChoices=desired.map(action=>({action,index,fallback:tier?.mode==='stop'&&action.mode==='trailing',manualStopTier:undefined}));
    const choices=[
      ...(preferPrevious?[originalChoice,...tierChoices]:[...tierChoices,originalChoice]),
      ...(reserve===undefined?[]:[{action:{mode:'trailing' as const,percent:reserve},index:preferPrevious||!tier?state.applied:index,fallback:true,manualStopTier:state.manualStopTier,reserve:true}]),
    ];
    let best:{choice:typeof choices[number];params:Record<string,string>;floor:Decimal}|undefined;
    for(const choice of choices){
      if(best&&(!preferPrevious||'reserve' in choice))break;
      if(best&&tier&&!tierCanImprove(tier,bot.averageBuyPrice!,best.floor,info))break;
      let params:Record<string,string>;
      try{params=this.makeParams(bot,verified.amount,choice.action,current,info);}catch{continue;}
      const floor=proposedFloor(params,current);
      if(floor&&(!best||floor.gt(best.floor)))best={choice,params,floor};
    }
    if(best){
      const {choice,params}=best;
      await this.submit(bot,params,choice.action,current,choice.index,choice.fallback,undefined,choice.manualStopTier);
      return;
    }
    bot.error='Posición sin protección confirmada. Ninguna salida es válida al precio actual; se volverá a intentar.';
    this.store.save(bot);
  }

  private observedFloor(bot:Bot) {
    const order = bot.exitOrder;
    const percent = Number(order?.trailingDelta ?? bot.exitParams?.trailingDelta ?? 0) / 100;
    const peak=bot.stopProtection?.trailingPeak;
    if(percent>0){
      return peak&&order&&peak.orderId===order.orderId&&peak.startedAt===order.trailingTime
        ?trailingFloor(peak.high,percent):undefined;
    }
    return order?.stopPrice && D(order.stopPrice).gt(0) ? D(order.stopPrice) : undefined;
  }

  private recordGatewayTrailingPeak(bot:Bot){
    const order=bot.exitOrder;
    if(!order?.trailingTime||order.trailingTime<=0)return;
    const high=this.gateway().observedSellHigh?.(order);
    if(high)recordTrailingPeak(bot,high,order.trailingTime);
  }

  private makeParams(bot:Bot, amount:string, action:ProtectionAction, market:string, info:SymbolInfo) {
    if (action.mode === 'market' && !info.orderTypes.includes('MARKET') && this.gateway().environment !== 'demo') throw new Error('Venta Market no disponible para esta moneda');
    const marketLot = action.mode === 'market' ? filter(info,'MARKET_LOT_SIZE') : undefined;
    const base = marketLot ? floorStep(amount,String(marketLot.stepSize)) : amount;
    if (marketLot && (D(base).lt(String(marketLot.minQty)) || D(String(marketLot.maxQty)).gt(0) && D(base).gt(String(marketLot.maxQty)))) throw new Error('Cantidad fuera de MARKET_LOT_SIZE');
    const stop = action.mode === 'stop' ? price(action.level,info,'up') : undefined;
    if (stop && D(stop).gte(market)) throw new Error('El precio cruzó el stop objetivo');
    const qty = quantity(base,info,stop ?? market);
    return {symbol:info.symbol,side:'SELL',type:action.mode==='market'?'MARKET':'STOP_LOSS',quantity:qty,
      newClientOrderId:`rs${randomUUID().replaceAll('-','')}`,
      ...(stop ? {stopPrice:stop} : {}),
      ...(action.mode === 'trailing' ? {trailingDelta:bips(action.percent,info,'SELL')} : {}),
    };
  }

  async submit(bot:Bot, params:Record<string,string>, action:ProtectionAction, current:string, tier:number, fallback:boolean, previous?:Order, manualStopTier?:number, initialReplacement?:boolean) {
    const gateway = this.gateway();
    if (previous && !gateway.replaceExit) throw new Error('Este entorno no admite reemplazar la protección');
    const pending:Pending = {
      params, action, tier, fallback, previous, manualStopTier, initialReplacement, initialHigh:current, sentAt:new Date(this.now()).toISOString(),
      ...(previous ? {cancelId:`rc${randomUUID().replaceAll('-','')}`} : {}),
    };
    bot.stopProtection!.pending = pending;
    bot.stopProtection!.retryAt = this.now() + 3000;
    this.store.save(bot,'STOP_PROTECTION_CHANGE_SENT');
    try {
      if (!previous) { this.accept(bot, pending, await gateway.place(params)); return; }
      const result = await gateway.replaceExit!(previous,pending.cancelId!,params);
      if (result.cancelResult === 'SUCCESS' && result.newOrderResult === 'SUCCESS' && result.newOrderResponse) {
        this.accept(bot,pending,result.newOrderResponse,result.cancelResponse);
        return;
      }
      if (result.newOrderResult === 'FAILURE' || result.newOrderResult === 'NOT_ATTEMPTED') {
        pending.rejected = true;
        this.store.save(bot,'STOP_PROTECTION_REPLACEMENT_REJECTED');
        await this.reconcile(bot,result.cancelResult === 'SUCCESS' ? result.cancelResponse : undefined);
      }
    } catch (error) {
      if (!bot.stopProtection?.pending) throw error;
      if (error instanceof BinanceError && !error.ambiguous) {
        pending.rejected = true;
        this.store.save(bot,'STOP_PROTECTION_ORDER_REJECTED');
        await this.reconcile(bot);
        return;
      }
      bot.error = `Reemplazo pendiente de confirmar: ${error instanceof Error ? error.message : 'respuesta incierta'}`;
      this.store.save(bot,'STOP_PROTECTION_CONFIRMATION_PENDING');
    }
  }

  private cancelled(bot:Bot,pending:Pending, order:Order) {
    const previous = pending.previous;
    if (!previous || order.orderId !== previous.orderId || order.symbol !== bot.config.symbol || order.side !== 'SELL' ||
        ![previous.clientOrderId,pending.cancelId].includes(order.clientOrderId) || order.status !== 'CANCELED' || !D(order.executedQty).eq(previous.executedQty)) {
      throw new Error('La cancelación de la venta anterior requiere revisión');
    }
    return order;
  }

  private accept(bot:Bot, pending:Pending, order:Order, canceled?:Order) {
    this.requireOrder(bot,order,pending.params.newClientOrderId,pending.params);
    if (pending.previous) bot.exitOrder = this.cancelled(bot,pending,canceled!);
    const state = bot.stopProtection!;
    if(hasWorkingExit(order)||order.status==='FILLED'){
      state.applied = pending.tier;
      state.fallback = pending.fallback;
      if(state.profileSwitchTier!==undefined&&pending.tier>state.profileSwitchTier)state.profileSwitchTier=undefined;
    }
    bot.exitSubmittedAt = pending.sentAt;
    this.attach(bot,order,pending.params,false,pending.action.mode === 'trailing' ? pending.initialHigh : undefined,
      hasWorkingExit(order)?pending.manualStopTier:undefined);
    if (!hasWorkingExit(order) && order.status !== 'FILLED') {
      state.paused = `Binance devolvió una venta ${order.status}. Revisa la cantidad pendiente.`;
      this.store.save(bot,'STOP_PROTECTION_EXIT_TERMINAL');
    }
  }

  async reconcile(bot:Bot, canceled?:Order) {
    const state = bot.stopProtection!, pending = state.pending;
    if (!pending) return;
    const gateway = this.gateway();
    const symbol = bot.config.symbol;
    const previous = pending.previous;
    const old = canceled ?? (previous ? await this.lookup(bot, previous, pending.cancelId) : undefined);
    const newOrder = !pending.rejected ? await gateway.order(symbol,pending.params.newClientOrderId,undefined,pending.sentAt) : undefined;
    if (newOrder) { this.accept(bot,pending,newOrder,old); return; }
    if (!pending.rejected && !(await gateway.confirmEntryAbsent?.(symbol,pending.params.newClientOrderId,pending.sentAt))) return;
    if (previous && !old) return;
    state.pending = undefined;
    state.retryAt = this.now() + 1500;
    if (old) {
      this.requireOrder(bot,old,old.clientOrderId);
      bot.exitOrder = old;
      bot.exitClientId = old.clientOrderId;
      if (old.status === 'CANCELED' && old.clientOrderId === pending.cancelId || canceled?.status === 'CANCELED') {
        this.cancelled(bot,pending,old);
        state.recovering = !autoProtectionPaused(bot);
        state.recoverySince ??= this.now();
        state.retryAt = this.now();
      } else if (!hasWorkingExit(old) && old.status !== 'FILLED') {
        state.paused = 'La venta anterior terminó fuera del reemplazo. Revisa la posición.';
      }
      if(pending.initialReplacement&&hasWorkingExit(old)){
        state.paused='Binance conservó el stop anterior. Retoma el seguimiento para revisar el reemplazo.';
        bot.error=state.paused;
      }
    }
    if (!hasWorkingExit(bot.exitOrder) && bot.exitOrder?.status !== 'FILLED') {
      bot.error = 'Posición sin protección confirmada. Revisa el estado de la venta.';
      if (!state.recovering) state.paused ??= bot.error;
    }
    this.store.save(bot,'STOP_PROTECTION_REPLACEMENT_RESOLVED');
  }

  async lookup(bot:Bot, order:Order, alternate?:string) {
    const gateway = this.gateway();
    const current = gateway.orderById ? await gateway.orderById(bot.config.symbol,order.orderId) : await gateway.order(bot.config.symbol,order.clientOrderId,order.orderId);
    if (current && (current.orderId !== order.orderId || ![order.clientOrderId,alternate].includes(current.clientOrderId))) throw new Error('Otra orden ocupa la referencia de la venta');
    return current;
  }

  async initialStop(bot:Bot, amount:string, level:string, market:string, info:SymbolInfo, previous?:Order) {
    const action:ProtectionAction = {mode:'stop',level};
    const params = this.makeParams(bot,amount,action,market,info);
    if(previous){
      const state=bot.stopProtection!;
      if(!previous.trailingDelta&&D(previous.stopPrice??0).eq(params.stopPrice!)&&D(previous.origQty).eq(params.quantity)){
        this.attach(bot,previous,existingExitParams(previous),true,state.high,state.manualStopTier);
        return;
      }
      bot.exitOrder=previous;
      bot.exitClientId=previous.clientOrderId;
      bot.exitParams=existingExitParams(previous);
      bot.exitQty=previous.origQty;
      bot.exitSubmitted=true;
      bot.externalExit=true;
      bot.error=undefined;
      state.paused=undefined;
      state.userPaused=false;
      await this.submit(bot,params,action,market,state.applied,false,previous,state.reached,true);
      return;
    }
    await this.submit(bot,params,action,market,bot.stopProtection!.applied,false);
  }

  async manualStop(bot:Bot, previous:Order, action:Exclude<ProtectionAction,{mode:'market'}>, market:string, info:SymbolInfo) {
    const params=this.makeParams(bot,previous.origQty,action,market,info);
    if(!D(params.quantity).eq(previous.origQty))throw new Error('La cantidad de la orden original ya no cumple los límites del par.');
    const previousDelta=Number(previous.trailingDelta??bot.exitParams?.trailingDelta??0);
    const sameStop=action.mode==='stop'
      ? !previousDelta&&D(previous.stopPrice??0).eq(params.stopPrice!)
      : previousDelta===Number(params.trailingDelta)&&!Number(previous.stopPrice??0);
    if(sameStop)throw new Error('La protección ya tiene ese ajuste.');
    const state=bot.stopProtection??=protectionState();
    state.reached=Math.max(state.reached,state.applied,reachedTier(bot.config.stopProtection!,bot.averageBuyPrice!,market));
    await this.submit(bot,params,action,market,state.applied,false,previous,state.reached);
  }

  async step(bot:Bot, market:string, high:string, at:number, symbolInfo:()=>Promise<SymbolInfo|undefined>, freshPrice:()=>Promise<string>,highAt=at,marketAt=at) {
    const profile = bot.config.stopProtection;
    if ((!profile&&!bot.stopProtection?.recovering&&!bot.stopProtection?.pending) || !bot.averageBuyPrice || !bot.tradingDisabled) return;
    const state = bot.stopProtection ??= protectionState();
    const advanced=this.recordPeak(bot,high,highAt,'live');
    if(advanced){const event=protectionReachedEvent(bot,'live');this.store.save(bot,'STOP_TIER_REACHED',undefined,[],undefined,event?[event]:[]);}
    if (state.pending) {
      if ((state.retryAt ?? 0) > this.now()) return;
      state.retryAt = this.now() + 4000;
      this.store.save(bot);
      await this.reconcile(bot);
      if (state.pending) return;
    }
    if (bot.exitOrder?.status === 'FILLED') return;
    const active = hasWorkingExit(bot.exitOrder);
    this.recordGatewayTrailingPeak(bot);
    recordTrailingPeak(bot,high,highAt);
    recordTrailingPeak(bot,market,marketAt);
    const freshStop = autoProtectionPaused(this.store.bot(bot.id));
    bot.price = market;
    bot.priceUpdatedAt = new Date(at).toISOString();
    bot.priceError = undefined;
    const alertPrice=state.alertPrice;
    const movements=this.store.protectionActivity.observe(bot,market,at);
    if(advanced||alertPrice!==state.alertPrice||!state.seenAt||this.now()-state.seenAt>=1000){
      state.seenAt=this.now();
      this.store.save(bot,undefined,undefined,movements);
    }
    if (state.paused || freshStop || state.retryAt && state.retryAt > this.now()) return;
    if(!active&&state.recovering&&bot.exitOrder){
      state.recoveryAttempts=(state.recoveryAttempts??0)+1;
      state.retryAt=this.now()+Math.min(60_000,2500*2**Math.min(5,state.recoveryAttempts-1));
      this.store.save(bot);
      const info=await symbolInfo();
      if(info?.status==='TRADING')await this.restore(bot,info,await freshPrice());
      return;
    }
    if (!profile||!active||bot.exitOrder?.status!=='NEW') return;
    const index = state.reached;
    const tier = profile.tiers[index];
    if (!tier || index<=(state.profileSwitchTier??-1) || state.manualStopTier!==undefined&&index<=state.manualStopTier || index < state.applied || index === state.applied && !state.fallback) return;
    if (active && !this.gateway().replaceExit) return;
    if (active && !['STOP_LOSS','STOP_LOSS_LIMIT'].includes(bot.exitOrder!.type)) return;
    if (active && (bot.exitOrder?.orderListId??-1)>=0) {
      const wasPaused=!!state.paused;
      state.paused='La venta pertenece a una lista de órdenes. Selecciona una protección individual para retomar.';
      this.store.save(bot,'STOP_PROTECTION_ORDER_LIST_PAUSED',undefined,[],undefined,wasPaused?[]:[{kind:'paused',at:this.now(),data:{kind:'paused',reason:'auto'}}]);
      return;
    }
    const threshold = gainPrice(bot.averageBuyPrice,tier.rise);
    if (tier.mode === 'stop' && D(market).lt(threshold) && state.fallback && index === state.applied) return;
    if (tier.mode === 'trailing' && D(market).lt(threshold)) return;
    const info = await symbolInfo();
    if (!info || info.status !== 'TRADING') return;
    const floor = this.observedFloor(bot);
    const manual = state.manualStopTier!==undefined;
    const fixedExit = !Number(bot.exitOrder.trailingDelta ?? bot.exitParams?.trailingDelta ?? 0);
    const retained=state.profileSwitchTier!==undefined;
    if((manual||retained)&&!floor)return;
    if(!fixedExit&&(bot.exitOrder.trailingTime??-1)>0&&!floor)return;
    if(floor&&(manual||retained||fixedExit)&&!tierCanImprove(tier,bot.averageBuyPrice,floor,info))return;
    const current = await freshPrice();
    if (this.store.trackingRemoved(bot.id)) return;
    const live = this.store.bot(bot.id);
    if (autoProtectionPaused(live)) return;
    const existingFallback = state.fallback && index === state.applied;
    const actions = protectionCandidates(tier,bot.averageBuyPrice,current,info,!existingFallback||D(current).gte(threshold),existingFallback);
    for (const action of actions) {
      if(state.reachedViaHistory&&action.mode==='market')continue;
      const fallback = tier.mode === 'stop' && action.mode !== 'stop';
      let params:Record<string,string>;
      try { params = this.makeParams(bot,bot.exitOrder!.origQty,action,current,info); }
      catch { continue; }
      if(!D(params.quantity).eq(bot.exitOrder!.origQty))continue;
      const projected = proposedFloor(params,current);
      const matchesTarget = tier.mode === 'stop' && action.mode === 'stop' && D(action.level).eq(gainPrice(bot.averageBuyPrice,tier.gain));
      const matchesTrailing = tier.mode === 'trailing' && action.mode === 'trailing' && action.percent === tier.percent;
      const sameTrailing = action.mode === 'trailing' && Number(bot.exitOrder.trailingDelta ?? bot.exitParams?.trailingDelta) === Number(params.trailingDelta);
      if ((manual||retained)&&!projected) continue;
      if (floor && !existingFallback && projected?.lte(floor)) continue;
      if (sameTrailing) continue;
      if (this.store.trackingRemoved(bot.id)) return;
      if (autoProtectionPaused(this.store.bot(bot.id))) return;
      const requestedTier = matchesTrailing || matchesTarget || fallback && tier.mode === 'stop' && tier.fallback?.mode === action.mode;
      await this.submit(bot,params,action,current,requestedTier ? index : state.applied,requestedTier ? fallback : state.fallback,bot.exitOrder);
      return;
    }
    state.retryAt = this.now() + 2500;
    this.store.save(bot);
  }
}
