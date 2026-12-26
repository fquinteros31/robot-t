import Decimal from 'decimal.js';
import type { Bot } from './types';

// Mark only the remaining position. Final sale fees are unknown until execution.
export function openPositionValuation(bot?:Bot){
  if(!bot||bot.status==='COMPLETED'||bot.buyCost===undefined||bot.sellableQty===undefined)return;
  try{
    const quantity=new Decimal(bot.sellableQty),cost=new Decimal(bot.buyCost);
    if(!quantity.isFinite()||!cost.isFinite()||quantity.lte(0)||cost.lte(0))return;
    const sold=[...(bot.exitOrderHistory??[]),...(bot.exitOrder?[bot.exitOrder]:[])].reduce((sum,order)=>sum.add(order.executedQty),new Decimal(0));
    const remaining=Decimal.max(0,quantity.sub(sold));if(remaining.isZero())return;
    const remainingCost=cost.mul(remaining).div(quantity),invested=remainingCost.toFixed();
    if(!bot.price||!Number.isFinite(Number(bot.price))||Number(bot.price)<=0)return {invested};
    const value=new Decimal(bot.price).mul(remaining),pnl=value.sub(remainingCost);
    return {invested,market:{value:value.toFixed(),pnl:pnl.toFixed(),percent:pnl.div(remainingCost).mul(100).toFixed(2)}};
  }catch{return;}
}

export function openPositionPnl(bot?:Bot){
  const market=openPositionValuation(bot)?.market;
  return market&&{pnl:market.pnl,percent:market.percent};
}
