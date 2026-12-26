import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizationPlan, OptimizationJobs, rankOptimizationCandidates, runOptimization } from '../server/backtest-optimization';
import { DEFAULT_OPTIMIZATION_PERCENTAGES, DEFAULT_ACTIVATION_PERCENTAGES, defaultOptimizationValues, parseOptimizationValues, availableOptimizationFields, type OptimizationCandidate, type OptimizationRequest } from '../shared/backtest-optimization';

const config:OptimizationRequest['config']={symbol:'OPTIMIZERUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const base:OptimizationRequest={config,dateFrom:'2026-10-05',dateTo:'2026-10-06',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{entryTrailingPercent:[.5,1],exitPercent:[1,2]},exitModes:['trailing','stop'],costPerSidePercent:0,validationPercent:30,minCompletedTrades:1,criterion:'profit'};
const history=(prices=[100,99,100,104,103,101,100,100],onRead?:()=>void):typeof fetch=>async input=>{
  onRead?.();const query=new URL(String(input)).searchParams,start=Number(query.get('startTime'));
  return Response.json(prices.map((price,index)=>[start+index*1000,String(price),String(price),String(price),String(price),'1',start+index*1000+999]));
};

test('manual values accept Spanish decimals, deduplicate and reject invalid values',()=>{
  assert.deepEqual(parseOptimizationValues('0,5; 1; 0.5','entryTrailingPercent'),[.5,1]);
  for(const value of ['1;', ' ', 'bad','0','Infinity'])assert.throws(()=>parseOptimizationValues(value,'entryTrailingPercent'));
  assert.throws(()=>parseOptimizationValues('1; 1.5','loopMaxBuys'),/enteros/);
  assert.deepEqual(parseOptimizationValues('0; 2,5','loopBuyWaitMinutes'),[0,2.5]);
  assert.deepEqual(parseOptimizationValues('3; -3; 4,5','loopActivationDropPercent'),[-3,-4.5]);
});

test('defaults cover BUY/SELL 0.1 to 1 and activation 0 to 1, including no activation',()=>{
  const percentConfig={...config,activationMode:'percent' as const,activationValue:.1};
  const values=defaultOptimizationValues(percentConfig);
  const variations={entryTrailingPercent:parseOptimizationValues(values.entryTrailingPercent!,'entryTrailingPercent'),exitPercent:parseOptimizationValues(values.exitPercent!,'exitPercent'),activationValue:parseOptimizationValues(values.activationValue!,'activationValue')};
  assert.deepEqual(DEFAULT_OPTIMIZATION_PERCENTAGES,[.1,.2,.3,.4,.5,.6,.7,.8,.9,1]);
  assert.deepEqual(variations.entryTrailingPercent,DEFAULT_OPTIMIZATION_PERCENTAGES);assert.deepEqual(variations.exitPercent,DEFAULT_OPTIMIZATION_PERCENTAGES);assert.deepEqual(variations.activationValue,DEFAULT_ACTIVATION_PERCENTAGES);
  const plan=optimizationPlan({...base,config:percentConfig,variations});assert.equal(plan.configs.length,2200);
  assert.equal(new Set(plan.configs.map(candidate=>`${candidate.entryTrailingPercent}|${candidate.exitPercent}|${candidate.activationValue}|${candidate.exitMode}`)).size,2200);
  assert.equal(plan.configs.filter(c=>c.activationMode==='none').length,200);
  assert.ok(plan.configs.filter(c=>c.activationValue>0).every(candidate=>candidate.activationMode==='percent'));
  assert.equal(defaultOptimizationValues({...config,activationMode:'price',activationValue:100}).activationValue,'100','Exact prices must not be replaced with percentages');
  assert.equal(defaultOptimizationValues({...config,loop:true}).activationValue,undefined);
});

test('zero activation combines entry without activation with all other percentages and BUY/SELL values',()=>{
  assert.deepEqual(parseOptimizationValues('0; 0.1; 0.2','activationValue'),[0,.1,.2]);
  for(const variations of [
    {activationValue:[0,.5,1],entryTrailingPercent:[.5,1],exitPercent:[1,2]},
    {entryTrailingPercent:[.5,1],exitPercent:[1,2],activationValue:[0,.5,1]}
  ]){
    const plan=optimizationPlan({...base,config:{...config,activationMode:'percent',activationValue:.1},variations});
    assert.equal(plan.configs.length,24);
    const without=plan.configs.filter(candidate=>candidate.activationValue===0);assert.equal(without.length,8);assert.ok(without.every(candidate=>candidate.activationMode==='none'));
    assert.ok(plan.configs.filter(candidate=>candidate.activationValue>0).every(candidate=>candidate.activationMode==='percent'));
  }
  const extended=optimizationPlan({...base,config:{...config,activationMode:'percent',activationValue:.1},variations:{entryTrailingPercent:DEFAULT_OPTIMIZATION_PERCENTAGES,exitPercent:DEFAULT_OPTIMIZATION_PERCENTAGES,activationValue:[0,...DEFAULT_OPTIMIZATION_PERCENTAGES]}});
  assert.equal(extended.configs.length,2200);
});

test('zero activation uses the non-activated simulation, while positive activation still waits',async()=>{
  const plan=optimizationPlan({...base,config:{...config,symbol:'ZEROACTUSDT',activationMode:'percent',activationValue:.1},variations:{activationValue:[0,.5]},exitModes:['trailing']});
  const result=await runOptimization(plan,new AbortController().signal,()=>{},history());
  const noActivation=result.candidates.find(candidate=>candidate.config.activationMode==='none')!;
  const activated=result.candidates.find(candidate=>candidate.config.activationMode==='percent')!;
  assert.equal(noActivation.training.completedTrades,1);assert.equal(noActivation.config.activationValue,0);assert.equal(activated.training.completedTrades,0);assert.equal(activated.training.openTrades,0);
});

test('grid produces the Cartesian combinations and loop attempt values convert minutes to seconds',()=>{
  const plan=optimizationPlan(base);assert.equal(plan.configs.length,8);
  assert.equal(new Set(plan.configs.map(c=>`${c.entryTrailingPercent}:${c.exitMode}:${c.exitPercent}`)).size,8);
  assert.deepEqual(plan.trainingDates,['2026-10-05']);assert.deepEqual(plan.validationDates,['2026-10-06']);
  const loop=optimizationPlan({...base,config:{...config,loop:true,loopEntryTimeoutSeconds:120,loopActivationDropPercent:-3},variations:{loopEntryTimeoutSeconds:[.5,2],loopBuyWaitMinutes:[0,5]},exitModes:['trailing']});
  assert.deepEqual(loop.configs.map(c=>c.loopEntryTimeoutSeconds),[30,30,120,120]);
  assert.equal(availableOptimizationFields(config).includes('loopBuyWaitMinutes'),false);
  assert.throws(()=>optimizationPlan({...base,variations:{loopBuyWaitMinutes:[0,5]}}),/habilita primero/);
  assert.throws(()=>optimizationPlan({...base,variations:{unknown:[1,2]}}),/No se puede variar/);
});

test('excessive workloads, invalid dates and one-combination searches fail before history is fetched',()=>{
  assert.throws(()=>optimizationPlan({...base,variations:{},exitModes:['trailing']}),/al menos dos/);
  const twenty=Array.from({length:20},(_,index)=>index+1);
  assert.throws(()=>optimizationPlan({...base,config:{...config,activationMode:'percent',activationValue:.1},variations:{entryTrailingPercent:twenty,exitPercent:twenty,activationValue:twenty}}),/5000/);
  assert.throws(()=>optimizationPlan({...base,dateFrom:'2026-01-01',dateTo:'2026-10-01',endTime:'22:30:00'}),/Solo informe .md/);
  assert.throws(()=>optimizationPlan({...base,dateFrom:'2026-02-30'}),/Fecha inicial inválida/);
  assert.throws(()=>optimizationPlan({...base,startTime:'10:30:08',endTime:'10:30:00'}),/posterior/);
});

test('history is fetched once per day for all configurations and training/validation remain separate',async()=>{
  let reads=0,progress=0;const plan=optimizationPlan(base);
  const result=await runOptimization(plan,new AbortController().signal,completed=>{progress=completed;},history(undefined,()=>{reads++;}));
  assert.equal(reads,2);assert.equal(progress,16);assert.equal(result.candidates.length,8);
  assert.equal(result.request.config.capital,100);assert.equal(result.trainingDates.length,1);assert.equal(result.validationDates.length,1);
  assert.ok(result.eligible>0);assert.deepEqual(result.missingDates,[]);
  for(const candidate of result.candidates){assert.equal(candidate.training.days,1);assert.equal(candidate.validation?.days,1);}
  const eligible=result.candidates.filter(candidate=>candidate.eligible);
  for(let index=1;index<eligible.length;index++)assert.ok(eligible[index-1].training.averageDailyNetPercent>=eligible[index].training.averageDailyNetPercent);
});

test('estimated costs reduce returns, change winners to losers and include open-position liquidation',async()=>{
  const input={...base,config:{...config,symbol:'COSTOPTUSDT'},variations:{exitPercent:[1,2]},exitModes:['trailing'] as const};
  const result=await runOptimization(optimizationPlan({...input,exitModes:[...input.exitModes],costPerSidePercent:2}),new AbortController().signal,()=>{},history());
  const candidate=result.candidates.find(c=>c.config.exitPercent===1)!;
  assert.equal(candidate.training.completedTrades,1);assert.equal(candidate.training.winRate,0);
  assert.ok(Math.abs(candidate.training.netPnlPercent-((1.01*.98/1.02-1)*100))<1e-8);
  const open=await runOptimization(optimizationPlan({...base,config:{...config,symbol:'OPENOPTUSDT'},variations:{entryTrailingPercent:[.5,1]},exitModes:['stop'],costPerSidePercent:.1}),new AbortController().signal,()=>{},history());
  assert.equal(open.candidates[0].training.openTrades,1);assert.ok(open.candidates[0].training.netPnlPercent<0);assert.equal(open.eligible,0);
});

test('positive-only report uses the full net period, includes open marks, and leaves the default unfiltered',async()=>{
  const input={...base,minCompletedTrades:0,variations:{entryTrailingPercent:[.5,1]},exitModes:['trailing','stop']};
  const all=await runOptimization(optimizationPlan(input),new AbortController().signal,()=>{},history());
  assert.equal(all.candidates.length,4);assert.equal(all.request.positiveOnly,false);
  const positive=await runOptimization(optimizationPlan({...input,positiveOnly:true,costPerSidePercent:.1}),new AbortController().signal,()=>{},history());
  assert.equal(positive.combinations,4);assert.equal(positive.candidates.length,2);assert.ok(positive.candidates.every(c=>c.config.exitMode==='trailing'));
  const zero=await runOptimization(optimizationPlan({...input,positiveOnly:true,exitModes:['stop']}),new AbortController().signal,()=>{},history());
  assert.equal(zero.candidates.length,0,'Zero totals must be excluded');
  const negative=await runOptimization(optimizationPlan({...input,positiveOnly:true,costPerSidePercent:2}),new AbortController().signal,()=>{},history());
  assert.equal(negative.candidates.length,0,'Costs can turn a gross gain into an excluded net loss');
  let day=0;
  const gainLater=await runOptimization(optimizationPlan({...input,positiveOnly:true}),new AbortController().signal,()=>{},async(input,init)=>history(++day===1?[100,99,100,104,103,99,99,99]:[100,99,100,106,105,104,100,100])(input,init));
  assert.equal(gainLater.candidates.length,2);assert.ok(gainLater.candidates.every(c=>c.training.netPnlPercent<0&&c.validation!.netPnlPercent>0));
  const openGain=await runOptimization(optimizationPlan({...input,positiveOnly:true,exitModes:['stop']}),new AbortController().signal,()=>{},history([100,99,100,104,103,102,102,102]));
  assert.equal(openGain.candidates.length,2);assert.ok(openGain.candidates.every(c=>c.training.openTrades===1&&c.training.completedTrades===0));
});

test('ranking uses selection results without a minimum-closed-trades priority',()=>{
  const metrics={days:1,daysWithData:1,completedTrades:1,openTrades:0,netPnlPercent:0,averageDailyNetPercent:0,closedNetPnlPercent:0,winRate:50,worstDayPercent:0,worstTradeDrawdownPercent:-2};
  const a:OptimizationCandidate={id:1,config,eligible:true,training:{...metrics,averageDailyNetPercent:2},validation:{...metrics,netPnlPercent:-50}};
  const b:OptimizationCandidate={id:2,config,eligible:true,training:{...metrics,averageDailyNetPercent:1,worstTradeDrawdownPercent:-1,winRate:90},validation:{...metrics,netPnlPercent:500}};
  const insufficient:OptimizationCandidate={id:3,config,eligible:false,training:{...metrics,averageDailyNetPercent:100,completedTrades:0}};
  assert.deepEqual(rankOptimizationCandidates([b,insufficient,a],'profit').map(c=>c.id),[3,1,2]);
  assert.deepEqual(rankOptimizationCandidates([b,insufficient,a],'drawdown').map(c=>c.id),[2,3,1]);
  assert.deepEqual(rankOptimizationCandidates([b,insufficient,a],'win-rate').map(c=>c.id),[2,3,1]);
});

test('a range with no complete one-second day does not produce a ranking',async()=>{
  for(const prices of [[],[100,99,100]]){
    const plan=optimizationPlan({...base,config:{...config,symbol:`MISSING${prices.length}USDT`}});
    await assert.rejects(runOptimization(plan,new AbortController().signal,()=>{},history(prices)),/ningún día con historial completo/);
  }
});

test('cancellation between combinations interrupts work and yields to the event loop',async()=>{
  const controller=new AbortController(),plan=optimizationPlan({...base,config:{...config,symbol:'CANCELOPTUSDT'}});let progress=0;
  await assert.rejects(runOptimization(plan,controller.signal,completed=>{progress=completed;if(completed===1)setImmediate(()=>controller.abort());},history()),/abort/i);
  assert.equal(progress,1);
});

test('canceling a running download aborts it and queued searches can be canceled without downloading',async()=>{
  let reads=0,aborted=false;
  const fetcher:typeof fetch=async(_input,init)=>{reads++;return new Promise((_,reject)=>{init?.signal?.addEventListener('abort',()=>{aborted=true;reject(new DOMException('aborted','AbortError'));},{once:true});});};
  const jobs=new OptimizationJobs(fetcher);
  const first=jobs.create({...base,config:{...config,symbol:'JOBCANCELUSDT'}});
  const queued=jobs.create({...base,config:{...config,symbol:'QUEUEDOPTUSDT'}});
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(first.status,'running');assert.equal(queued.status,'queued');
  assert.equal(jobs.cancel(queued.id).status,'cancelled');assert.equal(reads,1);
  assert.equal(jobs.cancel(first.id).status,'cancelled');
  await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(aborted,true);assert.equal(reads,1);assert.equal(jobs.get(first.id).result,undefined);
  assert.throws(()=>jobs.get('missing'),/reiniciarse/);jobs.stop();
});

test('job failures are visible and do not prevent the next queued search from completing',async()=>{
  const jobs=new OptimizationJobs(async(input,init)=>{if(String(input).includes('FAILEDOPTUSDT'))throw new Error('fixture disconnected');return history()(input,init);});
  const failed=jobs.create({...base,config:{...config,symbol:'FAILEDOPTUSDT'}});
  const next=jobs.create({...base,config:{...config,symbol:'NEXTOPTUSDT'}});
  for(let turn=0;turn<1000&&['queued','running'].includes(jobs.get(next.id).status);turn++)await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(jobs.get(failed.id).status,'failed');assert.match(jobs.get(failed.id).error!,/historial público/);
  assert.equal(jobs.get(next.id).status,'completed');assert.equal(jobs.get(next.id).result?.combinations,8);jobs.stop();
});
