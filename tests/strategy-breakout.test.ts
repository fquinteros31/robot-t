import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSymbols } from '../server/demo';
import { StrategyMonitor } from '../server/strategy-monitor';
import { StrategyReplay } from '../server/strategy-replay';
import { marketStrategyIssues, strategyFromProposal } from '../shared/strategies/config';
import { breakoutDefaults, experimentExit } from '../shared/strategies/parameters';
import { evaluateStrategy } from '../shared/strategies/registry';
import { advance, startWatch, watchPolicy } from '../shared/strategies/watch';
import type { BotConfig } from '../shared/types';
import { bar, bars, context, cut, minute } from './helpers/strategy-bars';

const request={id:'breakout',revision:1,params:{...breakoutDefaults,entryTrailingPercent:.5,exitPercent:.8}} as const;
type Example='ruptura confirmada'|'mecha'|'volumen bajo'|'cierre bajo el techo'|'comprobación fallida'|'sin comprobación'|'extensión';
function example(label:Example){
  const count=label==='sin comprobación'?11:3;
  const firstIndex=280-count;
  const rows=bars(280,minute,cut,99.8).map(row=>bar(row.t,99.8,100,99));
  const firstAt=rows[firstIndex].t;
  if(label==='mecha'){
    rows[firstIndex]=bar(firstAt,99.8,100.9,99.5,99.8,200);
  }else{
    rows[firstIndex]=bar(firstAt,100.6,100.8,99.8,99.8,label==='volumen bajo'?140:200);
    rows[firstIndex+1]=label==='cierre bajo el techo'?bar(firstAt+minute,99.6,100.8,99.5,100.6):
      bar(firstAt+minute,100.9,label==='extensión'?102.2:101,100.5,100.6);
    for(let index=firstIndex+2;index<rows.length;index++){
      const t=rows[index].t;
      rows[index]=label==='sin comprobación'?bar(t,101,101.2,100.7):bar(t,100.4,101,label==='comprobación fallida'?99.9:100.1,100.9);
    }
  }
  const micro=bars(24,15_000,cut,Number(rows.at(-1)!.c));
  return context({short:rows,micro});
}

test('la ruptura fija el techo antes del primer cierre y espera una comprobación posterior',()=>{
  const input=example('ruptura confirmada');
  assert.equal(evaluateStrategy({...input,at:cut-2*minute},request).reasons[0].code,'BREAKOUT_SECOND_CLOSE');
  assert.equal(evaluateStrategy({...input,at:cut-minute},request).reasons[0].code,'BREAKOUT_RETEST_WAIT');
  const signal=evaluateStrategy(input,request);
  assert.equal(signal.signal,'ready');
  assert.equal(signal.rule?.kind,'breakout');
  if(signal.rule?.kind==='breakout'){
    assert.equal(signal.rule.reference,'100');
    assert.equal(signal.rule.retestAt,cut);
    assert.equal(signal.rule.volumeRatio,2);
  }
  const future=bar(cut,110,120,10);
  assert.deepEqual(evaluateStrategy({...input,closed:{...input.closed,short:[...input.closed.short,future]}},request),signal);
  const range=evaluateStrategy(input,{id:'range',revision:1,
    params:{zoneFraction:.2,entryTrailingPercent:.5,exitPercent:.8,breakBufferPct:.2}});
  assert.equal(range.signal,'reject');
  assert.ok(range.reasons.some(reason=>reason.code==='RANGE_BROKE_CEILING'));
});

test('una mecha no activa y los contraejemplos explican por qué la ruptura quedó invalidada',()=>{
  const expectations=[
    ['mecha','watch','BREAKOUT_WAIT_CLOSE'],
    ['volumen bajo','reject','BREAKOUT_VOLUME'],
    ['cierre bajo el techo','reject','BREAKOUT_LOST_LEVEL'],
    ['comprobación fallida','reject','BREAKOUT_RETEST_FAILED'],
    ['sin comprobación','reject','BREAKOUT_TIMEOUT'],
    ['extensión','reject','BREAKOUT_EXTENSION'],
  ] as const;
  for(const [label,expected,code] of expectations){
    const result=evaluateStrategy(example(label),request);
    assert.equal(result.signal,expected,label);
    assert.equal(result.reasons[0].code,code,label);
  }
  const gap=example('ruptura confirmada');
  assert.equal(evaluateStrategy({...gap,closed:{...gap.closed,short:gap.closed.short.slice(0,-1)}},request).signal,'insufficient');
});

test('una compra pendiente se cancela al cerrar bajo el techo o al superar el precio máximo',()=>{
  const signal=evaluateStrategy(example('ruptura confirmada'),request);
  const policy=watchPolicy('breakout');
  const pending=advance(startWatch(signal,cut,policy)!,{kind:'buy-sent',at:cut},policy).state;
  const lost=advance(pending,{kind:'minute-close',at:cut+minute/2,price:99.9},policy);
  assert.equal(lost.effect,'cancel-buy');
  assert.equal(lost.state.blocked,'BREAKOUT_LOST_LEVEL');
  const extended=advance(pending,{kind:'price',at:cut+1000,price:102},policy);
  assert.equal(extended.effect,'cancel-buy');
  assert.equal(extended.state.blocked,'BREAKOUT_EXTENSION');
});

test('el plazo del episodio usa el reloj del motor aunque la regla guarde la hora de intercambio',()=>{
  const signal=evaluateStrategy(example('ruptura confirmada'),request);
  assert.equal(signal.rule?.kind,'breakout');
  if(signal.rule?.kind!=='breakout')return;
  const offset=12_000;
  const localAt=cut+offset;
  const policy={...watchPolicy('breakout'),pendingMs:10*minute};
  const adjusted={...signal,decidedAt:localAt,validUntil:signal.validUntil+offset,clockOffsetMs:offset};
  const pending=advance(startWatch(adjusted,localAt,policy)!,{kind:'buy-sent',at:localAt},policy).state;
  assert.equal(pending.pendingExpiresAt,signal.rule.confirmBy+offset);
});

test('la reproducción de una señal permite una compra simulada y mantiene cerrada la activación',async()=>{
  const input=example('ruptura confirmada');
  const fixed=evaluateStrategy(input,request);
  const config:BotConfig={symbol:input.symbol,capitalMode:'amount',capital:100,reservePercent:0,
    activationMode:'none',activationValue:0,entryTrailingPercent:.5,sellPercent:100,partialConfirmed:false,
    ...experimentExit(request.params),marketStrategy:strategyFromProposal(request)};
  assert.equal(marketStrategyIssues(config).length,0);
  assert.ok(marketStrategyIssues({...config,loop:true}).some(issue=>issue.field==='loop'));

  const {micro,short,day}=input.closed;
  const replay=new StrategyReplay({id:'verification',from:cut,end:cut+minute,stopEntriesAt:cut+minute},
    demoSymbols.find(info=>info.symbol===input.symbol)!,{capitalUsdt:100,costPerSidePct:.1,delaySeconds:1},
    [{id:'breakout',request}],{micro:[...micro],short:[...short],day:[...day],week:[],macro:[]},
    {config,fixed,costPerSidePct:.1});
  const seconds=Array.from({length:60},(_,index)=>bar(cut+index*1000,index<4?100.4:index<10?101.1:99.8));
  await replay.append(seconds,new AbortController().signal,async()=>{});
  assert.equal(replay.summarize()[0].scenarios.base.conservative.closed,1);
  const monitor=new StrategyMonitor({families:['breakout'],context:()=>input});
  assert.equal(monitor.canActivate('demo','breakout'),false);
  assert.equal(monitor.canActivate('real','breakout'),false);
});
