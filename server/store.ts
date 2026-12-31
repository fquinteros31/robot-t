import { diagnostics } from './diagnostics';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Bot, Environment, Fill, Order, RobotPreset, SessionProbability } from '../shared/types';
import { migrateLegacyConfig } from '../shared/config-migration';
import { presetIdentity } from '../shared/robot-kind';
import type { FixedLowCheckpoint, LowCache } from './low-history';
import { ManualPnlLedger } from './manual-daily-pnl';
import { ProtectionActivity, type ProtectionHistoryEventInput } from './protection-activity';
import { TelegramTrades } from './telegram-trades';
import { isProtectionSale, type ProtectionMovement } from '../shared/protection-activity';
import {
  CURRENT_PROFILE_IDENTITY_VERSION,
  identityActive as identityIsActive,
  identityCacheStamp,
  knownLedgerScope,
  profileIdentityVersion,
} from './profile-identity';

const positionOrders=(bot:Bot)=>[bot.firstEntryOrder,bot.entryOrder,bot.exitOrder,...(bot.exitOrderHistory??[])];

const botField=(field:string)=>`json_extract(data,'$.${field}')`;
const botPreset=botField('presetId'),botEnvironment=botField('environment'),botStatus=botField('status');
const botTime=(value:string)=>`strftime('%Y-%m-%dT%H:%M:%fZ',${value})`;
const botCreated=botTime(botField('createdAt'));
const botClosed=botTime(`COALESCE(${botField('finishedAt')},${botField('updatedAt')})`);
const botStarted=`COALESCE(NULLIF(${botField('startedAt')},''),CASE WHEN ${botField('entrySubmitted')} THEN ${botField('createdAt')} END)`;
const botIteration=`COALESCE(${botField('loopIteration')},0)`;
const newestBot=`${botCreated} DESC,${botIteration} DESC,rowid`;
const terminalBot=`${botStatus} IN ('COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED')`;
const inactiveError=(data:string)=>{
  const field=(name:string)=>`json_extract(${data},'$.${name}')`;
  return `(${field('status')}='ERROR' AND NOT (COALESCE(${field('entrySubmitted')},0)
    OR (NOT COALESCE(${field('tradingDisabled')},0) AND ${field('entryParams')} IS NOT NULL)
    OR ${field('entryOrder')} IS NOT NULL OR COALESCE(${field('buyCost')},'')<>''
    OR COALESCE(${field('exitSubmitted')},0) OR ${field('exitOrder')} IS NOT NULL))`;
};
const inactiveBot=`(${terminalBot} OR ${inactiveError('data')})`;
const legacyRestart=`(${botStatus}='CANCELLED' AND ${botField('config.loop')}
  AND COALESCE(${botField('entryCancelReason')},'') IN ('loop-timeout','drop')
  AND NOT COALESCE(${botField('userStopRequested')},0) AND NOT COALESCE(${botField('generalCancelRequested')},0)
  AND COALESCE(${botField('buyCost')},'')='' AND NOT COALESCE(${botField('exitSubmitted')},0)
  AND ${botField('exitOrder')} IS NULL AND CAST(COALESCE(${botField('entryOrder.executedQty')},${botField('buyQty')},0) AS REAL)=0)`;
const historyCandidate=`${inactiveBot} AND ${botStatus}<>'ATTEMPT_RESTARTED' AND NOT COALESCE(${legacyRestart},0)`;
const terminalChanged=(data:string)=>`(json_extract(${data},'$.status') IN ('COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED') OR ${inactiveError(data)})`;
const dashboardPosition=`${botStatus} IN ('CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED') AND ${botField('buyCost')} IS NOT NULL AND ${botField('sellableQty')} IS NOT NULL`;

export class PresetConflictError extends Error {
  readonly code='PRESET_CONFLICT';
  readonly status=409;
  constructor(message:string){super(message);}
}

function presetRevision(preset:RobotPreset){
  return typeof preset.revision==='number'&&Number.isInteger(preset.revision)&&preset.revision>=0?preset.revision:0;
}

export interface PresetSummaryRequest {
  presetId:string;
  environment:Environment;
  profileId?:string;
}

export interface PresetRecentResult {
  id:string;
  realizedPercent:string;
  realizedPnl?:string;
  finishedAt:string;
  feesComplete?:boolean;
}

export interface PresetRunSummary {
  latestRun?:Bot;
  lastRun?:Bot;
  lastExecutionAt?:string;
  recentResults:PresetRecentResult[];
}

export const CURRENT_ROBOT_CONFIG_VERSION=2;
export const CURRENT_ROBOT_TYPE_VERSION=1;
export const CURRENT_PROFILE_SCHEMA_VERSION=1;

export class Store {
  readonly db:DatabaseSync;
  readonly manualPnl:ManualPnlLedger;
  readonly protectionActivity:ProtectionActivity;
  readonly telegramTrades:TelegramTrades;
  private liveCache?:{stamp:string;rows:Bot[]};
  private transactionDepth=0;
  private deferredEventLogs:Array<()=>void>=[];
  constructor(path:string) {
    if(path!==':memory:') mkdirSync(dirname(path),{recursive:true});
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activation_operations(id TEXT PRIMARY KEY,digest TEXT NOT NULL,receipt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS activation_operations_retention ON activation_operations(json_extract(receipt,'$.createdAt'))
        WHERE digest NOT IN ('closed','retired');
      CREATE TABLE IF NOT EXISTS bots(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS removed_bot_tracking(id TEXT PRIMARY KEY,data TEXT NOT NULL,removed_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS robot_presets(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS orders(environment TEXT,client_id TEXT,data TEXT NOT NULL,PRIMARY KEY(environment,client_id));
      CREATE TABLE IF NOT EXISTS fills(environment TEXT,symbol TEXT,trade_id INTEGER,data TEXT NOT NULL,PRIMARY KEY(environment,symbol,trade_id));
      CREATE INDEX IF NOT EXISTS fills_by_order ON fills(environment,symbol,json_extract(data,'$.orderId'));
      CREATE TABLE IF NOT EXISTS confirmed_buy_reports(environment TEXT,client_id TEXT,data TEXT NOT NULL,PRIMARY KEY(environment,client_id));
      CREATE TABLE IF NOT EXISTS market_low_candles(environment TEXT NOT NULL,step INTEGER NOT NULL,symbol TEXT NOT NULL,open_time INTEGER NOT NULL,low TEXT NOT NULL,PRIMARY KEY(environment,step,symbol,open_time));
      CREATE INDEX IF NOT EXISTS market_low_retention ON market_low_candles(environment,step,open_time);
      CREATE TABLE IF NOT EXISTS market_fixed_lows(environment TEXT NOT NULL,symbol TEXT NOT NULL,start_time INTEGER NOT NULL,end_time INTEGER NOT NULL,low TEXT NOT NULL,PRIMARY KEY(environment,symbol,start_time));
      CREATE TABLE IF NOT EXISTS trades(bot_id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,bot_id TEXT,kind TEXT NOT NULL,created_at TEXT NOT NULL,received_at TEXT,activation_id TEXT);
      CREATE TABLE IF NOT EXISTS demo_orders(client_id TEXT PRIMARY KEY,data TEXT NOT NULL,params TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS demo_fills(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_probabilities(moneda TEXT NOT NULL,fecha_sesion TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(moneda,fecha_sesion));
      CREATE TABLE IF NOT EXISTS probability_history(moneda TEXT NOT NULL,fecha_sesion TEXT NOT NULL,calculated_at TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(moneda,fecha_sesion,calculated_at));
      CREATE TABLE IF NOT EXISTS bot_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO bot_revision VALUES(1,0);
      CREATE TRIGGER IF NOT EXISTS bots_revision_insert AFTER INSERT ON bots BEGIN UPDATE bot_revision SET revision=revision+1 WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS bots_revision_update AFTER UPDATE ON bots BEGIN UPDATE bot_revision SET revision=revision+1 WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS bots_revision_delete AFTER DELETE ON bots BEGIN UPDATE bot_revision SET revision=revision+1 WHERE id=1; END;
      CREATE INDEX IF NOT EXISTS bots_live ON bots(id) WHERE json_extract(data,'$.status') NOT IN ('COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED');
      CREATE INDEX IF NOT EXISTS bots_by_preset ON bots(json_extract(data,'$.presetId'));
      CREATE INDEX IF NOT EXISTS bots_second_opportunity ON bots(id) WHERE json_extract(data,'$.secondOpportunityPending')=1;
      CREATE INDEX IF NOT EXISTS bot_preset_latest ON bots(${botPreset},${botCreated} DESC,${botIteration} DESC);
      CREATE INDEX IF NOT EXISTS bot_preset_environment_latest ON bots(${botPreset},${botEnvironment},${botCreated} DESC,${botIteration} DESC);
      CREATE INDEX IF NOT EXISTS bot_preset_inactive ON bots(${botPreset},${botCreated} DESC,${botIteration} DESC) WHERE ${inactiveBot};
      CREATE INDEX IF NOT EXISTS bot_preset_started ON bots(${botPreset},${botTime(botStarted)} DESC) WHERE ${botStarted} IS NOT NULL;
      CREATE INDEX IF NOT EXISTS bot_preset_results ON bots(${botPreset},${botEnvironment},${botClosed} DESC,${botCreated} DESC,${botIteration} DESC) WHERE ${botStatus}='COMPLETED' AND ${botField('realizedPercent')} IS NOT NULL;
      CREATE INDEX IF NOT EXISTS bot_history_closed ON bots(${botClosed} DESC) WHERE ${historyCandidate};
      CREATE INDEX IF NOT EXISTS bot_coin_history ON bots(${botEnvironment},${botField('config.symbol')},${botClosed}) WHERE ${historyCandidate};
      CREATE INDEX IF NOT EXISTS bot_active_projection ON bots(id) WHERE NOT ${inactiveBot};
      CREATE INDEX IF NOT EXISTS bot_dashboard_positions ON bots(id) WHERE ${dashboardPosition};
      CREATE INDEX IF NOT EXISTS bot_daily_closed ON bots(${botEnvironment},${botClosed}) WHERE ${botStatus}='COMPLETED';
      CREATE TABLE IF NOT EXISTS bot_history_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO bot_history_revision VALUES(1,0);
      CREATE TABLE IF NOT EXISTS bot_terminal_changes(id TEXT PRIMARY KEY,revision INTEGER NOT NULL UNIQUE);
      CREATE TRIGGER IF NOT EXISTS bot_terminal_insert AFTER INSERT ON bots WHEN ${terminalChanged('NEW.data')} BEGIN
        UPDATE bot_history_revision SET revision=revision+1 WHERE id=1;
        INSERT OR REPLACE INTO bot_terminal_changes VALUES(NEW.id,(SELECT revision FROM bot_history_revision WHERE id=1));
      END;
      CREATE TRIGGER IF NOT EXISTS bot_terminal_replace BEFORE INSERT ON bots
        WHEN NOT ${terminalChanged('NEW.data')} AND EXISTS(SELECT 1 FROM bots WHERE id=NEW.id AND ${inactiveBot}) BEGIN
        UPDATE bot_history_revision SET revision=revision+1 WHERE id=1;
        DELETE FROM bot_terminal_changes WHERE id=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS bot_terminal_update AFTER UPDATE ON bots WHEN ${terminalChanged('OLD.data')} OR ${terminalChanged('NEW.data')} BEGIN
        UPDATE bot_history_revision SET revision=revision+1 WHERE id=1;
        INSERT OR REPLACE INTO bot_terminal_changes VALUES(NEW.id,(SELECT revision FROM bot_history_revision WHERE id=1));
      END;
      CREATE TRIGGER IF NOT EXISTS bot_terminal_delete AFTER DELETE ON bots WHEN ${terminalChanged('OLD.data')} BEGIN
        UPDATE bot_history_revision SET revision=revision+1 WHERE id=1;
        DELETE FROM bot_terminal_changes WHERE id=OLD.id;
      END;
      CREATE TABLE IF NOT EXISTS robot_preset_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO robot_preset_revision VALUES(1,0);
      CREATE TRIGGER IF NOT EXISTS presets_revision_insert AFTER INSERT ON robot_presets BEGIN UPDATE robot_preset_revision SET revision=revision+1 WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS presets_revision_update AFTER UPDATE ON robot_presets BEGIN UPDATE robot_preset_revision SET revision=revision+1 WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS presets_revision_delete AFTER DELETE ON robot_presets BEGIN UPDATE robot_preset_revision SET revision=revision+1 WHERE id=1; END;
    `);
    const eventColumns=this.db.prepare('PRAGMA table_info(events)').all() as {name:string}[];
    if(!eventColumns.some(column=>column.name==='received_at'))this.db.exec('ALTER TABLE events ADD COLUMN received_at TEXT');
    if(!eventColumns.some(column=>column.name==='activation_id'))this.db.exec('ALTER TABLE events ADD COLUMN activation_id TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS events_activation_id ON events(activation_id)');
    this.manualPnl=new ManualPnlLedger(this.db);
    this.protectionActivity=new ProtectionActivity(this.db);
    this.telegramTrades=new TelegramTrades(this.db);
    const configVersion=this.get<number>('robot_config_version')??0;
    const typeVersion=this.get<number>('robot_type_version')??0;
    if(configVersion>CURRENT_ROBOT_CONFIG_VERSION||typeVersion>CURRENT_ROBOT_TYPE_VERSION){
      this.db.close();
      throw new Error(`La base de datos usa una versión de esquema más nueva (${configVersion}/${typeVersion}) que esta aplicación (${CURRENT_ROBOT_CONFIG_VERSION}/${CURRENT_ROBOT_TYPE_VERSION}).`);
    }
    const profileSchemaVersion=this.get<number>('profile_schema_version')??0;
    const identitySchemaVersion=profileIdentityVersion(this.db);
    if(profileSchemaVersion>CURRENT_PROFILE_SCHEMA_VERSION||identitySchemaVersion>CURRENT_PROFILE_IDENTITY_VERSION){
      this.db.close();
      throw new Error(`La base de datos usa una versión de perfiles más nueva (${profileSchemaVersion}/${identitySchemaVersion}) que esta aplicación (${CURRENT_PROFILE_SCHEMA_VERSION}/${CURRENT_PROFILE_IDENTITY_VERSION}).`);
    }
    if(configVersion<CURRENT_ROBOT_CONFIG_VERSION){
      const presets=this.presets(),bots=this.bots();
      if(path!==':memory:'&&(presets.length||bots.length))this.db.prepare('VACUUM INTO ?').run(`${path}.before-drop-v2-${Date.now()}.bak`);
      this.transaction(()=>{
        for(const table of ['robot_presets','bots','trades']){
          const update=this.db.prepare(`UPDATE ${table} SET data=? WHERE ${table==='trades'?'bot_id':'id'}=?`);
          for(const row of this.db.prepare(`SELECT * FROM ${table}`).all()){
            const record=JSON.parse(String(row.data));record.config=migrateLegacyConfig(record.config);
            if(table==='bots'||table==='trades'){
              record.cancellationReferencePrice??=record.pursuitUsed?undefined:record.entryReferencePrice;
              record.generalStartedAt??=record.startedAt;
              // An outstanding cancellation under the former deadline must not launch a pursuit.
              if(record.pursuitCancelRequested)record.entryCancelReason='deadline';
            }
            update.run(JSON.stringify(record),row[table==='trades'?'bot_id':'id']);
          }
        }
        this.set('robot_config_version',2);if(presets.length||bots.length)this.event(null,'ROBOT_CONFIGURATIONS_MIGRATED_DROP_V2');
      });
    }
    if(typeVersion<CURRENT_ROBOT_TYPE_VERSION){
      const repeats=this.presets().filter(p=>p.config.loop);
      if(path!==':memory:'&&repeats.length)this.db.prepare('VACUUM INTO ?').run(`${path}.before-repeat-types-${Date.now()}.bak`);
      this.transaction(()=>{
        const presetUpdate=this.db.prepare('UPDATE robot_presets SET data=? WHERE id=?');
        for(const preset of repeats){preset.identity=presetIdentity(preset.config);presetUpdate.run(JSON.stringify(preset),preset.id);}
        const sessions=new Map<string,{id:string;buys:number;cycle:number}>(),runs=new Map<string,Bot>();
        const botUpdate=this.db.prepare('UPDATE bots SET data=? WHERE id=?');
        for(const bot of this.bots().filter(b=>b.config.loop).sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt))){
          const key=`${bot.environment}|${bot.presetId??bot.id}|${bot.generalStartedAt??bot.startedAt??bot.id}`;
          const session=sessions.get(key)??{id:bot.id,buys:0,cycle:0};sessions.set(key,session);
          if(Number(bot.entryOrder?.executedQty??bot.buyQty??0)>0)session.buys++;
          bot.loopSessionId=session.id;bot.loopIteration=++session.cycle;bot.loopBuyCount=session.buys;bot.loopPurchaseCounted=Number(bot.entryOrder?.executedQty??bot.buyQty??0)>0;
          botUpdate.run(JSON.stringify(bot),bot.id);runs.set(bot.id,bot);
        }
        const tradeUpdate=this.db.prepare('UPDATE trades SET data=? WHERE bot_id=?');
        for(const row of this.db.prepare('SELECT bot_id FROM trades').all()){const bot=runs.get(String(row.bot_id));if(bot)tradeUpdate.run(JSON.stringify(bot),bot.id);}
        this.set('robot_type_version',1);if(repeats.length)this.event(null,'ROBOT_REPEAT_TYPES_MIGRATED');
      });
    }
    // B04 profile attribution. Legacy keys were (environment, ...) only, so two
    // Binance accounts in one environment could collide on numeric order/trade ids.
    // Profile-scoped tables keep legacy rows under profile_id='' (unattributed);
    // the old tables stay untouched until a later, separate cleanup.
    if((this.get<number>('profile_schema_version')??0)<CURRENT_PROFILE_SCHEMA_VERSION){
      try{
      this.transaction(()=>{
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS bot_profiles(bot_id TEXT PRIMARY KEY,profile_id TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS orders_profile(profile_id TEXT NOT NULL,environment TEXT NOT NULL,client_id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(profile_id,environment,client_id));
          CREATE TABLE IF NOT EXISTS fills_profile(profile_id TEXT NOT NULL,environment TEXT NOT NULL,symbol TEXT NOT NULL,trade_id INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(profile_id,environment,symbol,trade_id));
          CREATE INDEX IF NOT EXISTS fills_profile_by_order ON fills_profile(profile_id,environment,symbol,json_extract(data,'$.orderId'));
          CREATE TABLE IF NOT EXISTS confirmed_buy_reports_profile(profile_id TEXT NOT NULL,environment TEXT NOT NULL,client_id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(profile_id,environment,client_id));
          CREATE TABLE IF NOT EXISTS manual_pnl_managed_profile(scope TEXT NOT NULL,environment TEXT NOT NULL,symbol TEXT NOT NULL,order_id INTEGER NOT NULL,released_at INTEGER,PRIMARY KEY(scope,environment,symbol,order_id));
        `);
        const count=(table:string)=>Number((this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n:number}).n);
        const before={orders:count('orders'),fills:count('fills'),reports:count('confirmed_buy_reports'),managed:count('manual_pnl_managed_orders')};
        this.db.exec(`
          INSERT OR IGNORE INTO orders_profile SELECT '',environment,client_id,data FROM orders;
          INSERT OR IGNORE INTO fills_profile SELECT '',environment,symbol,trade_id,data FROM fills;
          INSERT OR IGNORE INTO confirmed_buy_reports_profile SELECT '',environment,client_id,data FROM confirmed_buy_reports;
          INSERT OR IGNORE INTO manual_pnl_managed_profile SELECT '',environment,symbol,order_id,released_at FROM manual_pnl_managed_orders;
        `);
        const after={orders:count('orders_profile'),fills:count('fills_profile'),reports:count('confirmed_buy_reports_profile'),managed:count('manual_pnl_managed_profile')};
        if(before.orders!==after.orders||before.fills!==after.fills||before.reports!==after.reports||before.managed!==after.managed){
          throw new Error('La migración de perfiles no conservó los recuentos de órdenes, ejecuciones o confirmaciones.');
        }
        this.set('profile_schema_version',CURRENT_PROFILE_SCHEMA_VERSION);
      });
      }catch(error){
        this.db.close();
        throw error;
      }
    }
  }
  get<T>(key:string):T|undefined { const row=this.db.prepare('SELECT value FROM settings WHERE key=?').get(key); return row?JSON.parse(String(row.value)) as T:undefined; }
  marketLowCache(environment:string,step:number):LowCache{
    let prunedAt=-Infinity;
    const keep=step===1000?2:step===60_000?7:90;
    const load=this.db.prepare('SELECT open_time,low FROM market_low_candles WHERE environment=? AND step=? AND symbol=? AND open_time>=? AND open_time<?');
    const save=this.db.prepare('INSERT OR IGNORE INTO market_low_candles VALUES(?,?,?,?,?)');
    const prune=this.db.prepare('DELETE FROM market_low_candles WHERE environment=? AND step=? AND open_time<?');
    return {
      load:(symbol,start,end)=>load.all(environment,step,symbol,start,end).map(row=>({time:Number(row.open_time),low:String(row.low)})),
      save:(symbol,points,through)=>{
        this.transaction(()=>{
          for(const point of points)save.run(environment,step,symbol,point.time,point.low);
          if(through-prunedAt>=6*60*60_000){
            prune.run(environment,step,through-keep*86400_000);
            prunedAt=through;
          }
        });
      },
    };
  }
  marketFixedLows(environment:string):FixedLowCheckpoint{
    const load=this.db.prepare('SELECT end_time,low FROM market_fixed_lows WHERE environment=? AND symbol=? AND start_time=?');
    const save=this.db.prepare(`INSERT INTO market_fixed_lows VALUES(?,?,?,?,?)
      ON CONFLICT(environment,symbol,start_time) DO UPDATE SET end_time=excluded.end_time,low=excluded.low
      WHERE excluded.end_time>market_fixed_lows.end_time`);
    return {
      load:(symbol,start)=>{const row=load.get(environment,symbol,start);return row?{end:Number(row.end_time),low:String(row.low)}:undefined;},
      save:(symbol,start,end,low)=>{save.run(environment,symbol,start,end,low);},
    };
  }
  set(key:string,value:unknown) { this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key,JSON.stringify(value)); }
  remove(key:string) { this.db.prepare('DELETE FROM settings WHERE key=?').run(key); }
  usesProfileIdentity(){return identityIsActive(this.db);}
  hasLedgerScope(scope:string|undefined){return knownLedgerScope(this.db,scope);}
  identityStamp(){return identityCacheStamp(this.db);}
  private exactScope(scope:string|undefined){return this.usesProfileIdentity()?(this.hasLedgerScope(scope)?scope:undefined):scope;}
  private writableScope(scope:string|undefined){
    if(this.usesProfileIdentity()&&!this.hasLedgerScope(scope))throw new Error('Cuenta no disponible');
    return scope??'';
  }
  private botVisibility(profileId:string|undefined,alias='bots'){
    if(!this.usesProfileIdentity()){
      if(profileId===undefined)return {sql:'1',params:[] as string[]};
      return {sql:`NOT EXISTS (SELECT 1 FROM bot_profiles p WHERE p.bot_id=${alias}.id AND p.profile_id<>?)`,params:[profileId]};
    }
    const scope=this.exactScope(profileId);
    if(!scope)return {sql:'0',params:[] as string[]};
    return {sql:`EXISTS (SELECT 1 FROM bot_profiles p WHERE p.bot_id=${alias}.id AND p.profile_id=?)`,params:[scope]};
  }
  bots():Bot[] {return this.db.prepare('SELECT data FROM bots').all().map(r=>JSON.parse(String(r.data)) as Bot);}
  botRevision(){return String(this.db.prepare('SELECT revision FROM bot_revision WHERE id=1').get()!.revision);}
  historyRevision(){return Number(this.db.prepare('SELECT revision FROM bot_history_revision WHERE id=1').get()!.revision);}
  presetRevision(){return String(this.db.prepare('SELECT revision FROM robot_preset_revision WHERE id=1').get()!.revision);}
  private viewCache?:{revision:string;bots:Bot[]};
  // Only for read-only projections. The engine always receives independent objects.
  viewSnapshot(){
    const revision=this.botRevision();
    if(this.viewCache?.revision!==revision)this.viewCache={revision,bots:this.bots()};
    return this.viewCache;
  }
  presetRuns(presetId:string){
    return this.db.prepare("SELECT data FROM bots WHERE json_extract(data,'$.presetId')=? ORDER BY rowid")
      .all(presetId).map(row=>JSON.parse(String(row.data)) as Bot);
  }
  latestPresetRun(presetId:string,environment?:Environment,profileId?:string):Bot|undefined{
    const visibility=this.botVisibility(profileId);
    const query=`SELECT data FROM bots WHERE ${botPreset}=?${environment===undefined?'':` AND ${botEnvironment}=?`} AND ${visibility.sql} ORDER BY ${newestBot} LIMIT 1`;
    const row=this.db.prepare(query).get(...(environment===undefined?[presetId]:[presetId,environment]),...visibility.params);
    return row?JSON.parse(String(row.data)) as Bot:undefined;
  }
  presetRunHistory(presetId:string,environment:Environment,profileId?:string){
    const visibility=this.botVisibility(profileId);
    const profileCondition=` AND ${visibility.sql}`;
    const profileParams=visibility.params;
    const last=this.db.prepare(`SELECT data FROM bots WHERE ${botPreset}=? AND ${inactiveBot}${profileCondition} ORDER BY ${newestBot} LIMIT 1`).get(presetId,...profileParams);
    const start=this.db.prepare(`SELECT ${botStarted} AS started FROM bots WHERE ${botPreset}=? AND ${botStarted} IS NOT NULL${profileCondition} ORDER BY ${botTime(botStarted)} DESC,rowid LIMIT 1`).get(presetId,...profileParams);
    const recentResults=[];
    const results=this.db.prepare(`SELECT ${botField('id')} AS id,${botField('realizedPercent')} AS percent,${botField('realizedPnl')} AS pnl,
      COALESCE(${botField('finishedAt')},${botField('updatedAt')}) AS finished,${botField('feesComplete')} AS fees
      FROM bots WHERE ${botPreset}=? AND ${botEnvironment}=? AND ${botStatus}='COMPLETED' AND ${botField('realizedPercent')} IS NOT NULL${profileCondition}
      ORDER BY ${botClosed} DESC,${newestBot}`).iterate(presetId,environment,...profileParams);
    for(const row of results){
      if(!Number.isFinite(Number(row.percent)))continue;
      recentResults.push({id:String(row.id),realizedPercent:String(row.percent),realizedPnl:row.pnl===null?undefined:String(row.pnl),finishedAt:String(row.finished),feesComplete:row.fees===null?undefined:Boolean(row.fees)});
      if(recentResults.length===3)break;
    }
    return {lastRun:last?JSON.parse(String(last.data)) as Bot:undefined,lastExecutionAt:start?String(start.started):undefined,recentResults};
  }
  // Batched equivalent of latestPresetRun + presetRunHistory. The single-preset
  // methods above stay unchanged as the parity reference for other callers.
  // Requests group by (environment, profile) for latestRun/recentResults and by
  // profile alone for lastRun/lastExecutionAt, preserving the historical
  // divergence: those two ignore environment, the former two filter by it.
  // Each group runs in VALUES fragments of at most 100 preset ids. Correlated
  // LIMIT 1 subqueries stop at the first row of the per-preset indexes, so only
  // winning rows are deserialized. recentResults resolves the rowids of the
  // first `limit` completed rows in closure order (LIMIT-bounded index scan),
  // then fetches only those scalar rows; `limit` doubles while a preset has
  // fewer than three finite percents and may have more rows, replicating the
  // old iteration that skipped invalid percents. No cache is kept: every call
  // reflects current bot/preset revisions, identity, attribution and queue.
  presetRunSummaries(requests:readonly PresetSummaryRequest[]):PresetRunSummary[]{
    const summaries:PresetRunSummary[]=requests.map(()=>({latestRun:undefined,lastRun:undefined,lastExecutionAt:undefined,recentResults:[]}));
    if(!requests.length)return summaries;
    const profileKey=(profileId:string|undefined)=>profileId===undefined?'\u0000':`p:${profileId}`;
    interface Group {profileId?:string;indices:number[]}
    const byEnvironment=new Map<string,Group&{environment:Environment}>();
    const byProfile=new Map<string,Group>();
    requests.forEach((request,index)=>{
      const key=profileKey(request.profileId);
      const environmentKey=`${request.environment}\u0000${key}`;
      const environmentGroup=byEnvironment.get(environmentKey)??{environment:request.environment,profileId:request.profileId,indices:[]};
      environmentGroup.indices.push(index);byEnvironment.set(environmentKey,environmentGroup);
      const profileGroup=byProfile.get(key)??{profileId:request.profileId,indices:[]};
      profileGroup.indices.push(index);byProfile.set(key,profileGroup);
    });
    const chunkIds=(indices:number[])=>{
      const ids:string[]=[],indicesById=new Map<string,number[]>();
      for(const index of indices){
        const presetId=requests[index].presetId;
        if(!indicesById.has(presetId)){indicesById.set(presetId,[]);ids.push(presetId);}
        indicesById.get(presetId)!.push(index);
      }
      return {ids,indicesById};
    };
    const assign=(indicesById:Map<string,number[]>,presetId:string,apply:(summary:PresetRunSummary)=>void)=>{
      for(const index of indicesById.get(presetId)??[])apply(summaries[index]);
    };
    for(const group of byEnvironment.values()){
      const visibility=this.botVisibility(group.profileId);
      if(visibility.sql==='0')continue;
      for(let start=0;start<group.indices.length;start+=100){
        const {ids,indicesById}=chunkIds(group.indices.slice(start,start+100));
        const values=ids.map(()=>'(?)').join(',');
        const latestRows=this.db.prepare(
          `WITH ids(pid) AS (VALUES ${values}) SELECT ids.pid AS pid,(SELECT data FROM bots WHERE ${botPreset}=ids.pid AND ${botEnvironment}=? AND ${visibility.sql} ORDER BY ${newestBot} LIMIT 1) AS data FROM ids`,
        ).all(...ids,group.environment,...visibility.params);
        for(const row of latestRows){
          if(row.data===null||row.data===undefined)continue;
          const latestRun=JSON.parse(String(row.data)) as Bot;
          assign(indicesById,String(row.pid),summary=>{summary.latestRun=latestRun;});
        }
        let limit=3;
        for(;;){
          const ridRows=this.db.prepare(
            `WITH ids(pid) AS (VALUES ${values}) SELECT ids.pid AS pid,(SELECT group_concat(rid,',') FROM (SELECT rowid AS rid FROM bots WHERE ${botPreset}=ids.pid AND ${botEnvironment}=? AND ${botStatus}='COMPLETED' AND ${botField('realizedPercent')} IS NOT NULL AND ${visibility.sql} ORDER BY ${botClosed} DESC,${newestBot} LIMIT ?)) AS rids FROM ids`,
          ).all(...ids,group.environment,...visibility.params,limit);
          const ridsByPreset=new Map<string,number[]>(),allRids:number[]=[];
          for(const row of ridRows){
            const rids=row.rids===null||row.rids===undefined?[]:String(row.rids).split(',').map(Number);
            ridsByPreset.set(String(row.pid),rids);allRids.push(...rids);
          }
          const scalars=new Map<number,typeof ridRows[number]>();
          for(let offset=0;offset<allRids.length;offset+=500){
            const slice=allRids.slice(offset,offset+500);
            const rows=this.db.prepare(
              `SELECT rowid AS rid,${botField('id')} AS id,${botField('realizedPercent')} AS percent,${botField('realizedPnl')} AS pnl,COALESCE(${botField('finishedAt')},${botField('updatedAt')}) AS finished,${botField('feesComplete')} AS fees FROM bots WHERE rowid IN (${slice.map(()=> '?').join(',')})`,
            ).all(...slice);
            for(const row of rows)scalars.set(Number(row.rid),row);
          }
          let needMore=false;
          for(const [presetId,rids] of ridsByPreset){
            const recentResults:PresetRecentResult[]=[];
            for(const rid of rids){
              const row=scalars.get(rid);
              if(!row||!Number.isFinite(Number(row.percent)))continue;
              recentResults.push({id:String(row.id),realizedPercent:String(row.percent),realizedPnl:row.pnl===null?undefined:String(row.pnl),finishedAt:String(row.finished),feesComplete:row.fees===null?undefined:Boolean(row.fees)});
              if(recentResults.length===3)break;
            }
            assign(indicesById,presetId,summary=>{summary.recentResults=recentResults;});
            if(recentResults.length<3&&rids.length>=limit)needMore=true;
          }
          if(!needMore)break;
          limit*=2;
        }
      }
    }
    for(const group of byProfile.values()){
      const visibility=this.botVisibility(group.profileId);
      if(visibility.sql==='0')continue;
      for(let start=0;start<group.indices.length;start+=100){
        const {ids,indicesById}=chunkIds(group.indices.slice(start,start+100));
        const values=ids.map(()=>'(?)').join(',');
        const lastRows=this.db.prepare(
          `WITH ids(pid) AS (VALUES ${values}) SELECT ids.pid AS pid,(SELECT data FROM bots WHERE ${botPreset}=ids.pid AND ${inactiveBot} AND ${visibility.sql} ORDER BY ${newestBot} LIMIT 1) AS data FROM ids`,
        ).all(...ids,...visibility.params);
        for(const row of lastRows){
          if(row.data===null||row.data===undefined)continue;
          const lastRun=JSON.parse(String(row.data)) as Bot;
          assign(indicesById,String(row.pid),summary=>{summary.lastRun=lastRun;});
        }
        const startedRows=this.db.prepare(
          `WITH ids(pid) AS (VALUES ${values}) SELECT ids.pid AS pid,(SELECT ${botStarted} FROM bots WHERE ${botPreset}=ids.pid AND ${botStarted} IS NOT NULL AND ${visibility.sql} ORDER BY ${botTime(botStarted)} DESC,rowid LIMIT 1) AS started FROM ids`,
        ).all(...ids,...visibility.params);
        for(const row of startedRows){
          if(row.started===null||row.started===undefined)continue;
          const lastExecutionAt=String(row.started);
          assign(indicesById,String(row.pid),summary=>{summary.lastExecutionAt=lastExecutionAt;});
        }
      }
    }
    return summaries;
  }
  historyCandidates(){
    return this.db.prepare(`SELECT data FROM bots WHERE ${historyCandidate} ORDER BY ${botClosed} DESC,rowid`).all().map(row=>JSON.parse(String(row.data)) as Bot);
  }
  private attributionRev=0;
  // Bumped whenever a bot gains or loses a profile attribution, so readers cached by
  // historyRevision alone do not serve rows filtered by a stale attribution.
  attributionRevision(){return this.attributionRev;}
  private profileVisibility(profiles:{demo?:string;testnet?:string;real?:string}){
    if(!this.usesProfileIdentity()){
      const byEnvironment=`CASE ${botEnvironment} WHEN 'demo' THEN ? WHEN 'testnet' THEN ? ELSE ? END`;
      return {
        sql:`(${byEnvironment} IS NULL OR NOT EXISTS (SELECT 1 FROM bot_profiles p WHERE p.bot_id=bots.id AND p.profile_id<>${byEnvironment}))`,
        params:[profiles.demo??null,profiles.testnet??null,profiles.real??null,profiles.demo??null,profiles.testnet??null,profiles.real??null] as Array<string|null>,
      };
    }
    const params:string[]=[];
    const condition=(scope:string|undefined)=>{
      const exact=this.exactScope(scope);
      if(!exact)return '0';
      params.push(exact);
      return 'EXISTS (SELECT 1 FROM bot_profiles p WHERE p.bot_id=bots.id AND p.profile_id=?)';
    };
    return {
      sql:`(CASE ${botEnvironment} WHEN 'demo' THEN (${condition(profiles.demo)}) WHEN 'testnet' THEN (${condition(profiles.testnet)}) ELSE (${condition(profiles.real)}) END)`,
      params,
    };
  }
  // B09.2: rows matching the history filter are selected in SQL (environment, partial symbol,
  // result status, Chilean day range and profile attribution) so only matching bots are parsed.
  historyFilteredRows(filter:{environment:Environment|'all';symbol:string;result:string;dayRange?:readonly[string,string]},profiles:{demo?:string;testnet?:string;real?:string}){
    const conditions=[historyCandidate],params:(string|null)[]=[];
    if(filter.environment!=='all'){conditions.push(`${botEnvironment}=?`);params.push(filter.environment);}
    if(filter.symbol){conditions.push(`INSTR(${botField('config.symbol')},?)>0`);params.push(filter.symbol);}
    const status={completed:'COMPLETED',cancelled:'CANCELLED',missed:'SCHEDULE_MISSED',error:'ERROR'}[filter.result];
    if(status){conditions.push(`${botStatus}=?`);params.push(status);}
    if(filter.dayRange){conditions.push(`${botClosed}>=strftime('%Y-%m-%dT%H:%M:%fZ',?) AND ${botClosed}<strftime('%Y-%m-%dT%H:%M:%fZ',?)`);params.push(filter.dayRange[0],filter.dayRange[1]);}
    const visibility=this.profileVisibility(profiles);
    conditions.push(visibility.sql);params.push(...visibility.params);
    return this.db.prepare(`SELECT data FROM bots WHERE ${conditions.join(' AND ')} ORDER BY ${botClosed} DESC,rowid`).all(...params).map(row=>JSON.parse(String(row.data)) as Bot);
  }
  // Overview aggregates without deserializing bots: accounts over profile-visible candidates,
  // results over candidates matching environment + partial symbol (before result/day filters).
  historyCounts(filter:{environment:Environment|'all';symbol:string},profiles:{demo?:string;testnet?:string;real?:string}){
    const visibility=this.profileVisibility(profiles);
    const accounts={real:0,testnet:0,demo:0};
    for(const row of this.db.prepare(`SELECT ${botEnvironment} AS env,COUNT(*) AS n FROM bots WHERE ${historyCandidate} AND ${visibility.sql} GROUP BY env`).all(...visibility.params) as Array<{env:string;n:number}>){
      if(row.env in accounts)accounts[row.env as keyof typeof accounts]=Number(row.n);
    }
    const conditions=[historyCandidate,visibility.sql],params:(string|null)[]=[...visibility.params];
    if(filter.environment!=='all'){conditions.push(`${botEnvironment}=?`);params.push(filter.environment);}
    if(filter.symbol){conditions.push(`INSTR(${botField('config.symbol')},?)>0`);params.push(filter.symbol);}
    const results={completed:0,cancelled:0,missed:0,error:0,all:0};
    const bucket={COMPLETED:'completed',CANCELLED:'cancelled',SCHEDULE_MISSED:'missed',ERROR:'error'} as const;
    for(const row of this.db.prepare(`SELECT ${botStatus} AS status,COUNT(*) AS n FROM bots WHERE ${conditions.join(' AND ')} GROUP BY status`).all(...params) as Array<{status:string;n:number}>){
      results.all+=Number(row.n);
      const key=bucket[row.status as keyof typeof bucket];
      if(key)results[key]+=Number(row.n);
    }
    return {accounts,results};
  }
  // Closed timestamps (newest first) for the overview day list: env + symbol + result filters
  // applied, day filter intentionally not applied, matching groupHistory semantics.
  historyDayTimestamps(filter:{environment:Environment|'all';symbol:string;result:string},profiles:{demo?:string;testnet?:string;real?:string}){
    const conditions=[historyCandidate],params:(string|null)[]=[];
    if(filter.environment!=='all'){conditions.push(`${botEnvironment}=?`);params.push(filter.environment);}
    if(filter.symbol){conditions.push(`INSTR(${botField('config.symbol')},?)>0`);params.push(filter.symbol);}
    const status={completed:'COMPLETED',cancelled:'CANCELLED',missed:'SCHEDULE_MISSED',error:'ERROR'}[filter.result];
    if(status){conditions.push(`${botStatus}=?`);params.push(status);}
    const visibility=this.profileVisibility(profiles);
    conditions.push(visibility.sql);params.push(...visibility.params);
    return this.db.prepare(`SELECT ${botClosed} AS closed FROM bots WHERE ${conditions.join(' AND ')} ORDER BY ${botClosed} DESC,rowid`).all(...params).map(row=>String(row.closed));
  }
  private historyCountCache?:{revision:number;count:number};
  historyCount(revision:number,profiles?:{demo?:string;testnet?:string;real?:string}){
    if(this.usesProfileIdentity()){
      if(!profiles)return 0;
      const visibility=this.profileVisibility(profiles);
      return Number((this.db.prepare(`SELECT COUNT(*) AS count FROM bots WHERE ${historyCandidate} AND ${visibility.sql}`).get(...visibility.params) as {count:number}).count);
    }
    if(this.historyCountCache?.revision!==revision){
      const {count}=this.db.prepare(`SELECT COUNT(*) AS count FROM bots INDEXED BY bot_history_closed WHERE ${historyCandidate}`).get()!;
      this.historyCountCache={revision,count:Number(count)};
    }
    return this.historyCountCache.count;
  }
  historySymbols(environment:Environment,profileId?:string){
    const visibility=this.botVisibility(profileId);
    return this.db.prepare(`SELECT DISTINCT ${botField('config.symbol')} AS symbol FROM bots WHERE ${historyCandidate} AND ${botEnvironment}=? AND ${visibility.sql}`)
      .all(environment,...visibility.params).map(row=>String(row.symbol));
  }
  *coinHistory(environment:Environment,symbol:string,from:string,until:string,profileId?:string){
    const visibility=this.botVisibility(profileId);
    const statement=this.db.prepare(`SELECT data FROM bots WHERE ${historyCandidate} AND ${botEnvironment}=? AND ${botField('config.symbol')}=? AND ${botClosed}>=? AND ${botClosed}<? AND ${visibility.sql} ORDER BY ${botClosed},rowid`);
    for(const row of statement.iterate(environment,symbol,from,until,...visibility.params))yield JSON.parse(String(row.data)) as Bot;
  }
  dailyCompleted(environment:Environment,from:string,to:string,profileId?:string){
    const visibility=this.botVisibility(profileId);
    return this.db.prepare(`SELECT data FROM bots WHERE ${botStatus}='COMPLETED' AND ${botEnvironment}=? AND ${botClosed}>=? AND ${botClosed}<? AND ${visibility.sql}`)
      .all(environment,from,to,...visibility.params).map(row=>JSON.parse(String(row.data)) as Bot);
  }
  terminalChanges(since:number,profileId?:string){
    if(!this.usesProfileIdentity()){
      return this.db.prepare(`SELECT bots.data FROM bot_terminal_changes JOIN bots USING(id) WHERE revision>? AND ${inactiveBot} ORDER BY revision`)
        .all(since).map(row=>JSON.parse(String(row.data)) as Bot);
    }
    if(!this.hasLedgerScope(profileId))return [];
    return this.db.prepare(`SELECT bots.data FROM bot_terminal_changes JOIN bots USING(id)
      WHERE revision>? AND ${inactiveBot}
        AND EXISTS (SELECT 1 FROM bot_profiles p WHERE p.bot_id=bots.id AND p.profile_id=?)
      ORDER BY revision`)
      .all(since,profileId).map(row=>JSON.parse(String(row.data)) as Bot);
  }
  activeBots():Bot[]{
    return this.db.prepare(`SELECT data FROM bots WHERE NOT ${inactiveBot} ORDER BY +rowid`).all().map(row=>JSON.parse(String(row.data)) as Bot);
  }
  dashboardPositions():Bot[]{
    return this.db.prepare(`SELECT data FROM bots WHERE ${dashboardPosition}`).all().map(row=>JSON.parse(String(row.data)) as Bot);
  }
  findBot(id:string):Bot|undefined{
    const row=this.db.prepare('SELECT data FROM bots WHERE id=?').get(id);
    return row?JSON.parse(String(row.data)) as Bot:undefined;
  }
  hasBot(id:string){return !!this.db.prepare('SELECT 1 FROM bots WHERE id=?').get(id);}
  liveBots():Bot[]{
    // Hot scheduling/priority checks must not parse years of completed history.
    // Triggers track only bot changes, including external writes and rollbacks.
    // A probability/settings update must not force a scan of all bot history.
    const stamp=this.botRevision();
    if(this.liveCache?.stamp!==stamp){
      // Sort the small partial-index result instead of walking the entire table in rowid order.
      const rows=this.db.prepare("SELECT data FROM bots WHERE json_extract(data,'$.status') NOT IN ('COMPLETED','CANCELLED','SCHEDULE_MISSED','ATTEMPT_RESTARTED') ORDER BY +rowid").all().map(row=>JSON.parse(String(row.data)) as Bot);
      this.liveCache={stamp,rows};
    }
    return structuredClone(this.liveCache.rows);
  }
  // LEGACY: used only to retire old pending markers; sent child orders stay in liveBots.
  secondOpportunityBots():Bot[]{return this.db.prepare("SELECT data FROM bots WHERE json_extract(data,'$.secondOpportunityPending')=1 ORDER BY rowid").all().map(row=>JSON.parse(String(row.data)) as Bot);}
  profileOfBot(botId:string):string|undefined{
    const row=this.db.prepare('SELECT profile_id FROM bot_profiles WHERE bot_id=?').get(botId) as {profile_id:string}|undefined;
    return row?.profile_id;
  }
  attributionMap():Map<string,string>{
    return new Map((this.db.prepare('SELECT bot_id,profile_id FROM bot_profiles').all() as Array<{bot_id:string;profile_id:string}>).map(row=>[row.bot_id,row.profile_id]));
  }
  attributeBot(botId:string,profileId:string){
    if(!profileId)return;
    if(this.usesProfileIdentity()){
      if(!this.hasLedgerScope(profileId))throw new Error('Cuenta no disponible');
      if(this.hasBot(botId)&&this.profileOfBot(botId)===undefined)throw new Error('Registro heredado de solo lectura');
    }
    if(this.db.prepare('INSERT OR IGNORE INTO bot_profiles VALUES(?,?)').run(botId,profileId).changes)this.attributionRev++;
  }
  botProfileKey(botId:string):string{return this.profileOfBot(botId)??'';}
  profileVisible(botId:string,profileId:string|undefined):boolean{
    if(this.usesProfileIdentity()){
      if(!this.hasLedgerScope(profileId))return false;
      return this.profileOfBot(botId)===profileId;
    }
    if(profileId===undefined)return true;
    const attributed=this.profileOfBot(botId);
    return attributed===undefined||attributed===profileId;
  }
  bot(id:string):Bot {const row=this.db.prepare('SELECT data FROM bots WHERE id=?').get(id);if(!row)throw new Error('Robot no encontrado');return JSON.parse(String(row.data)) as Bot;}
  buyTracking(environment:string,symbol:string,orderId:number,archived=false,profileId?:string):Bot|undefined {
    const table=archived?'removed_bot_tracking':'bots';
    const visibility=this.botVisibility(profileId,'t');
    const row=this.db.prepare(`SELECT t.data FROM ${table} t WHERE json_extract(t.data,'$.environment')=? AND json_extract(t.data,'$.config.symbol')=? AND json_extract(t.data,'$.entryOrder.orderId')=? AND ${visibility.sql} ORDER BY t.rowid DESC LIMIT 1`).get(environment,symbol,orderId,...visibility.params);
    return row?JSON.parse(String(row.data)) as Bot:undefined;
  }
  claimedBuy(environment:string,symbol:string,orderId:number,profileId?:string){
    const condition="json_extract(t.data,'$.environment')=? AND json_extract(t.data,'$.config.symbol')=? AND json_extract(t.data,'$.entryOrder.orderId')=?";
    const visibility=this.botVisibility(profileId,'t');
    return ['bots','removed_bot_tracking'].some(table=>!!this.db.prepare(`SELECT 1 FROM ${table} t WHERE ${condition} AND ${visibility.sql} LIMIT 1`).get(environment,symbol,orderId,...visibility.params));
  }
  trackingRemoved(id:string){return !!this.db.prepare('SELECT 1 FROM removed_bot_tracking WHERE id=?').get(id);}
  removeTracking(bot:Bot){this.transaction(()=>{
    const at=Date.now();
    const scope=this.profileOfBot(bot.id)??'';
    if(this.usesProfileIdentity()&&!this.hasLedgerScope(scope))throw new Error('Registro heredado de solo lectura');
    this.db.prepare('INSERT INTO removed_bot_tracking(id,data,removed_at) VALUES(?,?,?)').run(bot.id,JSON.stringify(bot),new Date(at).toISOString());
    if(bot.exitOrder)this.manualPnl.releaseSale(bot.environment,bot.exitOrder,at,scope);
    this.db.prepare('DELETE FROM bots WHERE id=?').run(bot.id);
    this.event(bot.id,'STOPPED_ROBOT_TRACKING_REMOVED');
  });}
  presets():RobotPreset[] {return this.db.prepare('SELECT data FROM robot_presets').all().map(r=>JSON.parse(String(r.data)) as RobotPreset);}
  preset(id:string):RobotPreset {const row=this.db.prepare('SELECT data FROM robot_presets WHERE id=?').get(id);if(!row)throw new Error('Configuración de robot no encontrada');return JSON.parse(String(row.data)) as RobotPreset;}
  createPreset(preset:RobotPreset,kind='ROBOT_CONFIGURATION_SAVED',write?:()=>void):RobotPreset {
    const normalized:RobotPreset={...preset,identity:presetIdentity(preset.config),revision:presetRevision(preset),updatedAt:new Date().toISOString()};
    this.transaction(()=>{
      if(this.db.prepare('SELECT 1 FROM robot_presets WHERE id=?').get(normalized.id))throw new PresetConflictError('Ya existe una configuración de robot con ese identificador');
      if(this.presets().some(existing=>presetIdentity(existing.config)===normalized.identity))throw new PresetConflictError(`Ya existe el robot ${normalized.identity}`);
      this.db.prepare('INSERT INTO robot_presets(id,data) VALUES(?,?)').run(normalized.id,JSON.stringify(normalized));
      this.event(null,kind);write?.();
    });
    return normalized;
  }
  updatePreset(id:string,mutate:(fresh:RobotPreset)=>RobotPreset,options:{expectedRevision?:number;bumpRevision?:boolean;kind?:string;write?:()=>void}={}):RobotPreset {
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT data FROM robot_presets WHERE id=?').get(id);
      if(!row)throw new PresetConflictError('Configuración de robot no encontrada');
      const fresh=JSON.parse(String(row.data)) as RobotPreset;
      const currentRevision=presetRevision(fresh);
      if(options.expectedRevision!==undefined&&options.expectedRevision!==currentRevision)throw new PresetConflictError('La configuración del robot cambió mientras se validaba. Recarga e inténtalo de nuevo.');
      const next=mutate(fresh);
      if(fresh.config.marketStrategy?.kind!==next.config.marketStrategy?.kind ||
        fresh.config.marketStrategy?.version!==next.config.marketStrategy?.version)
        throw new PresetConflictError('La familia de estrategia queda fija. Crea otro robot para cambiarla.');
      const identity=presetIdentity(next.config);
      if(options.bumpRevision&&this.presets().some(existing=>existing.id!==id&&presetIdentity(existing.config)===identity))throw new PresetConflictError(`Ya existe el robot ${identity}`);
      const saved:RobotPreset={...next,id,identity,revision:options.bumpRevision?currentRevision+1:currentRevision,updatedAt:new Date().toISOString()};
      const result=this.db.prepare('UPDATE robot_presets SET data=? WHERE id=?').run(JSON.stringify(saved),id);
      if(result.changes!==1)throw new PresetConflictError('No se pudo actualizar la configuración del robot');
      if(options.kind!==undefined)this.event(null,options.kind);
      options.write?.();
      return saved;
    });
  }
  updatePresetState(id:string,mutate:(fresh:RobotPreset)=>RobotPreset,kind?:string,write?:()=>void):RobotPreset {
    return this.updatePreset(id,mutate,{bumpRevision:false,kind,write});
  }
  savePreset(preset:RobotPreset,kind='ROBOT_CONFIGURATION_SAVED',write?:()=>void) {preset.identity=presetIdentity(preset.config);preset.updatedAt=new Date().toISOString();this.transaction(()=>{this.db.prepare('INSERT OR REPLACE INTO robot_presets VALUES(?,?)').run(preset.id,JSON.stringify(preset));this.event(null,kind);write?.();});}
  savePresets(presets:RobotPreset[],kind='ROBOT_CONFIGURATIONS_IMPORTED') {const statement=this.db.prepare('INSERT OR REPLACE INTO robot_presets VALUES(?,?)');this.transaction(()=>{for(const preset of presets){preset.identity=presetIdentity(preset.config);preset.updatedAt=new Date().toISOString();statement.run(preset.id,JSON.stringify(preset));}this.event(null,kind);});}
  deletePreset(id:string,expectedRevision?:number) {this.transaction(()=>{if(expectedRevision!==undefined){const row=this.db.prepare('SELECT data FROM robot_presets WHERE id=?').get(id);if(!row)throw new PresetConflictError('La configuración del robot cambió. Revisa de nuevo antes de eliminar.');const current=JSON.parse(String((row as {data:unknown}).data)) as RobotPreset;if(presetRevision(current)!==expectedRevision)throw new PresetConflictError('La configuración del robot cambió. Revisa de nuevo antes de eliminar.');}else if(!this.db.prepare('SELECT 1 FROM robot_presets WHERE id=?').get(id))throw new PresetConflictError('La configuración del robot cambió. Revisa de nuevo antes de eliminar.');const result=this.db.prepare('DELETE FROM robot_presets WHERE id=?').run(id);if(result.changes!==1)throw new PresetConflictError('La configuración del robot cambió. Revisa de nuevo antes de eliminar.');this.event(null,'ROBOT_CONFIGURATION_DELETED');});}
  deletePresets(ids?:string[]) {this.transaction(()=>{if(ids){const statement=this.db.prepare('DELETE FROM robot_presets WHERE id=?');for(const id of ids)statement.run(id);}else this.db.prepare('DELETE FROM robot_presets').run();this.event(null,'ROBOT_CONFIGURATIONS_DELETED');});}
  deleteHistory(id:string,profileId?:string) {this.transaction(()=>{
    this.assertWritableBot(id,profileId);
    this.db.prepare('DELETE FROM trades WHERE bot_id=?').run(id);this.db.prepare('DELETE FROM events WHERE bot_id=?').run(id);this.db.prepare('DELETE FROM bot_profiles WHERE bot_id=?').run(id);this.db.prepare('DELETE FROM bots WHERE id=?').run(id);this.event(null,'ROBOT_HISTORY_DELETED');
  });}
  deleteHistories(ids:string[],profileId?:string) {this.transaction(()=>{
    for(const id of ids)this.assertWritableBot(id,profileId);
    const trades=this.db.prepare('DELETE FROM trades WHERE bot_id=?'),events=this.db.prepare('DELETE FROM events WHERE bot_id=?'),bots=this.db.prepare('DELETE FROM bots WHERE id=?'),profiles=this.db.prepare('DELETE FROM bot_profiles WHERE bot_id=?');for(const id of ids){trades.run(id);events.run(id);profiles.run(id);bots.run(id);}this.event(null,'CANCELLED_ROBOT_HISTORY_DELETED');
  });}
  private assertWritableBot(id:string,profileId?:string){
    if(!this.usesProfileIdentity())return;
    const scope=this.profileOfBot(id);
    if(!this.hasLedgerScope(scope)||(profileId!==undefined&&scope!==profileId))throw new Error('Robot no encontrado');
  }
  save(bot:Bot,kind?:string,setting?:{key:string;value:unknown},movements:ProtectionMovement[]=[],profileId?:string,historyEvents:ProtectionHistoryEventInput[]=[]){
    // An older network callback must not restore tracking explicitly removed by the user.
    if(this.trackingRemoved(bot.id))return;
    const previous=this.db.prepare('SELECT data FROM bots WHERE id=?').get(bot.id);
    const prior=previous?(JSON.parse(String(previous.data)) as Bot):undefined;
    if(prior){if(prior.userStopRequested){bot.userStopRequested=true;bot.pursuitCancelRequested=false;if(prior.status==='CANCELLED'&&!prior.entrySubmitted&&!bot.entrySubmitted){bot.status='CANCELLED';bot.tradingDisabled=true;bot.finishedAt=prior.finishedAt;bot.error=undefined;}}if(prior.generalCancelRequested)bot.generalCancelRequested=true;}
    bot.updatedAt=new Date().toISOString();
    const resolvedProfile=profileId??this.profileOfBot(bot.id);
    if(this.usesProfileIdentity()){
      if(!this.hasLedgerScope(resolvedProfile))throw new Error('Cuenta no disponible');
      const priorScope=prior?this.profileOfBot(bot.id):undefined;
      if(prior&&priorScope===undefined)throw new Error('Registro heredado de solo lectura');
      if(priorScope!==undefined&&priorScope!==resolvedProfile)throw new Error('Robot no encontrado');
    }
    this.transaction(()=>{
      this.db.prepare('INSERT OR REPLACE INTO bots VALUES(?,?)').run(bot.id,JSON.stringify(bot));
      if(resolvedProfile&&this.db.prepare('INSERT OR IGNORE INTO bot_profiles VALUES(?,?)').run(bot.id,resolvedProfile).changes)this.attributionRev++;
      if(bot.environment!=='demo')this.markManagedOrders(bot,prior,resolvedProfile??'');
      if(setting)this.set(setting.key,setting.value);
      if(kind)this.event(bot.id,kind);
      const exit=bot.exitOrder,state=bot.stopProtection;
      if(bot.config.stopProtection&&exit&&state){
        if(kind==='STOP_PROTECTION_EXIT_CONFIRMED'&&state.applied>(prior?.stopProtection?.applied??-1)){
          movements.push({kind:'tier',at:Date.parse(bot.exitConfirmedAt??bot.updatedAt),tier:state.applied+1,orderId:exit.orderId,
            stopPrice:exit.stopPrice,trailingDelta:exit.trailingDelta,fallback:state.fallback});
        }
        if(kind==='SELL_FILLED_COMPLETED'&&prior?.status!=='COMPLETED'&&isProtectionSale(exit,state.fallback)){
          movements.push({kind:'sale',at:Date.parse(bot.finishedAt??bot.updatedAt),orderId:exit.orderId,price:bot.averageSellPrice,
            pnl:bot.realizedPnl,percent:bot.realizedPercent,feesComplete:bot.feesComplete,trailing:!!exit.trailingDelta,market:exit.type==='MARKET'});
        }
      }
      this.protectionActivity.record(bot,movements,resolvedProfile??'');
      if(historyEvents.length)this.protectionActivity.recordHistorical(bot,historyEvents,resolvedProfile??'');
      if(bot.status==='COMPLETED')this.db.prepare('INSERT OR REPLACE INTO trades VALUES(?,?)').run(bot.id,JSON.stringify(bot));
    });
    if(kind||prior?.status!==bot.status||prior?.error!==bot.error)diagnostics.log(bot.error?'warn':'info','ROBOT_STATE',{eventAt:bot.updatedAt,kind,botId:bot.id,presetId:bot.presetId,environment:bot.environment,symbol:bot.config.symbol,previousStatus:prior?.status,status:bot.status,entrySubmitted:bot.entrySubmitted,entryOrderId:bot.entryOrder?.orderId,entryStatus:bot.entryOrder?.status,executedQty:bot.entryOrder?.executedQty,exitSubmitted:bot.exitSubmitted,exitOrderId:bot.exitOrder?.orderId,exitStatus:bot.exitOrder?.status,userStopRequested:bot.userStopRequested,generalCancelRequested:bot.generalCancelRequested,tradingDisabled:bot.tradingDisabled,loopBuyCount:bot.loopBuyCount,loopRestartAt:bot.loopRestartAt,error:bot.error});
  }
  markManagedOrders(bot:Bot,prior?:Bot,profileId=''){
    const known=new Set(prior?positionOrders(prior).map(order=>order?.orderId):[]);
    for(const order of positionOrders(bot))if(order&&!known.has(order.orderId))this.manualPnl.markManaged(bot.environment,order,profileId);
  }
  order(environment:string,order:Order,profileId?:string) {
    const scope=this.writableScope(profileId);
    this.db.prepare('INSERT OR REPLACE INTO orders_profile VALUES(?,?,?,?)').run(scope,environment,order.clientOrderId,JSON.stringify(order));
  }
  fills(environment:string,symbol:string,fills:Fill[],profileId?:string) {
    const scope=this.writableScope(profileId);
    const s=this.db.prepare('INSERT OR REPLACE INTO fills_profile VALUES(?,?,?,?,?)');this.transaction(()=>{for(const fill of fills)s.run(scope,environment,symbol,fill.id,JSON.stringify(fill));});
  }
  orderFills(environment:string,symbol:string,orderId:number,profileId?:string):Fill[]{
    if(this.usesProfileIdentity()){
      const scope=this.exactScope(profileId);
      if(!scope)return [];
      return this.db.prepare("SELECT data FROM fills_profile WHERE profile_id=? AND environment=? AND symbol=? AND json_extract(data,'$.orderId')=?").all(scope,environment,symbol,orderId).map(row=>JSON.parse(String(row.data)) as Fill);
    }
    return this.db.prepare("SELECT data FROM fills_profile WHERE profile_id=? AND environment=? AND symbol=? AND json_extract(data,'$.orderId')=?").all(profileId??'',environment,symbol,orderId).map(row=>JSON.parse(String(row.data)) as Fill);
  }
  confirmBuyReport(environment:string,order:Order,profileId?:string){
    const scope=this.writableScope(profileId);
    this.db.prepare('INSERT OR IGNORE INTO confirmed_buy_reports_profile VALUES(?,?,?,?)').run(scope,environment,order.clientOrderId,JSON.stringify(order));
  }
  buyReport(environment:string,clientId:string,profileId?:string):Order|undefined{
    if(this.usesProfileIdentity()){
      const scope=this.exactScope(profileId);
      if(!scope)return undefined;
      const row=this.db.prepare('SELECT data FROM confirmed_buy_reports_profile WHERE profile_id=? AND environment=? AND client_id=?').get(scope,environment,clientId);
      return row?JSON.parse(String(row.data)) as Order:undefined;
    }
    const row=this.db.prepare('SELECT data FROM confirmed_buy_reports_profile WHERE profile_id=? AND environment=? AND client_id=?').get(profileId??'',environment,clientId);
    return row?JSON.parse(String(row.data)) as Order:undefined;
  }
  event(botId:string|null,kind:string,details:Record<string,unknown>={}) {
    const receivedAt=new Date().toISOString(),eventAt=typeof details.eventAt==='string'&&details.eventAt?details.eventAt:receivedAt;
    const activationId=typeof details.activationId==='string'&&details.activationId?details.activationId:undefined;
    this.db.prepare('INSERT INTO events(bot_id,kind,created_at,received_at,activation_id) VALUES(?,?,?,?,?)').run(botId,kind,eventAt,receivedAt,activationId??null);
    let bot:Bot|undefined,preset:RobotPreset|undefined;
    if(botId){try{bot=this.findBot(botId);}catch{}if(!bot){try{preset=this.preset(botId);}catch{}}}
    const context=bot?{presetId:bot.presetId,environment:bot.environment,symbol:bot.config.symbol}:preset?{presetId:preset.id,environment:preset.environment,symbol:preset.config.symbol}:{};
    const {eventAt:_eventAt,...rest}=details;
    const row={...rest,botId,kind,...context,eventAt,receivedAt};
    const emit=()=>{diagnostics.log('info','ROBOT_EVENT',row);};
    // Inside a transaction the diagnostic is an attempt until COMMIT succeeds;
    // emit it only for confirmed facts and drop it on rollback.
    if(this.transactionDepth>0)this.deferredEventLogs.push(emit);
    else emit();
  }
  events(profileId?:string) {
    if(!this.usesProfileIdentity())return this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 100').all();
    if(!this.hasLedgerScope(profileId))return [];
    return this.db.prepare(`SELECT e.* FROM events e JOIN bots b ON b.id=e.bot_id
      JOIN bot_profiles p ON p.bot_id=b.id WHERE p.profile_id=? ORDER BY e.id DESC LIMIT 100`).all(profileId);
  }
  transaction<T>(fn:()=>T):T {
    if(this.transactionDepth>0)return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.transactionDepth=1;
    try{
      const value=fn();
      this.db.exec('COMMIT');
      this.transactionDepth=0;
      const pending=this.deferredEventLogs;
      this.deferredEventLogs=[];
      for(const emit of pending){try{emit();}catch{/* Diagnostic emission must never undo a committed fact. */}}
      return value;
    }catch(error){
      this.transactionDepth=0;
      this.deferredEventLogs=[];
      try{this.db.exec('ROLLBACK');}catch{/* COMMIT may already have ended the transaction. */}
      this.viewCache=undefined;this.liveCache=undefined;
      throw error;
    }
  }
  close(){this.db.close();}
  probability(symbol:string,day:string):SessionProbability|undefined {const row=this.db.prepare('SELECT data FROM session_probabilities WHERE moneda=? AND fecha_sesion=?').get(symbol,day);return row?JSON.parse(String(row.data)):undefined;}
  saveProbability(value:SessionProbability){
    this.transaction(()=>{
      const previous=this.probability(value.moneda,value.fecha_sesion);
      const at=Date.parse(value.calculatedAt);
      if(previous&&((!previous.provisional&&value.provisional)||Date.parse(previous.calculatedAt)>at))return;
      const data=JSON.stringify(value);
      // Keep minute precision for the panel. Archive each score change and one sample per quarter hour.
      const bucket=(time:number)=>Math.floor(time/900_000);
      if(!value.provisional||!previous||previous.probabilidad!==value.probabilidad||
          bucket(at)!==bucket(Date.parse(previous.calculatedAt))){
        this.db.prepare('INSERT OR REPLACE INTO probability_history VALUES(?,?,?,?)')
          .run(value.moneda,value.fecha_sesion,value.calculatedAt,data);
      }
      this.db.prepare('INSERT OR REPLACE INTO session_probabilities VALUES(?,?,?)')
        .run(value.moneda,value.fecha_sesion,data);
    });
  }
}
