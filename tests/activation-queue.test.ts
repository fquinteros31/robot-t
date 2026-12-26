import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ActivationQueue } from '../server/activation-queue';
import { Store } from '../server/store';
import { BinanceError } from '../server/binance';
import type { Bot, RobotPreset } from '../shared/types';

const preset=(symbol='BTCUSDT'):RobotPreset=>({id:randomUUID(),environment:'demo',sortOrder:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),config:{symbol,capitalMode:'amount',capital:50,reservePercent:2,entryTrailingPercent:2,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false}});
const result=(id:string,status:Bot['status']='ENTRY_PENDING')=>({id,status} as Bot);
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));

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

test('expired scheduled activation fails before the callback can submit an order',async()=>{
 const store=new Store(':memory:');let runs=0;const queue=new ActivationQueue(store,async(_p,id)=>{runs++;return result(id);});
 try{const p=preset();p.config.scheduledLocal='2020-01-15T10:29:50';queue.enqueue([p]);queue.start();await turn();assert.equal(runs,0);assert.equal(queue.list()[0].status,'failed');assert.match(queue.list()[0].error!,/hora programada.*pasó/);}
 finally{queue.stop();store.close();}
});
