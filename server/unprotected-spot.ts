import { BinanceError, type Gateway } from './binance';
import type { Bot, Order } from '../shared/types';
import { UNPROTECTED_MIN_USDT, type UnprotectedHolding, type UnprotectedSnapshot } from '../shared/stop-protection';
import { BackgroundRead } from './background-read';
import { BackgroundPausedError } from './trading-priority';
import { withReadBudget } from './read-budget';
import { D } from './rules';
import { independentStop } from './protection-positions';

type Holdings = Pick<UnprotectedSnapshot,'rows'|'unverified'|'at'>;
type Balance = {symbol:string;free:string;quantity:ReturnType<typeof D>};
type Progress = {balances:Balance[];results:Map<string,{row?:UnprotectedHolding;unverified?:boolean}>};
type Scan = {reader:BackgroundRead<Holdings>;progress?:Progress};
const PRICE_BATCH_SIZE=8;
const isProtective=(order:Order)=>order.side==='SELL'&&['NEW','PARTIALLY_FILLED'].includes(order.status)&&
  (order.type==='STOP_LOSS'||order.type==='STOP_LOSS_LIMIT'||(order.trailingDelta??0)>0);

function tieredQuantity(bot:Bot,open:Map<number,Order>){
  const current=bot.exitOrder,active=current&&open.get(current.orderId);
  if(active&&isProtective(active))return D(active.origQty).sub(active.executedQty);
  const exits=new Map((bot.exitOrderHistory??[]).map(order=>[order.orderId,order]));
  if(current)exits.set(current.orderId,current);
  const sold=[...exits.values()].reduce((total,order)=>total.add(order.executedQty),D(0));
  const allocated=bot.sellableQty?D(bot.sellableQty).mul(bot.config.sellPercent).div(100):D(bot.exitQty??current?.origQty??0);
  const remaining=allocated.sub(sold);
  return remaining.gt(0)?remaining:D(0);
}

export class UnprotectedSpotReader {
  private snapshots=new WeakMap<Gateway,Scan>();
  constructor(private allowed=()=>true,private now=Date.now,private positions:()=>Bot[]=()=>[]){}

  snapshot(gateway:Gateway,refresh=false):UnprotectedSnapshot{
    let scan=this.snapshots.get(gateway);
    if(!scan){scan={reader:new BackgroundRead(this.now,1,this.allowed)};this.snapshots.set(gateway,scan);}
    if(refresh)scan.reader.expire('spot');
    const result=scan.reader.read('spot',()=>this.load(gateway,scan),60_000);
    const progress=scan.progress;
    return {
      rows:[],unverified:0,...result.value,
      ...(progress?.results.size?this.reviewed(progress):{}),
      progress:progress?{checked:progress.results.size,total:progress.balances.length}:undefined,
      pending:result.pending,error:result.error,paused:!this.allowed(),
    };
  }
  invalidate(gateway:Gateway){this.snapshots.delete(gateway);}

  private read<T>(work:()=>Promise<T>){
    if(!this.allowed())throw new BackgroundPausedError();
    return withReadBudget(12_000,work,5_500);
  }

  private async batchPrices(gateway:Gateway,symbols:string[]):Promise<Map<string,string|null>>{
    try{
      const prices=await this.read(()=>gateway.prices!(symbols));
      return new Map(prices.map(({symbol,price})=>[symbol,price]));
    }catch(error){
      if(error instanceof BackgroundPausedError)throw error;
      if(error instanceof BinanceError&&error.code===-1121){
        if(symbols.length===1)return new Map();
        const middle=Math.ceil(symbols.length/2);
        const first=await this.batchPrices(gateway,symbols.slice(0,middle));
        const rest=await this.batchPrices(gateway,symbols.slice(middle));
        return new Map([...first,...rest]);
      }
      return new Map(symbols.map(symbol=>[symbol,null]));
    }
  }

  private reviewed(progress:Progress){
    const rows:UnprotectedHolding[]=[];
    let unverified=0;
    for(const result of progress.results.values()){
      if(result.row)rows.push(result.row);
      if(result.unverified)unverified++;
    }
    rows.sort((a,b)=>D(b.withoutTiersValue).cmp(a.withoutTiersValue)||a.symbol.localeCompare(b.symbol));
    return {rows,unverified};
  }

  private async load(gateway:Gateway,scan:Scan):Promise<Holdings>{
    if(!gateway.prices||!gateway.openOrders)throw new Error('Esta cuenta no permite consultar saldos y órdenes abiertas.');
    if(!scan.progress){
      const account=await this.read(()=>gateway.account());
      const balances=account.balances.flatMap(({asset,free,locked})=>{
        const quantity=D(free).add(locked);
        return asset!=='USDT'&&quantity.gt(0)?[{symbol:asset+'USDT',free,quantity}]:[];
      });
      scan.progress={balances,results:new Map()};
    }
    const progress=scan.progress;
    const balances=progress.balances.filter(balance=>!progress.results.has(balance.symbol));
    const positions=this.positions().filter(bot=>bot.environment===gateway.environment&&bot.buyCost);
    const bySymbol=new Map<string,Bot[]>();
    for(const bot of positions){
      const symbol=bot.config.symbol;
      const group=bySymbol.get(symbol)??[];
      group.push(bot);bySymbol.set(symbol,group);
    }
    for(let offset=0;offset<balances.length;offset+=PRICE_BATCH_SIZE){
      const batch=balances.slice(offset,offset+PRICE_BATCH_SIZE);
      const prices=await this.batchPrices(gateway,batch.map(balance=>balance.symbol));
      let index=0;
      const checkOrders=async ()=>{
        while(index<batch.length){
          const {symbol,quantity,free}=batch[index++];
          const quote=prices.get(symbol);
          if(quote===null){progress.results.set(symbol,{unverified:true});continue;}
          const price=D(quote??0);
          if(!price.isFinite()||!price.gt(0)||!quantity.mul(price).gt(UNPROTECTED_MIN_USDT)){
            progress.results.set(symbol,{});continue;
          }
          try{
            const orders=await this.read(()=>gateway.openOrders!(symbol));
            const open=new Map(orders.map(order=>[order.orderId,order]));
            const known=bySymbol.get(symbol)??[];
            const withTiers=known.filter(bot=>bot.config.stopProtection);
            const covered=withTiers.reduce((total,bot)=>total.add(tieredQuantity(bot,open)),D(0));
            const remaining=quantity.sub(covered),value=remaining.mul(price);
            if(!value.gt(UNPROTECTED_MIN_USDT)){progress.results.set(symbol,{});continue;}
            const owners=new Map(known.flatMap(bot=>bot.exitOrder?[[bot.exitOrder.orderId,bot] as const]:[]));
            const stops=orders.filter(order=>isProtective(order)&&!owners.get(order.orderId)?.config.stopProtection);
            const linkable=stops.filter(order=>{
              const owner=owners.get(order.orderId);
              return independentStop(order)&&(!owner||owner.status==='MONITORING_ONLY'&&!owner.stopProtection?.pending&&!owner.stopProtection?.recovering);
            });
            const existingExitId=linkable.length===1?linkable[0].orderId:undefined;
            progress.results.set(symbol,{row:{symbol,withoutTiersQuantity:remaining.toFixed(),withoutTiersValue:value.toFixed(),free,
              hasStop:stops.length>0,canLinkStop:linkable.length>0,existingExitId,
              position:existingExitId===undefined?undefined:owners.get(existingExitId)}});
          }catch(error){
            if(error instanceof BackgroundPausedError)throw error;
            progress.results.set(symbol,{unverified:true});
          }
        }
      };
      const checks=await Promise.allSettled([checkOrders(),checkOrders()]);
      for(const check of checks)if(check.status==='rejected')throw check.reason;
    }
    scan.progress=undefined;
    return {at:new Date(this.now()).toISOString(),...this.reviewed(progress)};
  }
}
