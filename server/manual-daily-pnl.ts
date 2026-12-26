import Decimal from 'decimal.js';
import type { DatabaseSync } from 'node:sqlite';
import type { Fill, Order } from '../shared/types';
import type { ManualDailyPnl } from '../shared/manual-daily-pnl';
import { chileLocal } from '../shared/schedule';
import type { ExecutionReport } from './execution-report';

interface RecordedFill extends Fill {
  symbol:string;
  segment:string;
  side:Order['side'];
  managed:number;
  day:string;
}
interface Lot {quantity:Decimal;unitCost:Decimal;otherFee:boolean;segment:string;}

export class ManualPnlLedger {
  constructor(private db:DatabaseSync){
    db.exec(`
      CREATE TABLE IF NOT EXISTS manual_pnl_accounts(scope TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS manual_pnl_fills(
        scope TEXT NOT NULL, symbol TEXT NOT NULL, trade_id INTEGER NOT NULL, order_id INTEGER NOT NULL,
        time INTEGER NOT NULL, day TEXT NOT NULL, side TEXT NOT NULL, segment TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(scope,symbol,trade_id)
      );
      CREATE INDEX IF NOT EXISTS manual_pnl_by_day ON manual_pnl_fills(scope,side,day);
      CREATE INDEX IF NOT EXISTS manual_pnl_by_symbol ON manual_pnl_fills(scope,symbol,time);
      CREATE TABLE IF NOT EXISTS manual_pnl_managed_orders(
        environment TEXT NOT NULL, symbol TEXT NOT NULL, order_id INTEGER NOT NULL,
        released_at INTEGER,
        PRIMARY KEY(environment,symbol,order_id)
      );
    `);
  }

  start(scope:string,at:number){
    this.db.prepare('INSERT OR IGNORE INTO manual_pnl_accounts VALUES(?,?)').run(scope,at);
  }

  markManaged(environment:string,order:Order){
    this.db.prepare(`
      INSERT INTO manual_pnl_managed_orders VALUES(?,?,?,NULL)
      ON CONFLICT(environment,symbol,order_id) DO UPDATE SET released_at=NULL
      WHERE released_at IS NOT NULL
    `).run(environment,order.symbol,order.orderId);
  }

  releaseSale(environment:string,order:Order,at:number){
    this.db.prepare('UPDATE manual_pnl_managed_orders SET released_at=? WHERE environment=? AND symbol=? AND order_id=?')
      .run(at,environment,order.symbol,order.orderId);
  }

  record(scope:string,segment:string,{order,fill}:ExecutionReport){
    this.db.prepare('INSERT OR IGNORE INTO manual_pnl_fills VALUES(?,?,?,?,?,?,?,?,?)')
      .run(scope,order.symbol,fill.id,order.orderId,fill.time,chileLocal(new Date(fill.time)).slice(0,10),order.side,segment,JSON.stringify(fill));
  }

  since(scope:string){
    return this.db.prepare('SELECT since FROM manual_pnl_accounts WHERE scope=?').get(scope)?.since as number|undefined;
  }

  symbols(scope:string){
    return this.db.prepare('SELECT DISTINCT symbol FROM manual_pnl_fills WHERE scope=?').all(scope).map(row=>String(row.symbol));
  }

  *coinMovements(scope:string,environment:string,symbol:string,from:string,until:number){
    // Earlier purchases and sales establish the remaining FIFO lots at the start of the range.
    const rows=this.db.prepare(`
      SELECT f.symbol,f.side,f.day,f.segment,f.data
      FROM manual_pnl_fills f
      WHERE f.scope=? AND f.symbol=? AND f.time<? AND NOT EXISTS (
        SELECT 1 FROM manual_pnl_managed_orders m
        WHERE m.environment=? AND m.symbol=f.symbol AND m.order_id=f.order_id
          AND (m.released_at IS NULL OR f.time<m.released_at)
      ) ORDER BY f.time,f.trade_id
    `).iterate(scope,symbol,until,environment);
    function* fills(){
      for(const {data,...row} of rows)yield {...JSON.parse(String(data)),...row} as RecordedFill;
    }
    yield* matchManualFills(fills(),from);
  }

  summary(scope:string,environment:string,day:string):ManualDailyPnl{
    const since=this.since(scope);
    const rows=this.db.prepare(`
      WITH symbols AS (
        SELECT DISTINCT symbol FROM manual_pnl_fills WHERE scope=? AND side='SELL' AND day=?
      )
      SELECT f.symbol,f.side,f.day,f.segment,f.data,(m.order_id IS NOT NULL) AS managed
      FROM symbols JOIN manual_pnl_fills f USING(symbol)
      LEFT JOIN manual_pnl_managed_orders m ON m.environment=? AND m.symbol=f.symbol AND m.order_id=f.order_id
        AND (m.released_at IS NULL OR f.time<m.released_at)
      WHERE f.scope=? AND f.day<=?
      ORDER BY f.time,f.trade_id
    `).all(scope,day,environment,scope,day);
    const fills=rows.map(({data,...row})=>({...JSON.parse(String(data)),...row}) as RecordedFill);
    return {day,since,...calculateManualPnl(fills,day)};
  }
}

function calculateManualPnl(fills:RecordedFill[],day:string){
  let net=new Decimal(0),cost=new Decimal(0),sales=0,pending=0,estimated=0,interrupted=0;
  for(const {fill,result} of matchManualFills(fills,day)){
    if(fill.side==='BUY')continue;
    if(!result){pending++;continue;}
    sales++;
    if(result.missingFee)estimated++;
    if(result.crossedGap)interrupted++;
    cost=cost.add(result.cost);
    net=net.add(result.net);
  }
  return {net:net.toFixed(),cost:cost.toFixed(),sales,pending,estimated,interrupted};
}

function* matchManualFills(fills:Iterable<RecordedFill>,from:string){
  const inventory=new Map<string,{lots:Lot[];head:number}>();
  for(const fill of fills){
    if(fill.managed)continue;
    const inRange=fill.day>=from;
    if(!fill.symbol.endsWith('USDT')){
      if(inRange&&fill.side==='SELL')yield {fill};
      continue;
    }
    const base=fill.symbol.slice(0,-4);
    const fee=new Decimal(fill.commission),qty=new Decimal(fill.qty),quote=new Decimal(fill.quoteQty);
    const baseFee=fill.commissionAsset===base?fee:new Decimal(0);
    const quoteFee=fill.commissionAsset==='USDT'?fee:new Decimal(0);
    const otherFee=fee.gt(0)&&fill.commissionAsset!==base&&fill.commissionAsset!=='USDT';
    const queue=inventory.get(fill.symbol)??{lots:[],head:0};
    if(fill.side==='BUY'){
      const received=qty.sub(baseFee);
      if(received.gt(0)){
        queue.lots.push({quantity:received,unitCost:quote.add(quoteFee).div(received),otherFee,segment:fill.segment});
        inventory.set(fill.symbol,queue);
      }
      if(inRange)yield {fill};
      continue;
    }
    let remaining=qty.add(baseFee),matchedCost=new Decimal(0),missingFee=otherFee,crossedGap=false;
    while(remaining.gt(0)&&queue.head<queue.lots.length){
      const lot=queue.lots[queue.head],matched=Decimal.min(remaining,lot.quantity);
      matchedCost=matchedCost.add(matched.mul(lot.unitCost));
      remaining=remaining.sub(matched);lot.quantity=lot.quantity.sub(matched);
      missingFee ||= lot.otherFee;
      crossedGap ||= lot.segment!==fill.segment;
      if(lot.quantity.isZero())queue.head++;
    }
    if(inRange)yield {fill,result:remaining.gt(0)?undefined:{
      cost:matchedCost,net:quote.sub(quoteFee).sub(matchedCost),missingFee,crossedGap,
    }};
  }
}
