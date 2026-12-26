import Decimal from 'decimal.js';
import type { AccountTrade, Holding, Portfolio } from '../shared/types';
import type { Gateway } from './binance';
import type { PortfolioPrice } from '../shared/portfolio-prices';

// All-market prices share one public read across the chunks of a large wallet.
// Keep this separate from the minute-long account/history cache.
export class PortfolioPriceReader {
  private reads=new WeakMap<Gateway,{at:number;promise:Promise<PortfolioPrice[]>}>();
  constructor(private now:()=>number=Date.now){}
  async read(gateway:Gateway,symbols:string[]):Promise<PortfolioPrice[]>{
    if(!gateway.prices)return Promise.all(symbols.map(async symbol=>({symbol,price:await gateway.ticker(symbol)})));
    let cached=this.reads.get(gateway);
    if(!cached||this.now()-cached.at>=1_000){
      const pending={at:Number.POSITIVE_INFINITY,promise:gateway.prices()};
      this.reads.set(gateway,pending);
      pending.promise=pending.promise.then(prices=>{pending.at=this.now();return prices;}).catch(error=>{
        if(this.reads.get(gateway)===pending)this.reads.delete(gateway);throw error;
      });
      cached=pending;
    }
    const requested=new Set(symbols);
    return (await cached.promise).filter(price=>requested.has(price.symbol));
  }
}

// Moving average of the remaining inventory, including base/USDT buy fees.
// Reconcile against the wallet: transfers, conversions and other pairs can
// make a USDT-only history insufficient. Do not report a fabricated gain.
export function inventoryCost(asset:string,quantity:string,trades:AccountTrade[],complete:boolean){
  if(!complete)return {note:'Historial extenso o incompleto; costo no disponible'};
  let qty=new Decimal(0),cost=new Decimal(0),otherFees=false;
  for(const trade of [...trades].sort((a,b)=>a.time-b.time||a.id-b.id)){
    if(typeof trade.isBuyer!=='boolean')return {note:'Historial sin dirección de compra/venta'};
    const fee=new Decimal(trade.commission);
    if(fee.gt(0)&&trade.commissionAsset!==asset&&trade.commissionAsset!=='USDT')otherFees=true;
    if(trade.isBuyer){
      const received=new Decimal(trade.qty).sub(trade.commissionAsset===asset?fee:0);
      if(received.lte(0))return {note:'Historial con cantidades inconsistentes'};
      qty=qty.add(received);cost=cost.add(trade.quoteQty).add(trade.commissionAsset==='USDT'?fee:0);
    }else{
      const removed=new Decimal(trade.qty).add(trade.commissionAsset===asset?fee:0);
      if(removed.gt(qty))return {note:'El historial USDT no explica las ventas; costo no disponible'};
      cost=qty.gt(0)?cost.mul(qty.sub(removed)).div(qty):new Decimal(0);qty=qty.sub(removed);
    }
  }
  if(qty.lte(0)||!qty.eq(quantity))return {note:'Saldo no conciliado con compras USDT: puede incluir transferencias, conversiones u otros pares'};
  return {cost:cost.toFixed(),averageCost:cost.div(qty).toFixed(),note:otherFees?'Estimado; excluye comisiones pagadas en otros activos':'Estimado según historial USDT y costo promedio'};
}

// When wallet movements prevent exact reconciliation, estimate from the most
// recent USDT buys. This is deliberately labelled as an approximation.
export function recentBuyCost(asset:string,quantity:string,trades:AccountTrade[]){
  const target=new Decimal(quantity);if(target.lte(0))return {};
  const buys=trades.filter(t=>t.isBuyer).sort((a,b)=>b.time-a.time||b.id-a.id);
  let covered=new Decimal(0),cost=new Decimal(0);
  for(const trade of buys){
    const fee=trade.commissionAsset===asset?new Decimal(trade.commission):new Decimal(0);
    const received=new Decimal(trade.qty).sub(fee);if(received.lte(0))continue;
    const take=Decimal.min(received,target.sub(covered));const quote=new Decimal(trade.quoteQty).add(trade.commissionAsset==='USDT'?trade.commission:0);
    cost=cost.add(quote.mul(take).div(received));covered=covered.add(take);if(covered.gte(target))return {cost:cost.toFixed(),averageCost:cost.div(target).toFixed(),note:'Costo aproximado con las compras USDT más recientes; el saldo no pudo conciliarse exactamente'};
  }
  const largest=buys.filter(t=>new Decimal(t.qty).gt(0)).sort((a,b)=>new Decimal(b.quoteQty).cmp(a.quoteQty)||b.time-a.time)[0];
  if(!largest)return {};
  const received=new Decimal(largest.qty).sub(largest.commissionAsset===asset?largest.commission:0);if(received.lte(0))return {};
  const quote=new Decimal(largest.quoteQty).add(largest.commissionAsset==='USDT'?largest.commission:0);const averageCost=quote.div(received);
  return {cost:averageCost.mul(target).toFixed(),averageCost:averageCost.toFixed(),note:'Costo aproximado usando la compra USDT de mayor monto disponible; el saldo no pudo conciliarse exactamente'};
}

export class PortfolioReader {
  private cache?:{gateway:Gateway;at:number;data:Portfolio};
  private pending?:{gateway:Gateway;promise:Promise<Portfolio>};
  constructor(private now:()=>number=Date.now){}
  read(gateway:Gateway):Promise<Portfolio>{
    if(this.cache?.gateway===gateway&&this.now()-this.cache.at<60_000)return Promise.resolve(this.cache.data);
    if(this.pending?.gateway===gateway)return this.pending.promise;
    const promise=this.fetch(gateway).then(data=>{this.cache={gateway,at:this.now(),data};return data;}).finally(()=>{if(this.pending?.promise===promise)this.pending=undefined;});
    this.pending={gateway,promise};return promise;
  }
  private async fetch(gateway:Gateway):Promise<Portfolio>{
    const [account,prices]=await Promise.all([gateway.account(),gateway.prices?gateway.prices():Promise.resolve([])]);
    const bySymbol=new Map(prices.map(p=>[p.symbol,p.price]));
    const holdings:Holding[]=account.balances.filter(b=>new Decimal(b.free).add(b.locked).gt(0)).map(b=>({...b,quantity:new Decimal(b.free).add(b.locked).toFixed()}));
    let cursor=0;
    // At most two history requests at a time, independent of the bot engine.
    const worker=async()=>{while(cursor<holdings.length){const h=holdings[cursor++];
      if(h.asset==='USDT'){h.price='1';h.value=h.quantity;h.note='Saldo disponible y bloqueado en USDT';continue;}
      const symbol=`${h.asset}USDT`;const p=bySymbol.get(symbol);
      if(!p||new Decimal(p).lte(0)){h.note='Sin cotización directa en USDT; costo y resultado no disponibles';continue;}
      h.symbol=symbol;h.price=p;h.value=new Decimal(h.quantity).mul(p).toFixed();
      if(!gateway.tradeHistory){h.note='Historial no disponible';continue;}
      try{const history=await gateway.tradeHistory(symbol);const exact=inventoryCost(h.asset,h.quantity,history.trades,history.complete);Object.assign(h,exact.cost===undefined?{...exact,...recentBuyCost(h.asset,h.quantity,history.trades)}:exact);
        if(h.cost!==undefined){h.pnl=new Decimal(h.value).sub(h.cost).toFixed();if(new Decimal(h.cost).gt(0))h.pnlPercent=new Decimal(h.pnl).div(h.cost).mul(100).toFixed(2);}
      }catch(e){h.note=`Costo no disponible: ${e instanceof Error?e.message:'No se pudo consultar el historial'}`;}
    }};
    await Promise.all([worker(),worker()]);
    holdings.sort((a,b)=>new Decimal(b.value??0).cmp(a.value??0)||a.asset.localeCompare(b.asset));
    const sum=(rows:Holding[],key:'value'|'pnl')=>rows.reduce((s,h)=>s.add(h[key]??0),new Decimal(0)).toFixed();
    const costed=holdings.filter(h=>h.pnl!==undefined);
    return {environment:gateway.environment,updatedAt:new Date(this.now()).toISOString(),holdings,valuedTotal:sum(holdings,'value'),unpricedAssets:holdings.filter(h=>h.value===undefined).length,knownCostValue:sum(costed,'value'),knownCostPnl:sum(costed,'pnl'),costedAssets:costed.length};
  }
}
