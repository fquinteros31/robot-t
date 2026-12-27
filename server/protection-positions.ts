import Decimal from 'decimal.js';
import type { AccountTrade, Bot, Fill, Order, SymbolInfo } from '../shared/types';
import type { Gateway } from './binance';
import { D, filter, quantity } from './rules';
import type { Store } from './store';

const protective = new Set(['STOP_LOSS','STOP_LOSS_LIMIT']);
const finalBuy = new Set(['FILLED','CANCELED','EXPIRED','EXPIRED_IN_MATCH']);
export const independentStop=(order:Order)=>order.side==='SELL'&&protective.has(order.type)&&(order.orderListId??-1)<0;

export async function positionChoices(gateway:Gateway, symbol:string) {
  if (!gateway.tradeHistory || !gateway.openOrders) throw new Error('Este entorno no ofrece el historial de compras');
  const [trades, orders] = await Promise.all([gateway.recentTrades?gateway.recentTrades(symbol):gateway.tradeHistory(symbol).then(history=>history.trades),gateway.openOrders(symbol)]);
  return {
    buys: [...groupBuys(trades,symbol.replace(/USDT$/,'')).values()].sort((a,b)=>b.time-a.time).slice(0,30),
    exits: orders.filter(independentStop),
  };
}

function groupBuys(fills:AccountTrade[],baseAsset:string) {
  const rows=new Map<number,{orderId:number; time:number; quantity:string;netQuantity:string; cost:string}>();
  for(const fill of fills){
    if(!fill.isBuyer)continue;
    const row=rows.get(fill.orderId)??{orderId:fill.orderId,time:0,quantity:'0',netQuantity:'0',cost:'0'};
    row.time=Math.max(row.time,fill.time);
    row.quantity=D(row.quantity).add(fill.qty).toFixed();
    row.netQuantity=D(row.netQuantity).add(fill.qty).sub(fill.commissionAsset===baseAsset?fill.commission:0).toFixed();
    row.cost=D(row.cost).add(fill.quoteQty).toFixed();
    rows.set(row.orderId,row);
  }
  return rows;
}

export async function confirmedBuy(gateway:Gateway, symbol:string, id:number) {
  const order=await gateway.orderById?.(symbol,id);
  if(!order||order.side!=='BUY'||order.symbol!==symbol||order.orderId!==id||!finalBuy.has(order.status)||D(order.executedQty).lte(0))throw new Error('Selecciona una compra ejecutada y sin saldo pendiente de compra');
  return {order,fills:await confirmedFills(gateway,order)};
}

export async function confirmedFills(gateway:Gateway,order:Order,cached?:Fill[]):Promise<Fill[]> {
  const matches=(fills:Fill[])=>{
    const qty=fills.reduce((total,fill)=>total.add(fill.qty),D(0));
    const quote=fills.reduce((total,fill)=>total.add(fill.quoteQty),D(0));
    return new Set(fills.map(fill=>fill.id)).size===fills.length&&fills.every(fill=>fill.orderId===order.orderId)&&qty.eq(order.executedQty)&&quote.eq(order.cummulativeQuoteQty);
  };
  if(cached&&matches(cached))return cached;
  const fills=await gateway.fills(order.symbol,order.orderId);
  if(!matches(fills))throw new Error('Binance aún no confirma todas las ejecuciones de esta orden');
  return fills;
}

export async function confirmPositionExits(store:Store,gateway:Gateway,bot:Bot,info:SymbolInfo,market:string,buyFills:Fill[],existingExitId?:number|'auto',acceptExistingQuantity=false,replaceExistingExit=false) {
  if(!gateway.openOrders||!gateway.tradeHistory)throw new Error('No es posible verificar las ventas de esta posición');
  const symbol=bot.config.symbol;
  const firstId=Math.min(...buyFills.map(fill=>fill.id));
  if(!Number.isFinite(firstId))throw new Error('Las ejecuciones de la compra están incompletas');
  const [open,history,account]=await Promise.all([gateway.openOrders(symbol),gateway.tradeHistorySince?gateway.tradeHistorySince(symbol,firstId):gateway.tradeHistory(symbol),gateway.account()]);
  if(!history.complete)throw new Error('El historial de la moneda está incompleto. No se puede verificar la cantidad pendiente');
  const botProfile=store.profileOfBot(bot.id);
  const others=store.liveBots().filter(run=>{
    if(run.environment!==bot.environment||run.config.symbol!==symbol||run.id===bot.id)return false;
    const otherProfile=store.profileOfBot(run.id);
    return otherProfile===undefined||botProfile===undefined||otherProfile===botProfile;
  });
  const ownedOrders=new Set(others.flatMap(run=>run.exitOrder?[run.exitOrder.orderId]:[]));
  const allSales=open.filter(order=>order.side==='SELL');
  const unassigned=allSales.filter(order=>!ownedOrders.has(order.orderId));
  const selected=existingExitId==='auto'?unassigned.length===1&&independentStop(unassigned[0])?unassigned[0]:undefined:
    existingExitId===undefined?undefined:allSales.find(order=>order.orderId===existingExitId);
  if(typeof existingExitId==='number'&&(!selected||!independentStop(selected)||ownedOrders.has(existingExitId)))throw new Error('La venta elegida ya no está abierta, pertenece a otro robot o no es una protección individual compatible');
  if(!account.canTrade)throw new Error('La cuenta Spot no tiene habilitada la operación con órdenes');
  if(!selected&&unassigned.length)throw new Error('Hay otra venta abierta para esta moneda que todavía no se puede atribuir a esta posición');
  const previous=[...(bot.exitOrderHistory??[]),...(bot.exitOrder&&bot.exitOrder.orderId!==selected?.orderId?[bot.exitOrder]:[])];
  const verified=await Promise.all(previous.filter(order=>D(order.executedQty).gt(0)).map(order=>confirmedFills(gateway,order)));
  const sold=verified.flat().reduce((total,fill)=>total.add(fill.qty).add(fill.commissionAsset===info.baseAsset?fill.commission:0),D(0));
  const recognized=new Set([...previous.map(order=>order.orderId),...(selected?[selected.orderId]:[])]);
  if(history.trades.some(fill=>!fill.isBuyer&&fill.id>firstId&&!recognized.has(fill.orderId)))throw new Error('Hay ventas posteriores a esta compra que no se pueden atribuir con seguridad; revisa la posición en Binance');
  const max=D(bot.sellableQty!).mul(bot.config.sellPercent).div(100).sub(sold);
  let amount=quantity(max,info,market);
  const balance=account.balances.find(balance=>balance.asset===info.baseAsset);
  if(selected){
    const lastBuy=Math.max(...buyFills.map(fill=>fill.time));
    if(!selected.time||selected.time<lastBuy)throw new Error('El stop seleccionado fue creado antes de la última ejecución de esta compra');
    if(!D(selected.origQty).gt(selected.executedQty))throw new Error('El stop seleccionado ya no tiene cantidad pendiente');
    if(replaceExistingExit){
      if(selected.status!=='NEW'||!D(selected.executedQty).isZero())throw new Error('El stop solo se puede reemplazar si sigue activo y no tiene ejecuciones.');
      const oldQty=D(selected.origQty);
      if(oldQty.gt(bot.buyQty!))throw new Error('La venta elegida cubre más que la compra original. Revisa a qué saldo corresponde antes de reemplazarla.');
      if(D(balance?.locked??0).lt(oldQty)||D(balance?.free??0).add(oldQty).lt(amount))
        throw new Error('Binance no confirma saldo suficiente para reemplazar el stop por la cantidad de esta compra.');
      return {amount,selected};
    }
    await confirmedFills(gateway,selected);
    if(!D(selected.origQty).eq(amount)){
      const extra=D(selected.origQty).sub(max),step=D(String(filter(info,'LOT_SIZE')?.stepSize??0));
      const grossRemaining=D(bot.buyQty!).sub(sold);
      const canIncludeExtra=bot.manualPosition&&bot.config.sellPercent===100&&selected.status==='NEW'&&D(selected.executedQty).isZero()
        &&extra.gt(0)&&D(selected.origQty).lte(grossRemaining)&&(!bot.manualSaleWatch||extra.lt(step));
      if(!canIncludeExtra)throw new Error(`El stop protege ${selected.origQty}; la cantidad compatible con esta compra es ${amount}. ${bot.manualSaleWatch
        ?'Solo se admite una diferencia menor a un paso de cantidad por comisión o redondeo.'
        :'Para incluir saldo adicional, el stop debe estar sin ejecuciones, cubrir la posición completa y quedar dentro de la cantidad bruta pendiente.'}`);
      if(!acceptExistingQuantity)throw new Error(`El stop protege ${selected.origQty}; la compra recibió ${max.toFixed()} netos. Marca «Aceptar la cantidad del stop existente» para incluir ${extra.toFixed()} de tu saldo adicional.`);
      if(!D(quantity(selected.origQty,info,market)).eq(selected.origQty))throw new Error('La cantidad del stop existente no cumple el paso de Binance');
      const locked=D(balance?.locked??0);
      if(locked.lt(selected.origQty))throw new Error('Binance no confirma el saldo bloqueado por el stop existente');
      // Include the accepted balance at the purchase price for P/L and later tranche changes.
      const extraCost=extra.mul(bot.averageBuyPrice!);
      bot.sellableQty=D(bot.sellableQty!).add(extra).toFixed();
      bot.buyCost=D(bot.buyCost!).add(extraCost).toFixed();
      bot.manualProtectionAllocation={orderId:selected.orderId,extraQty:extra.add(bot.manualProtectionAllocation?.extraQty??0).toFixed(),
        extraCost:extraCost.add(bot.manualProtectionAllocation?.extraCost??0).toFixed()};
      amount=selected.origQty;
    }
    return {amount,selected};
  }
  const free=D(balance?.free??0);
  if(free.lt(amount))throw new Error('Binance no confirma saldo libre suficiente para proteger la cantidad pendiente');
  const working=bot.exitOrder&&allSales.some(order=>order.orderId===bot.exitOrder!.orderId);
  if(working)throw new Error('Selecciona la venta que ya protege esta compra');
  return {amount,selected};
}

export function existingExitParams(order:Order) {
  return {symbol:order.symbol,side:'SELL',type:order.type,quantity:order.origQty,newClientOrderId:order.clientOrderId,
    ...(order.stopPrice&&new Decimal(order.stopPrice).gt(0)?{stopPrice:order.stopPrice}:{}),
    ...(order.trailingDelta?{trailingDelta:String(order.trailingDelta)}:{}),
  };
}
