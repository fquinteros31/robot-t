import test from 'node:test';
import assert from 'node:assert/strict';
import { Binance, BinanceError, type Gateway } from '../server/binance';
import { BinanceRateLimitCoordinator } from '../server/binance-rate-limit';
import { checkBinance } from '../server/binance-notifications';
import { Store } from '../server/store';

function setup(){
  const store=new Store(':memory:');
  const messages:string[]=[];
  let now=1_800_000_000_000;
  const control={error:undefined as Error|undefined,ip:'192.0.2.1',permission:true,available:true,current:true,reads:0};
  const gateway={
    environment:'real',manualPnlScope:'fake-account',
    account:async()=>{
      control.reads++;
      if(control.error)throw control.error;
      return {canTrade:true,balances:[]};
    },
    apiRestrictions:async()=>({enableReading:true,enableSpotAndMarginTrading:control.permission}),
  } as unknown as Gateway;
  async function tick(minutes=1){
    now+=minutes*60_000;
    await checkBinance({store,gateway,revision:'revision',current:()=>control.current,now:()=>now,
      publicIp:async()=>{if(!control.ip)throw new Error('No IP');return {ip:control.ip};},
      send:async text=>{if(!control.available)throw new Error('Offline');messages.push(text);},
    });
  }
  return {store,control,messages,gateway,tick,now:()=>now};
}

test('network noise is filtered, persistent outage and stable recovery each alert once',async t=>{
  const {store,control,messages,tick}=setup();t.after(()=>store.close());
  control.error=new Error('secret data');
  await tick();
  control.error=undefined;await tick();
  assert.equal(messages.length,0);
  control.error=new BinanceError(-1001);
  await tick();await tick();await tick(20);
  assert.equal(messages.length,1);
  control.error=undefined;await tick();
  control.error=new BinanceError(-1007);await tick();
  assert.equal(messages.length,1);
  control.error=undefined;await tick();await tick();await tick();
  assert.equal(messages.length,2);
  assert.match(messages[1],/intermitencia/);
  assert.doesNotMatch(messages.join(''),/secret data/);
});

test('a changed IPv4 is evidence, not proof of -2015, and the previous address stays private',async t=>{
  const {store,control,messages,tick}=setup();t.after(()=>store.close());
  await tick();
  control.ip='192.0.2.88';control.error=new BinanceError(-2015);
  await tick();await tick(120);
  assert.equal(messages.length,1);
  assert.match(messages[0],/-2015.*permisos/);
  assert.match(messages[0],/192\.0\.2\.88.*Cambió/);
  assert.doesNotMatch(JSON.stringify(store.get('telegram_binance_health_real')),/192\.0\.2/);
  control.error=undefined;await tick();await tick();
  assert.doesNotMatch(messages[1],/intermitencia/);
  control.error=new BinanceError(-2015);await tick();
  assert.doesNotMatch(messages[2],/Cambió/);
});

test('failed IP lookup does not cause alerts, permission loss is distinguished and chat changes cancel delivery',async t=>{
  const {store,control,messages,gateway,tick}=setup();t.after(()=>store.close());
  control.ip='';await tick();await tick();
  control.permission=false;await tick(5);await tick();
  assert.equal(messages.length,1);assert.match(messages[0],/Spot/);
  control.permission=true;await tick();await tick();
  gateway.account=async()=>{control.current=false;throw new BinanceError(-2015);};
  await tick();assert.equal(messages.length,2);
});

test('HTTP 418 after 429 is escalated without polling during backoff, even for HTML responses',async t=>{
  const {store,messages,tick,gateway,now}=setup();t.after(()=>store.close());
  let status=429;
  t.mock.method(Date,'now',now);
  t.mock.method(globalThis,'fetch',async()=>new Response('blocked',{status,headers:{'retry-after':'90'}}));
  const binance=new Binance({environment:'real',apiKey:'fake',apiSecret:'fake'},new BinanceRateLimitCoordinator(now));
  await assert.rejects(binance.ticker('BTCUSDT'),BinanceError);
  Object.assign(gateway,{lastThrottle:binance.lastThrottle});
  await tick();assert.match(messages[0],/límite/);
  await tick();
  status=418;
  await assert.rejects(binance.ticker('ETHUSDT'),BinanceError);
  Object.assign(gateway,{lastThrottle:binance.lastThrottle});
  await tick();assert.match(messages[1],/HTTP 418/);
  await tick();await tick();
  assert.equal(messages.length,3);assert.match(messages[2],/restablecido/);
});

test('a simultaneous Telegram outage yields one delayed recovery and repeated failed orders are grouped',async t=>{
  const {store,control,messages,gateway,tick,now}=setup();t.after(()=>store.close());
  control.available=false;control.error=new BinanceError(-1001);
  await tick();await tick();
  control.available=true;control.error=undefined;
  await tick();await tick(5);await tick();
  assert.equal(messages.length,1);assert.match(messages[0],/aviso inicial/);
  for(let i=0;i<5;i++){
    Object.assign(gateway,{lastOrderFailure:{at:now(),code:-1007,uncertain:true}});
    await tick();
  }
  assert.equal(messages.length,2);assert.match(messages[1],/incierto/);
});
