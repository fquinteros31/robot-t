import test from 'node:test';
import assert from 'node:assert/strict';
import { StrategyMonitor } from '../server/strategy-monitor';
import { bar, context, cut, minute } from './helpers/strategy-bars';

test('el monitor conserva una ruptura entre sondeos sin reemplazar la cotización reciente por un evento atrasado',()=>{
  const symbol='BTCUSDT';
  const monitor=new StrategyMonitor({families:['range'],context:()=>context()});
  monitor.track(symbol);
  monitor.observeTrade(symbol,100.4,cut,cut);
  monitor.observeTrade(symbol,99.6,cut-100,cut-100);
  monitor.observeTrade(symbol,100.3,cut+100,cut+100);
  const batch=monitor.take(symbol,cut+100);
  assert.equal(batch.healthy,true);
  assert.equal(batch.quote?.price,100.3);
  assert.equal(batch.quote?.low,99.6);
  assert.equal(batch.quote?.exchangeAt,cut+100);
  monitor.resetExtremes(symbol,cut+100);
  assert.equal(monitor.take(symbol,cut+100).quote?.low,100.3);
  monitor.observeTrade(symbol,100.4,cut+6000,cut+6000);
  assert.equal(monitor.take(symbol,cut+6000).quote?.gapAt,cut+6000);
  assert.equal(monitor.take(symbol,cut+6000).healthy,false);
  monitor.setSource(undefined);
  assert.equal(monitor.canActivate('demo','range'),false);
  assert.equal(monitor.take(symbol,cut+6000).quote,undefined);
});

test('el monitor identifica un cierre faltante con relojes distintos aunque lleguen precios actuales',()=>{
  const symbol='BTCUSDT';
  let exchange=cut;
  const offset=12_000;
  const monitor=new StrategyMonitor({families:['range'],context:()=>context({
    short:[bar(exchange-minute,100)],
  },exchange)});
  monitor.track(symbol);
  monitor.observeTrade(symbol,100,exchange,exchange+offset);
  const initial=monitor.take(symbol,exchange+offset,exchange);
  assert.equal(initial.healthy,true);
  assert.equal(initial.minutes.at(-1)?.at,cut);

  exchange+=2*minute;
  monitor.observeTrade(symbol,100.4,exchange,exchange+offset);
  const recovered=monitor.take(symbol,exchange+offset,exchange);
  assert.equal(recovered.minuteGapAt,exchange);
  assert.equal(recovered.quote?.price,100.4);
  assert.equal(recovered.minutes.at(-1)?.at,exchange);
  monitor.watch([]);
  monitor.track(symbol);
  assert.equal(monitor.take(symbol,exchange+offset,exchange).minuteGapAt,undefined);
});
