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
