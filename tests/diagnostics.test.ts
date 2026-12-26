import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DiagnosticLogger, diagnosticContext, withDiagnosticContext, wasDiagnosticErrorLogged } from '../server/diagnostics';
import { Store } from '../server/store';
import { Demo } from '../server/demo';
import { Runtime } from '../server/runtime';
import type { ActivationJob } from '../shared/activations';
import type { Bot } from '../shared/types';
import { safeLogValue } from '../shared/log-redaction';
import { localApi } from './helpers/local-api';

test('diagnostics persist correlated exceptions and nested causes without credentials',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-diagnostics-'));const logger=new DiagnosticLogger(dir);
  try{
    const cause=Object.assign(new Error('getaddrinfo ENOTFOUND api.binance.com'),{code:'ENOTFOUND'});
    const error=new Error('fetch failed',{cause});
    diagnosticContext.run({requestId:'correlation',path:'/symbols'},()=>logger.log('error','BINANCE_NETWORK_ERROR',{environment:'real',apiKey:'fake-key',nested:{signature:'fake-signature',cookie:'fake-cookie'},url:'https://example/?signature=hidden&apiKey=hidden2'},error));
    await logger.flush();const raw=await readFile(join(dir,(await readdir(dir))[0]),'utf8');const row=JSON.parse(raw);
    assert.equal(row.requestId,'correlation');assert.equal(row.error.cause.code,'ENOTFOUND');assert.ok(row.error.stack);
    for(const secret of ['fake-key','fake-signature','fake-cookie','hidden2','signature=hidden'])assert.equal(raw.includes(secret),false);
    assert.equal(row.environment,'real');assert.equal(row.error.message,'fetch failed');
  }finally{for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});
test('diagnostic files rotate, expire only owned files and preserve valid JSON lines',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-log-rotation-'));const date=new Date('2026-10-10T15:00:00Z');const logger=new DiagnosticLogger(dir,600,()=>date);
  try{
    await writeFile(join(dir,'2026-09-01.jsonl'),'old');await writeFile(join(dir,'keep.txt'),'keep');
    for(let i=0;i<30;i++)logger.log('warn','REPEATED_ERROR',{index:i,message:'x'.repeat(100)});
    await logger.flush();const files=await readdir(dir);assert.ok(files.includes('2026-10-10.jsonl.2'));assert.ok(files.includes('keep.txt'));assert.equal(files.includes('2026-09-01.jsonl'),false);
    for(const file of files.filter(file=>file.includes('jsonl'))){const lines=(await readFile(join(dir,file),'utf8')).trim().split('\n');lines.forEach(line=>assert.equal(JSON.parse(line).event,'REPEATED_ERROR'));}
  }finally{for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});
test('an unwritable log destination never rejects application work and cyclic payloads are bounded',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-log-failure-'));const original=console.error;console.error=()=>{};
  try{const file=join(dir,'file');await writeFile(file,'occupied');const logger=new DiagnosticLogger(file);logger.log('error','FAILURE',{},new Error('failure'));await assert.doesNotReject(logger.flush());
    const cyclic:Record<string,unknown>={token:'private'};cyclic.self=cyclic;assert.deepEqual(safeLogValue(cyclic),{token:'[REDACTED]',self:'[circular]'});
  }finally{console.error=original;for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});

test('logs separate event time from reception, propagate correlation identifiers and redact nested sensitive input',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-diagnostics-correlated-'));
  const received=new Date('2026-10-10T15:00:00Z'),logger=new DiagnosticLogger(dir,undefined,()=>received);
  try{
    const cause=new Error('upstream failed apiKey=cause-secret&signature=cause-signature');
    const error=new Error('outer failed token=outer-secret',{cause});
    const eventAt='2026-10-10T10:00:00.000Z';
    await withDiagnosticContext({operationId:'op-1',activationId:'act-1',executionId:'exec-1',phase:'validation'},()=>logger.log('error','DOMAIN_FAILURE',{eventAt,durationMs:42,nextCheckAt:'2026-10-10T10:00:15.000Z',balances:{USDT:{free:'9999',locked:'8888'}},url:'https://api.binance.com/api/v3/order?symbol=SECRETSYMBOL&timestamp=123&signature=query-secret'},error));
    await logger.flush();
    assert.equal(wasDiagnosticErrorLogged(error),true);
    const raw=await readFile(join(dir,(await readdir(dir))[0]),'utf8'),row=JSON.parse(raw);
    assert.equal(row.operationId,'op-1');assert.equal(row.activationId,'act-1');assert.equal(row.executionId,'exec-1');assert.equal(row.phase,'validation');
    assert.equal(row.eventAt,eventAt);assert.equal(row.receivedAt,received.toISOString());assert.equal(row.durationMs,42);assert.equal(row.nextCheckAt,'2026-10-10T10:00:15.000Z');
    assert.equal(row.balances,'[REDACTED]');
    for(const secret of ['cause-secret','cause-signature','outer-secret','query-secret','SECRETSYMBOL','timestamp=123','9999','8888'])assert.equal(raw.includes(secret),false,`leaked ${secret}`);
    assert.equal(row.error.message,'outer failed token=[REDACTED]');
  }finally{for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});

test('repeated identical failures are coalesced while distinct events remain separate',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'spot-diagnostics-repeat-'));const now=new Date('2026-10-10T15:00:00Z'),logger=new DiagnosticLogger(dir,undefined,()=>now);
  try{
    const error=new Error('same failure');
    for(let i=0;i<20;i++)logger.log('error','CANCEL_FAILED',{botId:'bot-1',phase:'cancel',eventAt:new Date(now.getTime()+i).toISOString(),durationMs:i,nextCheckAt:new Date(now.getTime()+15_000+i).toISOString()},error);
    logger.log('error','CANCEL_FAILED',{botId:'bot-2',phase:'cancel'},error);
    await logger.flush();const lines=(await readFile(join(dir,(await readdir(dir))[0]),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(lines.length,2);
    assert.deepEqual(lines.map(row=>row.botId),['bot-1','bot-2']);
  }finally{for(const file of await readdir(dir))await unlink(join(dir,file));await rmdir(dir);}
});

test('stored events keep event time separate from reception time and runtime health exposes local state without external reads',async()=>{
  const store=new Store(':memory:');
  try{
    store.event('bot-1','TEST_EVENT',{eventAt:'2026-10-10T10:00:00.000Z'});
    const event=store.events()[0] as {created_at:string;received_at:string};
    assert.equal(event.created_at,'2026-10-10T10:00:00.000Z');assert.ok(event.received_at&&event.received_at!=='2026-10-10T10:00:00.000Z');
    const vault={encrypt:(value:unknown)=>JSON.stringify(value),decrypt:(value:string)=>JSON.parse(value)};
    const runtime=new Runtime(store,vault,()=>new Demo(store));
    const engine=runtime.get('demo');
    const config={symbol:'BTCUSDT',capitalMode:'amount' as const,capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none' as const,activationValue:0,exitMode:'trailing' as const,exitPercent:1,sellPercent:100,partialConfirmed:false};
    const now=new Date().toISOString();
    const unconfirmed:Bot={id:'unconfirmed-sale',environment:'demo',config,status:'MONITORING_ONLY',capitalReserved:'100',entryClientId:'buy',exitClientId:'sell',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,updatedAt:now,createdAt:now};
    store.save(unconfirmed);
    engine.start();
    try{
      for(let i=0;i<100&&!engine.lastReconcileAt;i++)await new Promise<void>(resolve=>setImmediate(resolve));
      await engine.reconcile();
      const job:ActivationJob={id:'job-1',presetId:'p-1',symbol:'BTCUSDT',environment:'demo',status:'queued',createdAt:now};
      const health=runtime.environmentsHealth([job]);
      const demo=health.find(item=>item.environment==='demo')!;
      assert.equal(demo.configured,true);assert.equal(demo.engineReady,true);
      assert.equal(demo.lastReconcileOk,true);assert.ok(demo.lastReconcileAt);assert.equal(typeof demo.lastReconcileDurationMs,'number');
      assert.equal(typeof demo.streamAgeMs,'number');assert.equal(demo.stream,'Eventos de prueba locales');
      assert.equal(demo.readsPaused,false);assert.equal(demo.pendingJobs,1);assert.equal(demo.unconfirmedSales,1);
      assert.equal(health.find(item=>item.environment==='real')!.configured,false);
      assert.equal(health.find(item=>item.environment==='real')!.engineReady,false);
    }finally{engine.stop();}
  }finally{store.close();}
});

test('system diagnostics expose server response separately from per-environment engine readiness without external reads',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session'),auth={cookie:session.cookie!, 'x-csrf-token':session.body.csrf};
    const response=await api.call('/system','GET',undefined,auth);
    assert.equal(response.status,200);
    assert.equal(response.body.server.responding,true);
    assert.equal(response.body.environments.length,3);
    const demo=response.body.environments.find((item:{environment:string})=>item.environment==='demo');
    assert.equal(demo.configured,true);
    assert.equal(demo.engineReady,false,'background tasks were not started in this fixture');
    assert.equal(typeof demo.pendingJobs,'number');assert.equal(typeof demo.unconfirmedSales,'number');assert.equal(typeof demo.streamAgeMs,'number');
    assert.equal(demo.readsPaused,false);
    assert.equal(response.body.environments.find((item:{environment:string})=>item.environment==='real').configured,false);
    assert.deepEqual(api.outbound,[],'Opening diagnostics must not query Binance or external services');
  }finally{await api.close();}
});

test('cancel routes keep the 202 contract while exposing the resulting state',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session'),auth={cookie:session.cookie!, 'x-csrf-token':session.body.csrf};
    const now=new Date().toISOString();
    const config={symbol:'BTCUSDT',capitalMode:'amount' as const,capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none' as const,activationValue:0,exitMode:'trailing' as const,exitPercent:1,sellPercent:100,partialConfirmed:false};
    const bot:Bot={id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',environment:'demo',config,status:'ENTRY_PENDING',capitalReserved:'100',entryClientId:'buy',exitClientId:'sell',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now};
    api.store.save(bot);
    const response=await api.call(`/bots/${bot.id}/cancel`,'POST',{},auth);
    assert.equal(response.status,202);
    const stored=api.store.bot(bot.id);
    assert.equal(stored.userStopRequested,true);assert.equal(stored.status,'CANCELLED');
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}
});
