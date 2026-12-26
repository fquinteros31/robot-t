import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store';
import type { Bot, RobotPreset } from '../shared/types';
import { applyFixedCapital } from '../shared/presets';

test('robot configurations persist independently from execution history and remain editable',()=>{
  const store=new Store(':memory:');const id=randomUUID();const now=new Date().toISOString();const preset:RobotPreset={id,sortOrder:20,environment:'demo',config:{symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:.2,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false},createdAt:now,updatedAt:now};
  try{store.savePreset(preset);assert.equal(store.preset(id).config.reservePercent,1);preset.sortOrder=3;preset.config={...preset.config,symbol:'ETHUSDT',capital:150};store.savePreset(preset);assert.equal(store.presets().length,1);assert.equal(store.preset(id).sortOrder,3);assert.equal(store.preset(id).config.symbol,'ETHUSDT');assert.equal(store.bots().length,0);}finally{store.close();}
});

test('deleting a history entry removes only that execution and keeps its preset',()=>{
  const store=new Store(':memory:');const now=new Date().toISOString();const presetId=randomUUID();const config:RobotPreset['config']={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:.4,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
  const preset:RobotPreset={id:presetId,sortOrder:1,environment:'demo',config,createdAt:now,updatedAt:now};
  const bot:Bot={id:randomUUID(),presetId,environment:'demo',config,status:'CANCELLED',capitalReserved:'202',entryClientId:'entry-test',exitClientId:'exit-test',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:now,updatedAt:now,finishedAt:now};
  try{store.savePreset(preset);store.save(bot,'ROBOT_CANCELLED');assert.equal(store.bots().length,1);assert.ok(store.events().some(event=>event.bot_id===bot.id));store.deleteHistory(bot.id);assert.equal(store.bots().length,0);assert.equal(store.preset(presetId).id,presetId);assert.ok(!store.events().some(event=>event.bot_id===bot.id));assert.ok(store.events().some(event=>event.kind==='ROBOT_HISTORY_DELETED'));}finally{store.close();}
});

test('CSV-style bulk persistence updates presets without duplicating them',()=>{
  const store=new Store(':memory:');const now=new Date().toISOString();const config:RobotPreset['config']={symbol:'BTCUSDT',capitalMode:'amount',capital:200,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:.4,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};const rows:RobotPreset[]=[{id:randomUUID(),identity:'BTCUSDT|INMEDIATO',sortOrder:1,environment:'demo',config,createdAt:now,updatedAt:now},{id:randomUUID(),identity:'ETHUSDT|10:29:50',sortOrder:2,environment:'demo',config:{...config,symbol:'ETHUSDT',scheduledLocal:'10:29:50'},createdAt:now,updatedAt:now}];
  try{store.savePresets(rows);assert.equal(store.presets().length,2);rows[0].config={...rows[0].config,capital:350};store.savePresets(rows);assert.equal(store.presets().length,2);assert.equal(store.preset(rows[0].id).config.capital,350);assert.ok(store.events().some(event=>event.kind==='ROBOT_CONFIGURATIONS_IMPORTED'));}finally{store.close();}
});

test('bulk amount changes every preset to the same fixed USDT capital',()=>{
  const store=new Store(':memory:');const now=new Date().toISOString();const config:RobotPreset['config']={symbol:'BTCUSDT',capitalMode:'percent',capital:25,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:.4,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};const rows:RobotPreset[]=[{id:randomUUID(),sortOrder:1,environment:'demo',config,createdAt:now,updatedAt:now},{id:randomUUID(),sortOrder:2,environment:'real',config:{...config,symbol:'ETHUSDT',capital:300,capitalMode:'amount'},createdAt:now,updatedAt:now}];
  try{store.savePresets(rows);store.savePresets(applyFixedCapital(store.presets(),75),'ROBOT_CAPITAL_UPDATED_BULK');const updated=store.presets();assert.equal(updated.length,2);assert.ok(updated.every(preset=>preset.config.capital===75&&preset.config.capitalMode==='amount'));assert.ok(store.events().some(event=>event.kind==='ROBOT_CAPITAL_UPDATED_BULK'));}finally{store.close();}
});

test('bulk preset deletion preserves execution history',()=>{
  const store=new Store(':memory:');const now=new Date().toISOString();const presetId=randomUUID();const config:RobotPreset['config']={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:.4,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};const preset:RobotPreset={id:presetId,sortOrder:1,environment:'demo',config,createdAt:now,updatedAt:now};const bot:Bot={id:randomUUID(),presetId,environment:'demo',config,status:'COMPLETED',capitalReserved:'101',entryClientId:'bulk-delete-entry',exitClientId:'bulk-delete-exit',entrySubmitted:true,exitSubmitted:true,tradingDisabled:true,createdAt:now,updatedAt:now,finishedAt:now};
  try{store.savePreset(preset);store.save(bot);store.deletePresets();assert.equal(store.presets().length,0);assert.equal(store.bots().length,1);assert.equal(store.bot(bot.id).presetId,presetId);assert.ok(store.events().some(event=>event.kind==='ROBOT_CONFIGURATIONS_DELETED'));}finally{store.close();}
});
