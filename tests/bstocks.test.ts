import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store';
import { BStocksReader, bstockProducts } from '../server/bstocks';
import { buildRobotIndex, compareBStockSortValues, createBStockFilterStore, formatBStockDataAge, hasAnyRobot, visibleRetracement } from '../shared/bstocks';

test('catalog uses the Binance tag, retains suspended markets, and ignores misleading suffixes',()=>{
  assert.deepEqual(bstockProducts([
    {s:'BNBUSDT',q:'USDT',st:'TRADING',tags:['Layer1']},
    {s:'TSLABUSDT',q:'USDT',st:'BREAK',tags:['bStocks'],an:'Tesla'},
    {s:'TSLABBTC',q:'BTC',st:'TRADING',tags:['bStocks']},
  ]),[{symbol:'TSLABUSDT',status:'BREAK',name:'Tesla'}]);
});
test('changing or failing an interval preserves base statistics and uses coarse candles for long ranges',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-01T17:00:00Z'));
  const store=new Store(':memory:'),intervals=new Set<string>();
  const base={version:2,at:new Date(Date.now()).toISOString(),price:105,low:98,distance:(105/98-1)*100,redStreak:1,greenStreak:0,streakComplete:true,probability:61,volume:1234};
  store.set('bstocks-stats:TSLABUSDT:7:10:29::',base);
  const request=(async(input:string|URL|Request)=>{
    const url=new URL(String(input));if(url.pathname.endsWith('/price'))return Response.json({price:'105'});
    const interval=url.searchParams.get('interval')!;intervals.add(interval);
    const step=interval==='1d'?86400000:interval==='1h'?3600000:60000;
    const start=Number(url.searchParams.get('startTime')),end=Number(url.searchParams.get('endTime'));
    if(start===Date.parse('2026-11-01T00:00Z'))return Response.json([]);
    const rows=[];for(let at=start;at<=end&&rows.length<1000;at+=step)rows.push([at,at===Date.parse('2026-11-02T00:00Z')?'120':'100','125','95','100','1',at+step-1]);
    return Response.json(rows);
  }) as typeof fetch;
  try{
    const reader=new BStocksReader(store,()=>true,request);
    for(const from of ['2026-11-03T00:00Z','2026-11-02T00:00Z','2026-11-01T00:00Z']){
      const initial=reader.stats('TSLABUSDT',7,'10:29',from);assert.deepEqual(initial.stats,base);assert.equal(initial.comparison,undefined);
      for(let i=0;i<100&&reader.stats('TSLABUSDT',7,'10:29',from).comparisonPending;i++)await new Promise(resolve=>setImmediate(resolve));
      const result=reader.stats('TSLABUSDT',7,'10:29',from);assert.deepEqual(result.stats,base);assert.equal(result.error,undefined);
      if(from.includes('11-01')){assert.match(result.comparisonError!,/Sin precio/);assert.equal(result.comparison,undefined);}
      else{
        assert.ok(Math.abs(result.comparison!.returnPercent-(from.includes('11-02')?-12.5:5))<1e-8);
        assert.ok(Math.abs(result.comparison!.lowDistance!-(105/95-1)*100)<1e-8);
      }
    }
    assert.deepEqual(intervals,new Set(['1m','1d','1h']));
  }finally{store.close();}
});
test('future intervals stay empty and changing the lookback only refreshes the rolling low',async t=>{
  let now=Date.parse('2026-12-01T17:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const store=new Store(':memory:'),lookbackCalls:string[]=[],intervalCalls:{start:string;end:string}[]=[];
  const base={version:2,at:new Date(now).toISOString(),price:105,low:98,distance:(105/98-1)*100,redStreak:1,greenStreak:0,streakComplete:true,probability:61,volume:1234};
  const opening='15:00';
  store.set(`bstocks-stats:TSLABUSDT:7:${opening}::`,base);
  const from='2026-12-01T16:59:00Z',to='2026-12-01T17:01:00Z';
  const request=(async(input:string|URL|Request)=>{
    const url=new URL(String(input)),start=Number(url.searchParams.get('startTime'));
    assert.equal(url.pathname,'/api/v3/klines');
    const hourly=url.searchParams.get('interval')==='1h',step=hourly?3600000:60000;
    const end=Number(url.searchParams.get('endTime'));
    if(hourly)lookbackCalls.push(new Date(start).toISOString());
    else intervalCalls.push({start:new Date(start).toISOString(),end:new Date(end+1).toISOString()});
    const rows=[];for(let at=start;at<=end;at+=step){
      const after=at===Date.parse(to);
      rows.push([at,after?'102':'100',after?'150':'105',after?'50':'90','101','1',at+step-1]);
    }
    return Response.json(rows);
  }) as typeof fetch;
  try{
    const reader=new BStocksReader(store,()=>true,request);
    const future=reader.stats('TSLABUSDT',7,opening,to);
    assert.equal(future.comparisonPending,false);
    assert.equal(future.comparison,undefined);
    const changed=reader.stats('TSLABUSDT',14,opening,from,to);
    assert.equal(changed.stats?.price,105);
    assert.equal(changed.stats?.probability,61);
    assert.equal(changed.stats?.low,undefined);
    assert.equal(changed.pending,false);
    assert.equal(changed.lowPending,true);
    assert.equal(changed.comparison,undefined);
    assert.equal(changed.comparisonPending,false);
    assert.equal(changed.comparisonError,undefined);
    for(let i=0;i<20&&reader.stats('TSLABUSDT',14,opening).lowPending;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(lookbackCalls,['2026-11-17T17:00:00.000Z']);
    assert.deepEqual(intervalCalls,[]);
    assert.equal(new BStocksReader(store,()=>false,request).stats('TSLABUSDT',14,opening).stats?.low,90);
    now=Date.parse(to);
    assert.equal(reader.stats('TSLABUSDT',7,opening,from,to).comparisonPending,true);
    for(let i=0;i<20&&reader.stats('TSLABUSDT',7,opening,from,to).comparisonPending;i++)await new Promise(resolve=>setImmediate(resolve));
    const result=reader.stats('TSLABUSDT',7,opening,from,to).comparison;
    assert.ok(Math.abs(result!.returnPercent-2)<1e-8);
    assert.ok(Math.abs(result!.lowDistance!-(102/90-1)*100)<1e-8);
    assert.equal(result?.peakRise,5);
    assert.equal(result?.retracement,60);
    assert.deepEqual(intervalCalls,[
      {start:'2026-12-01T16:59:00.000Z',end:'2026-12-01T17:00:00.000Z'},
      {start:'2026-12-01T17:01:00.000Z',end:'2026-12-01T17:02:00.000Z'},
      {start:'2026-12-01T16:59:00.000Z',end:'2026-12-01T17:01:00.000Z'},
    ]);
  }finally{store.close();}
});
test('daily catalog persists across readers and retains previous data on failure',async()=>{
  const store=new Store(':memory:');let calls=0;
  const request=(async()=>{calls++;return Response.json({code:'000000',data:[{s:'TSLABUSDT',q:'USDT',st:'TRADING',tags:['bStocks']}]});}) as typeof fetch;
  try{
    const reader=new BStocksReader(store,()=>true,request);
    await Promise.all([reader.refresh(),reader.refresh()]);assert.equal(calls,1);
    await new BStocksReader(store,()=>true,request).refresh();assert.equal(calls,1);
    store.set('bstocks-catalog',{...reader.snapshot(),at:Date.now()-86400001});
    const failing=new BStocksReader(store,()=>true,(async()=>{throw new Error('offline');}) as typeof fetch);
    await failing.refresh();assert.equal(failing.snapshot().rows[0].symbol,'TSLABUSDT');assert.equal(failing.snapshot().warning,'offline');
  }finally{store.close();}
});
test('trading priority prevents catalog and statistics network reads',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-01T17:00:00Z'));
  const store=new Store(':memory:');let calls=0;
  try{
    const reader=new BStocksReader(store,()=>false,(async()=>{calls++;throw new Error('unexpected');}) as typeof fetch);
    await reader.refresh();assert.equal(reader.stats('TSLABUSDT',7,'10:29').pending,false);assert.equal(reader.stats('TSLABUSDT',7,'10:29').sessionState,'paused');assert.equal(calls,0);
  }finally{store.close();}
});
test('statistics use configured session opening, rolling lows and minute comparison',async t=>{
  const clock=Date.parse('2026-12-01T17:00:00Z');t.mock.method(Date,'now',()=>clock);
  const store=new Store(':memory:');const openings:number[]=[];
  const request=(async(input:string|URL|Request)=>{
    const url=new URL(String(input));if(url.pathname.endsWith('/24hr'))return Response.json({lastPrice:'105',quoteVolume:'12345'});
    if(url.pathname.endsWith('/price'))return Response.json({price:'105'});
    const start=Number(url.searchParams.get('startTime')),end=Number(url.searchParams.get('endTime'));
    const step=url.searchParams.get('interval')==='1h'?3600000:60000;
    if(end-start===450*60000-1)openings.push(start);
    const rows=[];for(let at=start;at<=end&&rows.length<1000;at+=step)rows.push([at,'100','106','98',at>=Date.parse('2026-11-30T00:00Z')?'99':'101','1',at+step-1]);
    return Response.json(rows);
  }) as typeof fetch;
  try{
    const reader=new BStocksReader(store,()=>true,request),from='2026-12-01T13:00:00Z';
    reader.stats('TSLABUSDT',7,'10:30',from);
    for(let i=0;i<100;i++){const metric=reader.stats('TSLABUSDT',7,'10:30',from);if(!metric.pending&&!metric.lowPending&&!metric.comparisonPending)break;await new Promise(resolve=>setImmediate(resolve));}
    const result=reader.stats('TSLABUSDT',7,'10:30',from);assert.equal(result.error,undefined);assert.ok(result.stats);
    assert.equal(result.stats.low,98);assert.ok(Math.abs(result.comparison!.returnPercent-5)<1e-8);assert.equal(result.stats.redStreak,1);assert.equal(result.stats.streakComplete,true);
    assert.equal(result.session?.peakRise,6);
    assert.ok(Math.abs(result.session!.retracement!-100/6)<1e-8);
    assert.ok(Math.abs(result.session!.lowDistance!-(105/98-1)*100)<1e-8);
    assert.ok(Math.abs(result.stats.retorno_1d!+1)<1e-8);
    assert.ok(Math.abs(result.stats.retorno_3d!-((1.01*1.01*.99-1)*100))<1e-8);
    assert.equal(result.stats.movimiento_fuerte_5d,false);
    assert.ok(openings.every(at=>new Date(at).toISOString().includes('T13:30:')));
    assert.ok(result.stats.probability);
  }finally{store.close();}
});
test('matching live and closed ranges use one quote and one set of session metrics',async t=>{
  const start='2026-12-09T14:29:00Z',close='2026-12-09T21:00:00Z';
  let now=Date.parse('2026-12-09T15:00:01Z'),latest='58.90',quoteReads=0,allowed=true;
  t.mock.method(Date,'now',()=>now);
  const store=new Store(':memory:'),symbol='RKLBBUSDT';
  store.set(`bstocks-base:${symbol}:11:29`,{version:2,at:new Date(now).toISOString(),price:57.77});
  store.set(`bstocks-low:${symbol}:7`,{at:new Date(now).toISOString(),low:55});
  const request=(async(input:string|URL|Request)=>{
    const url=new URL(String(input));
    if(url.pathname.endsWith('/price')){quoteReads++;return Response.json({price:latest});}
    if(url.pathname.endsWith('/24hr'))return Response.json({lastPrice:'57.77',quoteVolume:'1000'});
    const from=Number(url.searchParams.get('startTime')),to=Number(url.searchParams.get('endTime'));
    const step=url.searchParams.get('interval')==='1h'?3600000:60000;
    const rows=[];
    for(let at=from;at<=to&&rows.length<1000;at+=step)rows.push([at,'57.65','59.50','56','58','1',at+step-1]);
    return Response.json(rows);
  }) as typeof fetch;
  try{
    const reader=new BStocksReader(store,()=>allowed,request);
    async function read(to?:string){
      for(let i=0;i<100;i++){
        const result=reader.stats(symbol,7,'11:29',start,to);
        if(!result.pending&&!result.lowPending&&!result.comparisonPending)return result;
        await new Promise(resolve=>setImmediate(resolve));
      }
      assert.fail('Session calculation still pending');
    }
    const live=await read();
    assert.equal(live.sessionState,'live');
    assert.deepEqual(live.session,live.comparison);
    assert.equal(live.session?.fromPrice,57.65);
    assert.equal(live.price,58.90);
    assert.equal(live.priceAt,live.comparison?.toAt);
    assert.equal(quoteReads,1);
    now+=61_000;latest='59.10';
    const updated=await read();
    assert.deepEqual(updated.session,updated.comparison);
    assert.equal(updated.price,59.10);
    assert.equal(quoteReads,2);
    now=Date.parse(close)+60_000;
    const closed=await read(close);
    assert.equal(closed.sessionState,'closed');
    assert.deepEqual(closed.session,closed.comparison);
    assert.equal(closed.session?.toPrice,58);
    assert.equal((await read()).comparison?.toPrice,59.10);
    now=Date.parse('2026-12-10T13:00:00Z');
    allowed=false;
    assert.equal(reader.stats(symbol,7,'11:29').session,undefined);
    assert.equal(reader.stats(symbol,7,'11:29').sessionState,'out-of-session');
  }finally{store.close();}
});
test('retracement only appears above the chosen peak rise threshold',()=>{
  assert.equal(visibleRetracement(3,60,3),undefined);
  assert.equal(visibleRetracement(5,60,3),60);
  assert.equal(visibleRetracement(5,120,3),120);
  assert.equal(visibleRetracement(5,0,3),0);
});
test('filter storage validates per field and keeps applied values in memory when storage throws',()=>{
  const keyFor=(key:string)=>`${key}.default`,today=()=>'2026-12-02';
  const backing=new Map<string,string>([['bstocks-days.default','0'],['bstocks-start.default','25:00'],['bstocks-end.default','17:15'],['bstocks-until-now.default','false'],['bstocks-peak-threshold.default','-2']]);
  const backend={getItem:(key:string)=>backing.get(key)??null,setItem:(key:string,value:string)=>{backing.set(key,value);}};
  const store=createBStockFilterStore(backend,keyFor,today);
  const loaded=store.load();assert.equal(loaded.storageUnavailable,false);
  assert.deepEqual(loaded.filters,{days:'7',day:'2026-12-02',start:'10:30',end:'17:15',now:false,peakThreshold:'3'});
  assert.equal(store.save({...loaded.filters,days:'14',start:'13:45',now:true}),true);
  assert.deepEqual(store.load().filters,{days:'14',day:'2026-12-02',start:'13:45',end:'17:15',now:true,peakThreshold:'3'});

  const blockedStore=createBStockFilterStore({getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('blocked');}},keyFor,today);
  const blockedLoad=blockedStore.load();assert.equal(blockedLoad.storageUnavailable,true);
  assert.deepEqual(blockedLoad.filters,{days:'7',day:'2026-12-02',start:'10:30',end:'18:00',now:true,peakThreshold:'3'});
  assert.equal(blockedStore.save({...blockedLoad.filters,days:'21',start:'09:15'}),false);
  const kept=blockedStore.load();assert.equal(kept.storageUnavailable,true);
  assert.equal(kept.filters.days,'21');assert.equal(kept.filters.start,'09:15');

  const partialBacking=new Map<string,string>();
  const partialBackend={getItem:(key:string)=>partialBacking.get(key)??null,setItem:(key:string,value:string)=>{if(key.startsWith('bstocks-days'))throw new Error('blocked');partialBacking.set(key,value);}};
  const partialStore=createBStockFilterStore(partialBackend,keyFor,today);
  assert.equal(partialStore.save({days:'30',day:'2026-12-02',start:'08:00',end:'18:00',now:true,peakThreshold:'3'}),false);
  assert.equal(partialStore.load().filters.days,'30');assert.equal(partialStore.load().filters.start,'08:00');
  const fresh=createBStockFilterStore(partialBackend,keyFor,today).load();
  assert.equal(fresh.filters.days,'7');assert.equal(fresh.filters.start,'08:00');
});
test('robot index groups by symbol in one pass and counts environments separately',()=>{
  type Cfg={symbol:string;loop?:boolean;scheduledLocal?:string};
  const preset=(id:string,environment:string,config:Cfg)=>({id,environment,sortOrder:1,config});
  const index=buildRobotIndex([
    preset('a','demo',{symbol:'TSLABUSDT',scheduledLocal:'2026-12-03T10:29'}),
    preset('b','real',{symbol:'TSLABUSDT',scheduledLocal:'2026-12-03T11:00'}),
    preset('c','demo',{symbol:'TSLABUSDT'}),
    preset('d','testnet',{symbol:'TSLABUSDT',loop:true,scheduledLocal:'2026-12-03T10:29'}),
    preset('e','real',{symbol:'AAPLBUSDT',loop:true}),
  ]);
  const tsl=index.get('TSLABUSDT')!;
  assert.deepEqual(tsl.scheduled.map(p=>p.id),['a','b']);
  assert.deepEqual(tsl.scheduled.map(p=>p.environment),['demo','real']);
  assert.deepEqual(tsl.now.map(p=>p.id),['c']);
  assert.deepEqual(tsl.repeat.map(p=>p.id),['d']);
  assert.equal(tsl.scheduled.length+(tsl.now.length+tsl.repeat.length),4);
  assert.equal(hasAnyRobot(tsl),true);
  assert.equal(index.get('AAPLBUSDT')?.repeat.length,1);
  assert.equal(hasAnyRobot(index.get('MSFTBUSDT')),false);
});
test('missing sort values stay last in both directions and data age reads in Chilean Spanish labels',()=>{
  assert.ok(compareBStockSortValues(1,undefined,1)<0);
  assert.ok(compareBStockSortValues(1,undefined,-1)<0);
  assert.ok(compareBStockSortValues(undefined,2,1)>0);
  assert.ok(compareBStockSortValues(undefined,2,-1)>0);
  assert.ok(compareBStockSortValues(Number.NaN,2,-1)>0);
  assert.ok(compareBStockSortValues(2,Number.POSITIVE_INFINITY,1)<0);
  assert.equal(compareBStockSortValues(undefined,undefined,-1),0);
  assert.ok(compareBStockSortValues(2,10,1)<0);
  assert.ok(compareBStockSortValues(2,10,-1)>0);
  assert.ok(compareBStockSortValues('B','A',1)>0);
  const now=Date.parse('2026-12-02T15:00:00Z'),ago=(ms:number)=>new Date(now-ms).toISOString();
  assert.equal(formatBStockDataAge(ago(0),now),'hace pocos segundos');
  assert.equal(formatBStockDataAge(ago(30_000),now),'hace 30 s');
  assert.equal(formatBStockDataAge(ago(5*60_000),now),'hace 5 min');
  assert.equal(formatBStockDataAge(ago(2*3_600_000),now),'hace 2 h');
  assert.equal(formatBStockDataAge(ago(49*3_600_000),now),'hace 2 d');
  assert.equal(formatBStockDataAge(ago(-60_000),now),'hace pocos segundos');
  assert.equal(formatBStockDataAge('not-a-date',now),undefined);
  assert.equal(formatBStockDataAge(undefined,now),undefined);
});
test('session distinguishes provider failure from paused and out-of-session reads',async t=>{
  let now=Date.parse('2026-12-09T15:00:01Z');t.mock.method(Date,'now',()=>now);
  const store=new Store(':memory:'),symbol='RKLBBUSDT';
  store.set(`bstocks-base:${symbol}:11:29`,{version:2,at:new Date(now).toISOString(),price:57.77});
  store.set(`bstocks-low:${symbol}:7`,{at:new Date(now).toISOString(),low:55});
  const request=(async()=>Response.json([])) as typeof fetch;
  try{
    const reader=new BStocksReader(store,()=>true,request);
    const pending=reader.stats(symbol,7,'11:29');
    assert.equal(pending.session,undefined);assert.equal(pending.sessionPending,true);assert.equal(pending.sessionState,'pending');
    for(let i=0;i<100;i++){
      const metric=reader.stats(symbol,7,'11:29');if(metric.sessionState==='error')break;
      await new Promise(resolve=>setImmediate(resolve));
    }
    const failed=reader.stats(symbol,7,'11:29');
    assert.equal(failed.sessionState,'error');assert.match(failed.sessionError!,/Sin precio/);assert.equal(failed.sessionPending,false);
    const pausedReader=new BStocksReader(store,()=>false,request);
    assert.equal(pausedReader.stats('AAPLBUSDT',7,'11:29').sessionState,'paused');
    now=Date.parse('2026-12-12T15:00:00Z');
    assert.equal(pausedReader.stats('AAPLBUSDT',7,'11:29').sessionState,'out-of-session');
  }finally{store.close();}
});
