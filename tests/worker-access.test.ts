import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import {
  ENGINE_READ_PURPOSE,
  EngineCommandError,
  PrivateEngineClient,
  PrivateEngineWorker,
  WebAccessDeniedError,
  WebProcessBoundary,
  signEngineEnvelope,
  type EngineCommand,
  type EngineScope,
} from '../server/worker-access';
import { PrivateEngineProcess } from '../server/engine-process';
import {
  DEFAULT_MAX_EXPOSURE_USDT,
  DEFAULT_MAX_ORDER_USDT,
  TradingPolicyError,
  assertTradingOrderAllowed,
  readTradingPolicy,
  updateTradingPolicy,
} from '../server/trading-policy';
import { localApi } from './helpers/local-api';
import type { BotConfig } from '../shared/types';

const config:BotConfig={
  symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:0,
  entryTrailingPercent:.5,activationMode:'none',activationValue:0,
  exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false,
};
const scope:EngineScope={profileId:'personal',environment:'demo',accountId:'account-demo',credentialVersion:3};
const secret='engine-channel-secret-0123456789abcdef';

function envelopeCommand(command: EngineCommand, options:{ id?:string; issuedAt:number; expiresAt:number }) {
  const id=options.id??randomUUID();
  const unsigned={id,issuedAt:options.issuedAt,expiresAt:options.expiresAt,command};
  return JSON.stringify({...unsigned,signature:signEngineEnvelope(secret,unsigned)});
}

test('private engine channel only accepts signed, unexpired, single-use typed commands within its scope', async () => {
  let now=Date.parse('2026-12-27T12:00:00Z');
  const calls:string[]=[];
  const handlers={
    status:()=>({ready:true,scope}),
    createEntry:(command:Extract<EngineCommand,{type:'engine.entry.create'}>)=>{calls.push(`create:${command.requestId}`);return {accepted:true,id:command.requestId};},
    cancelBot:(command:Extract<EngineCommand,{type:'engine.cancel'}>)=>{calls.push(`cancel:${command.botId}`);return {ok:true};},
    reconcile:()=>{calls.push('reconcile');return {ok:true};},
    updatePolicy:(command:Extract<EngineCommand,{type:'engine.policy.update'}>)=>{calls.push('policy');return {maxOrderUsdt:command.maxOrderUsdt,maxExposureUsdt:command.maxExposureUsdt};},
  };
  const worker=new PrivateEngineWorker({secret,scope,handlers,now:()=>now,authorize:command=>command.type!=='engine.policy.update'||command.confirmedByPasskey===true});
  const transport=async(raw:string)=>worker.handle(raw);
  const client=new PrivateEngineClient({secret,transport,now:()=>now});
  const status=await client.send({type:'engine.status',scope,actor:{userId:'owner'}});
  assert.deepEqual(status,{ready:true,scope});
  const requestId=randomUUID();
  const created=await client.send({type:'engine.entry.create',scope,actor:{userId:'owner'},requestId,config});
  assert.deepEqual(created,{accepted:true,id:requestId});
  assert.deepEqual(calls,['create:'+requestId]);

  // Arbitrary URLs, methods, commands or extra parameters never reach the worker.
  const before=calls.length;
  await assert.rejects(()=>client.send({type:'engine.http',method:'POST',url:'https://api.binance.com/api/v3/order'}),()=>true);
  await assert.rejects(()=>client.send({type:'engine.entry.create',scope,actor:{userId:'owner'},requestId:randomUUID(),config,url:'https://evil.example',method:'POST'}),()=>true);
  assert.equal(calls.length,before,'client-side schema rejects before transport');

  // A validly signed envelope can still be rejected by worker schema validation.
  const signedWithUrl=envelopeCommand({type:'engine.status',scope,actor:{userId:'owner'},url:'https://evil.example'} as unknown as EngineCommand,{issuedAt:now,expiresAt:now+60_000});
  assert.equal(JSON.parse(await worker.handle(signedWithUrl)).code,'INVALID_COMMAND');
  const signedUnknown=envelopeCommand({type:'engine.shell',command:'whoami'} as unknown as EngineCommand,{issuedAt:now,expiresAt:now+60_000});
  assert.equal(JSON.parse(await worker.handle(signedUnknown)).code,'INVALID_COMMAND');

  // Wrong scope/account/credential version and forged signatures fail closed.
  const outOfScope=await client.send({type:'engine.status',scope:{...scope,accountId:'other-account'},actor:{userId:'owner'}}).then(()=>undefined,error=>error as EngineCommandError);
  assert.equal(outOfScope?.code,'OUT_OF_SCOPE');
  const wrongVersion=await client.send({type:'engine.status',scope:{...scope,credentialVersion:4},actor:{userId:'owner'}}).then(()=>undefined,error=>error as EngineCommandError);
  assert.equal(wrongVersion?.code,'OUT_OF_SCOPE');
  const wrongSecretClient=new PrivateEngineClient({secret:'another-engine-secret-0123456789',transport,now:()=>now});
  const unauth=await wrongSecretClient.send({type:'engine.status',scope,actor:{userId:'owner'}}).then(()=>undefined,error=>error as EngineCommandError);
  assert.equal(unauth?.code,'UNAUTHENTICATED');

  // Expiration and replay are refused before invoking handlers.
  const expired=envelopeCommand({type:'engine.status',scope,actor:{userId:'owner'}},{issuedAt:now-120_000,expiresAt:now-60_000});
  assert.equal(JSON.parse(await worker.handle(expired)).code,'COMMAND_EXPIRED');
  const replayId=randomUUID();
  const replay=envelopeCommand({type:'engine.reconcile',scope,actor:{userId:'owner'}},{id:replayId,issuedAt:now,expiresAt:now+60_000});
  assert.equal(JSON.parse(await worker.handle(replay)).ok,true);
  const replayResponse=JSON.parse(await worker.handle(replay));
  assert.equal(replayResponse.code,'COMMAND_REPLAYED');

  // Authorization is rechecked by the engine boundary, including policy elevation.
  const deniedWorker=new PrivateEngineWorker({secret,scope,handlers,now:()=>now,authorize:()=>false});
  const denied=envelopeCommand({type:'engine.reconcile',scope,actor:{userId:'owner'}},{issuedAt:now,expiresAt:now+60_000});
  assert.equal(JSON.parse(await deniedWorker.handle(denied)).code,'UNAUTHORIZED');
  const policyCommand={type:'engine.policy.update',scope,actor:{userId:'owner'},maxOrderUsdt:500,maxExposureUsdt:1000,confirmedByPasskey:true} as const;
  const noAuthWorker=new PrivateEngineWorker({secret,scope,handlers,now:()=>now});
  assert.equal(JSON.parse(await noAuthWorker.handle(envelopeCommand(policyCommand,{issuedAt:now,expiresAt:now+60_000}))).code,'UNAUTHORIZED');
  const updated=await client.send(policyCommand);
  assert.deepEqual(updated,{maxOrderUsdt:500,maxExposureUsdt:1000});
  assert.ok(calls.includes('policy'));

  // The web-facing client exposes only typed sends, never filesystem or generic decryption.
  assert.deepEqual(Object.getOwnPropertyNames(PrivateEngineClient.prototype).filter(name=>name!=='constructor'),['send']);
});

test('private engine runs in a separate OS process over authenticated typed IPC only',async()=>{
  const engineProcess=new PrivateEngineProcess({secret,scope});
  try{
    const client=new PrivateEngineClient({secret,transport:raw=>engineProcess.send(raw)});
    const status=await client.send({type:'engine.status',scope,actor:{userId:'owner'}});
    assert.equal((status as {ready:boolean;environment:string}).ready,true);
    assert.equal((status as {environment:string}).environment,'demo');
    const created=await client.send({type:'engine.entry.create',scope,actor:{userId:'owner'},requestId:randomUUID(),config});
    assert.equal((created as {status:string}).status,'ENTRY_PENDING');
    const after=await client.send({type:'engine.status',scope,actor:{userId:'owner'}});
    assert.equal((after as {activeBots:number}).activeBots,1);
    // M45 typed reads over the real forked process: Demo positions and panel summary.
    const positions=await client.send({type:'engine.read.positions',scope,actor:{userId:'owner',verified:true},purpose:ENGINE_READ_PURPOSE.positions,correlationId:randomUUID()}) as {positions:unknown[];total:number;scope:EngineScope};
    assert.deepEqual(positions.positions,[]);
    assert.equal(positions.total,0);
    assert.deepEqual(positions.scope,scope);
    const dashboard=await client.send({type:'engine.read.dashboard',scope,actor:{userId:'owner',verified:true},purpose:ENGINE_READ_PURPOSE.dashboard,correlationId:randomUUID()}) as {environment:string;reserved:string;bots?:unknown};
    assert.equal(dashboard.environment,'demo');
    assert.equal(typeof dashboard.reserved,'string');
    assert.equal(dashboard.bots,undefined,'panel summary carries no bots array');
    const wrong=new PrivateEngineClient({secret:'wrong-engine-secret-0123456789',transport:raw=>engineProcess.send(raw)});
    const error=await wrong.send({type:'engine.status',scope,actor:{userId:'owner'}}).then(()=>undefined,failure=>failure as EngineCommandError);
    assert.equal(error?.code,'UNAUTHENTICATED');
    await assert.rejects(()=>client.send({type:'engine.fetch',url:'https://api.binance.com/api/v3/order',method:'POST'}),()=>true);
  }finally{await engineProcess.close();}
});

test('web process boundary cannot open private data or request generic decryption',async()=>{
  const root=resolve('qa-boundary-test');
  const boundary=new WebProcessBoundary({dataDirectory:join(root,'data'),staticDirectory:join(root,'dist')});
  assert.doesNotThrow(()=>boundary.assertCanOpen(join(root,'dist','index.html'),'read'));
  assert.doesNotThrow(()=>boundary.assertCanOpen(join(root,'dist','assets','app.js'),'read'));
  for(const forbidden of [
    join(root,'dist','index.html'),
    join(root,'data','spot.sqlite'),
    join(root,'data','access.sqlite'),
    join(root,'data','master-keys.json'),
    join(root,'data','backups','spot-auto-1.sqlite'),
    join(root,'.logs','diagnostics','2026-12-27.jsonl'),
    join(root,'.env.local'),
    join(root,'other','secret.txt'),
  ]){
    const mode=forbidden.endsWith('index.html')?'write':'read';
    assert.throws(()=>boundary.assertCanOpen(forbidden,mode),error=>error instanceof WebAccessDeniedError&&error.code==='WEB_PROCESS_ACCESS_DENIED',String(forbidden));
  }
  assert.throws(()=>boundary.requestDecrypt('v2:1:AAAA'),/descifrado genérico/);
  const seen:string[]=[];
  const worker=new PrivateEngineWorker({secret,scope,handlers:{status:()=>({ready:true})}});
  const client=new PrivateEngineClient({secret,transport:async raw=>{seen.push(raw);return worker.handle(raw);}});
  const result=await boundary.invokeEngine(client,{type:'engine.status',scope,actor:{userId:'owner'}});
  assert.deepEqual(result,{ready:true});
  assert.equal(seen.length,1);
});

test('trading limits are persisted, raising them requires passkey confirmation and exposure counts reservations',async()=>{
  const now=Date.parse('2026-12-27T12:00:00Z');
  const store=new Store(':memory:');
  const gateway=new Demo(store);
  const engine=new Engine(store,gateway);
  try{
    const initial=readTradingPolicy(store);
    assert.equal(initial.maxOrderUsdt,DEFAULT_MAX_ORDER_USDT);
    assert.equal(initial.maxExposureUsdt,DEFAULT_MAX_EXPOSURE_USDT);
    assert.throws(()=>updateTradingPolicy(store,{maxOrderUsdt:DEFAULT_MAX_ORDER_USDT+1,maxExposureUsdt:DEFAULT_MAX_EXPOSURE_USDT}),error=>error instanceof TradingPolicyError&&error.code==='POLICY_ELEVATION_REQUIRES_APPROVAL');
    assert.equal(readTradingPolicy(store).maxOrderUsdt,DEFAULT_MAX_ORDER_USDT);

    const lowered=updateTradingPolicy(store,{maxOrderUsdt:250,maxExposureUsdt:500},{actorUserId:'owner',now});
    assert.equal(lowered.maxOrderUsdt,250);assert.equal(lowered.updatedAt,new Date(now).toISOString());
    assert.equal(readTradingPolicy(store).maxExposureUsdt,500);
    const raised=updateTradingPolicy(store,{maxOrderUsdt:300,maxExposureUsdt:500},{confirmedByPasskey:true,actorUserId:'owner',now:now+1000});
    assert.equal(raised.maxOrderUsdt,300);assert.equal(raised.updatedAt,new Date(now+1000).toISOString());
    assert.equal(raised.updatedBy,'owner');
    assert.ok(store.events().some(row=>row.kind==='TRADING_POLICY_UPDATED'));

    // Per-order limit blocks before creating a bot or sending an order.
    await assert.rejects(()=>engine.create({...config,capital:301},randomUUID()),error=>error instanceof TradingPolicyError&&error.code==='ORDER_LIMIT_EXCEEDED');
    assert.equal(store.bots().length,0);
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n),0);

    // Exposure includes concurrent reservations and persisted active runs.
    assert.throws(()=>assertTradingOrderAllowed(store,{environment:'demo',orderUsdt:250,reserved:[300]}),error=>error instanceof TradingPolicyError&&error.code==='EXPOSURE_LIMIT_EXCEEDED');
    assert.doesNotThrow(()=>assertTradingOrderAllowed(store,{environment:'demo',orderUsdt:200,reserved:[300]}));
    const first=await engine.create({...config,capital:300},randomUUID());
    assert.equal(first.environment,'demo');
    await assert.rejects(()=>new Engine(store,gateway).create({...config,capital:250},randomUUID()),error=>error instanceof TradingPolicyError&&error.code==='EXPOSURE_LIMIT_EXCEEDED');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n),1);

    // Persisted policy also blocks a scheduled entry that would exceed the order limit.
    updateTradingPolicy(store,{maxOrderUsdt:200,maxExposureUsdt:500},{actorUserId:'owner',now});
    await assert.rejects(()=>engine.create({...config,scheduledLocal:'2030-01-15T10:30:00',capital:250},randomUUID()),error=>error instanceof TradingPolicyError&&error.code==='ORDER_LIMIT_EXCEEDED');
  }finally{store.close();}
});

test('trading policy HTTP route permits reductions with session but blocks elevation without passkey confirmation',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session');
    const auth={cookie:session.cookie!,'x-csrf-token':session.body.csrf};
    const initial=await api.call('/trading-policy','GET',undefined,auth);
    assert.equal(initial.status,200);
    assert.equal(initial.body.policy.maxOrderUsdt,DEFAULT_MAX_ORDER_USDT);
    const lowered=await api.call('/trading-policy','PUT',{maxOrderUsdt:100,maxExposureUsdt:500},auth);
    assert.equal(lowered.status,200);assert.equal(lowered.body.maxOrderUsdt,100);
    const raised=await api.call('/trading-policy','PUT',{maxOrderUsdt:200,maxExposureUsdt:500},auth);
    assert.equal(raised.status,409);assert.equal(raised.body.code,'POLICY_ELEVATION_REQUIRES_APPROVAL');
    assert.equal(api.store.get<{maxOrderUsdt:number}>('engine-trading-policy')?.maxOrderUsdt,100);
  }finally{await api.close();}
});

test('M45 read commands require verified actor, bound purpose and fail closed without an authorize hook', async () => {
  const now=Date.parse('2026-12-27T12:00:00Z');
  const botId='00000000-0000-4000-8000-0000000000aa';
  let handlerCalls=0;
  const handlers={
    readPositions:(command:Extract<EngineCommand,{type:'engine.read.positions'}>)=>{
      handlerCalls++;
      return {
        correlationId:command.correlationId,purpose:command.purpose,scope,actorUserId:command.actor.userId,
        generatedAt:new Date(now).toISOString(),
        positions:[{id:botId,environment:'demo',config:{symbol:'BTCUSDT'},status:'MONITORING_ONLY',createdAt:'2026-12-27T11:00:00.000Z',updatedAt:'2026-12-27T11:00:00.000Z'}],
        nextCursor:null,total:1,
      };
    },
  };
  const authorize=(command:EngineCommand)=>command.scope.profileId===scope.profileId&&command.scope.accountId===scope.accountId&&command.scope.credentialVersion===scope.credentialVersion;
  const worker=new PrivateEngineWorker({secret,scope,handlers,now:()=>now,authorize});
  const client=new PrivateEngineClient({secret,transport:async raw=>worker.handle(raw),now:()=>now});
  const actor={userId:'owner',sessionId:'session-1',verified:true as const};
  const correlationId=randomUUID();
  const read=await client.send({type:'engine.read.positions',scope,actor,purpose:ENGINE_READ_PURPOSE.positions,correlationId,limit:10}) as {correlationId:string;total:number;positions:Array<{id:string}>};
  assert.equal(read.correlationId,correlationId);
  assert.equal(read.total,1);
  assert.equal(read.positions[0].id,botId);
  assert.equal(handlerCalls,1);

  // SQL / paths / URLs / network params / generic secret selectors never parse on either end.
  const base={type:'engine.read.positions' as const,scope,actor,purpose:ENGINE_READ_PURPOSE.positions,correlationId:randomUUID()};
  for(const extra of [
    {sql:'SELECT * FROM bots'},
    {path:'data/spot.sqlite'},
    {url:'https://api.binance.com/api/v3/order',method:'POST'},
    {secret:'credentials-real'},
    {decrypt:'v2:1:AAAA'},
    {accountId:'other-account'},
  ]){
    await assert.rejects(()=>client.send({...base,...extra}),()=>true,JSON.stringify(extra));
  }
  assert.equal(handlerCalls,1,'client schema rejects before transport');
  for(const extra of [{sql:'SELECT 1'},{path:'../spot.sqlite'}]){
    const raw=envelopeCommand({...base,correlationId:randomUUID(),...extra} as unknown as EngineCommand,{issuedAt:now,expiresAt:now+60_000});
    assert.equal(JSON.parse(await worker.handle(raw)).code,'INVALID_COMMAND',JSON.stringify(extra));
  }

  // Unverified actor and mismatched purpose are refused; Demo-only is enforced by the scope literal.
  await assert.rejects(()=>client.send({...base,actor:{userId:'owner'}}),()=>true);
  await assert.rejects(()=>client.send({...base,purpose:ENGINE_READ_PURPOSE.dashboard}),()=>true);
  await assert.rejects(()=>client.send({...base,scope:{...scope,environment:'testnet' as const}}),()=>true);
  const signedUnverified=envelopeCommand({...base,correlationId:randomUUID(),actor:{userId:'owner'}} as unknown as EngineCommand,{issuedAt:now,expiresAt:now+60_000});
  assert.equal(JSON.parse(await worker.handle(signedUnverified)).code,'INVALID_COMMAND');

  // Reads fail closed when the engine provides no authorize hook.
  const noAuth=new PrivateEngineWorker({secret,scope,handlers,now:()=>now});
  const noAuthRaw=envelopeCommand({...base,correlationId:randomUUID()} as unknown as EngineCommand,{issuedAt:now,expiresAt:now+60_000});
  assert.equal(JSON.parse(await noAuth.handle(noAuthRaw)).code,'UNAUTHORIZED');
  assert.equal(handlerCalls,1);

  // A handler answer with a foreign correlation id is rejected at the client.
  const lyingWorker=new PrivateEngineWorker({secret,scope,now:()=>now,authorize,handlers:{
    readPositions:(command:Extract<EngineCommand,{type:'engine.read.positions'}>)=>({
      correlationId:randomUUID(),purpose:command.purpose,scope,actorUserId:command.actor.userId,
      generatedAt:new Date(now).toISOString(),positions:[],nextCursor:null,total:0,
    }),
  }});
  const lyingClient=new PrivateEngineClient({secret,transport:async raw=>lyingWorker.handle(raw),now:()=>now});
  const mismatch=await lyingClient.send({...base,correlationId:randomUUID()}).then(()=>undefined,error=>error as EngineCommandError);
  assert.equal(mismatch?.code,'ENGINE_PROTOCOL_ERROR');
});

test('M45 closed engine process rejects new reads as Motor no disponible', async () => {
  const engineProcess=new PrivateEngineProcess({secret,scope});
  const client=new PrivateEngineClient({secret,transport:raw=>engineProcess.send(raw)});
  try{
    const positions=await client.send({type:'engine.read.positions',scope,actor:{userId:'owner',verified:true},purpose:ENGINE_READ_PURPOSE.positions,correlationId:randomUUID()}) as {total:number};
    assert.equal(positions.total,0);
  }finally{await engineProcess.close();}
  const error=await client.send({type:'engine.read.positions',scope,actor:{userId:'owner',verified:true},purpose:ENGINE_READ_PURPOSE.positions,correlationId:randomUUID()}).then(()=>undefined,failure=>failure as EngineCommandError);
  assert.equal(error?.code,'ENGINE_UNAVAILABLE');
  assert.equal(error?.message,'Motor no disponible');
});
