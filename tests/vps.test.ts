import test from 'node:test';
import assert from 'node:assert/strict';
import { loginThrottle, markVpsLivePolicyPending, parseLiveApproval } from '../server/vps';
import { Store } from '../server/store';
import { applyInstallationLimits, readTradingPolicy, updateTradingPolicy } from '../server/trading-policy';
import { entriesPaused, entryPauseState, policyConfirmationState, resumeEntries, setEntryPause } from '../server/entry-pause';
import { ProductionStartupGate } from '../server/production-config';
import { BacktestWorkQueue } from '../server/backtest-work';

const origin='https://panel.example.test';
const live={origin,allowReal:true,maxOrderUsdt:10,maxExposureUsdt:20};

test('VPS restricts approval to the installed origin and explicit coherent limits',()=>{
  assert.deepEqual(parseLiveApproval(live,origin),live);
  for(const patch of [{origin:origin+'.invalid'},{allowReal:false},{maxOrderUsdt:0},{maxOrderUsdt:'10'},{maxExposureUsdt:9},{maxExposureUsdt:Infinity},{extra:true}]){
    assert.throws(()=>parseLiveApproval({...live,...patch},origin));
  }
});

test('VPS installation limits survive passkey approval and do not affect another store',()=>{
  const store=new Store(':memory:');
  const local=new Store(':memory:');
  try{
    applyInstallationLimits(store,live);
    assert.equal(readTradingPolicy(store).maxOrderUsdt,10);
    assert.equal(readTradingPolicy(store).maxExposureUsdt,20);
    assert.throws(()=>updateTradingPolicy(store,{maxOrderUsdt:11,maxExposureUsdt:20},{confirmedByPasskey:true}),{code:'INSTALLATION_LIMIT'});
    updateTradingPolicy(store,{maxOrderUsdt:5,maxExposureUsdt:15});
    assert.equal(readTradingPolicy(store).maxExposureUsdt,15);
    assert.ok(readTradingPolicy(local).maxOrderUsdt>10);
  }finally{store.close();local.close();}
});

test('a successful startup check preserves a manual pause',async()=>{
  const store=new Store(':memory:');
  try{
    const pause=setEntryPause(store,true,{by:'owner',reason:'Detenido'});
    const resume=()=>assert.fail('manual pause must remain in force');
    const gate=new ProductionStartupGate({store,runtime:{resumeAdmissions:resume},activationQueue:{resume},
      evaluate:()=>({ok:true,checks:[],failures:0,checkedAt:new Date().toISOString(),lockedUntilReady:true})});
    await gate.start();
    assert.deepEqual(entryPauseState(store),pause);
  }finally{store.close();}
});

test('policy confirmation pending is independent from manual pause and installation block',async()=>{
  const store=new Store(':memory:');
  try{
    // Perfil nuevo: la política aprobada aún no está confirmada en este perfil.
    assert.equal(markVpsLivePolicyPending(store,'v1'),true);
    assert.equal(markVpsLivePolicyPending(store,'v1'),false,'misma versión no vuelve a abrir la confirmación');
    assert.equal(policyConfirmationState(store)?.pending,true);
    assert.equal(entriesPaused(store),true);
    assert.equal(entryPauseState(store).paused,false,'la política pendiente no es una pausa manual');

    // Un chequeo de instalación correcto no confirma la política.
    let resumeCalls=0;
    const gate=new ProductionStartupGate({store,runtime:{resumeAdmissions:()=>resumeCalls++},activationQueue:{resume:()=>resumeCalls++},
      evaluate:()=>({ok:true,checks:[],failures:0,checkedAt:new Date().toISOString(),lockedUntilReady:true})});
    await gate.start();
    assert.equal(entriesPaused(store),true,'policy pending sobrevive al chequeo correcto');
    assert.equal(resumeCalls,0);

    // Reanudar confirma la política y levanta la pausa manual, pero el
    // bloqueo de instalación (compuerta fallida) permanece.
    setEntryPause(store,true,{by:'owner',reason:'Pausa del propietario'});
    const after=resumeEntries(store,{by:'owner'});
    assert.equal(after.admitted,true);
    assert.equal(entryPauseState(store).paused,false);
    assert.equal(policyConfirmationState(store)?.pending,false);
  }finally{store.close();}
});

test('remote Google attempts have independent bounded windows',()=>{
  let now=0;
  const allow=loginThrottle(()=>now);
  for(let i=0;i<20;i++)assert.ok(allow('one'));
  assert.equal(allow('one'),false);
  assert.ok(allow('two'));
  now=60_000;
  assert.ok(allow('one'));
});

test('a queued profile can cancel while another profile uses the global simulation slot',async()=>{
  const queue=new BacktestWorkQueue(6);
  const release=await queue.acquire();
  const cancel=new AbortController();
  const pending=queue.acquire(cancel.signal);
  assert.equal(queue.queuedCount,1);
  cancel.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(queue.queuedCount,0);
  assert.equal(queue.activeCount,1);
  release();
  await queue.run(undefined,async()=>assert.equal(queue.activeCount,1));
  assert.equal(queue.activeCount,0);
  queue.stop();
});
