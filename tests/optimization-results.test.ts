import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyOptimizationFilters, optimizationPeriodTotal, optimizationResultsView } from '../shared/optimization-results';
import type { OptimizationCandidate } from '../shared/backtest-optimization';

const config={symbol:'BTCUSDT',capitalMode:'amount' as const,capital:100,reservePercent:0,entryTrailingPercent:.1,activationMode:'percent' as const,activationValue:.2,exitMode:'trailing' as const,exitPercent:.3,sellPercent:100,partialConfirmed:false};
const stats={days:2,daysWithData:2,completedTrades:5,openTrades:0,netPnlPercent:2,averageDailyNetPercent:1,closedNetPnlPercent:2,winRate:80,worstDayPercent:0,worstTradeDrawdownPercent:-.5};
const candidates:OptimizationCandidate[]=[
  {id:5,config,eligible:true,training:stats,validation:{...stats,completedTrades:2,averageDailyNetPercent:-.2}},
  {id:2,config:{...config,entryTrailingPercent:1.1,activationValue:.5,exitPercent:1.2,exitMode:'stop'},eligible:true,training:{...stats,completedTrades:3,averageDailyNetPercent:.5,worstTradeDrawdownPercent:-1.5,winRate:50}},
  {id:9,config:{...config,activationMode:'none',activationValue:0},eligible:false,training:{...stats,completedTrades:0,averageDailyNetPercent:0,winRate:0}}
];
const sort={column:'rank' as const,direction:1 as const};

test('numeric filters compose across BUY, SELL, activation and performance',()=>{
  const filters={...emptyOptimizationFilters(),ranges:{buy:{min:'0,1',max:'0.9'},sell:{min:'0.2',max:'0.4'},activation:{min:'0,2',max:'0.2'},training:{min:'0',max:''},trainingTrades:{min:'4',max:''},drawdown:{min:'-1',max:'0'},winRate:{min:'70',max:''}}};
  const view=optimizationResultsView(candidates,filters,sort);assert.deepEqual(view.candidates.map(candidate=>candidate.id),[5]);assert.equal(view.ranks.get(5),1);assert.equal(view.invalid,false);
});

test('missing validation never counts as zero, while disabled activation uses the zero sentinel',()=>{
  assert.deepEqual(optimizationResultsView(candidates,{...emptyOptimizationFilters(),ranges:{validation:{min:'-1',max:'0'}}},sort).candidates.map(candidate=>candidate.id),[5]);
  assert.deepEqual(optimizationResultsView(candidates,{...emptyOptimizationFilters(),ranges:{activation:{min:'0',max:'0'}}},sort).candidates.map(candidate=>candidate.id),[9]);
});

test('exit, activation, sample and text filters preserve original candidate identity and rank',()=>{
  const filters={...emptyOptimizationFilters(),exitMode:'stop' as const,activationMode:'percent' as const,eligible:'yes' as const,text:'BTCUSDT'};
  const view=optimizationResultsView(candidates,filters,sort);assert.deepEqual(view.candidates.map(candidate=>candidate.id),[2]);assert.equal(view.ranks.get(2),2);
  assert.deepEqual(optimizationResultsView(candidates,{...emptyOptimizationFilters(),eligible:'no'},sort).candidates.map(candidate=>candidate.id),[9]);
});

test('numeric sorting uses numbers and places missing values last in both directions',()=>{
  for(const direction of [1,-1] as const){
    const view=optimizationResultsView(candidates,emptyOptimizationFilters(),{column:'validation',direction});assert.equal(view.candidates[0].id,5);
  }
  assert.deepEqual(optimizationResultsView(candidates,emptyOptimizationFilters(),{column:'buy',direction:1}).candidates.map(candidate=>candidate.id),[5,9,2]);
  assert.deepEqual(optimizationResultsView(candidates,emptyOptimizationFilters(),{column:'trainingTrades',direction:-1}).candidates.map(candidate=>candidate.id),[5,2,9]);
  assert.deepEqual(optimizationResultsView(candidates,emptyOptimizationFilters(),{column:'drawdown',direction:1}).candidates.map(candidate=>candidate.id),[2,5,9]);
});

test('invalid numeric bounds are visible errors and clearing filters restores all rows',()=>{
  for(const range of [{min:'bad',max:''},{min:'2',max:'1'},{min:'',max:'Infinity'}])assert.equal(optimizationResultsView(candidates,{...emptyOptimizationFilters(),ranges:{buy:range}},sort).invalid,true);
  assert.equal(optimizationResultsView(candidates,emptyOptimizationFilters(),sort).candidates.length,3);
  assert.deepEqual(candidates.map(candidate=>candidate.id),[5,2,9],'Presentation filtering must not mutate server ranking');
});

test('period total sums group totals instead of daily averages and supports absent validation',()=>{
  const combined={...candidates[0],training:{...stats,netPnlPercent:3,averageDailyNetPercent:1},validation:{...stats,netPnlPercent:-.5,averageDailyNetPercent:-.25}};
  assert.equal(optimizationPeriodTotal(combined),2.5);
  assert.equal(optimizationPeriodTotal({...combined,validation:undefined}),3);
  const other={...candidates[1],training:{...stats,netPnlPercent:2}};
  const losing={...candidates[2],training:{...stats,netPnlPercent:-1}};
  const all=[losing,other,combined];
  assert.deepEqual(optimizationResultsView(all,emptyOptimizationFilters(),{column:'total',direction:-1}).candidates.map(candidate=>candidate.id),[5,2,9]);
  const filters={...emptyOptimizationFilters(),ranges:{total:{min:'2,4',max:'2.6'}}};
  assert.deepEqual(optimizationResultsView(all,filters,sort).candidates.map(candidate=>candidate.id),[5]);
});

test('closed trades minimum is an optional presentation filter on the whole period',()=>{
  assert.deepEqual(optimizationResultsView(candidates,emptyOptimizationFilters(),sort).candidates.map(c=>c.id),[5,2,9]);
  const filters={...emptyOptimizationFilters(),ranges:{totalTrades:{min:'6',max:''}}};
  assert.deepEqual(optimizationResultsView(candidates,filters,sort).candidates.map(c=>c.id),[5]);
});
