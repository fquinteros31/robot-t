import test from 'node:test';
import assert from 'node:assert/strict';
import { ROBOT_CONFIG_LIMITS, robotConfigIssues } from '../shared/config-limits';
import { configSchema } from '../server/rules';
import type { BotConfig } from '../shared/types';

const base:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const parsed=(patch:Partial<BotConfig>)=>configSchema.safeParse({...base,...patch});

test('shared robot config limits match server validation boundaries',()=>{
  assert.equal(ROBOT_CONFIG_LIMITS.capital.percentMax,100);
  assert.equal(parsed({capital:0}).success,false);
  assert.equal(parsed({capital:0.01}).success,true);
  assert.equal(parsed({capitalMode:'percent',capital:100}).success,true);
  assert.equal(parsed({capitalMode:'percent',capital:100.01}).success,false);

  assert.equal(parsed({capitalFallbackPercent:0}).success,false);
  assert.equal(parsed({capitalFallbackPercent:0.01}).success,true);
  assert.equal(parsed({capitalFallbackPercent:100}).success,true);
  assert.equal(parsed({capitalFallbackPercent:100.01}).success,false);

  assert.equal(parsed({entryTrailingPercent:0}).success,false);
  assert.equal(parsed({entryTrailingPercent:100}).success,true);
  assert.equal(parsed({entryTrailingPercent:100.01}).success,false);

  assert.equal(parsed({exitPercent:0}).success,false);
  assert.equal(parsed({exitPercent:99.99}).success,true);
  assert.equal(parsed({exitPercent:100}).success,false);

  assert.equal(parsed({sellPercent:0}).success,false);
  assert.equal(parsed({sellPercent:100}).success,true);
  assert.equal(parsed({sellPercent:100.01}).success,false);

  assert.equal(parsed({cancelAfterMinutes:0}).success,false);
  assert.equal(parsed({cancelAfterMinutes:1}).success,true);
  assert.equal(parsed({cancelAfterMinutes:525600}).success,true);
  assert.equal(parsed({cancelAfterMinutes:525601}).success,false);
});

test('shared form validation reports the same ranges and skips omitted pursuit fields',()=>{
  assert.deepEqual(robotConfigIssues(base),[]);
  const issues=robotConfigIssues({...base,capital:0,capitalFallbackPercent:0,entryTrailingPercent:0,exitPercent:100,sellPercent:0,cancelAfterMinutes:0},{fallback:true});
  assert.deepEqual(issues.map(issue=>issue.field),['capital','capitalFallbackPercent','cancelAfterMinutes','sellPercent','entryTrailingPercent','exitPercent']);
  assert.equal(robotConfigIssues({...base,entryTrailingPercent:0},{pursuitOnly:true}).some(issue=>issue.field==='entryTrailingPercent'),false);
  assert.equal(issues.find(issue=>issue.field==='capitalFallbackPercent')?.message,'El porcentaje de respaldo debe estar entre 0,01 y 100');
  assert.equal(issues.find(issue=>issue.field==='entryTrailingPercent')?.message,'El Trailing BUY debe estar entre 0,01 y 100');
});
