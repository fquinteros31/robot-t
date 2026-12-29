import type { DatabaseSync } from 'node:sqlite';
import Decimal from 'decimal.js';
import type { Bot } from '../shared/types';
import { DEFAULT_PROTECTION_ALERT_PERCENT, PROTECTION_ACTIVITY_LIMIT, PROTECTION_HISTORY_MAX_PER_PROFILE, PROTECTION_HISTORY_RETENTION_DAYS, type ProtectionActivityEntry, type ProtectionActivitySnapshot, type ProtectionHistoryEntry, type ProtectionHistoryQuery, type ProtectionHistoryRead, type ProtectionMovement } from '../shared/protection-activity';
import { chileLocal } from '../shared/schedule';
import { remainingOrderQty } from '../shared/manual-stop';
import { D } from './rules';
import { identityActive, knownLedgerScope } from './profile-identity';

const settingsKey='protection_activity_alerts';
const prunedKey=(profileId:string)=>`protection_history_pruned:${profileId}`;
const historyCountKey=(profileId:string)=>`protection_history_count:${profileId}`;
const historyRevisionKey='protection_history_revision';
const HISTORY_AGGREGATE_CACHE_MAX=8;
// M36b: global aggregates (count, markers, coverage) of a tier-history scope are memoized
// per revision+scope. Revision is bumped by database triggers on every insert/update/
// delete of protection_history_events (including direct-SQL writers such as profile
// transfer, and rolling back with failed recordHistorical transactions). Age expiry is
// exact: a memo computed at cutoff C stays valid until the earliest still-counted row
// (min received_at >= C) itself crosses the 180-day retention boundary.
type HistoryAggregateMemo={revision:number;computedAt:number;expiresAt:number;count:number;markersByDay?:{day:string;count:number}[];oldestAt?:number;expired:boolean};

export interface ProtectionHistoryEventInput {kind:ProtectionHistoryEntry['kind'];at:number;data:Record<string,unknown>}

// B13.2: a reached tier only accredits the observed peak. This builds the historical
// 'reached' event from the bot state recordPeak just persisted.
export function protectionReachedEvent(bot:Bot,observedVia:'live'|'history'):ProtectionHistoryEventInput|undefined{
  const state=bot.stopProtection;
  if(!state||state.reached<0||!state.peakPrice||!state.peakAt)return undefined;
  return {kind:'reached',at:state.peakAt,data:{kind:'reached',tierIndex:state.reached,peakPrice:state.peakPrice,buyPrice:bot.averageBuyPrice,observedVia}};
}

export class ProtectionActivity {
  private setting:{stepPercent:number;revision:number};
  private historyAggregateCache=new Map<string,HistoryAggregateMemo>();

  constructor(private db:DatabaseSync){
    db.exec('CREATE TABLE IF NOT EXISTS protection_activity (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
    const columns=db.prepare('PRAGMA table_info(protection_activity)').all() as Array<{name:string}>;
    if(!columns.some(column=>column.name==='profile_id'))db.exec('ALTER TABLE protection_activity ADD COLUMN profile_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS protection_activity_profile ON protection_activity(profile_id)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS protection_history_events (
        id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL DEFAULT '', environment TEXT NOT NULL, symbol TEXT NOT NULL,
        bot_id TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, received_at INTEGER NOT NULL, day TEXT NOT NULL,
        kind TEXT NOT NULL, tier_index INTEGER, order_id INTEGER, dedupe_key TEXT NOT NULL, data TEXT NOT NULL,
        UNIQUE(profile_id,dedupe_key)
      );
      CREATE INDEX IF NOT EXISTS protection_history_by_symbol ON protection_history_events(profile_id,symbol,at,id);
      CREATE INDEX IF NOT EXISTS protection_history_by_bot ON protection_history_events(profile_id,bot_id,id);
      CREATE INDEX IF NOT EXISTS protection_history_by_day ON protection_history_events(profile_id,day,id);
      CREATE INDEX IF NOT EXISTS protection_history_by_received ON protection_history_events(profile_id,received_at);
      CREATE INDEX IF NOT EXISTS protection_history_by_bot_seq ON protection_history_events(profile_id,bot_id,seq);
    `);
    const saved=db.prepare('SELECT value FROM settings WHERE key=?').get(settingsKey);
    this.setting=saved?JSON.parse(String(saved.value)):{stepPercent:DEFAULT_PROTECTION_ALERT_PERCENT,revision:0};
    db.exec(`INSERT OR IGNORE INTO settings(key,value) VALUES('${historyRevisionKey}','0')`);
    for(const [name,operation] of [['protection_history_rev_ins','INSERT'],['protection_history_rev_upd','UPDATE'],['protection_history_rev_del','DELETE']] as const){
      db.exec(`CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${operation} ON protection_history_events BEGIN UPDATE settings SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) WHERE key='${historyRevisionKey}'; END`);
    }
    // M09: per-profile row count maintained by triggers (same rationale as the revision
    // triggers above: every writer, including direct-SQL profile transfer, and rollback
    // keep it exact). pruneHistory reads this known count instead of COUNT(*) over the
    // whole profile on every insert, so a few inserts at the 100000 cap stay O(inserted).
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS protection_history_count_ins AFTER INSERT ON protection_history_events BEGIN
        INSERT OR IGNORE INTO settings(key,value) VALUES('${historyCountKey('')}'||NEW.profile_id,'0');
        UPDATE settings SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) WHERE key='${historyCountKey('')}'||NEW.profile_id;
      END;
      CREATE TRIGGER IF NOT EXISTS protection_history_count_del AFTER DELETE ON protection_history_events BEGIN
        UPDATE settings SET value=CAST(CAST(value AS INTEGER)-1 AS TEXT) WHERE key='${historyCountKey('')}'||OLD.profile_id;
      END;
      CREATE TRIGGER IF NOT EXISTS protection_history_count_upd AFTER UPDATE ON protection_history_events BEGIN
        UPDATE settings SET value=CAST(CAST(value AS INTEGER)-1 AS TEXT) WHERE key='${historyCountKey('')}'||OLD.profile_id AND NEW.profile_id<>OLD.profile_id;
        INSERT OR IGNORE INTO settings(key,value) SELECT '${historyCountKey('')}'||NEW.profile_id,'0' WHERE NEW.profile_id<>OLD.profile_id;
        UPDATE settings SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT) WHERE key='${historyCountKey('')}'||NEW.profile_id AND NEW.profile_id<>OLD.profile_id;
      END;
    `);
    // One grouped count per open only seeds legacy profiles that predate the count
    // triggers; profiles already carrying a counter keep the trigger-maintained value.
    const uncounted=this.db.prepare('SELECT profile_id, COUNT(*) AS n FROM protection_history_events GROUP BY profile_id').all() as Array<{profile_id:string;n:number}>;
    const seedCount=this.db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
    for(const row of uncounted)seedCount.run(historyCountKey(String(row.profile_id)),String(Number(row.n)));
  }

  private historyRevision(){
    const row=this.db.prepare('SELECT value FROM settings WHERE key=?').get(historyRevisionKey) as {value:string}|undefined;
    if(!row)return 0;
    const parsed=Number(String(row.value));
    return Number.isFinite(parsed)?parsed:0;
  }

  setStep(stepPercent:number){
    if(stepPercent===this.setting.stepPercent)return;
    const next={stepPercent,revision:this.setting.revision+1};
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(settingsKey,JSON.stringify(next));
    this.setting=next;
  }

  snapshot(profileIds?:readonly string[]):ProtectionActivitySnapshot{
    if(identityActive(this.db)){
      if(profileIds===undefined)return {entries:[],stepPercent:this.setting.stepPercent};
      const known=profileIds.filter(scope=>knownLedgerScope(this.db,scope));
      if(!known.length)return {entries:[],stepPercent:this.setting.stepPercent};
      const rows=this.db.prepare(`SELECT id,data FROM protection_activity WHERE profile_id IN (${known.map(()=> '?').join(',')}) ORDER BY id DESC LIMIT ?`).all(...known,PROTECTION_ACTIVITY_LIMIT);
      return {entries:rows.map(row=>({...JSON.parse(String(row.data)),id:Number(row.id)} as ProtectionActivityEntry)),stepPercent:this.setting.stepPercent};
    }
    const rows=profileIds===undefined
      ?this.db.prepare('SELECT id,data FROM protection_activity ORDER BY id DESC LIMIT ?').all(PROTECTION_ACTIVITY_LIMIT)
      :this.db.prepare(`SELECT id,data FROM protection_activity WHERE profile_id IS NULL OR profile_id='' OR profile_id IN (${profileIds.map(()=> '?').join(',')||'\'__none__\''}) ORDER BY id DESC LIMIT ?`).all(...profileIds,PROTECTION_ACTIVITY_LIMIT);
    const entries=rows.map(row=>({...JSON.parse(String(row.data)),id:Number(row.id)} as ProtectionActivityEntry));
    return {entries,stepPercent:this.setting.stepPercent};
  }

  record(bot:Bot,movements:ProtectionMovement[],profileId=''){
    if(!movements.length)return;
    if(identityActive(this.db)&&!knownLedgerScope(this.db,profileId))throw new Error('Cuenta no disponible');
    const insert=this.db.prepare('INSERT INTO protection_activity(data,profile_id) VALUES (?,?)');
    for(const movement of movements)insert.run(JSON.stringify({...movement,symbol:bot.config.symbol,environment:bot.environment}),profileId);
    this.db.prepare('DELETE FROM protection_activity WHERE id <= (SELECT id FROM protection_activity ORDER BY id DESC LIMIT 1 OFFSET ?)').run(PROTECTION_ACTIVITY_LIMIT);
    this.recordHistoricalMovements(bot,movements,profileId);
  }

  private remainingQty(bot:Bot){
    const order=bot.exitOrder;
    if(!order)return undefined;
    return remainingOrderQty(order.origQty??'0',order.executedQty??'0');
  }

  private recordHistoricalMovements(bot:Bot,movements:ProtectionMovement[],profileId:string){
    const remainingQty=this.remainingQty(bot);
    const events=RhMovements(movements,remainingQty);
    if(events.length)this.recordHistorical(bot,events,profileId);
  }

  // B13.3: historical rows are written by the same call/transaction that persists the bot
  // transition, deduplicated by a deterministic key per emission. Retention (D03) prunes
  // per profile by received age and by row count, independently of the brief list of 20.
  recordHistorical(bot:Bot,events:ProtectionHistoryEventInput[],profileId='',receivedAt=Date.now()){
    if(!events.length)return;
    if(identityActive(this.db)&&!knownLedgerScope(this.db,profileId))throw new Error('Cuenta no disponible');
    const write=()=>{
      const sequence={value:Number((this.db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM protection_history_events WHERE profile_id=? AND bot_id=?').get(profileId,bot.id) as {seq:number}).seq)};
      const insert=this.db.prepare(`INSERT OR IGNORE INTO protection_history_events
        (profile_id,environment,symbol,bot_id,seq,at,received_at,day,kind,tier_index,order_id,dedupe_key,data)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      let inserted=0;
      for(const event of events){
        const tierIndex=typeof event.data.tierIndex==='number'?event.data.tierIndex:undefined;
        const orderId=typeof event.data.orderId==='number'?event.data.orderId:undefined;
        const result=insert.run(profileId,bot.environment,bot.config.symbol,bot.id,sequence.value+1,event.at,receivedAt,
          chileLocal(new Date(event.at)).slice(0,10),event.kind,tierIndex??null,orderId??null,
          historyDedupeKey(bot.id,event),JSON.stringify(event.data));
        // Solo se avanza la secuencia cuando la fila realmente se insertó.
        if(Number(result.changes)>0){sequence.value++;inserted++;}
      }
      if(inserted)this.pruneHistory(profileId,receivedAt,inserted);
    };
    // Direct callers run outside store.save's transaction: wrap so inserts, the
    // cap-pending counter and pruning commit or roll back together.
    if((this.db as {isTransaction?:boolean}).isTransaction){write();return;}
    this.db.exec('BEGIN IMMEDIATE');
    try{
      write();
      this.db.exec('COMMIT');
    }catch(error){
      try{this.db.exec('ROLLBACK');}catch{/* commit may already have ended it */}
      throw error;
    }
  }

  private capPendingKey(profileId:string){return `protection_history_cap_pending:${profileId}`;}
  private readSettingNumber(key:string):number|undefined{
    const row=this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as {value:string}|undefined;
    if(!row)return undefined;
    try{const parsed=JSON.parse(String(row.value));return typeof parsed==='number'&&Number.isFinite(parsed)?parsed:undefined;}catch{return undefined;}
  }
  private writeSettingNumber(key:string,value:number){
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,JSON.stringify(value));
  }

  private pruneHistory(profileId:string,receivedAt:number,inserted:number){
    const cutoff=receivedAt-PROTECTION_HISTORY_RETENTION_DAYS*86_400_000;
    let pruned=0;
    pruned+=Number(this.db.prepare('DELETE FROM protection_history_events WHERE profile_id=? AND received_at<?').run(profileId,cutoff).changes);
    // M09: the exact per-profile count is known without rescanning the profile: the
    // count triggers maintain it transactionally on every insert/delete (age deletions
    // above included), and the constructor seeds it once per open for legacy profiles.
    // A recount here is only a defensive fallback if the counter key is absent.
    let known=this.readSettingNumber(historyCountKey(profileId));
    if(known===undefined){
      const row=this.db.prepare('SELECT COUNT(*) AS n FROM protection_history_events WHERE profile_id=?').get(profileId) as {n:number};
      known=Number(row.n);
    }
    // El contador de inserciones desde la última poda vive en settings (transaccional),
    // no en memoria: sobrevive reinicios y no se pierde con rollback.
    let pending=this.readSettingNumber(this.capPendingKey(profileId));
    if(pending===undefined)pending=known>PROTECTION_HISTORY_MAX_PER_PROFILE?100:known%100;
    pending+=inserted;
    // El tope nunca se supera tras confirmar: se recorta el exceso exacto en
    // cuanto el conteo lo supera, aunque el contador aún no llegue a 100. Con pocos
    // inserts ya en el cap el exceso es <= inserted, así que la poda borra como
    // máximo esas filas (más las heredadas si un escritor directo las dejó).
    let excess=known-PROTECTION_HISTORY_MAX_PER_PROFILE;
    if(excess>0)pending=0;
    else if(pending>=100)pending=0;
    while(excess>0){
      const chunk=Math.min(1000,excess);
      const deleted=Number(this.db.prepare(`DELETE FROM protection_history_events WHERE profile_id=? AND id IN (
        SELECT id FROM protection_history_events WHERE profile_id=? ORDER BY received_at,id LIMIT ?)`).run(profileId,profileId,chunk).changes);
      pruned+=deleted;
      known-=deleted;
      excess-=deleted;
      if(deleted<chunk)break;
    }
    this.writeSettingNumber(historyCountKey(profileId),known);
    this.writeSettingNumber(this.capPendingKey(profileId),pending);
    if(pruned){
      const key=prunedKey(profileId);
      const current=this.readSettingNumber(key)??0;
      this.writeSettingNumber(key,current+pruned);
    }
  }

  private prunedCount(profileIds?:readonly string[]){
    if(identityActive(this.db)){
      if(profileIds===undefined)return 0;
      return profileIds.filter(scope=>knownLedgerScope(this.db,scope)).reduce((sum,profileId)=>{
        const row=this.db.prepare('SELECT value FROM settings WHERE key=?').get(prunedKey(profileId)) as {value:string}|undefined;
        return sum+(row?Number(JSON.parse(String(row.value)))||0:0);
      },0);
    }
    if(profileIds===undefined){
      const rows=this.db.prepare("SELECT value FROM settings WHERE key LIKE 'protection_history_pruned:%'").all() as Array<{value:string}>;
      return rows.reduce((sum,row)=>sum+(Number(JSON.parse(String(row.value)))||0),0);
    }
    return profileIds.reduce((sum,profileId)=>{
      const row=this.db.prepare('SELECT value FROM settings WHERE key=?').get(prunedKey(profileId)) as {value:string}|undefined;
      return sum+(row?Number(JSON.parse(String(row.value)))||0:0);
    },0);
  }

  history(profileIds:readonly string[]|undefined,query:ProtectionHistoryQuery,now=Date.now()):ProtectionHistoryRead{
    const conditions:string[]=[],params:(string|number)[]=[];
    if(identityActive(this.db)){
      if(profileIds===undefined){conditions.push('0');}
      else{
        const known=profileIds.filter(scope=>knownLedgerScope(this.db,scope));
        if(known.length){conditions.push(`profile_id IN (${known.map(()=> '?').join(',')})`);params.push(...known);}
        else conditions.push('0');
      }
    }else if(profileIds!==undefined){
      if(profileIds.length){conditions.push(`(profile_id='' OR profile_id IN (${profileIds.map(()=> '?').join(',')}))`);params.push(...profileIds);}
      else conditions.push(`profile_id=''`);
    }
    conditions.push('environment=?','symbol=?');params.push(query.environment,query.symbol);
    const baseConditions=[...conditions],baseParams=[...params];
    const retentionCutoff=now-PROTECTION_HISTORY_RETENTION_DAYS*86_400_000;
    conditions.push('received_at>=?');params.push(retentionCutoff);
    if(query.from){conditions.push('day>=?');params.push(query.from);}
    if(query.to){conditions.push('day<=?');params.push(query.to);}
    // M36b: reuse the scope aggregates (count/markers/coverage) across pages while the
    // data revision and scope coincide and the retention-age expiry has not passed.
    // Page rows and cursors are always read fresh below.
    const revision=this.historyRevision();
    const memoKey=JSON.stringify([baseConditions,baseParams,query.from??null,query.to??null]);
    let memo=this.historyAggregateCache.get(memoKey);
    if(memo){
      if(memo.revision===revision&&now>=memo.computedAt&&now<=memo.expiresAt){this.historyAggregateCache.delete(memoKey);this.historyAggregateCache.set(memoKey,memo);}
      else{memo=undefined;this.historyAggregateCache.delete(memoKey);}
    }
    const computeMarkers=()=>(this.db.prepare(`SELECT day, COUNT(*) AS n FROM protection_history_events WHERE ${conditions.join(' AND ')} AND kind IN ('tier','reached','sale') GROUP BY day ORDER BY day`).all(...params) as Array<{day:string;n:number}>)
      .map(row=>({day:String(row.day),count:Number(row.n)}));
    if(!memo){
      const expiredRow=this.db.prepare(`SELECT 1 AS found FROM protection_history_events WHERE ${baseConditions.join(' AND ')} AND received_at<? LIMIT 1`).get(...baseParams,retentionCutoff) as {found:number}|undefined;
      const countRow=this.db.prepare(`SELECT COUNT(*) AS n FROM protection_history_events WHERE ${conditions.join(' AND ')}`).get(...params) as {n:number};
      const coverageConditions=conditions.filter(condition=>!condition.startsWith('day'));
      const coverageParams=params.slice(0,params.length-(query.from?1:0)-(query.to?1:0));
      const oldest=this.db.prepare(`SELECT MIN(at) AS at FROM protection_history_events WHERE ${coverageConditions.join(' AND ')}`).get(...coverageParams) as {at:number|null}|undefined;
      const earliestCounted=this.db.prepare(`SELECT MIN(received_at) AS received FROM protection_history_events WHERE ${baseConditions.join(' AND ')} AND received_at>=?`).get(...baseParams,retentionCutoff) as {received:number|null}|undefined;
      memo={revision,computedAt:now,expiresAt:earliestCounted?.received===null||earliestCounted?.received===undefined?Number.POSITIVE_INFINITY:Number(earliestCounted.received)+PROTECTION_HISTORY_RETENTION_DAYS*86_400_000,
        count:Number(countRow.n),markersByDay:query.markers?computeMarkers():undefined,
        oldestAt:oldest?.at!==null&&oldest?.at!==undefined?Number(oldest.at):undefined,expired:expiredRow!==undefined};
      this.historyAggregateCache.set(memoKey,memo);
      while(this.historyAggregateCache.size>HISTORY_AGGREGATE_CACHE_MAX){
        const oldestKey=this.historyAggregateCache.keys().next().value;
        if(oldestKey===undefined)break;
        this.historyAggregateCache.delete(oldestKey);
      }
    }else if(query.markers&&memo.markersByDay===undefined){
      memo.markersByDay=computeMarkers();
    }
    let cursorAt:number|undefined,cursorId:number|undefined;
    if(query.cursor){
      const [at,id]=query.cursor.split(':').map(Number);
      if(Number.isSafeInteger(at)&&Number.isSafeInteger(id)){cursorAt=at;cursorId=id;}
    }
    const pageConditions=[...conditions],pageParams=[...params];
    if(cursorAt!==undefined&&cursorId!==undefined){pageConditions.push('(at,id)>(?,?)');pageParams.push(cursorAt,cursorId);}
    const size=Math.min(Math.max(1,query.size||50),200);
    const rows=this.db.prepare(`SELECT id,bot_id,seq,at,received_at,day,kind,data FROM protection_history_events WHERE ${pageConditions.join(' AND ')} ORDER BY at,id LIMIT ?`)
      .all(...pageParams,size+1) as Array<Record<string,unknown>>;
    const hasMore=rows.length>size;
    const pageRows=hasMore?rows.slice(0,size):rows;
    const entries=pageRows.map(row=>({
      ...JSON.parse(String(row.data)),id:Number(row.id),botId:String(row.bot_id),seq:Number(row.seq),
      at:Number(row.at),receivedAt:Number(row.received_at),day:String(row.day),symbol:query.symbol,environment:query.environment,
    })) as ProtectionHistoryEntry[];
    const last=pageRows.at(-1);
    return {
      entries,count:memo.count,
      next:hasMore&&last?`${Number(last.at)}:${Number(last.id)}`:undefined,
      ...(query.markers?{markersByDay:memo.markersByDay??[]}:{}),
      coverage:{oldestAt:memo.oldestAt,truncated:this.prunedCount(profileIds)>0||memo.expired},
    };
  }

  observe(bot:Bot,price:string,at:number):ProtectionMovement[]{
    if(!bot.config.stopProtection||!bot.stopProtection||!bot.averageBuyPrice||!D(bot.averageBuyPrice).gt(0))return [];
    const {stepPercent,revision}=this.setting;
    const units=D(price).div(bot.averageBuyPrice).sub(1).mul(100).div(stepPercent);
    const previous=bot.stopProtection.alertPrice;
    if(!previous||previous.revision!==revision){
      bot.stopProtection.alertPrice={revision,level:units.trunc().toFixed()};
      return [];
    }
    const start=D(previous.level);
    const steps=units.sub(start).trunc();
    if(steps.isZero())return [];
    const end=start.add(steps);
    bot.stopProtection.alertPrice={revision,level:end.toFixed()};
    const count=Math.min(PROTECTION_ACTIVITY_LIMIT,steps.abs().toNumber());
    const direction=steps.gt(0)?'up':'down';
    const sign=direction==='up'?1:-1;
    return Array.from({length:count},(_,index)=>({
      kind:'price',at,price,direction,level:end.sub((count-1-index)*sign).mul(stepPercent).toFixed(),
    }));
  }
}

function RhMovements(movements:ProtectionMovement[],remainingQty:string|undefined):ProtectionHistoryEventInput[]{
  return movements.map(movement=>{
    if(movement.kind==='price')return {kind:'price',at:movement.at,data:{kind:'price',level:movement.level,direction:movement.direction,price:movement.price}};
    if(movement.kind==='tier')return {kind:'tier',at:movement.at,data:{kind:'tier',tierIndex:movement.tier-1,orderId:movement.orderId,stopPrice:movement.stopPrice,trailingDelta:movement.trailingDelta,fallback:movement.fallback,remainingQty}};
    return {kind:'sale',at:movement.at,data:{kind:'sale',orderId:movement.orderId,price:movement.price,pnl:movement.pnl,percent:movement.percent,feesComplete:movement.feesComplete,trailing:movement.trailing,market:movement.market,remainingQty}};
  });
}

function historyDedupeKey(botId:string,event:ProtectionHistoryEventInput){
  const data=event.data;
  if(event.kind==='price')return `price:${botId}:${event.at}:${String(data.level)}:${String(data.direction)}`;
  if(event.kind==='tier')return `tier:${botId}:${String(data.orderId)}:${String(data.tierIndex)}`;
  if(event.kind==='sale')return `sale:${botId}:${String(data.orderId)}`;
  if(event.kind==='reached')return `reached:${botId}:${String(data.tierIndex)}:${String(data.peakPrice)}:${event.at}`;
  if(event.kind==='paused')return `paused:${botId}:${event.at}:${String(data.reason)}`;
  return `resumed:${botId}:${event.at}`;
}
