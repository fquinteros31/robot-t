import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FINAL_BOT_STATUSES,
  TERMINAL_ORDER_STATUSES,
  accountEntryBudget,
  activationDeadline,
  entryCapital,
  initialEntryConfig,
  isActivationTimeoutDue,
  isDropCancellationDue,
  isFinalBotStatus,
  isGeneralDeadlineDue,
  isPursuitDropDue,
  isTerminalOrderStatus,
  loopRiseMessage,
  nextCheckAt,
  sessionRiseReached,
  openCancellationReason,
  pendingEntryBudget,
  sumFills,
} from '../shared/engine-policy';
import type { Bot, BotConfig } from '../shared/types';

const baseConfig:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const bot=(patch:Partial<Bot>={}):Bot=>({
  id:'bot-1',environment:'demo',config:baseConfig,status:'ENTRY_PENDING',capitalReserved:'100',
  entryClientId:'buy',exitClientId:'sell',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,
  createdAt:'2026-10-10T10:00:00.000Z',updatedAt:'2026-10-10T10:00:00.000Z',...patch,
});

test('engine policy exposes terminal order and final bot status sets',()=>{
  assert.deepEqual([...TERMINAL_ORDER_STATUSES].sort(),['CANCELED','EXPIRED','EXPIRED_IN_MATCH','FILLED','REJECTED']);
  assert.deepEqual([...FINAL_BOT_STATUSES].sort(),['ATTEMPT_RESTARTED','CANCELLED','COMPLETED','SCHEDULE_MISSED']);
  assert.equal(isTerminalOrderStatus('FILLED'),true);
  assert.equal(isTerminalOrderStatus('NEW'),false);
  assert.equal(isFinalBotStatus('COMPLETED'),true);
  assert.equal(isFinalBotStatus('ERROR'),false);
});

test('session rise predicate uses exact decimal comparison and equality at the limit (M40 mandatory case)',()=>{
  // Reference 100, threshold 5%: 104.9999 below, 105 exactly at, 105.01 above.
  assert.equal(sessionRiseReached('104.9999','100',5),false);
  assert.equal(sessionRiseReached('105','100',5),true);
  assert.equal(sessionRiseReached('105.01','100',5),true);
  assert.equal(sessionRiseReached('100','100',5),false);
  assert.equal(sessionRiseReached('90','100',5),false);
  // Decimal (not binary float) edges that stay exact in decimal arithmetic.
  assert.equal(sessionRiseReached('0.11','0.1',10),true);
  assert.equal(sessionRiseReached('0.109999','0.1',10),false);
  assert.equal(sessionRiseReached('3.3','3',10),true);
  assert.equal(sessionRiseReached('3.2999999999999998','3',10),false);
  assert.equal(sessionRiseReached('63000','60000',5),true);
  assert.equal(sessionRiseReached('62999.9999','60000',5),false);
});

test('initial entry configuration removes activation for pursuit-only, repeat near-low and delayed starts',()=>{
  const activation={...baseConfig,activationMode:'percent' as const,activationValue:2};
  assert.equal(initialEntryConfig(activation).activationMode,'percent');
  assert.equal(initialEntryConfig(activation).activationValue,2);
  for(const config of [
    {...activation,pursuitOnly:true},
    {...activation,loop:true,nearLow:{lookbackMinutes:60,distancePercent:1}},
    {...activation,startDelaySeconds:30},
  ]){
    const result=initialEntryConfig(config);
    assert.equal(result.activationMode,'none');
    assert.equal(result.activationValue,0);
  }
});

test('valuation helpers preserve capital reference, legacy reserve recovery and fallback budget',()=>{
  const fill={id:1,orderId:1,price:'10',qty:'0.25',quoteQty:'2.5',commission:'0',commissionAsset:'USDT',time:1};
  assert.equal(sumFills([fill,{...fill,id:2,qty:'0.5',quoteQty:'5'}],'qty').toFixed(),'0.75');
  assert.equal(sumFills([fill],'quoteQty').toFixed(),'2.5');
  assert.equal(entryCapital(bot({capitalReserved:'110',config:{...baseConfig,reservePercent:10}})).toFixed(),'100');
  const account={canTrade:true,balances:[{asset:'USDT',free:'40',locked:'60'}]};
  assert.equal(accountEntryBudget({...baseConfig,capital:80,capitalFallbackPercent:50},account).toFixed(),'40');
  assert.equal(accountEntryBudget({...baseConfig,capital:30,capitalFallbackPercent:50},account).toFixed(),'30');
  assert.equal(pendingEntryBudget(bot({capitalReserved:'100'}),account).toFixed(),'100');
  assert.equal(pendingEntryBudget(bot({capitalReserved:'100',config:{...baseConfig,capital:80,capitalFallbackPercent:50}}),account).toFixed(),'40');
});

test('eligibility and schedule helpers preserve deadline, drop and open-guard decisions',()=>{
  assert.equal(isGeneralDeadlineDue(bot({startedAt:'2026-10-10T10:00:00.000Z',config:{...baseConfig,cancelAfterMinutes:5}}),Date.parse('2026-10-10T10:05:00.000Z')),true);
  assert.equal(isGeneralDeadlineDue(bot({generalStartedAt:'2026-10-10T10:00:00.000Z',startedAt:'2026-10-10T09:00:00.000Z',config:{...baseConfig,cancelAfterMinutes:5}}),Date.parse('2026-10-10T10:04:59.999Z')),false);
  assert.equal(isGeneralDeadlineDue(bot(),Date.now()),false);

  const trailing=bot({entrySubmitted:true,entryOrder:{symbol:'BTCUSDT',orderId:1,clientOrderId:'buy',side:'BUY',type:'STOP_LOSS',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'100',trailingTime:Date.parse('2026-10-10T10:00:00.000Z')},config:{...baseConfig,activationTimeoutSeconds:30}});
  assert.equal(activationDeadline(trailing),Date.parse('2026-10-10T10:00:30.000Z'));
  assert.equal(isActivationTimeoutDue(trailing,Date.parse('2026-10-10T10:00:29.999Z')),false);
  assert.equal(isActivationTimeoutDue(trailing,Date.parse('2026-10-10T10:00:30.000Z')),true);

  const pursuit=bot({openingPrice:'100',pursuitUsed:false,config:{...baseConfig,pursuit:{entryTrailingPercent:1,exitMode:'trailing',exitPercent:1},cancelDropPercent:3}});
  assert.equal(isPursuitDropDue(pursuit,'97'),true);
  assert.equal(isPursuitDropDue(pursuit,'97.01'),false);
  assert.equal(isPursuitDropDue({...pursuit,pursuitUsed:true},'90'),false);

  const drop=bot({cancellationReferencePrice:'100',entryCurrentPrice:'95',config:{...baseConfig,cancelDropPercent:5}});
  assert.equal(isDropCancellationDue(drop),true);
  assert.equal(isDropCancellationDue({...drop,entryCurrentPrice:'95.01'}),false);
  assert.equal(isDropCancellationDue({...drop,entryMarketError:'sin precio'}),false);

  const open=bot({openingPrice:'100',entryCurrentPrice:'106',config:{...baseConfig,startDelaySeconds:30,cancelRisePercent:5,cancelRiseMode:'touch',cancelOpenDropPercent:4,cancelOpenDropMode:'at-start'}});
  assert.equal(openCancellationReason(open,'touch'),'rise');
  assert.equal(openCancellationReason(open,'at-start'),undefined);
  open.entryCurrentPrice='95';
  assert.equal(openCancellationReason(open,'touch'),undefined);
  assert.equal(openCancellationReason(open,'at-start'),'open-drop');

  assert.equal(nextCheckAt(Date.parse('2026-10-10T10:00:00.000Z')),'2026-10-10T10:00:15.000Z');
  assert.equal(loopRiseMessage(bot({loopSessionStartPrice:'105',config:{...baseConfig,loop:true,loopStopRisePercent:3}})).includes('105'),true);
});
