import Decimal from 'decimal.js';
import type { Bot } from './types';

// Mark only the remaining position. Final sale fees are unknown until execution.
export function openPositionBasis(bot?:Bot){
  if(!bot||bot.status==='COMPLETED'||bot.buyCost===undefined||bot.sellableQty===undefined)return;
  try{
    const quantity=new Decimal(bot.sellableQty),cost=new Decimal(bot.buyCost);
    if(!quantity.isFinite()||!cost.isFinite()||quantity.lte(0)||cost.lte(0))return;
    const current=bot.exitOrder;
    const history=(bot.exitOrderHistory??[]).filter(order=>current?.orderId===undefined||order.orderId!==current.orderId);
    const sold=history.reduce((sum,order)=>sum.add(order.executedQty),new Decimal(current?.executedQty??0));
    const remaining=Decimal.max(0,quantity.sub(sold));if(remaining.isZero())return;
    return {quantity:remaining,cost:cost.mul(remaining).div(quantity)};
  }catch{return;}
}

export function openPositionValuation(bot?:Bot){
  const basis=openPositionBasis(bot);
  if(!basis)return;
  const invested=basis.cost.toFixed();
  if(!bot?.price||!Number.isFinite(Number(bot.price))||Number(bot.price)<=0)return {invested};
  const value=new Decimal(bot.price).mul(basis.quantity),pnl=value.sub(basis.cost);
  return {invested,market:{value:value.toFixed(),pnl:pnl.toFixed(),percent:pnl.div(basis.cost).mul(100).toFixed(2)}};
}

export function openPositionPnl(bot?:Bot){
  const market=openPositionValuation(bot)?.market;
  return market&&{pnl:market.pnl,percent:market.percent};
}

export interface OpenPnlCoverage {
  total: number;
  priced: number;
  unpriced: number;
  stale: number;
  kind: 'none' | 'unvalued' | 'partial' | 'full';
}

/** Cobertura de la valoración abierta: distingue sin posiciones, sin precio y parcial. */
export function openPnlCoverage(input: { openPositionsCount?: number; openPositionsUnpriced?: number; openPositionsStale?: number }): OpenPnlCoverage {
  const total = Math.max(0, Math.floor(input.openPositionsCount ?? 0));
  const unpriced = Math.min(total, Math.max(0, Math.floor(input.openPositionsUnpriced ?? 0)));
  const priced = total - unpriced;
  const stale = Math.min(priced, Math.max(0, Math.floor(input.openPositionsStale ?? 0)));
  const kind = total === 0 ? 'none' : priced === 0 ? 'unvalued' : unpriced > 0 ? 'partial' : 'full';
  return { total, priced, unpriced, stale, kind };
}
