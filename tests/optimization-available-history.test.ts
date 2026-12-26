import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import { optimizationAnalysisGuide, optimizationExportBasename, optimizationResultsCsv } from '../shared/optimization-export';
import { emptyOptimizationFilters } from '../shared/optimization-results';
import type { OptimizationRequest } from '../shared/backtest-optimization';

const request:OptimizationRequest={config:{symbol:'AVAILABLEUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},dateFrom:'2026-09-14',dateTo:'2026-09-18',startTime:'10:30:00',endTime:'10:30:08',includeWeekends:false,variations:{exitPercent:[1,2]},exitModes:['trailing'],costPerSidePercent:.1,validationPercent:30,minCompletedTrades:0,criterion:'profit'};
const history=(missing:string[],partial:string[]=[],reads?:string[]):typeof fetch=>async input=>{
  const start=Number(new URL(String(input)).searchParams.get('startTime')),day=new Date(start).toISOString().slice(0,10);reads?.push(day);
  const prices=missing.includes(day)?[]:partial.includes(day)?[100,99,100]:[100,99,100,104,103,101,100,100];
  return Response.json(prices.map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));
};
const run=(r:OptimizationRequest,f:typeof fetch)=>runOptimization(optimizationPlan(r),new AbortController().signal,()=>{},f);
test('leading unavailable days shift the effective start and split; metrics equal a run starting when data exists',async()=>{
  const reads:string[]=[];
  const actual=await run(request,history(['2026-09-14','2026-09-15'],[],reads));
  const reference=await run({...request,dateFrom:'2026-09-16'},history([]));
  assert.deepEqual(reads,['2026-09-14','2026-09-15','2026-09-16','2026-09-17','2026-09-18']);
  assert.deepEqual(actual.candidates,reference.candidates);
  assert.deepEqual(actual.trainingDates,['2026-09-16','2026-09-17']);assert.deepEqual(actual.validationDates,['2026-09-18']);
  assert.deepEqual(actual.missingDates,['2026-09-14','2026-09-15']);assert.equal(actual.effectiveDateFrom,'2026-09-16');assert.equal(actual.effectiveDateTo,'2026-09-18');
  assert.equal(actual.request.dateFrom,'2026-09-14','Requested period must remain available for interpreting the report');
  const csv=optimizationResultsCsv(actual,actual.candidates).trim().split(/\r?\n/),headers=csv[0].split(';');
  assert.equal(csv[1].split(';')[headers.indexOf('desde')],'2026-09-16');assert.equal(csv[1].split(';')[headers.indexOf('hasta')],'2026-09-18');
  assert.ok(optimizationExportBasename(actual).includes('2026-09-16_a_2026-09-18'));
  const guide=optimizationAnalysisGuide(actual,actual.candidates,{filters:emptyOptimizationFilters(),sort:{column:'rank',direction:1}});
  assert.match(guide,/Período seleccionado: 2026-09-14 a 2026-09-18/);assert.match(guide,/Período con datos analizados: 2026-09-16 a 2026-09-18/);assert.match(guide,/Días omitidos.*2026-09-14, 2026-09-15/);
});
test('incomplete middle and trailing days are skipped, never counted as zeros, and do not create an empty validation group',async()=>{
  const result=await run(request,history(['2026-09-18'],['2026-09-15']));
  assert.deepEqual(result.trainingDates,['2026-09-14','2026-09-16']);assert.deepEqual(result.validationDates,['2026-09-17']);
  for(const c of result.candidates){assert.equal(c.training.days,2);assert.equal(c.training.daysWithData,2);assert.equal(c.validation!.days,1);assert.equal(c.training.averageDailyNetPercent,c.training.netPnlPercent/2);}
  assert.equal(result.effectiveDateTo,'2026-09-17');
  const noCheck=await run(request,history(['2026-09-16','2026-09-17','2026-09-18']));
  assert.deepEqual(noCheck.validationDates,[]);assert.ok(noCheck.candidates.every(c=>c.validation===undefined));
  assert.equal(optimizationResultsCsv(noCheck,noCheck.candidates).includes('resultado_total_comprobacion'),false);
});
test('only the final day has data: a single-day file, training only, all previous dates explicitly omitted',async()=>{
  const result=await run(request,history(['2026-09-14','2026-09-15','2026-09-16','2026-09-17']));
  assert.equal(result.effectiveDateFrom,'2026-09-18');assert.equal(result.effectiveDateTo,'2026-09-18');
  assert.deepEqual(result.trainingDates,['2026-09-18']);assert.deepEqual(result.validationDates,[]);
  assert.equal(result.missingDates.length,4);assert.ok(optimizationExportBasename(result).includes('_2026-09-18_'));
});
test('all days unavailable are scanned before reporting no data; network errors remain errors instead of missing days',async()=>{
  const reads:string[]=[];
  await assert.rejects(run(request,history(['2026-09-14','2026-09-15','2026-09-16','2026-09-17','2026-09-18'],[],reads)),/ningún día con historial completo/);
  assert.equal(reads.length,5);
  let calls=0;await assert.rejects(run(request,async()=>{calls++;throw new Error('fixture offline');}),/conexión/);assert.equal(calls,1);
});
