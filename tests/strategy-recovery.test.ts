import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Demo } from '../server/demo';
import { Engine } from '../server/engine';
import { Store } from '../server/store';
import { StrategyAdmission } from '../server/strategy-admission';
import { strategyRule } from '../shared/strategies/config';
import { STOP_PROFILES_KEY, expandProtectionTiers, type StopProtectionProfile } from '../shared/stop-protection';
import type { BotConfig, RobotPreset } from '../shared/types';
import type { SignalDecision } from '../shared/strategies/types';

async function fixture(){
  const store=new Store(':memory:'),gateway=new Demo(store);
  let now=Math.floor(Date.now()/60_000)*60_000+1000;
  const engine=new Engine(store,gateway,()=>now);
  const profile:StopProtectionProfile={id:randomUUID(),name:'Tramos de prueba',tiers:expandProtectionTiers([{rise:1.5,mode:'stop',gain:.3}])};
  store.set(STOP_PROFILES_KEY,[profile]);
  store.set('demo-price-BTCUSDT','100');
  const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:0,entryTrailingPercent:.5,
    activationMode:'none',activationValue:0,exitMode:'stop',exitPercent:1,sellPercent:100,partialConfirmed:false,stopProtection:profile,
    marketStrategy:{kind:'range',version:1,floor:'100',ceiling:'104',zoneFraction:.2,breakBufferPct:.2,sessionMinutes:60,maxPendingSeconds:120}};
  const preset:RobotPreset={id:randomUUID(),environment:'demo',config,sortOrder:0,createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString()};
  store.savePreset(preset);
  const decision:SignalDecision={strategyId:'range',revision:1,signal:'ready',setupFit:85,
    reasons:[],rule:strategyRule(config.marketStrategy!),decidedAt:now,validUntil:now+60_000};
  engine.strategyMonitor.setSource({families:['range'],context:symbol=>({symbol,at:now,costFloorPct:.2,
    closed:{short:[{t:Math.floor(now/60_000)*60_000-60_000,o:'100',h:'101',l:'100',c:'100',trades:1,
      baseVolume:'1',quoteVolume:'100',takerBuyBase:'1',takerBuyQuote:'100'}],micro:[],day:[],week:[],macro:[]}})});
  engine.strategyMonitor.decision=()=>decision;
  const preview=await engine.preview(config);
  const review=new StrategyAdmission(()=>now).issue({preset,decision,effectiveConfig:engine.effectiveStrategyConfig(config),
    ledgerScope:engine.profileKey(),marketDigest:preview.marketDigest,evidenceId:randomUUID()});
  const start=()=>engine.create(config,randomUUID(),preset.id,undefined,undefined,undefined,undefined,review);
  const tick=(value:string)=>engine.observeMarketTrade(config.symbol,value,++now);
  return {store,gateway,engine,start,tick,clock:()=>now,config};
}

test('una ruptura efímera durante la validación del saldo cancela la entrada sin enviarla',async()=>{
  const f=await fixture();
  try{
    const bot=await f.start();
    f.tick('100.1');
    const original=f.gateway.account.bind(f.gateway);
    f.gateway.account=async()=>{f.tick('99');f.tick('100.1');return original();};
    await f.engine.runPursuits();
    await f.engine.runPursuits();
    assert.equal(f.store.bot(bot.id).marketStrategyState?.lastReason,'RANGE_HARD_BREAK');
    assert.equal(f.store.bot(bot.id).entrySubmitted,false);
    assert.equal((await f.gateway.openOrders(f.config.symbol)).length,0);
  }finally{f.store.close();}
});

test('tras reiniciar sin señal, la conciliación cancela el resto del BUY y protege el fill parcial',async()=>{
  const f=await fixture();
  try{
    const bot=await f.start();
    f.tick('100.1');
    await f.engine.runPursuits();
    assert.equal(f.store.bot(bot.id).entryOrder?.status,'NEW');
    await f.gateway.inject(bot.entryClientId,'partial');
    const restarted=new Engine(f.store,f.gateway,f.clock);
    await restarted.reconcile();
    const recovered=f.store.bot(bot.id);
    assert.equal(recovered.marketStrategyState?.watch.phase,'holding');
    assert.equal(recovered.entryOrder?.status,'CANCELED');
    assert.equal(recovered.exitOrder?.side,'SELL');
    assert.ok(recovered.buyQty);
    await restarted.reconcile();
    assert.equal((await f.gateway.openOrders(f.config.symbol)).filter(order=>order.side==='SELL').length,1);
  }finally{f.store.close();}
});
