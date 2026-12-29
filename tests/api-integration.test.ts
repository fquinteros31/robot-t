import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { configSchema } from '../server/rules';
import { ActivationProposals } from '../server/activation-service';
import { ActivationOperations } from '../server/activation-operations';
import { startService } from '../server/service';
import type { Bot, RobotPreset } from '../shared/types';
import { fakeCredentials, localApi } from './helpers/local-api';

const config=configSchema.parse({
  symbol:'BTCUSDT',capitalMode:'amount',capital:50,entryTrailingPercent:1,
  activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false,
});
function preset(environment:RobotPreset['environment']='demo'):RobotPreset{
  const now=new Date().toISOString();
  return {id:randomUUID(),sortOrder:1,environment,config,createdAt:now,updatedAt:now};
}

test('compact dashboard keeps terminal notices incremental and history pages keep aggregate totals',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    assert.ok(session.cookie);
    const auth={cookie:session.cookie,'x-csrf-token':session.body.csrf};
    const get=(path:string)=>api.call(path,'GET',undefined,auth);
    const time='2026-10-09T13:00:00Z';
    const run:Bot={id:randomUUID(),environment:'demo',config,status:'ENTRY_PENDING',capitalReserved:'50',
      entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,createdAt:time,updatedAt:time};
    for(let i=0;i<30;i++)api.store.save({...run,id:randomUUID(),status:'COMPLETED',finishedAt:time,buyCost:'50',realizedPnl:'1'});
    api.store.save(run);
    const snapshot=api.store.viewSnapshot.bind(api.store);
    let fullSnapshots=0;
    api.store.viewSnapshot=()=>{fullSnapshots++;return snapshot();};
    const first=(await get('/dashboard?view=active')).body;
    assert.deepEqual(first.bots.map((bot:Bot)=>bot.id),[run.id]);
    assert.equal(first.historyCount,30);
    assert.equal(first.terminalBots,undefined);
    const presets=(await get('/presets/state')).body;
    assert.equal((await get('/presets/state?since='+presets.version)).body.presets,undefined);
    assert.equal(fullSnapshots,0);
    assert.equal((await get('/dashboard')).body.bots.length,31);
    api.store.save({...run,status:'COMPLETED',finishedAt:time,buyCost:'50',realizedPnl:'2'});
    const second=(await get('/dashboard?view=active&since='+first.botsVersion+'&historySince='+encodeURIComponent(first.historyVersion))).body;
    assert.deepEqual(second.bots,[]);
    assert.deepEqual(second.terminalBots.map((bot:Bot)=>bot.id),[run.id]);
    assert.equal(second.historyCount,31);
    const unchanged=(await get('/dashboard?view=active&since='+second.botsVersion+'&historySince='+encodeURIComponent(second.historyVersion))).body;
    assert.equal(unchanged.bots,undefined);
    assert.equal(unchanged.terminalBots,undefined);
    assert.equal(fullSnapshots,1);
    const path='/history?environment=demo&result=completed&size=10';
    const page=(await get(path)).body;
    assert.equal(page.groups[0].bots.length,10);
    assert.equal(page.overview.total.net,32);
    const next=(await get(path+'&cursor='+page.next+'&overviewRevision='+page.revision)).body;
    assert.equal(next.groups[0].bots.length,10);
    assert.equal(next.overview,undefined);
    assert.equal((await get('/daily-pnl/robots?environment=demo&day=2026-10-09')).body.robot.net,32);
    const preview={environment:'demo',revision:first.historyRevision};
    const stale=await api.call('/bots/history/cancelled','DELETE',preview,{...auth,'Content-Length':String(Buffer.byteLength(JSON.stringify(preview)))});
    assert.equal(stale.status,409,JSON.stringify(stale.body));
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}
});

test('local HTTP routes enforce origin, session, CSRF and schemas before creating a Demo activation',async()=>{
  const api=await localApi({real:true});
  try{
    assert.equal((await api.call('/settings')).status,401);
    assert.equal((await api.call('/session','GET',undefined,{host:'invalid.local'})).status,403);
    assert.equal((await api.call('/session','GET',undefined,{origin:'http://invalid.local'})).status,403);
    const session=await api.call('/session');
    assert.equal(session.status,200);
    assert.ok(session.cookie);
    const auth={cookie:session.cookie,'x-csrf-token':session.body.csrf};
    const settings=await api.call('/settings','GET',undefined,auth);
    assert.equal(settings.status,200);
    assert.equal(settings.body.profiles.find((profile:{environment:string})=>profile.environment==='real').configured,true);
    assert.ok(!JSON.stringify(settings.body).includes(fakeCredentials.apiSecret));
    assert.ok(!JSON.stringify(settings.body).includes(fakeCredentials.apiKey));

    const robot=preset();
    api.store.savePreset(robot);
    assert.equal((await api.call('/activations','POST',{ids:[robot.id]},{...auth,'x-csrf-token':'expired'})).status,403);
    assert.equal((await api.call('/activations','POST',{ids:['not-a-uuid']},auth)).status,400);
    assert.deepEqual(api.service.activationQueue.list(),[]);
    const response=await api.call('/activations','POST',{ids:[robot.id]},auth);
    assert.equal(response.status,202);
    await setImmediate();
    const [job]=api.service.activationQueue.list();
    assert.equal(job.status,'completed');
    assert.equal(api.store.bot(job.id).entryOrder?.side,'BUY');
    assert.equal(api.realOrders(),0);
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}
});

test('an occupied API port fails before opening the store or vault',async()=>{
  const api=await localApi();
  try{
    let opened=false;
    await assert.rejects(startService({
      port:api.service.port,backupDirectory:'.',request:async()=>assert.fail('external request'),
      credentialGateway:()=>assert.fail('gateway opened'),
      openStore:()=>{opened=true;throw new Error('store opened');},
      createRuntime:()=>assert.fail('runtime opened'),
    }),{code:'EADDRINUSE'});
    assert.equal(opened,false);
    assert.equal((await api.call('/session')).status,200);
  }finally{await api.close();}
});

test('real activation requires the unexpired proposal for the same rows and configuration',async()=>{
  const api=await localApi({real:true});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const real=preset('real'),other=preset('real'),demo=preset();
    other.config={...config,symbol:'ETHUSDT'};
    for(const robot of [real,other,demo])api.store.savePreset(robot);
    const selection={ids:[real.id],confirmedReal:{[real.id]:real.updatedAt}};
    const prepare=async()=>api.call('/activations/prepare','POST',selection,auth);
    const activate=async(proposalId?:string)=>api.call('/activations','POST',{...selection,proposalId},auth);
    assert.equal((await activate()).status,409);
    assert.equal((await api.call('/presets/'+real.id+'/play','POST',{},auth)).status,409);
    assert.equal((await api.call('/presets/play-many','POST',{ids:[demo.id,real.id]},auth)).status,409);
    assert.equal((await api.call('/bots','POST',{requestId:randomUUID(),config,environment:'real'},auth)).status,409);
    assert.equal((await api.call('/presets/'+real.id+'/after-sale','POST',{positionId:randomUUID()},auth)).status,409);
    assert.equal((await api.call('/stop-protection/positions','POST',{
      buyOrderId:1,environment:'real',symbol:real.config.symbol,profileId:randomUUID(),repeatPresetId:real.id,
    },auth)).status,409);
    assert.equal((await api.call('/bots/preview','POST',{config,environment:'real'},auth)).status,200);
    const prepared=await prepare();
    assert.equal(prepared.status,200);
    assert.equal(prepared.body.rows[0].effectiveStart,'now');
    assert.ok(!JSON.stringify(prepared.body).includes(fakeCredentials.apiSecret));
    const wrongRows=await api.call('/activations','POST',{
      ids:[other.id],confirmedReal:{[other.id]:other.updatedAt},proposalId:prepared.body.id,
    },auth);
    assert.equal(wrongRows.status,409);
    assert.deepEqual(api.service.activationQueue.list(),[]);
    assert.equal(api.realOrders(),0);

    const outdated=await prepare();
    // Keep the same timestamp to exercise the configuration check itself.
    const changed={...real,config:{...real.config,capital:80}};
    api.store.db.prepare('UPDATE robot_presets SET data=? WHERE id=?').run(JSON.stringify(changed),real.id);
    assert.equal((await activate(outdated.body.id)).status,409);
    assert.equal(api.realOrders(),0);

    const fresh=await prepare();
    assert.equal(fresh.body.rows[0].config.capital,80);
    assert.equal((await activate(fresh.body.id)).status,202);
    await setImmediate();
    assert.equal(api.realOrders(),1);
    assert.equal((await activate(fresh.body.id)).status,422);
    assert.equal(api.realOrders(),1);
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}
});

test('a proposal can only be consumed once and expires after two minutes',()=>{
  let now=1_000;
  const proposals=new ActivationProposals(()=>now);
  const data={rows:[],account:null},snapshot=['fixture'];
  const used=proposals.issue(data,snapshot);
  proposals.consume(used.id,snapshot);
  assert.throws(()=>proposals.consume(used.id,snapshot),/confirmar/);
  const expired=proposals.issue(data,snapshot);
  now+=120_000;
  assert.throws(()=>proposals.consume(expired.id,snapshot),/confirmar/);
});

test('a sale completing after preparation requires confirmation of the new immediate start',async()=>{
  const api=await localApi({real:true});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const positionId=randomUUID(),robot=preset('real');
    const createdAt=robot.createdAt;
    const exitOrder={symbol:config.symbol,orderId:2,clientOrderId:'sale',side:'SELL' as const,type:'STOP_LOSS',
      status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'};
    api.store.save({
      id:positionId,environment:'real',config,createdAt,updatedAt:createdAt,status:'MONITORING_ONLY',
      buyCost:'100',manualPosition:true,capitalReserved:'0',entryClientId:'buy',exitClientId:'sale',
      entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,exitOrder,
    });
    api.store.savePreset({...robot,config:{...config,loop:true},afterSalePositionId:positionId});
    const selection={ids:[robot.id],confirmedReal:{[robot.id]:api.store.preset(robot.id).updatedAt}};
    const waiting=await api.call('/activations/prepare','POST',selection,auth);
    assert.equal(waiting.status,200);
    assert.equal(waiting.body.rows[0].effectiveStart,'afterSale');
    api.store.save({...api.store.bot(positionId),status:'COMPLETED',finishedAt:createdAt,realizedPnl:'1',
      exitOrder:{...exitOrder,status:'FILLED',executedQty:'1',cummulativeQuoteQty:'101'}});
    const rejected=await api.call('/activations','POST',{...selection,proposalId:waiting.body.id},auth);
    assert.equal(rejected.status,409);
    assert.equal(api.realOrders(),0);
    const afterSale=await api.call('/activations/prepare','POST',selection,auth);
    assert.equal(afterSale.status,200);
    assert.equal(afterSale.body.rows[0].effectiveStart,'now');
    assert.equal(afterSale.body.rows[0].linkedSaleAlreadyCompleted,true);
    assert.deepEqual(api.service.activationQueue.list(),[]);
  }finally{await api.close();}
});

test('a lost activation response is recoverable by ID without placing the order twice',async()=>{
  const api=await localApi({real:true});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const robot=preset('real');
    api.store.savePreset(robot);
    const selection={ids:[robot.id],confirmedReal:{[robot.id]:robot.updatedAt}};
    const proposal=await api.call('/activations/prepare','POST',selection,auth);
    const operationId=randomUUID(),body={...selection,proposalId:proposal.body.id,operationId};
    // Request completed server-side. The caller recovers using only its operation ID.
    await api.call('/activations','POST',body,auth);
    const status=await api.call('/activation-operations/'+operationId,'GET',undefined,auth);
    assert.equal(status.status,200);
    assert.equal(status.body.rows[0].state,'queued');
    const id=status.body.rows[0].activationId;
    assert.equal(api.store.bot(id).presetId,robot.id);
    assert.equal(api.realOrders(),1);
    const replay=await api.call('/activations','POST',body,auth);
    assert.equal(replay.status,202);
    assert.equal(replay.body.rows[0].activationId,id);
    assert.equal((await api.call('/activations','POST',{...body,ids:[randomUUID()]},auth)).status,409);
    assert.equal(api.realOrders(),1);
    const restarted=new ActivationOperations(api.store,api.service.activationQueue);
    assert.equal(restarted.get(operationId)?.rows[0].activationId,id);
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}
});

test('a mixed activation receipt records accepted waits and reports a rejected row independently',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const first=preset(),blocked=preset(),immediate=preset();
    for(const [index,robot] of [first,blocked].entries()){
      const config={...robot.config,symbol:index?'ETHUSDT':'SOLUSDT',loop:true};
      const positionId=randomUUID(),createdAt=robot.createdAt;
      api.store.save({
        id:positionId,environment:'demo',config,createdAt,updatedAt:createdAt,status:'MONITORING_ONLY',
        buyCost:'100',manualPosition:true,capitalReserved:'0',entryClientId:'buy',exitClientId:'sale',
        entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
        stopProtection:index?{reached:-1,applied:-1,fallback:false,recovering:true}:undefined,
        exitOrder:{symbol:config.symbol,orderId:index+2,clientOrderId:'sale',side:'SELL',type:'STOP_LOSS',
          status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'},
      });
      api.store.savePreset({...robot,config,afterSalePositionId:positionId});
    }
    api.store.savePreset(immediate);
    const response=await api.call('/activations','POST',{ids:[first.id,blocked.id,immediate.id],operationId:randomUUID()},auth);
    assert.equal(response.status,202);
    assert.deepEqual(response.body.rows.map((row:{state:string})=>row.state),['waitingSale','rejected','queued']);
    assert.equal(api.store.preset(first.id).afterSale?.activationId,response.body.rows[0].activationId);
    assert.equal(api.store.preset(blocked.id).afterSale,undefined);
  }finally{await api.close();}
});

test('closing a missing activation prevents a delayed request from being accepted',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const robot=preset(),operationId=randomUUID();
    api.store.savePreset(robot);
    assert.equal((await api.call('/activation-operations/'+operationId,'GET',undefined,auth)).status,404);
    const closed=await api.call('/activation-operations/'+operationId+'/close-missing','POST',{},auth);
    assert.deepEqual(closed.body.rows,[]);
    assert.equal((await api.call('/activations','POST',{ids:[robot.id],operationId},auth)).status,409);
    assert.equal(api.store.bots().length,0);
  }finally{await api.close();}
});

test('recovery after interruption rejects only rows without an acceptance commit',async()=>{
  const api=await localApi();
  try{
    const first=preset(),second=preset(),operationId=randomUUID();
    const original=new ActivationOperations(api.store,api.service.activationQueue);
    const selection={ids:[first.id,second.id]};
    const receipt=original.begin(operationId,selection,undefined,[first,second]);
    const [accepted]=receipt.rows;
    original.write(operationId,[{...accepted,state:'waitingSale',positionId:randomUUID()}]);
    const restarted=new ActivationOperations(api.store,api.service.activationQueue);
    const recovered=restarted.replay(operationId,selection);
    assert.deepEqual(recovered?.rows.map(row=>row.state),['waitingSale','rejected']);
    assert.equal(recovered?.rows[1].reasonCode,'PREPARATION_INTERRUPTED');
    assert.equal(api.store.bots().length,0);
  }finally{await api.close();}
});

test('a receipt write failure rolls back the activation queue before it can dispatch',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const robot=preset(),operationId=randomUUID();
    api.store.savePreset(robot);
    api.store.db.exec(`
      CREATE TRIGGER reject_queue_receipt BEFORE UPDATE ON activation_operations
      WHEN json_extract(NEW.receipt,'$.rows[0].state')='queued'
      BEGIN SELECT RAISE(ABORT,'simulated receipt fault'); END;
    `);
    const response=await api.call('/activations','POST',{ids:[robot.id],operationId},auth);
    assert.equal(response.body.rows[0].state,'rejected');
    assert.equal(api.service.activationQueue.list().length,0);
    assert.equal(api.store.bots().length,0);
    assert.ok(!api.store.events().some(event=>event.kind==='PRESET_ACTIVATION_QUEUED'));
  }finally{await api.close();}
});

test('manual real after-sale, protect-and-arm, and waiting edit require a single-use proposal',async()=>{
  const api=await localApi({real:true});
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const real=api.store.createPreset({
      ...preset('real'),
      config:{...config,loop:true},
    });
    const positionId=randomUUID();
    const profileId=randomUUID();
    const waitingActivationId=randomUUID();

    // Missing proposalId is rejected with 409 even if confirmedVersion matches.
    assert.equal((await api.call(`/presets/${real.id}/after-sale`,'POST',{positionId,confirmedVersion:real.updatedAt},auth)).status,409);
    assert.equal((await api.call('/stop-protection/positions','POST',{
      environment:'real',symbol:real.config.symbol,buyOrderId:10,profileId,repeatPresetId:real.id,confirmedRepeatVersion:real.updatedAt,
    },auth)).status,409);
    assert.equal((await api.call(
      `/presets/${real.id}?waitingActivationId=${waitingActivationId}&confirmedVersion=${encodeURIComponent(real.updatedAt)}`,
      'PUT',{revision:real.revision??0,sortOrder:1,environment:'real',config:{...real.config,capital:70}},auth,
    )).status,409);

    // Prepare + consume once on after-sale: mismatched position fails and consumes the proposal.
    const prop1=await api.call('/after-sale/prepare','POST',{kind:'afterSale',presetId:real.id,positionId,confirmedVersion:real.updatedAt},auth);
    assert.equal(prop1.status,200);
    assert.ok(prop1.body.id);
    assert.equal((await api.call(`/presets/${real.id}/after-sale`,'POST',{positionId:randomUUID(),confirmedVersion:real.updatedAt,proposalId:prop1.body.id},auth)).status,409);
    assert.equal((await api.call(`/presets/${real.id}/after-sale`,'POST',{positionId,confirmedVersion:real.updatedAt,proposalId:prop1.body.id},auth)).status,409);

    // Prepare + consume for protectAndArm with changed buyOrderId fails with 409.
    const prop2=await api.call('/after-sale/prepare','POST',{kind:'protectAndArm',presetId:real.id,environment:'real',symbol:real.config.symbol,buyOrderId:10,profileId,confirmedVersion:real.updatedAt},auth);
    assert.equal(prop2.status,200);
    assert.equal((await api.call('/stop-protection/positions','POST',{
      environment:'real',symbol:real.config.symbol,buyOrderId:11,profileId,repeatPresetId:real.id,confirmedRepeatVersion:real.updatedAt,proposalId:prop2.body.id,
    },auth)).status,409);

    // Prepare + consume for updateWaiting with modified capital fails with 409.
    const prop3=await api.call('/after-sale/prepare','POST',{kind:'updateWaiting',presetId:real.id,waitingActivationId,config:{...real.config,capital:70},confirmedVersion:real.updatedAt},auth);
    assert.equal(prop3.status,200);
    assert.equal((await api.call(
      `/presets/${real.id}?waitingActivationId=${waitingActivationId}&confirmedVersion=${encodeURIComponent(real.updatedAt)}&proposalId=${prop3.body.id}`,
      'PUT',{revision:real.revision??0,sortOrder:1,environment:'real',config:{...real.config,capital:80}},auth,
    )).status,409);
    assert.equal(api.realOrders(),0);
  }finally{await api.close();}
});

test('extracted history, system and simulation routes keep session, schema and header parity',async()=>{
  const api=await localApi();
  try{
    const time='2026-10-09T13:00:00Z';
    api.store.save({id:randomUUID(),environment:'demo',config,status:'COMPLETED',capitalReserved:'50',
      entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,
      createdAt:time,updatedAt:time,finishedAt:time,buyCost:'50',realizedPnl:'7'});
    let coinSymbolReads=0;
    const originalHistorySymbols=api.store.historySymbols.bind(api.store);
    api.store.historySymbols=(environment,profileId)=>{coinSymbolReads++;return originalHistorySymbols(environment,profileId);};
    // Invalid or missing session is rejected by the /api chain before any extracted reader runs.
    for(const path of [
      '/history?environment=demo&result=all','/coin-symbols?environment=demo',
      '/coin-stats?environment=demo&symbol=BTCUSDT&from=2026-10-09&to=2026-10-09',
      '/system','/public-ip',`/backtest/optimizations/${randomUUID()}/progress`,
    ]){
      assert.equal((await api.call(path)).status,401,path);
      assert.equal((await api.call(path,'GET',undefined,{cookie:'spot_session=invalid-session'})).status,401,path);
    }
    assert.equal(coinSymbolReads,0);
    assert.deepEqual(api.outbound,[]);
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    for(const path of [
      '/history?environment=invalid&result=all','/coin-symbols?environment=invalid',
      '/coin-stats?environment=demo&symbol=BTC-USD&from=2026-10-09&to=2026-10-09',
      '/coin-stats?environment=demo&symbol=BTCUSDT&from=2026-10-10&to=2026-10-09',
      '/backtest/optimizations/not-a-uuid/progress',
    ]){
      const res=await api.call(path,'GET',undefined,auth);
      assert.equal(res.status,400,path);
      assert.equal(res.body.code,'VALIDATION_ERROR',path);
    }
    const symbols=await api.call('/coin-symbols?environment=demo','GET',undefined,auth);
    assert.equal(symbols.status,200);
    assert.deepEqual(symbols.body,['BTCUSDT']);
    assert.equal(coinSymbolReads,1);
    const stats=await api.call('/coin-stats?environment=demo&symbol=BTCUSDT&from=2026-10-09&to=2026-10-09','GET',undefined,auth);
    assert.equal(stats.status,200);
    assert.equal(stats.body.count,1);
    assert.equal(stats.body.summary.net,7);
    const progress=await api.call(`/backtest/optimizations/${randomUUID()}/progress`,'GET',undefined,auth);
    assert.equal(progress.status,404);
    assert.equal(progress.body.code,'OPTIMIZATION_NOT_FOUND');
    assert.equal((await api.call('/diagnostics/client','POST',{entries:'x'},auth)).status,400);
    assert.equal((await api.call('/diagnostics/client','POST',{entries:[]},auth)).status,204);
    const missingRevision=await api.call(`/presets/${randomUUID()}`,'PUT',{sortOrder:1,environment:'demo',config},auth);
    assert.equal(missingRevision.status,400);
    assert.equal(missingRevision.body.code,'PRESET_REVISION_REQUIRED');
    const raw=await fetch(`http://127.0.0.1:${api.service.port}/api/coin-symbols?environment=demo`,{headers:{cookie:session.cookie!}});
    assert.equal(raw.status,200);
    assert.equal(raw.headers.get('cache-control'),'no-store');
    assert.ok(raw.headers.get('x-request-id'));
    assert.match(raw.headers.get('content-type')??'',/application\/json/);
    await raw.text();
  }finally{await api.close();}
});
