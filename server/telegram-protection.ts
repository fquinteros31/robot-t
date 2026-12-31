import Decimal from 'decimal.js';
import type { Bot } from '../shared/types';
import { purchasePnlPercent } from '../shared/manual-stop';
import { nextProtectionTier, trailingFloor } from '../shared/stop-protection';
import { roundDisplay } from '../shared/round-display';

const working=(status?:string)=>status==='NEW'||status==='PARTIALLY_FILLED';
const priceText=(raw:string|number)=>{try{return roundDisplay(raw,4).toString();}catch{return String(raw);}};
const signedPercent=(raw:string)=>{const value=new Decimal(raw);return `${value.gt(0)?'+':''}${value.toFixed(2)}%`;};
function safePnlPercent(average:string,level:string){
  try{return signedPercent(purchasePnlPercent(average,level));}catch{return undefined;}
}

// B13 follow-up: Telegram alerts include the protection the position currently has
// (stop loss or trailing stop, with its percentage since the purchase) and the tier
// state: current tier plus the next tier and the rise needed to reach it.
export function telegramProtectionLines(bot:Bot,options?:{includeNext?:boolean}):string[]{
  const lines:string[]=[];
  const state=bot.stopProtection;
  const order=bot.exitOrder;
  const activeOrder=order&&working(order.status)?order:undefined;
  const stopPrice=activeOrder?.stopPrice??(bot.status==='EXIT_CREATING'?bot.exitParams?.stopPrice:bot.status==='COMPLETED'?order?.stopPrice:undefined);
  const trailingRaw=activeOrder?.trailingDelta??(bot.status==='EXIT_CREATING'?bot.exitParams?.trailingDelta:bot.status==='COMPLETED'?order?.trailingDelta:undefined);
  const average=bot.averageBuyPrice;
  if(average&&Number(average)>0){
    if(trailingRaw!==undefined&&Number(trailingRaw)>0){
      const trailing=new Decimal(trailingRaw).div(100);
      const activeTrailing=(activeOrder?.trailingTime??-1)>=0&&!!state?.high;
      const high=activeTrailing?state!.high:state?.high??state?.peakPrice??bot.price;
      const level=high&&Number(high)>0?trailingFloor(high,trailing.toNumber()).toFixed():undefined;
      const change=level?safePnlPercent(average,level):undefined;
      lines.push(`Trailing stop: ${trailing.toFixed(2)}%${level?` · nivel ${priceText(level)} USDT${change?` (${change} desde la compra)`:''}${activeTrailing?'':' · estimado'}`:''}`);
    }else if(stopPrice&&Number(stopPrice)>0){
      const change=safePnlPercent(average,stopPrice);
      lines.push(`Stop loss: ${priceText(stopPrice)} USDT${change?` (${change} desde la compra)`:''}`);
    }
  }
  const tiers=bot.config.stopProtection?.tiers;
  if(tiers?.some(Boolean)){
    const total=tiers.filter(Boolean).length;
    const applied=state?.applied??-1,reached=state?.reached??-1;
    const reference=state?.profileSwitchTier;
    if(reference!==undefined){
      lines.push(`Referencia del perfil: ${reference>=0?`tramo ${reference+1}`:'sin tramo alcanzado'} · venta conservada`);
    }else{
      lines.push(`Tramo actual: ${applied>=0?`${applied+1} de ${total}`:`inicial (0 de ${total})`}`);
    }
    if(reached>(reference??applied))lines.push(`Tramo alcanzado: ${reached+1} de ${total} (aplicación pendiente)`);
    if(options?.includeNext!==false){
      const next=nextProtectionTier(bot);
      if(next){
        const detail=next.tier.mode==='stop'?`stop fijo +${roundDisplay(next.tier.gain,2)}%`:next.tier.mode==='trailing'?`trailing ${roundDisplay(next.tier.percent,2)}%`:'venta a mercado';
        lines.push(`Próximo (${next.index+1}/${total}): si llega a +${roundDisplay(next.tier.rise,2)}% → ${detail}`);
      }
    }
  }
  return lines;
}
