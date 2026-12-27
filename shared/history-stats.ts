import Decimal from 'decimal.js';
import { coinSource } from './coin-stats';
import type { HistoryFilter, HistoryResult } from './history';
import { chileLocal } from './schedule';
import type {Bot} from './types';

function hasResult(bot:Bot){
  return !!bot.realizedPnl?.trim()&&Number.isFinite(Number(bot.realizedPnl));
}

export function historyPerformance(rows:Bot[]){
  const closes=new Map<number,Decimal>();
  const symbols=new Map<string,{net:Decimal;count:number;wins:number}>();
  for(const bot of rows){
    if(bot.status!=='COMPLETED'||!hasResult(bot))continue;
    const time=Date.parse(bot.finishedAt??bot.updatedAt);
    const pnl=new Decimal(bot.realizedPnl!);
    const symbol=bot.config.symbol;
    const row=symbols.get(symbol)??{net:new Decimal(0),count:0,wins:0};
    row.net=row.net.plus(pnl);
    row.count++;
    if(pnl.gt(0))row.wins++;
    symbols.set(symbol,row);
    // Simultaneous closes have no reliable ordering within a timestamp.
    closes.set(time,(closes.get(time)??new Decimal(0)).plus(pnl));
  }
  let balance=new Decimal(0),peak=balance,maxDrop=balance;
  let peakIndex=0,from=0,to=0;
  const points=[{time:0,net:0,change:0}];
  for(const [time,change] of [...closes].sort(([a],[b])=>a-b)){
    balance=balance.plus(change);
    points.push({time,net:balance.toNumber(),change:change.toNumber()});
    if(balance.gte(peak)){peak=balance;peakIndex=points.length-1;}
    const drop=peak.minus(balance);
    if(drop.gt(maxDrop)){maxDrop=drop;from=peakIndex;to=points.length-1;}
  }
  const ranking=[...symbols].map(([symbol,row])=>({...row,symbol,net:row.net.toNumber()}))
    .sort((a,b)=>b.net-a.net||a.symbol.localeCompare(b.symbol));
  return {points,ranking,maxDrop:maxDrop.toNumber(),from,to};
}

export function realizedCost(bot:Bot){
  const buyCost=new Decimal(bot.buyCost??0),sellable=new Decimal(bot.sellableQty??0);
  const sold=[...(bot.exitOrderHistory??[]),...(bot.exitOrder?[bot.exitOrder]:[])]
    .reduce((qty,order)=>qty.add(order.executedQty??0),new Decimal(0));
  return sold.gt(0)&&sellable.gt(0)?buyCost.mul(sold).div(sellable):buyCost;
}

export function realizedSummary(bots:Bot[]){
  let gains=new Decimal(0),losses=new Decimal(0),cost=new Decimal(0);
  let wins=0,losing=0,flat=0,missing=0,unverifiedFees=0;
  for(const bot of bots){
    if(bot.status!=='COMPLETED')continue;
    if(!hasResult(bot)){missing++;continue;}
    const pnl=new Decimal(bot.realizedPnl!);
    if(pnl.gt(0)){wins++;gains=gains.add(pnl);}
    else if(pnl.lt(0)){losing++;losses=losses.add(pnl);}
    else flat++;
    if(bot.feesComplete===false)unverifiedFees++;
    cost=cost.add(realizedCost(bot));
  }
  const net=gains.add(losses),completed=wins+losing+flat;
  const average=(sum:Decimal,count:number)=>count?sum.div(count).toNumber():undefined;
  return {
    gains:gains.toNumber(),losses:losses.toNumber(),net:net.toNumber(),cost:cost.toNumber(),
    percent:cost.gt(0)?net.div(cost).mul(100).toNumber():0,completed,
    wins,losing,flat,missing,unverifiedFees,
    winRate:completed?wins*100/completed:undefined,
    averageWin:average(gains,wins),averageLoss:average(losses,losing),averageNet:average(net,completed),
    profitFactor:losing?gains.div(losses.abs()).toNumber():undefined,
  };
}

export function historyPage(byDay:Map<string,Bot[]>,requested:number,size:number){
  const count=Array.from(byDay.values()).reduce((n,list)=>n+list.length,0);
  const pages=Math.max(1,Math.ceil(count/size));
  const page=Math.min(Math.max(1,requested),pages);
  const start=(page-1)*size,end=Math.min(start+size,count);
  const groups=[];
  let offset=0;
  for(const [day,all] of byDay){
    if(offset>=end)break;
    if(offset+all.length>start){
      groups.push({day,all,bots:all.slice(Math.max(0,start-offset),end-offset)});
    }
    offset+=all.length;
  }
  return {groups,pages,page,start,end,count};
}

export interface HistoryOverview {
  accounts:Record<Bot['environment'],number>;
  results:Record<HistoryResult,number>;
  days:string[];
  mixed:boolean;
  total:ReturnType<typeof realizedSummary>;
  performance?:ReturnType<typeof historyPerformance>;
  protectedCount:number;
}

const historyResults:Partial<Record<Bot['status'],Exclude<HistoryResult,'all'>>>={COMPLETED:'completed',CANCELLED:'cancelled',SCHEDULE_MISSED:'missed',ERROR:'error'};

export function groupHistory(ordered:Bot[],filter:HistoryFilter){
  const accounts={real:0,testnet:0,demo:0},results={completed:0,cancelled:0,missed:0,error:0,all:0};
  const days=new Set<string>(),byDay=new Map<string,Bot[]>(),visible:Bot[]=[];
  for(const bot of ordered){
    accounts[bot.environment]++;
    if((filter.environment!=='all'&&filter.environment!==bot.environment)||!bot.config.symbol.includes(filter.symbol))continue;
    const result=historyResults[bot.status];
    results.all++;
    if(result)results[result]++;
    if(filter.result!=='all'&&filter.result!==result)continue;
    const day=chileLocal(new Date(bot.finishedAt??bot.updatedAt)).slice(0,10);
    days.add(day);
    if(filter.day&&day!==filter.day)continue;
    visible.push(bot);
    const group=byDay.get(day);
    if(group)group.push(bot);else byDay.set(day,[bot]);
  }
  const mixed=new Set(visible.map(bot=>bot.environment)).size>1,total=realizedSummary(mixed?[]:visible);
  return {byDay,overview:{accounts,results,days:[...days],mixed,total,performance:!mixed&&total.completed?historyPerformance(visible):undefined,protectedCount:0}};
}

export interface HistoryRead {
  overview?:HistoryOverview;
  revision:number;
  presetRevision?:string;
  count:number;
  start:number;
  end:number;
  previous?:string;
  next?:string;
  /** True when a requested cursor no longer exists and the read fell back to the first page. */
  cursorReset?:boolean;
  groups:{day:string;count:number;total:ReturnType<typeof realizedSummary>;bots:Bot[]}[];
}

export function dailyRobotPnl(rows:Bot[]){
  // Same origin classification as Por moneda (coinSource), so the header buckets
  // always reconcile with the per-coin sources: Manual + Tramos there equals
  // direct + observed + tiers here.
  return {
    robot:realizedSummary(rows.filter(bot=>coinSource(bot)==='robot')),
    tramos:realizedSummary(rows.filter(bot=>coinSource(bot)==='tiers')),
    observed:realizedSummary(rows.filter(bot=>coinSource(bot)==='observed')),
  };
}
