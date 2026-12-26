import test from 'node:test';
import assert from 'node:assert/strict';
import { canCancelRise, withoutInactiveRise, repeatDropPatch, repeatReferencePatch } from '../shared/config-dependencies';
import { configSchema } from '../server/rules';
import { availableOptimizationFields } from '../shared/backtest-optimization';
import { optimizationPlan } from '../server/backtest-optimization';
import { exportPresetsCsv, importPresetsCsv } from '../shared/robot-csv';
import type { BotConfig } from '../shared/types';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false};
test('normal rise cancellation requires a positive wait in schema and optimizer availability',()=>{
 for(const seconds of [undefined,0,-1,NaN,Infinity]){const c={...config,startDelaySeconds:seconds,cancelRisePercent:3};assert.equal(canCancelRise(c),false);assert.equal(configSchema.safeParse(c).success,false);assert.equal(availableOptimizationFields(c).includes('cancelRisePercent'),false);}
 for(const seconds of [1,30]){const c={...config,startDelaySeconds:seconds,cancelRisePercent:3};assert.equal(canCancelRise(c),true);assert.equal(configSchema.safeParse(c).success,true);assert.equal(availableOptimizationFields(c).includes('cancelRisePercent'),true);}
 const legacy={...config,startDelaySeconds:0,cancelRisePercent:3};assert.equal(withoutInactiveRise(legacy).cancelRisePercent,undefined);assert.equal(legacy.cancelRisePercent,3);assert.equal(withoutInactiveRise({...legacy,startDelaySeconds:30}).cancelRisePercent,3);
 assert.equal(canCancelRise({...config,loop:true,startDelaySeconds:30}),false);
 assert.equal(configSchema.safeParse({...config,startDelaySeconds:0}).success,true);
});
test('CSV rejects enabled rise at zero/missing wait and keeps zero valid without that option',()=>{
 const csv=(c:BotConfig)=>exportPresetsCsv([{id:'fixture',sortOrder:1,environment:'demo',config:c,createdAt:'',updatedAt:''}]);
 for(const seconds of [0,undefined])assert.throws(()=>importPresetsCsv(csv({...config,startDelaySeconds:seconds,cancelRisePercent:3})),/requiere esperar_inicio_segundos mayor que 0/);
 assert.equal(importPresetsCsv(csv({...config,startDelaySeconds:0}))[0].config.startDelaySeconds,0);
 assert.equal(importPresetsCsv(csv({...config,startDelaySeconds:30,cancelRisePercent:3}))[0].config.cancelRisePercent,3);
});
test('optimizer cannot bypass the wait/rise dependency through variations',()=>{
 const input={config:{...config,startDelaySeconds:30,cancelRisePercent:3},dateFrom:'2026-10-05',dateTo:'2026-10-05',startTime:'10:30:00',endTime:'10:31:00',includeWeekends:false,variations:{startDelaySeconds:[0,30]},exitModes:['trailing'],costPerSidePercent:0,validationPercent:0,minCompletedTrades:0,criterion:'profit'};
 assert.throws(()=>optimizationPlan(input),/Esperar inicio mayor que 0/);
 assert.equal(optimizationPlan({...input,config:{...input.config,cancelRisePercent:undefined}}).configs.length,2);
 assert.equal(optimizationPlan({...input,variations:{startDelaySeconds:[10,30]}}).configs.length,2);
});
test('inactive repetition dependencies are excluded from optimizer fields',()=>{
 const base={...config,loop:true,loopDropWindowMinutes:5,loopEntryTimeoutSeconds:120};
 assert.equal(availableOptimizationFields(base).includes('loopDropWindowMinutes'),false);assert.equal(availableOptimizationFields(base).includes('loopEntryTimeoutSeconds'),false);
 const active={...base,loopActivationDropPercent:-5};assert.equal(availableOptimizationFields({...active,loopDropReference:'rolling-high'}).includes('loopEntryTimeoutSeconds'),false);assert.equal(availableOptimizationFields({...active,loopDropReference:'attempt'}).includes('loopDropWindowMinutes'),false);
 const only={...config,pursuitOnly:true,cancelDropPercent:3,pursuit:{entryTrailingPercent:1,exitMode:'trailing' as const,exitPercent:2}};const fields=availableOptimizationFields(only);for(const name of ['entryTrailingPercent','exitPercent','activationValue'] as const)assert.equal(fields.includes(name),false);assert.equal(fields.includes('pursuitEntryTrailingPercent'),true);
});
test('changing reference removes invalid hidden drafts but preserves valid stored values',()=>{
 for(const draft of [NaN,-1,0,.001,100000]){const c={...config,loop:true,loopDropWindowMinutes:draft,loopEntryTimeoutSeconds:draft};assert.equal(repeatReferencePatch(c,'attempt').loopDropWindowMinutes,undefined);assert.equal(repeatReferencePatch(c,'rolling-high').loopEntryTimeoutSeconds,undefined);const disabled={...c,...repeatDropPatch(c,false)};assert.equal(disabled.loopDropWindowMinutes,undefined);assert.equal(disabled.loopEntryTimeoutSeconds,undefined);}
 const c={...config,loop:true,loopDropWindowMinutes:5,loopEntryTimeoutSeconds:120};const a={...c,...repeatReferencePatch(c,'attempt')},b={...c,...repeatReferencePatch(c,'rolling-high')},off={...c,...repeatDropPatch(c,false)};assert.equal(a.loopDropWindowMinutes,5);assert.equal(b.loopEntryTimeoutSeconds,120);assert.equal(off.loopDropWindowMinutes,5);assert.equal(off.loopEntryTimeoutSeconds,120);
});
