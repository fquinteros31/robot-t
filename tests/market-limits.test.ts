import test from 'node:test';
import assert from 'node:assert/strict';
import { configMarketErrors, priceRange, rangeHint, trailingRange } from '../shared/market-limits';
import { validatePresetMarkets } from '../server/preset-validation';
import { demoSymbols } from '../server/demo';
import { Demo } from '../server/demo';
import { Store } from '../server/store';
import { configSchema, entryParams, price } from '../server/rules';
import { BinanceError } from '../server/binance';
import { ReadBudgetError } from '../server/read-budget';
import { BackgroundPausedError } from '../server/trading-priority';
import type { BotConfig, SymbolInfo } from '../shared/types';

const config:BotConfig={symbol:'BTCUSDT',capitalMode:'amount',capital:100,reservePercent:1,entryTrailingPercent:.5,activationMode:'none',activationValue:0,exitMode:'trailing',exitPercent:1,sellPercent:100,partialConfirmed:false};
const info:SymbolInfo={...demoSymbols[0],filters:demoSymbols[0].filters.map(f=>f.filterType==='TRAILING_DELTA'?{...f,minTrailingAboveDelta:10,maxTrailingAboveDelta:2000,minTrailingBelowDelta:20,maxTrailingBelowDelta:1000}:f)};

test('saving may defer temporary Binance failures while strict validation still fails',async()=>{
  const rows=[{environment:'real' as const,config}];
  for(const code of [-1001,-1007,-1006,-1003,-1021]){
    const offline=async():Promise<SymbolInfo[]>=>{throw new BinanceError(code);};
    assert.deepEqual(await validatePresetMarkets(rows,offline,undefined,true),['BTCUSDT']);
    await assert.rejects(validatePresetMarkets(rows,offline),/No se guardaron/);
  }
  const inputs={ticker:async()=>{throw new BinanceError(-1001);},usdtTotal:async()=>{throw new BinanceError(-1001);}};
  assert.deepEqual(await validatePresetMarkets(rows,async()=>[info],inputs,true),['BTCUSDT']);
  assert.deepEqual(await validatePresetMarkets([{environment:'real',config:{...config,capitalMode:'percent'}}],async()=>[info],{...inputs,ticker:async()=> '64250'},true),['BTCUSDT']);
});

test('deferred saves still reject known invalid filters, nonexistent markets and credentials',async()=>{
  for(const invalid of [{...config,entryTrailingPercent:.05},{...config,symbol:'OTHERUSDT'}])
    await assert.rejects(validatePresetMarkets([{environment:'real',config:invalid}],async()=>[info],undefined,true),/No se guardaron/);
  for(const code of [-2015,-2014,-1022,-1121])
    await assert.rejects(validatePresetMarkets([{environment:'real',config}],async()=>{throw new BinanceError(code);},undefined,true),/No se guardaron/);
  await assert.rejects(validatePresetMarkets([{environment:'real',config},{environment:'real',config:{...config,exitPercent:11}}],async()=>[info],{ticker:async()=>{throw new BinanceError(-1001);},usdtTotal:async()=> '1000'},true),/Fila 2.*Trailing SELL/);
});

test('saving defers an exhausted read budget and a pause for trading priority', async()=>{
  const rows=[{environment:'real' as const,config}];
  for(const error of [new ReadBudgetError(),new BackgroundPausedError()]){
    const unavailable=async()=>{throw error;};
    assert.deepEqual(await validatePresetMarkets(rows,unavailable,undefined,true),['BTCUSDT']);
    const inputs={ticker:unavailable,usdtTotal:unavailable};
    assert.deepEqual(await validatePresetMarkets(rows,async()=>[info],inputs,true),['BTCUSDT']);
    await assert.rejects(validatePresetMarkets(rows,async()=>[info],inputs),/No se guardaron/);
    await assert.rejects(validatePresetMarkets([{...rows[0],config:{...config,exitPercent:11}}],async()=>[info],inputs,true),/Trailing SELL/);
  }
});
test('symbol-specific BUY and SELL ranges, Spanish hints and exact BIPS steps',()=>{
  assert.deepEqual(trailingRange(info,'BUY'),{min:.1,max:20,step:.01});
  assert.deepEqual(trailingRange(info,'SELL'),{min:.2,max:10,step:.01});
  assert.equal(rangeHint(trailingRange(info,'BUY')!),'Permitido: 0,1% a 20% · pasos de 0,01%.');
  assert.match(configMarketErrors({...config,entryTrailingPercent:.05},info)[0],/Trailing BUY.*0,1%.*20%/);
  assert.match(configMarketErrors({...config,entryTrailingPercent:.105},info)[0],/pasos de 0,01%/);
  for(const entryTrailingPercent of [.1,.29,20])assert.deepEqual(configMarketErrors({...config,entryTrailingPercent},info),[]);
  assert.match(configMarketErrors({...config,exitPercent:.1},info)[0],/Trailing SELL.*0,2%.*10%/);
  assert.deepEqual(configMarketErrors({...config,exitMode:'stop',exitPercent:.05},info),[]);
  assert.match(configMarketErrors({...config,pursuit:{entryTrailingPercent:.05,exitMode:'trailing',exitPercent:1}},info)[0],/segunda entrada/);
});
test('exact activation price respects PRICE_FILTER without silent rounding',()=>{
  assert.deepEqual(priceRange(info),{min:.01,max:10000000,step:.01});
  for(const activationValue of [.001,1.005,10000000.01])assert.match(configMarketErrors({...config,activationMode:'price',activationValue},info)[0],/Activation Price/);
  assert.deepEqual(configMarketErrors({...config,activationMode:'price',activationValue:65000.01},info),[]);
});
test('save/import validation rejects invalid settings before persistence and deduplicates symbol reads by environment',async()=>{
  let calls=0;const symbols=async()=>{calls++;return [info];};
  await assert.rejects(()=>validatePresetMarkets([{environment:'demo',config:{...config,entryTrailingPercent:.05}}],symbols),/Trailing BUY/);
  await assert.rejects(()=>validatePresetMarkets([{environment:'demo',config},{environment:'demo',config:{...config,exitPercent:11}}],symbols),/Trailing SELL/);
  calls=0;await validatePresetMarkets([{environment:'demo',config},{environment:'demo',config},{environment:'testnet',config}],symbols);assert.equal(calls,2);
  await assert.rejects(()=>validatePresetMarkets([{environment:'demo',config:{...config,symbol:'OTHERUSDT'}}],symbols),/símbolo no compatible/);
  assert.equal(trailingRange({...info,allowTrailingStop:false},'BUY'),undefined);
});
test('create/import checks quantity and notional but defers activation relative to the live quote',async()=>{
  const store=new Store(':memory:');try{
    const gateway=new Demo(store);
    const inputs={ticker:async()=>gateway.ticker('BTCUSDT'),usdtTotal:async()=>{const account=await gateway.account();return account.balances.find(b=>b.asset==='USDT')!.free;}};
    await validatePresetMarkets([{environment:'demo',config}],()=>gateway.symbols(),inputs);
    await assert.rejects(()=>validatePresetMarkets([{environment:'demo',config:{...config,capital:1}}],()=>gateway.symbols(),inputs),/MIN_NOTIONAL|LOT_SIZE/);
    await assert.rejects(()=>validatePresetMarkets([{environment:'demo',config:{...config,sellPercent:.01,partialConfirmed:true}}],()=>gateway.symbols(),inputs),/MIN_NOTIONAL|LOT_SIZE/);
    await validatePresetMarkets([{environment:'demo',config:{...config,activationMode:'price',activationValue:64000}}],()=>gateway.symbols(),inputs);
    assert.throws(()=>entryParams({...config,activationMode:'price',activationValue:64000},info,'64250','100'),/superar el precio actual/);
    await assert.rejects(()=>validatePresetMarkets([{environment:'demo',config:{...config,capitalMode:'percent',capital:.01}}],()=>gateway.symbols(),inputs),/MIN_NOTIONAL|LOT_SIZE/);
    // Preparing configurations may exceed free balance, preserving existing behavior.
    await validatePresetMarkets([{environment:'demo',config:{...config,capital:2000}}],()=>gateway.symbols(),inputs);
    assert.equal(store.bots().length,0);assert.equal(store.presets().length,0);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM demo_orders').get()!.n,0);
  }finally{store.close();}
});
test('CSV reports every invalid row and shares price and balance reads per environment',async()=>{
  let priceCalls=0,balanceCalls=0;
  const inputs={ticker:async()=>{priceCalls++;return '64250';},usdtTotal:async()=>{balanceCalls++;return '1000';}};
  await assert.rejects(()=>validatePresetMarkets([
    {environment:'demo',config:{...config,entryTrailingPercent:.05}},
    {environment:'demo',config:{...config,capital:1}},
    {environment:'demo',config:{...config,activationMode:'price',activationValue:64000.005}}
  ],async()=>[info],inputs),error=>{assert(error instanceof Error);assert.match(error.message,/No se guardaron/);assert.match(error.message,/Fila 1 · BTCUSDT:.*Trailing BUY/);assert.match(error.message,/Fila 2 · BTCUSDT:.*MIN_NOTIONAL/);assert.match(error.message,/Fila 3 · BTCUSDT:.*Activation Price.*pasos/);return true;});
  assert.equal(priceCalls,1);
  priceCalls=0;
  await validatePresetMarkets([{environment:'demo',config:{...config,capitalMode:'percent',capital:20}},{environment:'demo',config:{...config,capitalMode:'percent',capital:30}}],async()=>[info],inputs);
  assert.equal(priceCalls,1);assert.equal(balanceCalls,1);
});
test('CYPHB percentage preset imports unchanged even when the tick exceeds the configured rise',async()=>{
  // User CSV: CYPHBUSDT|10:29:50, amount 100, trailing .3, activation percent .3,
  // 90 seconds, one pursuit .6, trailing sell 1.6, sell 100%.
  const cyph:SymbolInfo={...demoSymbols[0],symbol:'CYPHBUSDT',baseAsset:'CYPHB',filters:demoSymbols[0].filters.map(f=>f.filterType==='PRICE_FILTER'?{...f,minPrice:'0.01',tickSize:'0.01'}:f)};
  const row=configSchema.parse({...config,symbol:'CYPHBUSDT',scheduledLocal:'10:29:50',entryTrailingPercent:.3,activationMode:'percent',activationValue:.3,cancelDropPercent:2,cancelAfterMinutes:120,pursuit:{entryTrailingPercent:.6,exitMode:'trailing',exitPercent:1.6},exitPercent:1.6});
  const original=structuredClone(row);
  await validatePresetMarkets([{environment:'real',config:row}],async()=>[cyph],{ticker:async()=>'.05',usdtTotal:async()=>{throw new Error('Fixed capital needs no balance lookup');}});
  assert.deepEqual(row,original);
  // Floor(.05 * 1.003 / .01) * .01 used to equal .05 and reject the order.
  assert.equal(price('.05015',cyph),'0.05');
  const params=entryParams(row,cyph,'.05','100');assert.equal(params.stopPrice,'0.06');assert.ok(Number(params.quantity)*Number(params.stopPrice)<100);
  assert.equal(entryParams({...row,activationValue:20},cyph,'.05','100').stopPrice,'0.06');
  assert.deepEqual(configMarketErrors({...row,activationMode:'none',activationValue:0},cyph),[]);
  assert.match(configMarketErrors({...row,activationValue:0},cyph)[0],/mayor que 0/);
});
