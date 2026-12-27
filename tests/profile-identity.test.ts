import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Runtime } from '../server/runtime';
import { configSchema } from '../server/rules';
import { createHistoryReader, readDailyRobotPnl } from '../server/history';
import { coinStatsCacheStats, readCoinStats, resetCoinStatsCacheStats } from '../server/coin-stats';
import { verifyBackupCopy } from '../server/backup-verifier';
import {
  CURRENT_PROFILE_IDENTITY_VERSION,
  PROFILE_IDENTITY_SCHEMA_KEY,
  connectionSelectionVersion,
  createAccountRecord,
  createProfileRecord,
  identityCacheStamp,
  incrementCredentialVersion,
  legacyArchive,
  migrateProfileIdentity,
} from '../server/profile-identity';
import type { Gateway } from '../server/binance';
import type { Bot, Order } from '../shared/types';
import type { ExecutionReport } from '../server/execution-report';
import type { Credentials } from '../server/security';

const config=configSchema.parse({
  symbol:'BTCUSDT',capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
});
const day='2026-12-10';
const baseTime='2026-12-10T15:00:00.000Z';
const baseMs=Date.parse(baseTime);

function completedBot(overrides:Partial<Bot>={}):Bot{
  return {
    id:randomUUID(),environment:'real',config,status:'COMPLETED',capitalReserved:'50',
    entryClientId:`buy-${randomUUID()}`,exitClientId:`sell-${randomUUID()}`,entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
    buyCost:'100',realizedPnl:'1',realizedPercent:'1',createdAt:baseTime,updatedAt:baseTime,finishedAt:baseTime,
    ...overrides,
  };
}

function order(orderId:number,clientOrderId:string,quoteQty:string,overrides:Partial<Order>={}):Order{
  return {
    symbol:'BTCUSDT',orderId,clientOrderId,side:'BUY',type:'STOP_LOSS',status:'FILLED',
    origQty:'1',executedQty:'1',cummulativeQuoteQty:quoteQty,time:baseMs,...overrides,
  };
}

function fill(id:number,orderId:number,quoteQty:string){
  return {id,orderId,price:quoteQty,qty:'1',quoteQty,commission:'0',commissionAsset:'USDT',time:baseMs};
}

function report(id:number,side:'BUY'|'SELL',quoteQty:string,time:number):ExecutionReport{
  return {
    order:{orderId:id,symbol:'BTCUSDT',side,clientOrderId:String(id),type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:quoteQty},
    fill:{id,orderId:id,qty:'1',quoteQty,price:quoteQty,time,commission:'0',commissionAsset:'USDT'},
  };
}

async function tempDir(){return mkdtemp(join(tmpdir(),'spot-profile-identity-'));}

test('identity migration is transactional, idempotent, keeps B04 counts and rejects future versions',async()=>{
  const dir=await tempDir();
  const path=join(dir,'legacy.sqlite');
  try{
    const seed=new Store(path);
    const bot=completedBot();
    seed.save(bot,'ROBOT_CREATED');
    seed.attributeBot(bot.id,'legacy-scope');
    seed.order('real',order(900,'same-client','100'),'legacy-scope');
    seed.fills('real','BTCUSDT',[fill(555,900,'100')],'legacy-scope');
    seed.confirmBuyReport('real',order(900,'same-client','100'),'legacy-scope');
    seed.manualPnl.markManaged('real',order(900,'same-client','100'),'legacy-scope');
    seed.close();

    const before=verifyBackupCopy(path);
    assert.equal(before.ok,true);
    const store=new Store(path);
    try{
      assert.equal(store.get<number>('profile_schema_version'),1);

      assert.throws(()=>migrateProfileIdentity(store,{legacyScopes:{real:'legacy-scope'},beforeVersionCommit:()=>{throw new Error('fallo simulado');}}),/fallo simulado/);
      assert.equal(store.get(PROFILE_IDENTITY_SCHEMA_KEY),undefined,'the version is written last and rolled back');
      const tablesAfterFailure=(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('profiles','trading_accounts')").all() as Array<{name:string}>).map(row=>row.name);
      assert.deepEqual(tablesAfterFailure,[],'identity tables and rows roll back with the failed transaction');
      assert.equal(Number((store.db.prepare('SELECT COUNT(*) AS n FROM bots').get() as {n:number}).n),1);
      assert.equal(Number((store.db.prepare('SELECT COUNT(*) AS n FROM orders_profile').get() as {n:number}).n),1);
      assert.equal(Number((store.db.prepare("SELECT COUNT(*) AS n FROM orders_profile WHERE profile_id='legacy-scope'").get() as {n:number}).n),1);

      const migrated=migrateProfileIdentity(store,{legacyScopes:{real:'legacy-scope'}});
      assert.equal(migrated.migrated,true);
      assert.equal(migrated.profile.name,'Personal');
      assert.equal(migrated.accounts.length,3);
      assert.deepEqual(new Set(migrated.accounts.map(account=>account.environment)),new Set(['demo','testnet','real']));
      assert.equal(migrated.accounts.find(account=>account.environment==='real')?.ledgerScope,'legacy-scope','verified legacy scope is preserved');
      assert.equal(new Set(migrated.accounts.map(account=>account.ledgerScope)).size,3,'each environment has its own stable scope');
      const ids=migrated.accounts.map(account=>account.accountId);
      const profileId=migrated.profile.profileId;

      const again=migrateProfileIdentity(store,{legacyScopes:{real:'legacy-scope'}});
      assert.equal(again.migrated,false);
      assert.equal(again.profile.profileId,profileId);
      assert.deepEqual(again.accounts.map(account=>account.accountId),ids,'ids are assigned once');
      assert.deepEqual(again.accounts.map(account=>account.ledgerScope),migrated.accounts.map(account=>account.ledgerScope));

      const indexes=(store.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name IN ('trading_accounts','profiles')").all() as Array<{name:string}>).map(row=>row.name);
      assert.ok(indexes.includes('trading_accounts_profile'));
      const uniqueColumns=(store.db.prepare('PRAGMA index_list(trading_accounts)').all() as Array<{name:string;unique:number}>)
        .filter(index=>index.unique===1)
        .map(index=>(store.db.prepare(`PRAGMA index_info(${JSON.stringify(index.name)})`).all() as Array<{name:string}>).map(column=>column.name).sort().join(','));
      assert.ok(uniqueColumns.includes('ledger_scope'),'ledger scope uniqueness index exists');
      assert.ok(uniqueColumns.includes('environment,profile_id'),'one account per profile/environment index exists');
    }finally{store.close();}

    const reopened=new Store(path);
    try{
      assert.equal(reopened.get(PROFILE_IDENTITY_SCHEMA_KEY),CURRENT_PROFILE_IDENTITY_VERSION);
      assert.equal(Number((reopened.db.prepare('SELECT COUNT(*) AS n FROM profiles').get() as {n:number}).n),1);
      assert.equal(Number((reopened.db.prepare('SELECT COUNT(*) AS n FROM trading_accounts').get() as {n:number}).n),3);
      const counts=legacyArchive(reopened).counts();
      assert.equal(counts.orders,0,'legacy rows linked to a scope are not unattributed');
    }finally{reopened.close();}
    const after=verifyBackupCopy(path);
    assert.equal(after.ok,true,'migrated copy still verifies');
    assert.equal(after.counts.bots,before.counts.bots);
    assert.equal(after.counts.trades,before.counts.trades);

    const futureIdentity=new DatabaseSync(path);
    futureIdentity.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(CURRENT_PROFILE_IDENTITY_VERSION+1),PROFILE_IDENTITY_SCHEMA_KEY);
    futureIdentity.close();
    assert.throws(()=>new Store(path),/v2|más nueva/);

    const futureB04=new DatabaseSync(path);
    futureB04.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(CURRENT_PROFILE_IDENTITY_VERSION),PROFILE_IDENTITY_SCHEMA_KEY);
    futureB04.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(2),'profile_schema_version');
    futureB04.close();
    assert.throws(()=>new Store(path),/perfiles más nueva/);
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});

test('account scopes keep A/B history, orders, FIFO, activity and Telegram separate after rotation and reopen',async()=>{
  const dir=await tempDir();
  const path=join(dir,'identity.sqlite');
  const scopeA='scope-A-real';
  const scopeB='scope-B-real';
  try{
    const seed=new Store(path);
    const demoBot=completedBot({environment:'demo',realizedPnl:'5',config:{...config,symbol:'ETHUSDT'}});
    seed.attributeBot(demoBot.id,'demo');
    seed.save(demoBot);

    const botsA:Bot[]=[];
    for(let i=0;i<120;i++){
      const bot=completedBot({realizedPnl:'1',finishedAt:new Date(baseMs+i*1000).toISOString()});
      seed.attributeBot(bot.id,scopeA);
      seed.save(bot,i===0?'ROBOT_CREATED':undefined);
      botsA.push(bot);
      seed.order('real',order(1000+i,`shared-${i}`,'100',{time:baseMs+i*1000}),scopeA);
      seed.fills('real','BTCUSDT',[fill(555+i,1000+i,'100')],scopeA);
      seed.confirmBuyReport('real',order(1000+i,`shared-${i}`,'100'),scopeA);
    }
    const botB=completedBot({realizedPnl:'90',finishedAt:baseTime});
    seed.attributeBot(botB.id,scopeB);
    seed.save(botB);
    seed.order('real',order(1000,'shared-0','190'),scopeB);
    seed.fills('real','BTCUSDT',[fill(555,1000,'190')],scopeB);
    seed.confirmBuyReport('real',order(1000,'shared-0','190',{cummulativeQuoteQty:'190'}),scopeB);

    const archiveBot=completedBot({realizedPnl:'7',finishedAt:baseTime});
    seed.save(archiveBot);
    seed.order('real',order(9999,'archive-client','100'));
    seed.fills('real','BTCUSDT',[fill(9999,9999,'100')]);
    seed.confirmBuyReport('real',order(9999,'archive-client','100'));

    seed.manualPnl.start(scopeA,baseMs-1000);
    seed.manualPnl.start(scopeB,baseMs-1000);
    for(let i=0;i<120;i++){
      const time=baseMs+i*2000;
      seed.manualPnl.record(scopeA,'seg',report(2000+i,'BUY','100',time));
      seed.manualPnl.record(scopeA,'seg',report(4000+i,'SELL','101',time+1000));
    }
    seed.manualPnl.record(scopeB,'seg',report(2000,'BUY','100',baseMs));
    seed.manualPnl.record(scopeB,'seg',report(4000,'SELL','190',baseMs+1000));

    const movement=(price:string,at:number)=>({kind:'price' as const,price,direction:'up' as const,level:'2',at});
    seed.protectionActivity.record(botsA[0],[movement('51',baseMs)],scopeA);
    seed.protectionActivity.record(botB,[movement('91',baseMs)],scopeB);
    seed.protectionActivity.record(archiveBot,[movement('77',baseMs)]);
    seed.close();

    const store=new Store(path);
    const accountIds=()=>({
      a:store.db.prepare("SELECT account_id FROM trading_accounts WHERE ledger_scope=?").get(scopeA) as {account_id:string},
      b:store.db.prepare("SELECT account_id FROM trading_accounts WHERE ledger_scope=?").get(scopeB) as {account_id:string},
    });
    const vault={encrypt:(value:Credentials)=>JSON.stringify(value),decrypt:(value:string)=>JSON.parse(value) as Credentials};
    let runtime:Runtime|undefined;
    try{
      const migrated=migrateProfileIdentity(store,{legacyScopes:{real:scopeA}});
      const profileB=createProfileRecord(store,'B');
      createAccountRecord(store,profileB.profileId,'real',scopeB);
      const accounts=migrated.accounts;
      const accountA=accounts.find(account=>account.environment==='real')!;
      const initialSelection=connectionSelectionVersion(accountA);
      assert.equal(accountA.ledgerScope,scopeA);
      assert.equal(accounts.find(account=>account.environment==='demo')?.ledgerScope,'demo','Demo has its own separate synthetic scope');
      assert.equal(accounts.find(account=>account.environment==='testnet')?.ledgerScope.length!>0,true);

      // Exact scope reads: A 120/+120, B 1/+90, archive one unattributed row.
      const aDay=readDailyRobotPnl(store,'real',day,scopeA);
      const bDay=readDailyRobotPnl(store,'real',day,scopeB);
      assert.equal(aDay.robot.net,120);
      assert.equal(aDay.robot.completed,120);
      assert.equal(bDay.robot.net,90);
      assert.equal(bDay.robot.completed,1);

      const readA=createHistoryReader(store,environment=>environment==='real'?scopeA:undefined);
      const readB=createHistoryReader(store,environment=>environment==='real'?scopeB:undefined);
      const pageA=readA({environment:'real',result:'completed',symbol:'',day},200);
      const pageB=readB({environment:'real',result:'completed',symbol:'',day},200);
      assert.equal(pageA.count,120);
      assert.equal(pageA.overview?.total.net,120);
      assert.equal(pageB.count,1);
      assert.equal(pageB.overview?.total.net,90);
      assert.deepEqual(store.historySymbols('real',scopeA),['BTCUSDT']);
      assert.deepEqual(store.historySymbols('real',scopeB),['BTCUSDT']);

      // Same numeric order/trade ids remain separated by scope.
      assert.deepEqual(store.orderFills('real','BTCUSDT',1000,scopeA).map(item=>item.quoteQty),['100']);
      assert.deepEqual(store.orderFills('real','BTCUSDT',1000,scopeB).map(item=>item.quoteQty),['190']);
      assert.equal(store.buyReport('real','shared-0',scopeA)?.cummulativeQuoteQty,'100');
      assert.equal(store.buyReport('real','shared-0',scopeB)?.cummulativeQuoteQty,'190');
      assert.equal(store.buyReport('real','archive-client',scopeA),undefined);

      // Manual FIFO costs and P/L are exact per scope.
      const manualA=store.manualPnl.summary(scopeA,'real',day);
      const manualB=store.manualPnl.summary(scopeB,'real',day);
      assert.deepEqual({net:manualA.net,sales:manualA.sales,cost:manualA.cost},{net:'120',sales:120,cost:'12000'});
      assert.deepEqual({net:manualB.net,sales:manualB.sales,cost:manualB.cost},{net:'90',sales:1,cost:'100'});
      const coinQuery={environment:'real' as const,symbol:'BTCUSDT',from:day,to:day,origin:'robot' as const,page:1};
      const coinA=readCoinStats(store,coinQuery,undefined,scopeA);
      const coinB=readCoinStats(store,coinQuery,undefined,scopeB);
      assert.equal(coinA.summary.net,120);
      assert.equal(coinA.summary.completed,120);
      assert.equal(coinB.summary.net,90);
      assert.equal(coinB.summary.completed,1);
      const manualCoinA=readCoinStats(store,{...coinQuery,origin:'manual'},{scope:scopeA,capturing:false},scopeA);
      const manualCoinB=readCoinStats(store,{...coinQuery,origin:'manual'},{scope:scopeB,capturing:false},scopeB);
      assert.equal(manualCoinA.summary.net,120);
      assert.equal(manualCoinA.summary.completed,120);
      assert.equal(manualCoinB.summary.net,90);
      assert.equal(manualCoinB.summary.completed,1);

      // Tramos and events are exact; legacy rows stay out.
      assert.deepEqual(store.protectionActivity.snapshot([scopeA]).entries.map(entry=>entry.kind==='price'?entry.price:undefined),['51']);
      assert.deepEqual(store.protectionActivity.snapshot([scopeB]).entries.map(entry=>entry.kind==='price'?entry.price:undefined),['91']);
      assert.equal(store.events(scopeA).length,1);
      assert.equal(store.events(scopeB).length,0);
      assert.equal(store.events().length,0);
      assert.equal(store.protectionActivity.snapshot().entries.length,0);

      // Telegram delivery queues use the exact scope and never include legacy managed marks.
      store.set('telegram-price-alerts',{enabled:true});
      const tradeA=order(7001,'tg-a','100',{side:'SELL',time:Date.now()});
      const tradeB=order(7001,'tg-b','190',{side:'SELL',time:Date.now()});
      store.telegramTrades.record(scopeA,tradeA);
      store.telegramTrades.record(scopeB,tradeB);
      const pendingSince=Date.now()-60_000;
      assert.deepEqual(store.telegramTrades.pending(scopeA,pendingSince).map(item=>item.amount),['100']);
      assert.deepEqual(store.telegramTrades.pending(scopeB,pendingSince).map(item=>item.amount),['190']);
      assert.deepEqual(store.telegramTrades.pending('',pendingSince),[]);

      // Main installation demo data stays visible under the separate demo synthetic scope.
      assert.equal(readDailyRobotPnl(store,'demo',day,'demo').robot.net,5);

      // Archive is explicit, private and read-only; normal queries with no account return none.
      const archive=legacyArchive(store);
      assert.equal(archive.readOnly,true);
      assert.deepEqual(archive.counts(),{bots:1,orders:1,fills:1,buyReports:1,managedOrders:0,manualFills:0,manualSegments:0});
      assert.equal(archive.bots()[0].id,archiveBot.id);
      assert.equal(archive.bots()[0].realizedPnl,'7');
      assert.equal(archive.orders('real').length,1);
      assert.deepEqual(archive.orderFills('real','BTCUSDT',9999).map(item=>item.quoteQty),['100']);

      const noProfile=createHistoryReader(store);
      assert.equal(noProfile({environment:'real',result:'completed',symbol:'',day},200).count,0);
      assert.equal(readDailyRobotPnl(store,'real',day).robot.net,0);
      assert.equal(readDailyRobotPnl(store,'real',day,'unknown-scope').robot.net,0);
      assert.equal(readCoinStats(store,coinQuery).count,0);
      assert.equal(readCoinStats(store,coinQuery,{scope:'',capturing:false}).summary.net,0);
      assert.deepEqual(store.historySymbols('real'),[]);
      assert.deepEqual(store.historySymbols('real','unknown-scope'),[]);
      assert.deepEqual(store.orderFills('real','BTCUSDT',1000),[]);
      assert.equal(store.buyReport('real','shared-0'),undefined);
      assert.equal(store.manualPnl.summary('', 'real',day).net,'0');
      assert.equal(store.manualPnl.summary('unknown-scope','real',day).sales,0);
      assert.equal(store.profileVisible(botB.id,scopeA),false);
      assert.equal(store.profileVisible(botB.id,scopeB),true);
      assert.equal(store.profileVisible(archiveBot.id,scopeA),false);

      // Writes require an authorized, persisted account scope.
      assert.throws(()=>store.order('real',order(1,'bad','100'),'unknown-scope'),/Cuenta no disponible/);
      assert.throws(()=>store.order('real',order(1,'bad','100')),/Cuenta no disponible/);
      assert.throws(()=>store.manualPnl.record('unknown-scope','seg',report(1,'BUY','100',baseMs)),/Cuenta no disponible/);
      assert.throws(()=>store.save(completedBot()),/Cuenta no disponible/,'an unattributed legacy row cannot be written by the new mode');

      // Cache keys include account identity and credential version; rotating version invalidates.
      const cacheQuery={...coinQuery,to:'2026-12-11'};
      resetCoinStatsCacheStats();
      assert.equal(readCoinStats(store,cacheQuery,undefined,scopeA).summary.net,120);
      assert.equal(coinStatsCacheStats(store).misses,1);
      assert.equal(readCoinStats(store,cacheQuery,undefined,scopeA).summary.net,120);
      assert.equal(coinStatsCacheStats(store).hits,1);
      const stampBefore=identityCacheStamp(store.db);
      const accountAId=accountIds().a.account_id;
      incrementCredentialVersion(store,accountAId);
      assert.notEqual(identityCacheStamp(store.db),stampBefore);
      assert.equal(readCoinStats(store,cacheQuery,undefined,scopeA).summary.net,120);
      assert.equal(coinStatsCacheStats(store).misses,2,'credential version change produces a fresh cache identity');
      assert.equal(store.manualPnl.summary(scopeA,'real',day).net,'120');
      assert.equal(store.manualPnl.summary(scopeB,'real',day).net,'90');
      assert.equal(legacyArchive(store).counts().bots,1);

      // Simulated rotation/disconnect/reopen: scope stays stable even without an engine.
      const factory=(credentials:Credentials):Gateway=>{
        const demo=new Demo(store);
        return {
          environment:credentials.environment,streamStatus:'fixture',
          account:async()=>({canTrade:true,accountType:'SPOT',permissions:['SPOT'],balances:[{asset:'USDT',free:'1000',locked:'0'}]}),
          apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),
          symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),order:demo.order.bind(demo),fills:demo.fills.bind(demo),
          place:demo.place.bind(demo),cancel:demo.cancel.bind(demo),start:()=>{},stop:()=>{},
        } as Gateway;
      };
      store.set('credentials-real',vault.encrypt({environment:'real',apiKey:'key-a-v2',apiSecret:'secret-a-v2'}));
      const activeRuntime=new Runtime(store,vault,factory);
      runtime=activeRuntime;
      assert.equal(activeRuntime.profileFor('real'),scopeA,'persisted scope is injected instead of recomputing from the key');
      assert.equal(activeRuntime.get('real').gateway.manualPnlScope,scopeA);
      const beforeSelection=activeRuntime.settings().profiles.find(item=>item.environment==='real')!.selectionVersion;
      assert.notEqual(beforeSelection,initialSelection,'selection version changes with the credential version');
      const settingsJson=JSON.stringify(activeRuntime.settings());
      assert.equal(settingsJson.includes(scopeA),false);
      assert.equal(settingsJson.includes(scopeB),false);
      assert.equal(settingsJson.includes('key-a-v2'),false);
      assert.equal(settingsJson.includes('secret-a-v2'),false);
      await activeRuntime.remove('real');
      assert.equal(activeRuntime.credentials('real'),undefined);
      assert.equal(activeRuntime.profileFor('real'),scopeA,'reads still resolve from the persisted account without an engine');
      assert.equal(activeRuntime.manualCapture('real')?.scope,scopeA);
      assert.equal(activeRuntime.manualDailyPnl('real',day)?.net,'120');
      assert.throws(()=>activeRuntime.get('real'),/credenciales/);
      activeRuntime.stop();
      runtime=undefined;
      store.close();

      const reopened=new Store(path);
      let reopenedRuntime:Runtime|undefined;
      try{
        const accountAfter=reopened.db.prepare('SELECT account_id,credential_version,ledger_scope FROM trading_accounts WHERE ledger_scope=?').get(scopeA) as {account_id:string;credential_version:number;ledger_scope:string};
        assert.equal(accountAfter.account_id,accountAId);
        assert.equal(accountAfter.credential_version,1);
        assert.equal(accountAfter.ledger_scope,scopeA);
        reopenedRuntime=new Runtime(reopened,vault,factory);
        assert.equal(reopenedRuntime.profileFor('real'),scopeA);
        assert.equal(reopenedRuntime.manualDailyPnl('real',day)?.net,'120');
        assert.equal(readDailyRobotPnl(reopened,'real',day,scopeA).robot.net,120);
        assert.equal(readDailyRobotPnl(reopened,'real',day,scopeB).robot.net,90);
        assert.equal(reopened.manualPnl.summary(scopeA,'real',day).net,'120');
        assert.equal(reopened.manualPnl.summary(scopeB,'real',day).net,'90');
        assert.equal(legacyArchive(reopened).counts().bots,1);
        const reopenedSelection=reopenedRuntime.settings().profiles.find(item=>item.environment==='real')!.selectionVersion;
        assert.equal(reopenedSelection,beforeSelection,'selection version stays stable for the same account and credential version');
        const stable=migrateProfileIdentity(reopened);
        assert.equal(stable.migrated,false);
        assert.equal(stable.accounts.find(account=>account.environment==='real')?.accountId,accountAfter.account_id);
        reopenedRuntime.stop();reopenedRuntime=undefined;
      }finally{reopenedRuntime?.stop();reopened.close();}
    }finally{
      runtime?.stop();
      try{store.close();}catch{/* already closed before reopen */}
    }
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});
