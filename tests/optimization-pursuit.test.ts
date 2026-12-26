import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizationPlan, runOptimization } from '../server/backtest-optimization';
import { availableOptimizationFields, defaultOptimizationValues, optimizationFieldValue, type OptimizationRequest } from '../shared/backtest-optimization';
import { optimizationColumnValue, optimizationResultsView, emptyOptimizationFilters } from '../shared/optimization-results';
import { optimizationResultsCsv } from '../shared/optimization-export';

const config:OptimizationRequest['config']={symbol:'PURSUITOPTUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:9,activationMode:'price',activationValue:1000,exitMode:'stop',exitPercent:9,sellPercent:100,partialConfirmed:false,cancelDropPercent:3,pursuitOnly:true,pursuit:{entryTrailingPercent:1,exitPercent:1,exitMode:'trailing',activationMode:'percent',activationValue:0.2}};
const base:OptimizationRequest={config,dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:30:09',includeWeekends:false,variations:{cancelDropPercent:[2,3],pursuitEntryTrailingPercent:[0.5,1],pursuitExitPercent:[1,2],pursuitActivationValue:[0,0.2]},exitModes:['trailing','stop'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'};
test('only-pursuit search crosses drops, nested BUY, exit, activation and exit types without modifying primary fields',()=>{
 const plan=optimizationPlan(base);assert.equal(plan.configs.length,32);assert.equal(new Set(plan.configs.map(c=>`${c.cancelDropPercent}|${c.pursuit!.entryTrailingPercent}|${c.pursuit!.exitPercent}|${c.pursuit!.activationValue}|${c.pursuit!.exitMode}`)).size,32);
 for(const c of plan.configs){assert.equal(c.pursuitOnly,true);assert.equal(c.entryTrailingPercent,9);assert.equal(c.exitPercent,9);assert.equal(c.activationValue,1000);assert.equal(c.pursuit!.activationMode,c.pursuit!.activationValue===0?'none':'percent');}
 assert.equal(config.pursuit?.exitMode,'trailing');assert.equal(config.pursuit?.activationValue,0.2);
 const fields=availableOptimizationFields(config);assert.ok(fields.includes('cancelDropPercent'));assert.ok(fields.includes('pursuitEntryTrailingPercent'));assert.ok(fields.includes('pursuitExitPercent'));assert.equal(fields.includes('entryTrailingPercent'),false);assert.equal(fields.includes('exitPercent'),false);assert.equal(fields.includes('activationValue'),false);
 assert.throws(()=>optimizationPlan({...base,variations:{entryTrailingPercent:[1,2]}}),/No se puede variar/);
});
test('primary plus pursuit searches keep both sets of parameters independent',()=>{
 const plan=optimizationPlan({...base,config:{...config,pursuitOnly:undefined,activationMode:'none',activationValue:0},variations:{entryTrailingPercent:[0.2,0.4],pursuitEntryTrailingPercent:[0.5,1],pursuitExitPercent:[1,2]},exitModes:['stop']});
 assert.equal(plan.configs.length,8);assert.ok(plan.configs.every(c=>c.exitMode==='stop'&&c.pursuit?.exitMode==='trailing'));assert.equal(new Set(plan.configs.map(c=>c.entryTrailingPercent)).size,2);
 assert.equal(availableOptimizationFields({...config,pursuitOnly:undefined,pursuit:undefined}).includes('pursuitEntryTrailingPercent'),false);
 assert.equal(availableOptimizationFields({...config,pursuit:{...config.pursuit!,activationMode:'none'}}).includes('pursuitActivationValue'),false);
});
test('only-pursuit defaults vary actual pursuit fields and support values in display units',()=>{
 const defaults=defaultOptimizationValues(config);assert.equal(defaults.entryTrailingPercent,undefined);assert.equal(defaults.exitPercent,undefined);assert.equal(defaults.activationValue,undefined);assert.equal(defaults.cancelDropPercent,'1; 2; 3');assert.ok(defaults.pursuitEntryTrailingPercent?.includes('0.1; 0.2'));assert.ok(defaults.pursuitExitPercent?.includes('0.1; 0.2'));assert.ok(defaults.pursuitActivationValue?.startsWith('0; '));
 assert.equal(optimizationFieldValue(config,'pursuitEntryTrailingPercent'),1);assert.equal(optimizationFieldValue(config,'pursuitExitPercent'),1);
 assert.throws(()=>optimizationPlan({...base,variations:{cancelDropPercent:[0,3]}}),/Valores inválidos/);
});
test('simulation, sorting, filters and CSV use pursuit parameters and expose each drop',async()=>{
 const prices=[100,101,100,101,100,96,97,100,98];
 const history:typeof fetch=async input=>{const start=Number(new URL(String(input)).searchParams.get('startTime'));return Response.json(prices.map((p,i)=>[start+i*1000,String(p),String(p),String(p),String(p),'1',start+i*1000+999]));};
 const result=await runOptimization(optimizationPlan(base),new AbortController().signal,()=>{},history);assert.equal(result.candidates.length,32);assert.ok(result.candidates.some(c=>c.training.completedTrades>0));
 const candidate=result.candidates.find(c=>c.config.pursuit!.entryTrailingPercent===0.5&&c.config.pursuit!.exitMode==='trailing'&&c.config.pursuit!.activationValue===0)!;
 assert.equal(optimizationColumnValue(candidate,'buy',1),0.5);assert.equal(optimizationColumnValue(candidate,'sell',1),candidate.config.pursuit!.exitPercent);assert.equal(optimizationColumnValue(candidate,'activation',1),0);assert.equal(optimizationColumnValue(candidate,'exitMode',1),'trailing');assert.equal(optimizationColumnValue(candidate,'drop',1),candidate.config.cancelDropPercent);
 const filters=emptyOptimizationFilters();filters.exitMode='trailing';filters.activationMode='none';filters.ranges.drop={min:'3',max:'3'};
 const view=optimizationResultsView(result.candidates,filters,{column:'buy',direction:1});assert.equal(view.candidates.length,4);assert.ok(view.candidates.every(c=>c.config.cancelDropPercent===3&&c.config.pursuit!.exitMode==='trailing'&&c.config.pursuit!.activationMode==='none'));
 const rows=optimizationResultsCsv(result,[candidate]).replace(/^\uFEFF/,'').trim().split('\r\n').map(row=>row.split(';'));const cells=Object.fromEntries(rows[0].map((key,i)=>[key,rows[1][i]]));
 assert.equal(cells.solo_persecucion,'1');assert.equal(cells.trailing_buy,'0.5');assert.equal(cells.tipo_salida,'trailing');assert.equal(cells.modo_activacion,'none');assert.equal(cells.cancelacion_caida,String(candidate.config.cancelDropPercent));assert.equal(cells.trailing_buy_persecucion,'0.5');assert.equal(cells.salida_persecucion_porcentaje,String(candidate.config.pursuit!.exitPercent));
});
