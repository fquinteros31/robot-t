import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { STATUS_LABELS, botStatusSummary, canOfferRetry, activationStatusSummary, statusLabels, OPERATIONAL_STATUS_DETAILS, alertContextLine, ENVIRONMENT_LABELS } from '../shared/status-summary';
import { robotIssues } from '../shared/robot-issues';
import type { ActivationJob } from '../shared/activations';
import type { Bot, BotConfig, RobotPresetView } from '../shared/types';

const time='2026-10-14T13:31:00Z';
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const bot=(extra:Partial<Bot>={}):Bot=>({id:randomUUID(),presetId:randomUUID(),environment:'testnet',config,status:'ENTRY_PENDING',capitalReserved:'100',entryClientId:'buy',exitClientId:'sell',entrySubmitted:false,exitSubmitted:false,tradingDisabled:false,createdAt:time,updatedAt:'2026-10-14T13:35:00Z',...extra});
const job=(extra:Partial<ActivationJob>={}):ActivationJob=>({id:randomUUID(),presetId:randomUUID(),symbol:'ETHUSDT',environment:'real',status:'running',createdAt:time,...extra});

test('operational statuses use the eight canonical labels and keep environment, pair, last check and valid action',()=>{
  assert.deepEqual(statusLabels(),['Validando','Programado','Orden enviada sin confirmar','Compra parcial','Protección pendiente','Solo observación','Salida por revisar','Detención solicitada']);
  for(const label of statusLabels())assert.ok(OPERATIONAL_STATUS_DETAILS[label as keyof typeof OPERATIONAL_STATUS_DETAILS].action.length>0);

  const scheduled=botStatusSummary(bot({status:'SCHEDULED',scheduledAt:'2026-10-14T14:00:00Z'}));
  assert.equal(scheduled.label,STATUS_LABELS.scheduled);assert.equal(scheduled.environmentLabel,ENVIRONMENT_LABELS.testnet);assert.equal(scheduled.symbol,'BTCUSDT');assert.equal(scheduled.lastCheckedAt,'2026-10-14T13:35:00Z');assert.match(scheduled.action,/Esperar el inicio/);

  assert.equal(botStatusSummary(bot({status:'CREATING',entrySubmitted:true})).label,STATUS_LABELS.validating);
  assert.equal(botStatusSummary(bot({status:'SCHEDULED',preparation:{status:'checking',message:'Comprobando'}})).label,STATUS_LABELS.validating);
  assert.equal(botStatusSummary(bot({status:'ERROR',entrySubmitted:true,error:'Entrada enviada sin confirmación.'})).label,STATUS_LABELS.unconfirmed);
  assert.equal(botStatusSummary(bot({status:'ENTRY_PARTIALLY_FILLED',entrySubmitted:true})).label,STATUS_LABELS.partial);
  assert.equal(botStatusSummary(bot({status:'ENTRY_FILLED',entrySubmitted:true,buyCost:'100',entryOrder:{symbol:'BTCUSDT',orderId:1,clientOrderId:'buy',side:'BUY',type:'MARKET',status:'FILLED',origQty:'1',executedQty:'1',cummulativeQuoteQty:'100'}})).label,STATUS_LABELS.pendingProtection);
  assert.equal(botStatusSummary(bot({status:'EXIT_CREATING',buyCost:'100',exitSubmitted:true})).label,STATUS_LABELS.pendingProtection);
  assert.equal(botStatusSummary(bot({status:'MONITORING_ONLY',tradingDisabled:true,exitOrder:{symbol:'BTCUSDT',orderId:2,clientOrderId:'sell',side:'SELL',type:'STOP_LOSS_LIMIT',status:'NEW',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'}})).label,STATUS_LABELS.observing);
  assert.equal(botStatusSummary(bot({status:'MONITORING_ONLY',tradingDisabled:true,exitOrder:{symbol:'BTCUSDT',orderId:2,clientOrderId:'sell',side:'SELL',type:'STOP_LOSS_LIMIT',status:'CANCELED',origQty:'1',executedQty:'0',cummulativeQuoteQty:'0'}})).label,STATUS_LABELS.reviewExit);
  assert.equal(botStatusSummary(bot({status:'ENTRY_PENDING',entrySubmitted:true,userStopRequested:true})).label,STATUS_LABELS.stopping);
  const line=alertContextLine(botStatusSummary(bot({status:'ERROR',entrySubmitted:true})),value=>value);
  assert.match(line,/Entorno: Binance Testnet/);assert.match(line,/Par: BTCUSDT/);assert.match(line,/Última comprobación: 2026-10-14T13:35:00Z/);assert.match(line,/Acción válida:/);
});

test('retry is never offered while a run may still send or reconcile',()=>{
  const unconfirmed=bot({status:'ERROR',entrySubmitted:true});
  assert.equal(canOfferRetry(unconfirmed),false);
  assert.equal(canOfferRetry(bot({status:'SCHEDULED'})),false);
  assert.equal(canOfferRetry(bot({status:'ENTRY_PENDING',entrySubmitted:true})),false);
  assert.equal(canOfferRetry(bot({status:'MONITORING_ONLY',tradingDisabled:true})),false);
  assert.equal(canOfferRetry(bot({status:'SCHEDULE_MISSED',tradingDisabled:true})),true);
  const preset={id:randomUUID(),sortOrder:1,environment:'testnet',changes:{},createdAt:time,updatedAt:time,config,canPlay:false} as RobotPresetView;
  const issue=robotIssues([{...preset,activeRun:unconfirmed,latestRun:unconfirmed}],[])[0];
  assert.equal(issue.canRetry,false);
});

test('activation queue differentiates validating status with context and explicit action',()=>{
  const running=activationStatusSummary(job({status:'running'}));
  assert.equal(running.label,STATUS_LABELS.validating);assert.equal(running.environmentLabel,'Binance Real');assert.equal(running.symbol,'ETHUSDT');assert.equal(running.action,'Esperar la validación');
  const queued=activationStatusSummary(job({status:'queued'}));
  assert.equal(queued.label,'En cola');assert.match(queued.action,/Cancelar cola/);
  const failed=activationStatusSummary(job({status:'failed',error:'Sin conexión',finishedAt:'2026-10-14T13:36:00Z'}));
  assert.equal(failed.label,'No se pudo activar');assert.equal(failed.lastCheckedAt,'2026-10-14T13:36:00Z');assert.equal(failed.tone,'danger');
});
