import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSymbols } from '../server/demo';
import { StrategyMonitor } from '../server/strategy-monitor';
import { StrategyReplay } from '../server/strategy-replay';
import { observePullback } from '../shared/entry-strategies';
import { newMarketCaseSchema } from '../shared/market-case';
import { experimentExit } from '../shared/strategies/parameters';
import { configuredWatchPolicy, strategyFromProposal } from '../shared/strategies/config';
import { evaluateStrategy } from '../shared/strategies/registry';
import { advance, startWatch } from '../shared/strategies/watch';
import type { BotConfig, PullbackConfig } from '../shared/types';
import { bar, bars, context, cut, minute } from './helpers/strategy-bars';

const request={id:'trend-pullback',revision:1,params:{minDropPct:1,maxDropPct:3,entryTrailingPercent:.5,exitPercent:.8}} as const;
const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,activationMode:'none',
  activationValue:0,entryTrailingPercent:.5,sellPercent:100,partialConfirmed:false,...experimentExit(request.params),
  marketStrategy:strategyFromProposal(request)};
const market=demoSymbols.find(item=>item.symbol===config.symbol)!;

function example(label:'retroceso confirmado'|'perdió soporte'|'corrección profunda'|'rebote tardío'){
  const wholeDay=bars(300,5*minute,cut).map((row,index)=>bar(row.t,94+Math.floor(index/48)));
  const delayed=label==='rebote tardío';
  const minutes=bars(80,minute,cut,98);
  const peakIndex=minutes.length-(delayed?18:4);
  minutes[peakIndex-3]=bar(minutes[peakIndex-3].t,97,98,label==='corrección profunda'?95:96.5);
  minutes[peakIndex]=bar(minutes[peakIndex].t,99.8,100,99);
  const correction=minutes[peakIndex+1].t;
  minutes[peakIndex+1]=bar(correction,97.4,99.8,label==='perdió soporte'?96.3:label==='corrección profunda'?96.8:97.2,99.8);
  for(let i=peakIndex+2;i<minutes.length;i++)minutes[i]=bar(minutes[i].t,i===minutes.length-1?98:97.6);
  return context({day:wholeDay,short:minutes});
}

test('retroceso confirmado espera dos cierres y se diferencia del pullback clásico',()=>{
  const positive=example('retroceso confirmado');
  const early=evaluateStrategy({...positive,at:cut-2*minute},request);
  assert.equal(early.signal,'watch');
  assert.ok(early.reasons.some(reason=>reason.code==='PULLBACK_CONFIRMATION'));
  const classic:PullbackConfig={minRisePercent:3,maxRisePercent:10,minDropPercent:1,maxDropPercent:3,
    entryTrailingPercent:.5,exitMode:'stop',exitPercent:.8};
  const state={high:95};
  observePullback(classic,95,100,state);
  assert.equal(observePullback(classic,95,97.4,state),true);
  const confirmed=evaluateStrategy(positive,request);
  assert.equal(confirmed.signal,'ready');
  assert.equal(confirmed.rule?.kind,'trend-pullback');
  assert.equal(confirmed.validUntil,cut+minute);
  const future=bar(cut,80,300,10);
  assert.deepEqual(evaluateStrategy({...positive,closed:{...positive.closed,short:[...positive.closed.short,future]}},request),confirmed);
  assert.ok(newMarketCaseSchema.shape.label.safeParse('retroceso confirmado').success);
});

test('los contraejemplos vetan soporte roto, retroceso profundo, margen y confirmación tardía',()=>{
  const cases=[
    ['perdió soporte','PULLBACK_SUPPORT'],
    ['corrección profunda','PULLBACK_TOO_DEEP'],
    ['rebote tardío','PULLBACK_TIMEOUT'],
  ] as const;
  for(const [label,code] of cases){
    const result=evaluateStrategy(example(label),request);
    assert.equal(result.signal,'reject',label);
    assert.ok(result.reasons.some(reason=>reason.code===code),label);
  }
  const positive=example('retroceso confirmado');
  assert.equal(evaluateStrategy({...positive,costFloorPct:2},request).reasons[0].code,'COST_EXCEEDS_ROOM');
  const reversal=positive.closed.day.map((row,index)=>index>=positive.closed.day.length-48?bar(row.t,97):row);
  assert.equal(evaluateStrategy({...positive,closed:{...positive.closed,day:reversal}},request).reasons[0].code,'PULLBACK_TREND');
  assert.equal(evaluateStrategy({...positive,closed:{...positive.closed,day:positive.closed.day.slice(0,-1)}},request).signal,'insufficient');
});

test('el reductor cancela una entrada pendiente si se rompe soporte o caduca el episodio',()=>{
  const signal=evaluateStrategy(example('retroceso confirmado'),request);
  const policy=configuredWatchPolicy(config);
  const watch=startWatch(signal,cut,policy)!;
  const pending=advance(watch,{kind:'buy-sent',at:cut},policy).state;
  const broken=advance(pending,{kind:'price',at:cut+1000,price:96},policy);
  assert.equal(broken.effect,'cancel-buy');
  assert.equal(broken.state.blocked,'PULLBACK_SUPPORT');
  const late=advance(pending,{kind:'clock',at:cut+policy.pendingMs},policy);
  assert.equal(late.effect,'cancel-buy');
  assert.equal(late.state.blocked,'BUY_WAIT_EXPIRED');
});

test('la señal archivada se reproduce como compra única y sigue sin capacidad de ejecución',async()=>{
  const input=example('retroceso confirmado');
  const fixed=evaluateStrategy(input,request);
  const options={config,fixed,costPerSidePct:.1};
  const warmup={...input.closed,short:[...input.closed.short],day:[...input.closed.day],micro:[...input.closed.micro],week:[],macro:[]};
  const replay=new StrategyReplay({id:'verification',from:cut,end:cut+60_000,stopEntriesAt:cut+60_000},market,
    {costPerSidePct:.1,capitalUsdt:100,delaySeconds:1},[{id:'trend',request}],warmup,options);
  const seconds=Array.from({length:60},(_,i)=>bar(cut+i*1000,i<4?98:i<10?98.6:97));
  await replay.append(seconds,new AbortController().signal,async()=>{});
  const metrics=replay.summarize()[0].scenarios.base.conservative;
  assert.equal(metrics.closed,1);
  assert.ok(metrics.net<0);
  const monitor=new StrategyMonitor({families:['trend-pullback'],context:()=>input});
  assert.equal(monitor.canActivate('demo','trend-pullback'),false);
  assert.equal(monitor.canActivate('real','trend-pullback'),false);
});
