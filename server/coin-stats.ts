import Decimal from 'decimal.js';
import type { Environment } from '../shared/types';
import { coinPageSize,coinSource,matchesOrigin,type CoinMovement,type CoinOrigin,type CoinStats } from '../shared/coin-stats';
import { chileLocal } from '../shared/schedule';
import { realizedCost } from '../shared/history-stats';
import { chileDayRange } from './history';
import type { Store } from './store';

interface CoinQuery {environment:Environment;symbol:string;from:string;to:string;origin:CoinOrigin;page:number}

// B09.3: the aggregate (sorted movements, daily series, source and summary totals) is cached
// separately from the requested page. The key carries environment, profile, symbol, range,
// origin, capture scope and the data versions that can change the result: historyRevision,
// attribution revision and the manual ledger revision (fills, managed marks, releases).
// Page is not part of the identity, so consecutive pages reuse one aggregate with no extra
// FIFO passes. Coverage and protection activity are time-sensitive and always read fresh.
// The cache is bounded by entries and total movements, with LRU eviction.
interface CoinAggregate {rows:CoinMovement[];days:CoinStats['days'];sources:CoinStats['sources'];summary:CoinStats['summary']}
const COIN_CACHE_MAX_ENTRIES=8;
const COIN_CACHE_MAX_ROWS=250_000;
const COIN_CACHE_MAX_ENTRY_ROWS=100_000;
const coinCacheByStore=new WeakMap<Store,Map<string,CoinAggregate>>();
const coinCacheCounters={hits:0,misses:0};
export function coinStatsCacheStats(store?:Store){
  const cache=store?coinCacheByStore.get(store):undefined;
  let rows=0;
  if(cache)for(const aggregate of cache.values())rows+=aggregate.rows.length;
  return {entries:cache?.size??0,rows,hits:coinCacheCounters.hits,misses:coinCacheCounters.misses};
}
export function resetCoinStatsCacheStats(){coinCacheCounters.hits=0;coinCacheCounters.misses=0;}

function computeCoinAggregate(store:Store,query:CoinQuery,capture:{scope:string;capturing:boolean;segment?:string}|undefined,profileId:string|undefined,start:string,until:string):CoinAggregate{
  const {environment,symbol,from,origin}=query;
  const rows:CoinMovement[]=[];
  for(const bot of store.coinHistory(environment,symbol,start,until,profileId)){
    const source=coinSource(bot),kind=bot.status;
    if(!matchesOrigin(source,origin))continue;
    if(kind!=='COMPLETED'&&kind!=='CANCELLED'&&kind!=='SCHEDULE_MISSED'&&kind!=='ERROR')continue;
    const valid=kind==='COMPLETED'&&bot.realizedPnl?.trim()&&Number.isFinite(Number(bot.realizedPnl));
    rows.push({time:Date.parse(bot.finishedAt??bot.updatedAt),source,kind,
      buyPrice:bot.averageBuyPrice,sellPrice:bot.averageSellPrice,quantity:bot.buyQty,
      cost:valid&&Number(bot.buyCost)>0?realizedCost(bot).toFixed():undefined,
      net:valid?bot.realizedPnl:undefined,incompleteFees:bot.feesComplete===false});
  }
  if(capture&&origin!=='robot'){
    for(const {fill,result} of store.manualPnl.coinMovements(capture.scope,environment,symbol,from,Date.parse(until))){
      rows.push({time:fill.time,source:'manual',kind:fill.side,quantity:fill.qty,
        buyPrice:fill.side==='BUY'?fill.price:undefined,sellPrice:fill.side==='SELL'?fill.price:undefined,
        cost:result?.cost.toFixed(),net:result?.net.toFixed(),incompleteFees:result?.missingFee,interrupted:result?.crossedGap});
    }
  }
  rows.sort((a,b)=>a.time-b.time);
  const days=new Map<string,{net:Decimal;count:number}>();
  const bucket=()=>({net:new Decimal(0),count:0});
  const sources={robot:bucket(),manual:bucket(),tiers:bucket(),observed:bucket()};
  let gains=new Decimal(0),losses=new Decimal(0),cost=new Decimal(0);
  let wins=0,losing=0,flat=0,pending=0,incompleteFees=0,interrupted=0,missingCost=0,cancelled=0,missed=0,errors=0;
  for(const row of rows){
    if(row.kind==='BUY')continue;
    if(row.kind==='CANCELLED'){cancelled++;continue;}
    if(row.kind==='SCHEDULE_MISSED'){missed++;continue;}
    if(row.kind==='ERROR'){errors++;continue;}
    if(row.net===undefined){pending++;continue;}
    const change=new Decimal(row.net);
    if(change.gt(0)){gains=gains.add(change);wins++;}
    else if(change.lt(0)){losses=losses.add(change);losing++;}
    else flat++;
    if(row.incompleteFees)incompleteFees++;
    if(row.interrupted)interrupted++;
    if(!row.cost||Number(row.cost)<=0)missingCost++;
    else cost=cost.add(row.cost);
    const day=chileLocal(new Date(row.time)).slice(0,10);
    const daily=days.get(day)??bucket();
    for(const total of [daily,sources[row.source]]){
      total.net=total.net.add(change);
      total.count++;
    }
    days.set(day,daily);
  }
  let balance=new Decimal(0),peak=balance,maxDrop=balance;
  const series=Array.from(days,([day,{net,count}])=>{
    balance=balance.add(net);
    peak=Decimal.max(peak,balance);
    maxDrop=Decimal.max(maxDrop,peak.sub(balance));
    return {day,net:net.toNumber(),accumulated:balance.toNumber(),count};
  });
  const sourceResult=({net,count}:ReturnType<typeof bucket>)=>({net:net.toNumber(),count});
  return {
    rows,days:series,
    sources:{robot:sourceResult(sources.robot),manual:sourceResult(sources.manual),
      observed:sourceResult(sources.observed),tiers:sourceResult(sources.tiers)},
    summary:{net:balance.toNumber(),cost:cost.toNumber(),percent:!missingCost&&cost.gt(0)?balance.div(cost).mul(100).toNumber():undefined,
      gains:gains.toNumber(),losses:losses.toNumber(),wins,losing,flat,completed:wins+losing+flat,pending,incompleteFees,interrupted,
      missingCost,cancelled,missed,errors,maxDrop:maxDrop.toNumber()},
  };
}

function readCoinStatsAttempt(store:Store,query:CoinQuery,capture:{scope:string;capturing:boolean;segment?:string}|undefined,profileId:string|undefined,attempt:number):CoinStats{
  const {environment,symbol,from,to,origin}=query;
  const [start,until]=chileDayRange(from,to);
  const identityStamp=store.identityStamp();
  const cacheKey=JSON.stringify([environment,profileId??null,identityStamp,symbol,from,to,origin,capture?.scope??null,store.historyRevision(),store.attributionRevision(),store.manualPnl.revision()]);
  let perStore=coinCacheByStore.get(store);
  if(!perStore){perStore=new Map();coinCacheByStore.set(store,perStore);}
  let aggregate=perStore.get(cacheKey);
  let computed=false;
  if(aggregate){
    coinCacheCounters.hits++;
    perStore.delete(cacheKey);perStore.set(cacheKey,aggregate);
  }else{
    coinCacheCounters.misses++;
    aggregate=computeCoinAggregate(store,query,capture,profileId,start,until);
    if(store.identityStamp()!==identityStamp){
      if(attempt<1)return readCoinStatsAttempt(store,query,capture,profileId,attempt+1);
      throw new Error('La identidad de la cuenta cambió durante la lectura');
    }
    computed=true;
    if(aggregate.rows.length<=COIN_CACHE_MAX_ENTRY_ROWS){
      perStore.set(cacheKey,aggregate);
      let totalRows=0;
      for(const entry of perStore.values())totalRows+=entry.rows.length;
      while(perStore.size>COIN_CACHE_MAX_ENTRIES||totalRows>COIN_CACHE_MAX_ROWS){
        const oldest=perStore.keys().next().value;
        if(oldest===undefined)break;
        totalRows-=perStore.get(oldest)!.rows.length;
        perStore.delete(oldest);
      }
    }
  }
  const rows=aggregate.rows;
  const page=Math.min(query.page,Math.max(1,Math.ceil(rows.length/coinPageSize)));
  const coverage=capture&&origin!=='robot'
    ?store.manualPnl.coverage(capture.scope,Date.parse(start),Date.parse(until),{capturing:capture.capturing,currentSegment:capture.segment})
    :undefined;
  const result:CoinStats={
    since:capture&&origin!=='robot'?store.manualPnl.since(capture.scope):undefined,
    capturing:origin!=='robot'?capture?.capturing:undefined,
    degraded:capture&&origin!=='robot'?store.manualPnl.degraded(capture.scope)||undefined:undefined,
    coverage,
    activity:store.protectionActivity.snapshot(profileId===undefined?undefined:[profileId]).entries.filter(entry=>entry.symbol===symbol&&entry.environment===environment
      &&entry.at>=Date.parse(start)&&entry.at<Date.parse(until)),
    count:rows.length,page,movements:[...rows].reverse().slice((page-1)*coinPageSize,page*coinPageSize),
    days:aggregate.days,sources:aggregate.sources,
    summary:aggregate.summary,
  };
  if(computed&&store.identityStamp()!==identityStamp){
    perStore.delete(cacheKey);
    if(attempt<1)return readCoinStatsAttempt(store,query,capture,profileId,attempt+1);
  }
  return result;
}

export function readCoinStats(store:Store,query:CoinQuery,capture?:{scope:string;capturing:boolean;segment?:string},profileId?:string):CoinStats{
  return readCoinStatsAttempt(store,query,capture,profileId,0);
}
