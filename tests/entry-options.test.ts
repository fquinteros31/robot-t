import test from 'node:test';
import assert from 'node:assert/strict';
import { configSchema, entryParams } from '../server/rules';
import { demoSymbols } from '../server/demo';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import type { BotConfig } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'percent',activationValue:0,cancelDropPercent:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
test('zero disables cancellation and activation in both percentage and exact-price modes',()=>{
  for(const activationMode of ['percent','price'] as const){const parsed=configSchema.parse({...config,activationMode});assert.equal(parsed.activationMode,'none');assert.equal(parsed.activationValue,0);assert.equal(parsed.cancelDropPercent,undefined);assert.equal(entryParams(parsed,demoSymbols[0],'64250','100').stopPrice,undefined);}
});
test('positive values preserve cancellation and the chosen activation units',()=>{
  const parsed=configSchema.parse({...config,activationValue:.3,cancelDropPercent:3,pursuit:{entryTrailingPercent:1,exitMode:'stop',exitPercent:2}});assert.equal(parsed.activationMode,'percent');assert.equal(parsed.cancelDropPercent,3);
  assert.equal(configSchema.parse({...config,activationMode:'price',activationValue:65000}).activationMode,'price');
  for(const value of [-1,100])assert.throws(()=>configSchema.parse({...config,cancelDropPercent:value}));
  assert.throws(()=>configSchema.parse({...config,activationValue:-1}));
});
test('zero cannot keep a pursuit enabled without its required cancellation',()=>{
  assert.throws(()=>configSchema.parse({...config,pursuit:{entryTrailingPercent:1,exitMode:'stop',exitPercent:1}}),/requiere cancelación/);
});
test('CSV zeros have the same disabled behavior as the form',()=>{
  const now=new Date().toISOString();const csv=exportPresetsCsv([{id:'fixture',environment:'demo',sortOrder:1,config,createdAt:now,updatedAt:now}]);const imported=importPresetsCsv(csv)[0];assert.equal(imported.config.activationMode,'none');assert.equal(imported.config.cancelDropPercent,undefined);configSchema.parse(imported.config);
});
