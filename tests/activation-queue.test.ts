import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ActivationQueue } from '../server/activation-queue';
import { Store } from '../server/store';
import { BinanceError } from '../server/binance';
import type { Bot, RobotPreset } from '../shared/types';
import { ServiceLifecycle } from '../server/service-drain';
import { diagnostics } from '../server/diagnostics';
import { ActivationOperations } from '../server/activation-operations';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const preset=(symbol='BTCUSDT'):RobotPreset=>({id:randomUUID(),environment:'demo',sortOrder:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),config:{symbol,capitalMode:'amount',capital:50,reservePercent:2,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}});
const result=(id:string,status:Bot['status']='ENTRY_PENDING')=>({id,status} as Bot);
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
type CapturedLog={level:string;event:string;details:Record<string,unknown>};
function captureDiagnostics(){
  const logs:CapturedLog[]=[];
  const original=diagnostics.log.bind(diagnostics);
  (diagnostics as unknown as {log:(level:string,event:string,details:Record<string,unknown>)=>void}).log=(level,event,details)=>{logs.push({level,event,details});};
  return {logs,restore:()=>{(diagnostics as unknown as {log:typeof diagnostics.log}).log=original;}};
}
const robotEvents=(logs:CapturedLog[],kind:string)=>logs.filter(log=>log.event==='ROBOT_EVENT'&&log.details.kind===kind);
function captureStoreEvents(store:Store){
  const calls:Array<{botId:string|null;kind:string;details:Record<string,unknown>}>=[];
  const original=store.event.bind(store);
  store.event=(botId,kind,details={})=>{calls.push({botId,kind,details});return original(botId,kind,details);};
  return calls;
}
const eventRows=(store:Store)=>store.events() as unknown as Array<{kind:string;bot_id:string;activation_id:string|null}>;

test('reserved batch capacity is unavailable to other requests until committed or released',()=>{
  const store=new Store(':memory:');
  const queue=new ActivationQueue(store,async()=>assert.fail('queue is stopped'));
  try{
    queue.reserve('batch',499);
    queue.enqueue([preset()]);
    assert.throws(()=>queue.enqueue([preset('ETHUSDT')]),/500/);
    assert.throws(()=>queue.reserve('other',1),/500/);
    queue.release('batch');
    assert.equal(queue.enqueue([preset('ETHUSDT')]).length,1);
  }finally{queue.stop();store.close();}
});

for(const failure of ['enqueue','event','cancel','dispatch','result'] as const){
  test(`activation queue preserves its committed state when ${failure} fails`,async()=>{
    const store=new Store(':memory:'),first=preset(),second=preset('ETHUSDT');
    const set=store.set.bind(store),event=store.event.bind(store);
    let fail=false,dispatches=0,executedId:string|undefined;
    const queue=new ActivationQueue(store,async(_preset,id)=>{
      dispatches++;
      executedId=id;
      return result(id);
    });
    let recovered:ActivationQueue|undefined;
    store.set=(key,value)=>{
      const jobs=value as Array<{status:string}>;
      if(fail&&key==='activation-queue'&&(
        failure==='enqueue'||failure==='cancel'||failure==='dispatch'&&jobs.some(job=>job.status==='running')
        ||failure==='result'&&jobs.some(job=>job.status==='completed')
      ))throw new Error('Simulated storage error');
      set(key,value);
    };
    store.event=(id,kind)=>{
      if(fail&&failure==='event'&&kind==='PRESET_ACTIVATION_QUEUED')throw new Error('Simulated event error');
      return event(id,kind);
    };
    try{
      if(failure==='enqueue'||failure==='event'){
        fail=true;
        assert.throws(()=>queue.enqueue([first]),/Simulated/);
        assert.deepEqual(queue.list(),[]);
        assert.equal(store.get('activation-queue'),undefined);
        assert.equal(store.events().length,0);
        fail=false;
        queue.enqueue([second]);
        queue.start();
        await turn();
        assert.equal(dispatches,1);
        assert.equal(queue.list()[0].presetId,second.id);
        return;
      }
      const [job]=queue.enqueue([first]);
      fail=true;
      if(failure==='cancel'){
        assert.throws(()=>queue.cancel(job.id),/Simulated/);
        assert.equal(queue.list()[0].status,'queued');
        fail=false;
        queue.cancel(job.id);
        queue.start();
        await turn();
        assert.equal(dispatches,0);
        return;
      }
      queue.start();
      await turn();
      const expected=failure==='dispatch'?'queued':'running';
      assert.equal(queue.list()[0].status,expected);
      assert.equal(store.get<Array<{status:string}>>('activation-queue')?.[0].status,expected);
      assert.throws(()=>queue.enqueue([second]),/pausada/);
      assert.equal(dispatches,failure==='dispatch'?0:1);
      fail=false;
      recovered=new ActivationQueue(store,async(_preset,id)=>{
        assert.equal(id,job.id);
        if(executedId!==id)dispatches++;
        return result(id);
      });
      recovered.start();
      await turn();
      assert.equal(recovered.list()[0].status,'completed');
      assert.equal(dispatches,1);
    }finally{
      queue.stop();
      recovered?.stop();
      store.close();
    }
  });
}

test('activation requests return before Binance finishes and execute sequentially with no duplicate pending preset',async()=>{
  const store=new Store(':memory:');let release!:(bot:Bot)=>void;const runs:string[]=[];
  const queue=new ActivationQueue(store,async(p,id)=>{runs.push(p.id);if(runs.length===1)return new Promise<Bot>(resolve=>{release=resolve;});return result(id);});
  try{
    queue.start();const first=preset(),second=preset('ETHUSDT');const jobs=queue.enqueue([first,second]);await turn();
    assert.deepEqual(runs,[first.id]);assert.deepEqual(queue.list().map(j=>j.status),['running','queued']);
    assert.equal(queue.enqueue([first])[0].id,jobs[0].id);assert.equal(queue.list().length,2);
    release(result(jobs[0].id));await turn();assert.deepEqual(runs,[first.id,second.id]);assert.ok(queue.list().every(j=>j.status==='completed'));
  }finally{queue.stop();store.close();}
});

test('canceling a waiting activation never invokes its order callback',async()=>{
  const store=new Store(':memory:');const runs:string[]=[];const queue=new ActivationQueue(store,async(p,id)=>{runs.push(p.id);return result(id);});
  try{const p=preset(),job=queue.enqueue([p])[0];queue.cancel(job.id);queue.start();await turn();assert.deepEqual(runs,[]);assert.equal(queue.list()[0].status,'cancelled');}
  finally{queue.stop();store.close();}
});

test('a failed activation is visible and does not block subsequent robots',async()=>{
  const store=new Store(':memory:');let runs=0;const queue=new ActivationQueue(store,async(_p,id)=>{if(++runs===1)throw new Error('Sin conexión');return result(id);});
  try{queue.enqueue([preset(),preset('ETHUSDT')]);queue.start();await turn();assert.equal(queue.list()[0].error,'Sin conexión');assert.deepEqual(queue.list().map(j=>j.status),['failed','completed']);}
  finally{queue.stop();store.close();}
});

test('queued configuration is captured and survives service restart',async()=>{
  const store=new Store(':memory:');const p=preset();const original=new ActivationQueue(store,async()=>assert.fail('not started'));
  original.enqueue([p]);p.config.capital=999;
  let captured=0;const recovered=new ActivationQueue(store,async(snapshot,id)=>{captured=snapshot.config.capital;return result(id);});
  try{recovered.start();await turn();assert.equal(captured,50);assert.equal(recovered.list()[0].status,'completed');}
  finally{recovered.stop();store.close();}
});

test('interrupted activation keeps its original request ID to reconcile existing execution',async()=>{
  const store=new Store(':memory:');const p=preset(),id=randomUUID();store.set('activation-queue',[{id,presetId:p.id,symbol:p.config.symbol,environment:p.environment,status:'running',createdAt:new Date().toISOString(),preset:p}]);
  let recoveredId='';const queue=new ActivationQueue(store,async(_p,requestId)=>{recoveredId=requestId;return result(requestId,'ERROR');});
  try{queue.start();await turn();assert.equal(recoveredId,id);assert.equal(queue.list()[0].status,'failed');}
  finally{queue.stop();store.close();}
});

test('transient pre-send failures remain queued while other robots continue and can be canceled',async()=>{
 const store=new Store(':memory:');let runs=0;const queue=new ActivationQueue(store,async(_p,id)=>{if(++runs===1)throw new BinanceError(-1001);return result(id);});
 try{queue.enqueue([preset(),preset('ETHUSDT')]);queue.start();await turn();const jobs=queue.list();assert.deepEqual(jobs.map(j=>j.status),['queued','completed']);assert.equal(jobs[0].retryCount,1);assert.ok(jobs[0].retryAt);queue.cancel(jobs[0].id);assert.equal(queue.list()[0].status,'cancelled');}finally{queue.stop();store.close();}
});

test('a transient failure after persisted BUY intent is never retried by the activation queue',async()=>{
 const store=new Store(':memory:');let runs=0;const queue=new ActivationQueue(store,async(p,id)=>{runs++;store.save({id,presetId:p.id,environment:'demo',config:p.config,status:'ERROR',entrySubmitted:true,exitSubmitted:false,tradingDisabled:false,capitalReserved:'50',entryClientId:'buy',exitClientId:'sell',createdAt:p.createdAt,updatedAt:p.createdAt});throw new BinanceError(-1001,true);});
 try{queue.enqueue([preset()]);queue.start();await turn();assert.equal(runs,1);assert.equal(queue.list()[0].status,'failed');assert.equal(queue.list()[0].retryAt,undefined);}finally{queue.stop();store.close();}
});

test('scheduled activations register while an immediate activation is still waiting',async()=>{
 const store=new Store(':memory:');let release!:(bot:Bot)=>void;const runs:string[]=[];
 const queue=new ActivationQueue(store,async(p,id)=>{runs.push(p.config.symbol);if(!p.config.scheduledLocal)return new Promise<Bot>(resolve=>{release=resolve;});return result(id,'SCHEDULED');});
 try{
   queue.start();const immediate=preset(),scheduled=preset('ETHUSDT');scheduled.config.scheduledLocal='2030-01-15T10:29:50';
   const first=queue.enqueue([immediate])[0];await turn();assert.deepEqual(runs,['BTCUSDT']);
   queue.enqueue([scheduled]);await turn();assert.deepEqual(runs,['BTCUSDT','ETHUSDT']);assert.deepEqual(queue.list().map(j=>j.status),['running','completed']);
   release(result(first.id));await turn();assert.equal(queue.list()[0].status,'completed');
 }finally{queue.stop();store.close();}
});

test('queue defers work while draining and processes it after resume',async()=>{
  const lifecycle=new ServiceLifecycle();
  let release!:()=>void;
  const held=lifecycle.track(new Promise<void>(resolve=>{release=resolve;}));
  const draining=lifecycle.drain(()=>({paused:false}),5000);
  const store=new Store(':memory:'),runs:string[]=[];
  const queue=new ActivationQueue(store,async(_p,id)=>{runs.push(id);return result(id);},lifecycle);
  try{
    queue.start();
    const p=preset();const job=queue.enqueue([p])[0];
    await turn();
    assert.deepEqual(runs,[]);
    assert.equal(queue.list()[0].status,'queued');
    release();
    const ready=await draining;
    await held;
    assert.equal(ready.state,'readyToStop');
    queue.resume();
    await turn();
    assert.deepEqual(runs,[]);
    lifecycle.resume();
    queue.resume();
    await turn();
    assert.deepEqual(runs,[job.id]);
    assert.equal(queue.list()[0].status,'completed');
  }finally{release();queue.stop();store.close();}
});

test('expired scheduled activation fails before the callback can submit an order',async()=>{
 const store=new Store(':memory:');let runs=0;const queue=new ActivationQueue(store,async(_p,id)=>{runs++;return result(id);});
 try{const p=preset();p.config.scheduledLocal='2020-01-15T10:29:50';queue.enqueue([p]);queue.start();await turn();assert.equal(runs,0);assert.equal(queue.list()[0].status,'failed');assert.match(queue.list()[0].error!,/hora programada.*pasó/);}
 finally{queue.stop();store.close();}
});

test('activation events carry the exact activation id after a cancelled activation for the same preset',async()=>{
  const captured=captureDiagnostics();
  const store=new Store(':memory:');
  const calls=captureStoreEvents(store);
  const queue=new ActivationQueue(store,async(_p,id)=>result(id));
  try{
    const p=preset();
    const [a]=queue.enqueue([p]);
    queue.cancel(a.id);
    const [b]=queue.enqueue([p]);
    assert.notEqual(b.id,a.id);
    assert.deepEqual(calls.filter(c=>c.botId===p.id&&c.kind==='PRESET_ACTIVATION_QUEUED').map(c=>c.details.activationId),[a.id,b.id]);
    assert.deepEqual(calls.filter(c=>c.kind==='PRESET_QUEUED_ACTIVATION_CANCELLED').map(c=>c.details.activationId),[a.id]);
    queue.start();
    await turn();
    await turn();
    assert.deepEqual(calls.filter(c=>c.kind==='PRESET_QUEUED_ACTIVATION_COMPLETED').map(c=>c.details.activationId),[b.id]);
    const persisted=eventRows(store);
    assert.deepEqual([...persisted].reverse().filter(e=>e.kind==='PRESET_ACTIVATION_QUEUED').map(e=>e.activation_id),[a.id,b.id]);
    assert.equal(persisted.find(e=>e.kind==='PRESET_QUEUED_ACTIVATION_COMPLETED')?.activation_id,b.id);
    assert.equal(persisted.find(e=>e.kind==='PRESET_QUEUED_ACTIVATION_CANCELLED')?.activation_id,a.id);
    const diagQueued=robotEvents(captured.logs,'PRESET_ACTIVATION_QUEUED').filter(log=>log.details.botId===p.id);
    assert.deepEqual(diagQueued.map(log=>log.details.activationId),[a.id,b.id]);
    assert.deepEqual(robotEvents(captured.logs,'PRESET_QUEUED_ACTIVATION_COMPLETED').map(log=>log.details.activationId),[b.id]);
    assert.deepEqual(robotEvents(captured.logs,'PRESET_QUEUED_ACTIVATION_CANCELLED').map(log=>log.details.activationId),[a.id]);
  }finally{captured.restore();queue.stop();store.close();}
});

test('activation events keep the job id on retry scheduling, failure and deadline expiry',async()=>{
  const store=new Store(':memory:');
  let attempts=0;
  const queue=new ActivationQueue(store,async(p,id)=>{
    if(p.config.symbol==='BTCUSDT'){attempts++;if(attempts===1)throw new BinanceError(-1001);}
    if(p.config.symbol==='ETHUSDT')throw new Error('Sin conexión');
    return result(id);
  });
  try{
    const [retryJob]=queue.enqueue([preset('BTCUSDT')]);
    const [failedJob]=queue.enqueue([preset('ETHUSDT')]);
    queue.start();
    await turn();
    await turn();
    assert.equal(queue.list().find(job=>job.id===retryJob.id)?.status,'queued');
    assert.equal(queue.list().find(job=>job.id===retryJob.id)?.retryCount,1);
    assert.equal(queue.list().find(job=>job.id===failedJob.id)?.status,'failed');
    const retried=store.db.prepare("SELECT activation_id FROM events WHERE kind='PRESET_ACTIVATION_RETRY_SCHEDULED'").get() as {activation_id:string};
    assert.equal(retried.activation_id,retryJob.id);
    const failed=store.db.prepare("SELECT activation_id FROM events WHERE kind='PRESET_QUEUED_ACTIVATION_FAILED'").get() as {activation_id:string};
    assert.equal(failed.activation_id,failedJob.id);
  }finally{queue.stop();store.close();}

  const expiryStore=new Store(':memory:');
  const expiryQueue=new ActivationQueue(expiryStore,async()=>assert.fail('expired activation must not run'));
  try{
    const [job]=expiryQueue.enqueue([preset()],new Date(Date.now()+60).toISOString());
    await delay(80);
    expiryQueue.start();
    await turn();
    assert.equal(expiryQueue.list()[0].status,'expired');
    const expired=expiryStore.db.prepare("SELECT activation_id FROM events WHERE kind='PRESET_RETRY_DEADLINE_EXPIRED'").get() as {activation_id:string};
    assert.equal(expired.activation_id,job.id);
  }finally{expiryQueue.stop();expiryStore.close();}
});

test('a receipt write failure rolls back queue and events together without a confirmed diagnostic',()=>{
  const captured=captureDiagnostics();
  const store=new Store(':memory:');
  const queue=new ActivationQueue(store,async(_p,id)=>result(id));
  try{
    const p=preset(),activationId=randomUUID();
    assert.throws(()=>queue.enqueue([p],undefined,undefined,{
      ids:new Map([[p.id,activationId]]),reservation:'op-fail',
      write:()=>{throw new Error('Simulated receipt error');},
    }),/Simulated receipt error/);
    assert.deepEqual(queue.list(),[]);
    assert.equal(store.get('activation-queue'),undefined);
    assert.equal(store.events().length,0);
    assert.deepEqual(robotEvents(captured.logs,'PRESET_ACTIVATION_QUEUED'),[]);
    queue.reserve('op-fail',1);
    queue.release('op-fail');
    const [accepted]=queue.enqueue([p]);
    assert.notEqual(accepted.id,activationId);
    assert.deepEqual(robotEvents(captured.logs,'PRESET_ACTIVATION_QUEUED').map(log=>log.details.activationId),[accepted.id]);
  }finally{captured.restore();queue.stop();store.close();}
});

test('a receipt keeps identifying its activation after 51 finished jobs rotate the brief queue',async()=>{
  const store=new Store(':memory:');
  const queue=new ActivationQueue(store,async(_p,id)=>result(id));
  const operations=new ActivationOperations(store,queue);
  try{
    const p=preset(),operationId=randomUUID();
    const receipt=operations.begin(operationId,{ids:[p.id]},undefined,[p]);
    const row=receipt.rows[0];
    const [job]=queue.enqueue([p],undefined,undefined,{
      ids:new Map([[p.id,row.activationId]]),reservation:operationId,
      write:accepted=>operations.write(operationId,accepted.map(item=>({...row,activationId:item.id,state:'queued' as const}))),
    });
    assert.equal(job.id,row.activationId);
    operations.finish(operationId);
    queue.start();
    await turn();
    assert.equal(queue.list().find(item=>item.id===job.id)?.status,'completed');
    assert.equal(operations.get(operationId)?.rows[0].activationId,row.activationId);

    const others=Array.from({length:51},(_item,index)=>preset(`SYM${index}USDT`));
    queue.enqueue(others);
    for(let i=0;i<300&&queue.list().some(item=>item.status==='queued'||item.status==='running');i++)await turn();
    assert.equal(queue.list().length,50);
    assert.equal(queue.list().some(item=>item.id===row.activationId),false,'the brief job leaves the retained queue');
    const view=operations.get(operationId)!;
    assert.equal(view.rows[0].presetId,p.id);
    assert.equal(view.rows[0].activationId,row.activationId);
    assert.equal(view.rows[0].state,'queued');
    assert.equal(view.jobs.some(item=>item.id===row.activationId),false);
    assert.equal(operations.replay(operationId,{ids:[p.id]})?.rows[0].activationId,row.activationId);
    const queued=store.db.prepare("SELECT activation_id FROM events WHERE kind='PRESET_ACTIVATION_QUEUED' AND bot_id=?").get(p.id) as {activation_id:string};
    assert.equal(queued.activation_id,row.activationId,'the persisted queued identifier does not change after rotation');
    const completed=store.db.prepare("SELECT activation_id FROM events WHERE kind='PRESET_QUEUED_ACTIVATION_COMPLETED' AND bot_id=?").get(p.id) as {activation_id:string};
    assert.equal(completed.activation_id,row.activationId);
  }finally{queue.stop();store.close();}
});

test('legacy event rows gain activation_id without losing their history',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'spot-events-legacy-'));
  const path=join(directory,'legacy.sqlite');
  const legacy=new DatabaseSync(path);
  legacy.exec(`CREATE TABLE events(id INTEGER PRIMARY KEY,bot_id TEXT,kind TEXT NOT NULL,created_at TEXT NOT NULL,received_at TEXT);INSERT INTO events VALUES(1,'preset-1','PRESET_ACTIVATION_QUEUED','2026-01-01T00:00:00.000Z',NULL);`);
  legacy.close();
  const store=new Store(path);
  try{
    const rows=eventRows(store);
    assert.equal(rows[0].kind,'PRESET_ACTIVATION_QUEUED');
    assert.equal(rows[0].activation_id,null,'legacy rows stay unclassified');
    store.event('preset-1','PRESET_QUEUED_ACTIVATION_COMPLETED',{activationId:'act-legacy-1'});
    const updated=eventRows(store);
    assert.equal(updated[0].kind,'PRESET_QUEUED_ACTIVATION_COMPLETED');
    assert.equal(updated[0].activation_id,'act-legacy-1');
    assert.equal(updated[1].activation_id,null);
  }finally{store.close();await rm(directory,{recursive:true,force:true});}
});
