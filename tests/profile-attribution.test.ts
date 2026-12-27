import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { Runtime } from '../server/runtime';
import { configSchema } from '../server/rules';
import { createHistoryReader, readDailyRobotPnl } from '../server/history';
import { readCoinStats } from '../server/coin-stats';
import { verifyBackupCopy } from '../server/backup-verifier';
import type { Gateway } from '../server/binance';
import type { Bot, Order } from '../shared/types';
import type { ExecutionReport } from '../server/execution-report';

const config=configSchema.parse({
  symbol:'BTCUSDT',capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
});
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const fixedTime='2026-12-01T15:00:00.000Z';
function completedBot(overrides:Partial<Bot>={}):Bot{
  return {
    id:randomUUID(),environment:'real',config,status:'COMPLETED',capitalReserved:'50',
    entryClientId:`buy-${randomUUID()}`,exitClientId:`sell-${randomUUID()}`,entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
    buyCost:'100',realizedPnl:'10',realizedPercent:'10',createdAt:fixedTime,updatedAt:fixedTime,finishedAt:fixedTime,
    ...overrides,
  };
}
const order=(overrides:Partial<Order>={}):Order=>({
  symbol:'BTCUSDT',orderId:900,clientOrderId:'same-client',side:'BUY',type:'STOP_LOSS',status:'FILLED',
  origQty:'1',executedQty:'1',cummulativeQuoteQty:'100',time:Date.parse(fixedTime),...overrides,
});
const fill=(quoteQty:string)=>({id:555,orderId:900,price:'100',qty:'1',quoteQty,commission:'0',commissionAsset:'USDT',time:Date.parse(fixedTime)});

test('orders, fills and buy reports with the same numeric ids stay separated by profile',()=>{
  const store=new Store(':memory:');
  try{
    store.order('real',order({cummulativeQuoteQty:'100',status:'FILLED'}),'profile-a');
    store.order('real',order({cummulativeQuoteQty:'140',status:'PARTIALLY_FILLED'}),'profile-b');
    store.fills('real','BTCUSDT',[fill('100')],'profile-a');
    store.fills('real','BTCUSDT',[fill('140')],'profile-b');
    store.confirmBuyReport('real',order({status:'FILLED'}),'profile-a');
    store.confirmBuyReport('real',order({status:'PARTIALLY_FILLED'}),'profile-b');
    assert.deepEqual(store.orderFills('real','BTCUSDT',900,'profile-a').map(item=>item.quoteQty),['100']);
    assert.deepEqual(store.orderFills('real','BTCUSDT',900,'profile-b').map(item=>item.quoteQty),['140']);
    assert.deepEqual(store.orderFills('real','BTCUSDT',900),[]);
    assert.equal(store.buyReport('real','same-client','profile-a')?.status,'FILLED');
    assert.equal(store.buyReport('real','same-client','profile-b')?.status,'PARTIALLY_FILLED');
    assert.equal(store.buyReport('real','same-client'),undefined);
  }finally{store.close();}
});

test('managed orders are released and excluded only within their own manual scope',()=>{
  const store=new Store(':memory:');
  const day=Date.parse('2026-12-10T02:00:00Z');
  const report=(id:number,side:'BUY'|'SELL',quoteQty:string):ExecutionReport=>({
    order:{orderId:id,symbol:'SOLUSDT',side,clientOrderId:String(id),type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:quoteQty},
    fill:{id,orderId:id,qty:'1',quoteQty,price:quoteQty,time:day,commission:'0',commissionAsset:'USDT'},
  });
  try{
    const ledger=store.manualPnl;
    const buyA=report(700,'BUY','100'),sellA=report(701,'SELL','110');
    const buyB=report(700,'BUY','200'),sellB=report(701,'SELL','210');
    ledger.record('scope-A','s',buyA);ledger.record('scope-A','s',sellA);
    ledger.record('scope-B','s',buyB);ledger.record('scope-B','s',sellB);
    ledger.markManaged('real',buyA.order,'scope-A');
    ledger.markManaged('real',sellA.order,'scope-A');
    assert.equal(ledger.summary('scope-A','real','2026-12-09').sales,0,'A managed sale stays out of A manual P/L');
    assert.equal(ledger.summary('scope-B','real','2026-12-09').net,'10','the same numeric order ids in B keep their own cost');
    ledger.releaseSale('real',sellA.order,day,'scope-A');
    assert.equal(ledger.summary('scope-B','real','2026-12-09').net,'10','releasing A does not change B');
  }finally{store.close();}
});

test('history, coin stats, daily totals and suggestions include only the current profile plus legacy rows',()=>{
  const store=new Store(':memory:');
  try{
    const botA=completedBot({realizedPnl:'10'});
    const botB=completedBot({realizedPnl:'-3',config:{...config,symbol:'SOLUSDT'}});
    const legacy=completedBot({realizedPnl:'7',config:{...config,symbol:'ETHUSDT'}});
    store.attributeBot(botA.id,'profile-a');
    store.attributeBot(botB.id,'profile-b');
    for(const bot of [botA,botB,legacy])store.save(bot);
    // Attribution survives ordinary saves and is first-wins.
    store.attributeBot(botA.id,'profile-b');
    assert.equal(store.profileOfBot(botA.id),'profile-a');
    assert.equal(store.profileOfBot(legacy.id),undefined);

    const read=createHistoryReader(store,environment=>environment==='real'?'profile-a':undefined);
    const page=read({environment:'real',result:'completed',symbol:'',day:undefined},25);
    assert.deepEqual(new Set(page.groups.flatMap(group=>group.bots.map(bot=>bot.id))),new Set([botA.id,legacy.id]));
    assert.equal(page.overview?.total.net,17);
    assert.deepEqual([...store.coinHistory('real','BTCUSDT','2026-12-01T00:00:00.000Z','2026-12-02T00:00:00.000Z','profile-a')].map(bot=>bot.id),[botA.id]);
    assert.deepEqual([...store.coinHistory('real','BTCUSDT','2026-12-01T00:00:00.000Z','2026-12-02T00:00:00.000Z','profile-b')].map(bot=>bot.id),[]);
    assert.equal(readDailyRobotPnl(store,'real','2026-12-01','profile-a').robot.net,17);
    assert.equal(readDailyRobotPnl(store,'real','2026-12-01','profile-b').robot.net,4,'B sees its own -3 plus the unattributed legacy +7, never A +10');
    assert.deepEqual(store.historySymbols('real','profile-a').sort(),['BTCUSDT','ETHUSDT']);
    const coinA=readCoinStats(store,{environment:'real',symbol:'BTCUSDT',from:'2026-12-01',to:'2026-12-01',origin:'both',page:1},undefined,'profile-a');
    const coinB=readCoinStats(store,{environment:'real',symbol:'BTCUSDT',from:'2026-12-01',to:'2026-12-01',origin:'both',page:1},undefined,'profile-b');
    assert.equal(coinA.summary.net,10,'coin stats for BTC include A only; the legacy ETH row belongs to another symbol');
    assert.equal(coinB.summary.net,0,'B has no BTC row and A BTC never leaks into B coin stats');
  }finally{store.close();}
});

test('rotating profiles attributes new executions, survives remove and re-add, and never exposes the internal scope',async()=>{
  const store=new Store(':memory:');
  const vault={encrypt:(value:unknown)=>JSON.stringify(value),decrypt:(value:string)=>JSON.parse(value)};
  let gateAccount=false;
  let releaseAccount!:()=>void;
  const accountGate=new Promise<void>(resolve=>{releaseAccount=resolve;});
  const demos=new Map<string,Demo>();
  const factory=(credentials:{environment:'real';apiKey:string;apiSecret:string}):Gateway=>{
    const demo=new Demo(store);
    demos.set(credentials.apiKey,demo);
    const scope=credentials.apiKey==='key-a'?'scope-A-secret':'scope-B-secret';
    return {
      environment:'real',manualPnlScope:scope,streamStatus:'fixture',
      account:async()=>{
        if(credentials.apiKey==='key-a'&&gateAccount)await accountGate;
        const account=await demo.account();
        const free=credentials.apiKey==='key-a'?'1000':'42';
        const balances=account.balances.some(balance=>balance.asset==='USDT')
          ?account.balances.map(balance=>balance.asset==='USDT'?{...balance,free}:balance)
          :[...account.balances,{asset:'USDT',free,locked:'0'}];
        return {...account,balances};
      },
      symbols:demo.symbols.bind(demo),ticker:demo.ticker.bind(demo),
      apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:true}),
      order:demo.order.bind(demo),cancel:demo.cancel.bind(demo),fills:demo.fills.bind(demo),
      place:demo.place.bind(demo),start:()=>{},stop:()=>{},
    } as Gateway;
  };
  const runtime=new Runtime(store,vault as never,factory as never);
  const completeBot=async(engine:Engine,demo:Demo)=>{
    const bot=await engine.create(config,randomUUID());
    const gateway=demo;
    await gateway.inject(bot.entryClientId,'filled');
    await engine.reconcile();
    const holding=store.bot(bot.id);
    await gateway.inject(holding.exitClientId,'sell');
    await engine.reconcile();
    return store.bot(bot.id).status;
  };
  try{
    await runtime.save({environment:'real',apiKey:'key-a',apiSecret:'secret-a'});
    const engineA=runtime.get('real');
    gateAccount=true;
    engineA.dashboardSnapshot();
    await turn();
    await runtime.save({environment:'real',apiKey:'key-b',apiSecret:'secret-b'});
    const engineB=runtime.get('real');
    engineB.dashboardSnapshot();
    await turn();
    assert.equal(engineB.dashboardSnapshot().usdtTotal,'42');
    releaseAccount();
    await turn();
    assert.equal(engineB.dashboardSnapshot().usdtTotal,'42','a late A balance read never overwrites B');

    assert.equal(runtime.profileFor('real'),'scope-B-secret');
    assert.equal(await completeBot(engineB,demos.get('key-b')!),'COMPLETED');
    const botB=store.bots().at(-1)!;
    assert.equal(store.profileOfBot(botB.id),'scope-B-secret');
    assert.equal(JSON.stringify(runtime.settings()).includes('scope-A-secret'),false);
    assert.equal(JSON.stringify(runtime.settings()).includes('scope-B-secret'),false);
    const profileB=runtime.settings().profiles.find(profile=>profile.environment==='real')!;
    assert.ok(profileB.selectionVersion);
    assert.notEqual(profileB.selectionVersion,'scope-B-secret');

    await runtime.remove('real');
    assert.equal(runtime.profileFor('real'),undefined);
    await runtime.save({environment:'real',apiKey:'key-a',apiSecret:'secret-a'});
    assert.equal(runtime.profileFor('real'),'scope-A-secret','re-adding the same credentials restores the same profile identity');
    const engineA2=runtime.get('real');
    assert.equal(await completeBot(engineA2,demos.get('key-a')!),'COMPLETED');
    const botA=store.bots().at(-1)!;
    assert.equal(store.profileOfBot(botA.id),'scope-A-secret');
    const range=['2026-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z'] as const;
    assert.deepEqual([...store.coinHistory('real','BTCUSDT',range[0],range[1],'scope-A-secret')].map(bot=>bot.id),[botA.id]);
    assert.deepEqual([...store.coinHistory('real','BTCUSDT',range[0],range[1],'scope-B-secret')].map(bot=>bot.id),[botB.id]);
  }finally{releaseAccount();runtime.stop();store.close();}
});

test('an unattributed legacy bot recovers a partial sale without gaining a profile',async()=>{
  const store=new Store(':memory:');
  const gateway=new Demo(store);
  const engine=new Engine(store,gateway);
  try{
    store.set('demo-price-BTCUSDT','100');
    const placedBuy=await gateway.place({symbol:'BTCUSDT',side:'BUY',type:'MARKET',quantity:'1',newClientOrderId:'legacy-buy'});
    await gateway.inject(placedBuy.clientOrderId,'filled');
    const buy=(await gateway.orderById!('BTCUSDT',placedBuy.orderId))!;
    const sell=await gateway.place({symbol:'BTCUSDT',side:'SELL',type:'STOP_LOSS',quantity:'1',stopPrice:'90',newClientOrderId:'legacy-sell'});
    const bot:Bot={
      id:randomUUID(),environment:'demo',config,status:'MONITORING_ONLY',capitalReserved:'0',
      entryClientId:buy.clientOrderId,exitClientId:sell.clientOrderId,entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
      entryOrder:buy,exitOrder:sell,buyQty:'1',sellableQty:'1',buyCost:'100',averageBuyPrice:'100',
      createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    };
    store.save(bot);
    assert.equal(store.profileOfBot(bot.id),undefined);
    await gateway.inject(sell.clientOrderId,'sell-partial');
    await engine.reconcile();
    assert.equal(store.bot(bot.id).status,'MONITORING_ONLY');
    await gateway.inject(sell.clientOrderId,'sell');
    await engine.reconcile();
    assert.equal(store.bot(bot.id).status,'COMPLETED','the legacy partial sale recovers to completion');
    assert.equal(store.profileOfBot(bot.id),undefined,'recovery does not invent a profile attribution');
    assert.ok(store.orderFills('demo','BTCUSDT',buy.orderId,'').length>0);
    assert.deepEqual(store.orderFills('demo','BTCUSDT',buy.orderId,'demo'),[]);
  }finally{store.close();}
});

test('profile migration copies legacy rows transactionally, survives an intermediate failure and keeps verification passing',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-profile-migration-'));
  const path=join(dir,'legacy.sqlite');
  try{
    const seed=()=>{
      const store=new Store(path);
      const bot=completedBot();
      store.save(bot);
      store.order('real',order(),'profile-a');
      store.fills('real','BTCUSDT',[fill('100')],'profile-a');
      store.confirmBuyReport('real',order(),'profile-a');
      store.manualPnl.markManaged('real',order(),'profile-a');
      store.close();
      return bot;
    };
    seed();
    const bot=completedBot();
    const rollbackToLegacy=()=>{
      const db=new DatabaseSync(path);
      try{
        db.exec(`
          INSERT OR IGNORE INTO orders SELECT environment,client_id,data FROM orders_profile;
          INSERT OR IGNORE INTO fills SELECT environment,symbol,trade_id,data FROM fills_profile;
          INSERT OR IGNORE INTO confirmed_buy_reports SELECT environment,client_id,data FROM confirmed_buy_reports_profile;
          INSERT OR IGNORE INTO manual_pnl_managed_orders SELECT environment,symbol,order_id,released_at FROM manual_pnl_managed_profile;
          DROP TABLE orders_profile;
          DROP TABLE fills_profile;
          DROP TABLE confirmed_buy_reports_profile;
          DROP TABLE manual_pnl_managed_profile;
          DELETE FROM settings WHERE key='profile_schema_version';
        `);
      }finally{db.close();}
    };
    rollbackToLegacy();
    const before=verifyBackupCopy(path);
    assert.equal(before.ok,true,'the pre-migration synthetic copy verifies with B07');
    const legacyRead=new DatabaseSync(path,{readOnly:true});
    try{assert.equal(Number((legacyRead.prepare('SELECT COUNT(*) AS n FROM orders').get() as {n:number}).n),1);}finally{legacyRead.close();}

    // Intermediate failure: an incompatible orders_profile table aborts the whole migration.
    const broken=new DatabaseSync(path);
    broken.exec('CREATE TABLE orders_profile(x TEXT)');
    broken.close();
    assert.throws(()=>new Store(path));
    const afterFailure=new DatabaseSync(path,{readOnly:true});
    assert.equal(Number((afterFailure.prepare('SELECT COUNT(*) AS n FROM orders').get() as {n:number}).n),1,'legacy rows survive a failed migration');
    assert.equal(afterFailure.prepare("SELECT value FROM settings WHERE key='profile_schema_version'").get(),undefined,'the version is not recorded after rollback');
    afterFailure.close();
    const dropBroken=new DatabaseSync(path);
    dropBroken.exec('DROP TABLE orders_profile');
    dropBroken.close();

    const migrated=new Store(path);
    try{
      assert.equal(migrated.get('profile_schema_version'),1);
      assert.equal(Number((migrated.db.prepare('SELECT COUNT(*) AS n FROM orders_profile').get() as {n:number}).n),1);
      assert.ok(migrated.orderFills('real','BTCUSDT',900,'').length>0,'copied fills stay in the unattributed legacy bucket');
      assert.deepEqual(migrated.orderFills('real','BTCUSDT',900,'profile-a'),[]);
      assert.equal(migrated.buyReport('real','same-client','')?.status,'FILLED');
      assert.equal(Number((migrated.db.prepare('SELECT COUNT(*) AS n FROM manual_pnl_managed_profile').get() as {n:number}).n),1);
    }finally{migrated.close();}
    const after=verifyBackupCopy(path);
    assert.equal(after.ok,true,'the migrated copy still verifies with B07');
    assert.equal(after.counts.presets,before.counts.presets);
    assert.equal(after.counts.bots,before.counts.bots);
    assert.equal(after.counts.trades,before.counts.trades);
    assert.equal(after.counts.operations,before.counts.operations);
    void bot;
  }finally{await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
});
