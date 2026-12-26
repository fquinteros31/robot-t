import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import { Engine } from '../server/engine';
import { Demo } from '../server/demo';
import { configSchema } from '../server/rules';
import { isActiveRun } from '../shared/execution-state';
import { blocksPresetDeletion } from '../shared/presets';
import { simulateBacktestDay } from '../server/backtest';
import { exportPresetsCsv,importPresetsCsv } from '../shared/robot-csv';
import type { BotConfig } from '../shared/types';
const next={entryTrailingPercent:1,exitMode:'trailing' as const,exitPercent:2};
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:1,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:2,sellPercent:100,partialConfirmed:false,secondOpportunity:next};
test('legacy opportunity configuration is stripped and sale never creates another BUY',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);try{assert.equal(configSchema.parse(config).secondOpportunity,undefined);const first=await engine.create(config,randomUUID());await gateway.inject(first.entryClientId,'filled');await engine.reconcile();await gateway.inject(store.bot(first.id).exitClientId,'sell');await engine.reconcile();await engine.runLoopRestarts();assert.equal(store.bots().length,1);assert.equal(store.bot(first.id).status,'COMPLETED');assert.equal(store.bot(first.id).secondOpportunityPending,false);}finally{store.close();}
});
test('pending legacy opportunity markers retire without blocking Play or deletion',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);try{const bot=await engine.create(config,randomUUID());bot.status='COMPLETED';bot.secondOpportunityPending=true;store.save(bot);assert.equal(isActiveRun(bot),false);assert.equal(blocksPresetDeletion(bot),false);await engine.runLoopRestarts();assert.equal(store.bot(bot.id).secondOpportunityPending,false);assert.equal(store.bots().length,1);}finally{store.close();}
});
test('already-submitted legacy child orders keep purchase protection and exit monitoring',async()=>{
 const store=new Store(':memory:'),gateway=new Demo(store),engine=new Engine(store,gateway);try{const bot=await engine.create(config,randomUUID());bot.secondOpportunityOf='old-parent';store.save(bot);await gateway.inject(bot.entryClientId,'filled');await engine.reconcile();const bought=store.bot(bot.id);assert.equal(bought.exitOrder?.side,'SELL');await gateway.inject(bought.exitClientId,'sell');await engine.reconcile();assert.equal(store.bot(bot.id).status,'COMPLETED');assert.equal(store.bots().length,1);}finally{store.close();}
});
test('historical simulation ignores removed opportunity settings',()=>{
 const start=Date.parse('2026-10-28T13:30:00Z'),rows=[100,99,101,98,99,101,98].map((p,i)=>({time:start+i*1000,closeTime:start+i*1000+999,open:p,high:p,low:p,close:p}));const result=simulateBacktestDay(config,rows,'2026-10-28',start,start+7000);assert.equal(result.trades.length,1);assert.equal(result.events.some(e=>e.label.includes('Segunda oportunidad')),false);
});
test('new CSV omits removed fields and old CSV columns are accepted without activating them',()=>{
 const csv=exportPresetsCsv([{id:'fixture',sortOrder:1,environment:'demo',config,createdAt:'',updatedAt:''}]);assert.equal(csv.includes('segunda_oportunidad'),false);const rows=csv.split('\r\n');const old=rows.map((row,i)=>row+','+(i===0?'"segunda_oportunidad","trailing_segunda_oportunidad_pct"':'"1","1"')).join('\r\n');assert.equal(importPresetsCsv(old)[0].config.secondOpportunity,undefined);
});
