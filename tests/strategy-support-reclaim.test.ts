import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSymbols } from '../server/demo';
import { StrategyMonitor } from '../server/strategy-monitor';
import { StrategyReplay } from '../server/strategy-replay';
import { marketStrategyIssues, strategyFromProposal } from '../shared/strategies/config';
import { experimentExit, supportReclaimDefaults } from '../shared/strategies/parameters';
import { evaluateStrategy } from '../shared/strategies/registry';
import { advance, startWatch, watchPolicy } from '../shared/strategies/watch';
import type { BotConfig } from '../shared/types';
import { bar, bars, context, cut, minute } from './helpers/strategy-bars';

const request={id:'support-reclaim',revision:1,params:{...supportReclaimDefaults,entryTrailingPercent:.5,exitPercent:.8}} as const;
type Example='soporte recuperado'|'rebote bajo soporte'|'nuevo mínimo'|'comprobación fallida'|'barrido hondo'|'sin visitas'|'sin comprobación';

function example(label:Example){
  const size=label==='sin comprobación'?11:5;
  const index=280-size;
  const short=bars(280,minute,cut,102).map(row=>bar(row.t,102,104,101.5));
  short[60]=bar(short[60].t,100.1,102,100);
  if(label!=='sin visitas')short[180]=bar(short[180].t,100.15,102,100.05);
  short[index]=bar(short[index].t,99.8,102,label==='barrido hondo'?98.8:99.5);
  for(let i=index+1;i<short.length-1;i++){
    const price=label==='rebote bajo soporte'?(i%2===0?99.9:100.3):100.6;
    short[i]=bar(short[i].t,price,101,Math.min(price,100.3));
  }
  const latest=short.at(-1)!;
  short[short.length-1]=label==='nuevo mínimo'?bar(latest.t,100.35,100.8,99.3):
    label==='comprobación fallida'?bar(latest.t,100.35,100.8,99.8):
    label==='sin comprobación'?bar(latest.t,100.6,101,100.3):
    label==='rebote bajo soporte'?bar(latest.t,99.9,100.3,99.8):bar(latest.t,100.35,100.8,100.1);
  return context({short,micro:bars(24,15_000,cut,Number(short.at(-1)!.c))});
}

test('congela un piso con dos visitas, exige tres cierres y espera una vela posterior de comprobación',()=>{
  const input=example('soporte recuperado');
  assert.equal(evaluateStrategy({...input,at:cut-2*minute},request).reasons[0].code,'SUPPORT_RECOVERY_WAIT');
  assert.equal(evaluateStrategy({...input,at:cut-minute},request).reasons[0].code,'SUPPORT_RETEST_WAIT');
  const result=evaluateStrategy(input,request);
  assert.equal(result.signal,'ready');
  assert.equal(result.rule?.kind,'support-reclaim');
  if(result.rule?.kind==='support-reclaim'){
    assert.equal(result.rule.reference,'100');
    assert.equal(result.rule.low,'99.5');
    assert.equal(result.rule.visits,2);
    assert.equal(result.rule.retestAt,cut);
  }
  const later=bar(cut,80,120,79);
  assert.deepEqual(evaluateStrategy({...input,closed:{...input.closed,short:[...input.closed.short,later]}},request),result);
  const range=evaluateStrategy(input,{id:'range',revision:1,params:{zoneFraction:.2,entryTrailingPercent:.5,exitPercent:.8,breakBufferPct:.2}});
  assert.equal(range.signal,'reject');
  assert.ok(range.reasons.some(reason=>reason.code==='RANGE_BROKE_FLOOR'));
});

test('los contraejemplos rechazan el piso sin visitas, un nuevo mínimo, el barrido profundo y la caducidad',()=>{
  const cases=[
    ['rebote bajo soporte','watch','SUPPORT_RECOVERY_WAIT'],
    ['nuevo mínimo','reject','SUPPORT_NEW_LOW'],
    ['comprobación fallida','reject','SUPPORT_RETEST_FAILED'],
    ['barrido hondo','reject','SUPPORT_SWEEP_TOO_DEEP'],
    ['sin visitas','reject','SUPPORT_UNVERIFIED'],
    ['sin comprobación','reject','SUPPORT_TIMEOUT'],
  ] as const;
  for(const [label,status,code] of cases){
    const result=evaluateStrategy(example(label),request);
    assert.equal(result.signal,status,label);
    assert.equal(result.reasons[0].code,code,label);
  }
  const input=example('soporte recuperado');
  assert.equal(evaluateStrategy({...input,costFloorPct:5},request).reasons[0].code,'COST_EXCEEDS_ROOM');
  const short=input.closed.short.slice(0,-1);
  assert.equal(evaluateStrategy({...input,closed:{...input.closed,short}},request).signal,'insufficient');
});

test('una compra pendiente admite tocar el piso pero se cancela si lo pierde o marca un mínimo más bajo',()=>{
  const signal=evaluateStrategy(example('soporte recuperado'),request);
  const policy=watchPolicy('support-reclaim');
  const pending=advance(startWatch(signal,cut,policy)!,{kind:'buy-sent',at:cut},policy).state;
  assert.equal(advance(pending,{kind:'price',at:cut+1000,price:100},policy).state.phase,'pending');
  assert.equal(advance(pending,{kind:'minute-close',at:cut+1000,price:100},policy).effect,'cancel-buy');
  const invalid=advance(pending,{kind:'price',at:cut+1000,price:99.3},policy);
  assert.equal(invalid.effect,'cancel-buy');
  assert.equal(invalid.state.blocked,'SUPPORT_NEW_LOW');
});

test('reproduce la señal como una compra simulada y mantiene la activación bloqueada',async()=>{
  const input=example('soporte recuperado');
  const fixed=evaluateStrategy(input,request);
  const config:BotConfig={symbol:input.symbol,capitalMode:'amount',capital:100,reservePercent:0,activationMode:'none',
    activationValue:0,entryTrailingPercent:.5,sellPercent:100,partialConfirmed:false,...experimentExit(request.params),
    marketStrategy:strategyFromProposal(request)};
  assert.equal(marketStrategyIssues(config).length,0);
  assert.ok(marketStrategyIssues({...config,loop:true}).some(issue=>issue.field==='loop'));
  const market=demoSymbols.find(info=>info.symbol===input.symbol)!;
  const {micro,short,day}=input.closed;
  const replay=new StrategyReplay({id:'verification',from:cut,end:cut+minute,stopEntriesAt:cut+minute},market,
    {capitalUsdt:100,costPerSidePct:.1,delaySeconds:1},[{id:'support-reclaim',request}],
    {micro:[...micro],short:[...short],day:[...day],week:[],macro:[]},{config,fixed,costPerSidePct:.1});
  const seconds=Array.from({length:60},(_,index)=>bar(cut+index*1000,index<4?100.35:index<10?101:99.5));
  await replay.append(seconds,new AbortController().signal,async()=>{});
  assert.equal(replay.summarize()[0].scenarios.base.conservative.closed,1);

  const monitor=new StrategyMonitor({families:['support-reclaim'],context:()=>input});
  assert.equal(monitor.canActivate('demo','support-reclaim'),false);
  assert.equal(monitor.canActivate('real','support-reclaim'),false);
});
