import Decimal from 'decimal.js';
import type { DatabaseSync } from 'node:sqlite';
import type { Fill, Order } from '../shared/types';
import type { CaptureCoverage, CaptureGap, ManualDailyPnl } from '../shared/manual-daily-pnl';
import { chileLocal } from '../shared/schedule';
import { chileDayRange } from './history';
import { diagnostics } from './diagnostics';
import type { ExecutionReport } from './execution-report';
import { identityActive, knownLedgerScope } from './profile-identity';

interface StoredSegment {
  segment:string;
  started_at:number;
  last_activity_at:number;
  ended_at:number|null;
  end_reason:string|null;
}
export interface CoverageOptions {
  now?:number;
  capturing?:boolean;
  currentSegment?:string;
}

interface RecordedFill extends Fill {
  symbol:string;
  segment:string;
  side:Order['side'];
  managed:number;
  day:string;
}
interface Lot {quantity:Decimal;unitCost:Decimal;otherFee:boolean;segment:string;}

export class ManualPnlLedger {
  private failures=new Set<string>();
  private ledgerRevision=0;
  // Bumped on every fill/managed-order mutation so cached coin aggregates (which
  // historyRevision does not cover) invalidate on late fills, managed marks and releases.
  revision(){return this.ledgerRevision;}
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
      CREATE TABLE IF NOT EXISTS manual_pnl_managed_profile(
        scope TEXT NOT NULL, environment TEXT NOT NULL, symbol TEXT NOT NULL, order_id INTEGER NOT NULL,
        released_at INTEGER,
        PRIMARY KEY(scope,environment,symbol,order_id)
      );
      CREATE TABLE IF NOT EXISTS manual_pnl_segments(
        scope TEXT NOT NULL, segment TEXT NOT NULL,
        started_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL,
        ended_at INTEGER, end_reason TEXT,
        PRIMARY KEY(scope,segment)
      );
      CREATE INDEX IF NOT EXISTS manual_pnl_segments_by_scope ON manual_pnl_segments(scope,started_at);
    `);
  }

  private exactMode(){return identityActive(this.db);}
  private requireScope(scope:string){
    if(this.exactMode()&&!knownLedgerScope(this.db,scope))throw new Error('Cuenta no disponible');
  }
  private readableScope(scope:string){return !this.exactMode()||knownLedgerScope(this.db,scope);}
  private managedScopeCondition(){return this.exactMode()?"m.scope=f.scope":"(m.scope=f.scope OR m.scope='')";}

  degraded(scope:string){return this.readableScope(scope)&&this.failures.has(scope);}

  start(scope:string,at:number){
    this.requireScope(scope);
    try{
      this.db.prepare('INSERT OR IGNORE INTO manual_pnl_accounts VALUES(?,?)').run(scope,at);
    }catch(error){
      this.failures.add(scope);
      throw error;
    }
  }

  connect(scope:string,segment:string,at:number){
    this.requireScope(scope);
    try{
      this.db.prepare('INSERT OR IGNORE INTO manual_pnl_accounts VALUES(?,?)').run(scope,at);
      // A still-open previous segment ended without a disconnect notice: its known
      // coverage stops at its last recorded activity evidence.
      this.db.prepare(`UPDATE manual_pnl_segments SET ended_at=last_activity_at,end_reason='abnormal-close'
        WHERE scope=? AND segment<>? AND ended_at IS NULL`).run(scope,segment);
      this.db.prepare(`INSERT INTO manual_pnl_segments VALUES(?,?,?, ?,NULL,NULL)
        ON CONFLICT(scope,segment) DO NOTHING`).run(scope,segment,at,at);
      this.db.prepare(`UPDATE manual_pnl_segments SET last_activity_at=MAX(last_activity_at,?)
        WHERE scope=? AND segment=? AND ended_at IS NULL`).run(at,scope,segment);
    }catch(error){
      this.failures.add(scope);
      diagnostics.log('warn','MANUAL_PNL_SEGMENT_FAILED',{scope},error);
      throw error;
    }
  }

  disconnect(scope:string,segment:string,at:number,reason='disconnected'){
    this.requireScope(scope);
    try{
      this.db.prepare(`UPDATE manual_pnl_segments
        SET ended_at=COALESCE(ended_at,?),end_reason=CASE WHEN ended_at IS NULL THEN ? ELSE end_reason END,last_activity_at=MAX(last_activity_at,?)
        WHERE scope=? AND segment=?`).run(at,reason,at,scope,segment);
    }catch(error){
      this.failures.add(scope);
      diagnostics.log('warn','MANUAL_PNL_SEGMENT_FAILED',{scope},error);
      throw error;
    }
  }

  private segments(scope:string):StoredSegment[]{
    const persisted=new Map<string,StoredSegment>();
    for(const row of this.db.prepare('SELECT segment,started_at,last_activity_at,ended_at,end_reason FROM manual_pnl_segments WHERE scope=? ORDER BY started_at,segment').all(scope) as Array<Record<string,unknown>>){
      persisted.set(String(row.segment),{
        segment:String(row.segment),
        started_at:Number(row.started_at),
        last_activity_at:Number(row.last_activity_at),
        ended_at:row.ended_at===null||row.ended_at===undefined?null:Number(row.ended_at),
        end_reason:row.end_reason===null||row.end_reason===undefined?null:String(row.end_reason),
      });
    }
    // Segments recorded before persisted segment tracking are reconstructed from their fills.
    for(const row of this.db.prepare('SELECT segment,MIN(time) AS first_at,MAX(time) AS last_at FROM manual_pnl_fills WHERE scope=? GROUP BY segment').all(scope) as Array<Record<string,unknown>>){
      const segment=String(row.segment);
      if(!persisted.has(segment)){
        persisted.set(segment,{segment,started_at:Number(row.first_at),last_activity_at:Number(row.last_at),ended_at:null,end_reason:'fill'});
      }else{
        const stored=persisted.get(segment)!;
        stored.started_at=Math.min(stored.started_at,Number(row.first_at));
        stored.last_activity_at=Math.max(stored.last_activity_at,Number(row.last_at));
      }
    }
    return [...persisted.values()].sort((a,b)=>a.started_at-b.started_at||a.segment.localeCompare(b.segment));
  }

  coverage(scope:string,fromMs:number,untilMs:number,options:CoverageOptions={}):CaptureCoverage{
    if(!this.readableScope(scope))return {status:'not-applicable',capturing:options.capturing,gaps:[]};
    const now=options.now??Date.now();
    const effectiveTo=Math.min(untilMs,now);
    const since=this.since(scope);
    const degraded=this.failures.has(scope)||undefined;
    const base={since,capturing:options.capturing,degraded};
    const segments=this.segments(scope);
    const firstStart=segments[0]?.started_at??since;
    if(firstStart===undefined||effectiveTo<=fromMs||effectiveTo<=firstStart){
      return {...base,status:'not-applicable',gaps:[]};
    }
    const intervals:Array<[number,number]>=[];
    for(const segment of segments){
      const end=segment.ended_at??(options.capturing&&options.currentSegment===segment.segment?effectiveTo:segment.last_activity_at);
      const start=Math.max(segment.started_at,fromMs);
      const clippedEnd=Math.min(Math.max(end,segment.started_at),effectiveTo);
      if(clippedEnd>start)intervals.push([start,clippedEnd]);
    }
    intervals.sort((a,b)=>a[0]-b[0]);
    const merged:typeof intervals=[];
    for(const interval of intervals){
      const last=merged.at(-1);
      if(last&&interval[0]<=last[1])last[1]=Math.max(last[1],interval[1]);
      else merged.push([...interval]);
    }
    const gapReason=(from:number):CaptureGap['reason']=>{
      if(from<firstStart)return 'before-first-segment';
      const previous=[...segments].reverse().find(segment=>segment.started_at<=from);
      if(!previous)return 'before-first-segment';
      if(previous.ended_at===null)return options.currentSegment===previous.segment||previous.end_reason==='fill'?'unknown':'abnormal-close';
      if(previous.end_reason==='disconnected')return 'disconnected';
      if(previous.end_reason==='abnormal-close')return 'abnormal-close';
      if(previous.end_reason==='engine-stop')return 'service-stopped';
      return 'unknown';
    };
    const gaps:CaptureGap[]=[];
    let cursor=fromMs;
    for(const [start,end] of merged){
      if(start>cursor)gaps.push({from:cursor,to:start,reason:gapReason(cursor)});
      cursor=Math.max(cursor,end);
    }
    if(cursor<effectiveTo)gaps.push({from:cursor,to:effectiveTo,reason:gapReason(cursor)});
    const covered=merged.reduce((sum,[start,end])=>sum+(end-start),0);
    const status=covered<=0?'unknown':(gaps.length===0&&!degraded?'complete':'partial');
    return {...base,status,gaps};
  }

  markManaged(environment:string,order:Order,scope=''){
    this.requireScope(scope);
    this.db.prepare(`
      INSERT INTO manual_pnl_managed_profile VALUES(?,?,?,?,NULL)
      ON CONFLICT(scope,environment,symbol,order_id) DO UPDATE SET released_at=NULL
      WHERE released_at IS NOT NULL
    `).run(scope,environment,order.symbol,order.orderId);
    this.ledgerRevision++;
  }

  releaseSale(environment:string,order:Order,at:number,scope=''){
    this.requireScope(scope);
    this.db.prepare('UPDATE manual_pnl_managed_profile SET released_at=? WHERE scope=? AND environment=? AND symbol=? AND order_id=?')
      .run(at,scope,environment,order.symbol,order.orderId);
    this.ledgerRevision++;
  }

  record(scope:string,segment:string,{order,fill}:ExecutionReport){
    this.requireScope(scope);
    try{
      this.db.prepare('INSERT OR IGNORE INTO manual_pnl_fills VALUES(?,?,?,?,?,?,?,?,?)')
        .run(scope,order.symbol,fill.id,order.orderId,fill.time,chileLocal(new Date(fill.time)).slice(0,10),order.side,segment,JSON.stringify(fill));
      this.ledgerRevision++;
    }catch(error){
      this.failures.add(scope);
      throw error;
    }
    try{
      this.db.prepare(`INSERT INTO manual_pnl_segments VALUES(?,?,?, ?,NULL,'fill')
        ON CONFLICT(scope,segment) DO UPDATE SET last_activity_at=MAX(last_activity_at,excluded.last_activity_at)`)
        .run(scope,segment,fill.time,fill.time);
    }catch(error){
      // The fill itself is already recorded; only segment evidence is degraded.
      this.failures.add(scope);
      diagnostics.log('warn','MANUAL_PNL_SEGMENT_FAILED',{scope},error);
    }
  }

  since(scope:string){
    if(!this.readableScope(scope))return undefined;
    return this.db.prepare('SELECT since FROM manual_pnl_accounts WHERE scope=?').get(scope)?.since as number|undefined;
  }

  symbols(scope:string){
    if(!this.readableScope(scope))return [];
    return this.db.prepare('SELECT DISTINCT symbol FROM manual_pnl_fills WHERE scope=?').all(scope).map(row=>String(row.symbol));
  }

  *coinMovements(scope:string,environment:string,symbol:string,from:string,until:number){
    if(!this.readableScope(scope))return;
    // Earlier purchases and sales establish the remaining FIFO lots at the start of the range.
    const rows=this.db.prepare(`
      SELECT f.symbol,f.side,f.day,f.segment,f.data
      FROM manual_pnl_fills f
      WHERE f.scope=? AND f.symbol=? AND f.time<? AND NOT EXISTS (
        SELECT 1 FROM manual_pnl_managed_profile m
        WHERE ${this.managedScopeCondition()} AND m.environment=? AND m.symbol=f.symbol AND m.order_id=f.order_id
          AND (m.released_at IS NULL OR f.time<m.released_at)
      ) ORDER BY f.time,f.trade_id
    `).iterate(scope,symbol,until,environment);
    function* fills(){
      for(const {data,...row} of rows)yield {...JSON.parse(String(data)),...row} as RecordedFill;
    }
    yield* matchManualFills(fills(),from);
  }

  summary(scope:string,environment:string,day:string,options:CoverageOptions={}):ManualDailyPnl{
    if(!this.readableScope(scope)){
      return {day,since:undefined,net:'0',cost:'0',sales:0,pending:0,estimated:0,interrupted:0,capturing:options.capturing,degraded:undefined,coverage:undefined};
    }
    const since=this.since(scope);
    const rows=this.db.prepare(`
      WITH symbols AS (
        SELECT DISTINCT symbol FROM manual_pnl_fills WHERE scope=? AND side='SELL' AND day=?
      )
      SELECT f.symbol,f.side,f.day,f.segment,f.data,(m.order_id IS NOT NULL) AS managed
      FROM symbols JOIN manual_pnl_fills f USING(symbol)
      LEFT JOIN manual_pnl_managed_profile m ON ${this.managedScopeCondition()} AND m.environment=? AND m.symbol=f.symbol AND m.order_id=f.order_id
        AND (m.released_at IS NULL OR f.time<m.released_at)
      WHERE f.scope=? AND f.day<=?
      ORDER BY f.time,f.trade_id
    `).all(scope,day,environment,scope,day);
    const fills=rows.map(({data,...row})=>({...JSON.parse(String(data)),...row}) as RecordedFill);
    const [rangeStart,rangeEnd]=chileDayRange(day,day);
    const coverage=this.coverage(scope,Date.parse(rangeStart),Date.parse(rangeEnd),options);
    return {day,since,...calculateManualPnl(fills,day),degraded:coverage.degraded,coverage};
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
