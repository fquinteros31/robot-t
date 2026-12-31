import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ActivationProposals, requireLegacyActivationAllowed } from '../server/activation-service';
import { assertStrategyEnabled, StrategyAdmission } from '../server/strategy-admission';
import { StrategyMonitor } from '../server/strategy-monitor';
import { configSchema } from '../server/rules';
import { strategyRule } from '../shared/strategies/config';
import { presetIdentity } from '../shared/robot-kind';
import type { BotConfig, RobotPreset } from '../shared/types';
import type { SignalDecision } from '../shared/strategies/types';

const common:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,
  activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1.2,sellPercent:100,partialConfirmed:false};
const config:BotConfig={...common,marketStrategy:{kind:'range',version:1,floor:'100',ceiling:'104',zoneFraction:.2,
  breakBufferPct:.2,sessionMinutes:60,maxPendingSeconds:120}};

test('el preset de rango conserva su identidad y rechaza campos clásicos incompatibles antes de normalizarlos',()=>{
  assert.equal(presetIdentity(common),'BTCUSDT|INMEDIATO');
  assert.equal(presetIdentity(config),'BTCUSDT|INMEDIATO|ESTRATEGIA=range');
  assert.equal(configSchema.parse(config).marketStrategy?.kind,'range');
  for(const patch of [{startDelaySeconds:0},{activationMode:'price',activationValue:0},{sellPercent:95},
    {capitalMode:'percent'},{loop:true},{marketStrategy:{...config.marketStrategy,version:2}}]){
    assert.equal(configSchema.safeParse({...config,...patch}).success,false);
  }
});

test('la revisión caduca y se vincula al monto, revisión y ledger de la configuración',()=>{
  let now=10_000;
  const preset:RobotPreset={id:randomUUID(),environment:'demo',revision:3,sortOrder:0,config,
    createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString()};
  const decision:SignalDecision={strategyId:'range',revision:1,signal:'ready',setupFit:85,reasons:[],
    decidedAt:now,validUntil:now+1000,rule:strategyRule(config.marketStrategy!)};
  const admission=new StrategyAdmission(()=>now);
  const review=admission.issue({preset,effectiveConfig:config,ledgerScope:'ledger-a',decision,evidenceId:randomUUID(),marketDigest:'filters'});
  assert.deepEqual(admission.read(review.reviewId,preset,config,'ledger-a'),review);
  assert.throws(()=>admission.read(review.reviewId,preset,{...config,capital:101},'ledger-a'));
  assert.throws(()=>admission.read(review.reviewId,{...preset,revision:4},config,'ledger-a'));
  assert.throws(()=>admission.read(review.reviewId,preset,config,'ledger-b'));
  const proposals=new ActivationProposals(()=>now);
  const proposal=proposals.issue({rows:[],account:null},review,review.expiresAt);
  now=review.expiresAt;
  assert.throws(()=>admission.read(review.reviewId,preset,config,'ledger-a'));
  assert.throws(()=>proposals.consume(proposal.id,review));
  assert.throws(()=>requireLegacyActivationAllowed(preset),/revisión/);
  assert.throws(()=>assertStrategyEnabled(new StrategyMonitor().canActivate('demo','range')),/deshabilitada/);
});
