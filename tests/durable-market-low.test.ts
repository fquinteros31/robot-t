import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter, once } from 'node:events';
import WebSocket from 'ws';
import { Store } from '../server/store';
import { FixedLowHistory, LowHistory, RollingMarketLow } from '../server/low-history';
import { ProtectionPrices } from '../server/protection-prices';

const symbol='BTCUSDT';
const start=Date.parse('2026-10-05T13:30:10Z'),end=start+3600_000;

test('an unaligned hour needs 119 candles, then resumes after restart without downloading old data',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'spot-market-low-'));
  const path=join(folder,'spot.sqlite');
  let store=new Store(path);
  const requests:{step:number;from:number;to:number}[]=[];
  const low=(at:number)=>at<start?'40':at===start?'80':at===start+120_000?'90':'100';
  function market(){
    const reader=(step:number)=>new LowHistory(async(_symbol,from,to)=>{
      requests.push({step,from,to});
      return Array.from({length:(to-from)/step},(_,index)=>{
        const time=from+index*step;
        let value=Infinity;
        for(let cursor=time;cursor<time+step;cursor+=1000)value=Math.min(value,Number(low(cursor)));
        return {time,low:String(value)};
      });
    },step,store.marketLowCache('real',step));
    return new RollingMarketLow(reader(1000),reader(60_000));
  }
  try{
    assert.equal((await market().minimum(symbol,start,end)).low,'80');
    assert.equal(requests.reduce((count,req)=>count+(req.to-req.from)/req.step,0),119);
    store.close();
    store=new Store(path);
    requests.length=0;
    const resumed=market();
    assert.equal((await resumed.minimum(symbol,start,end)).low,'80');
    assert.deepEqual(requests,[]);
    assert.equal((await resumed.minimum(symbol,start+1000,end+1000)).low,'90');
    assert.deepEqual(requests,[{step:1000,from:end,to:end+1000}]);
    assert.equal(store.marketLowCache('testnet',1000).load(symbol,start,end).length,0);
  }finally{
    store.close();
    for(const suffix of ['','-wal','-shm'])rmSync(path+suffix,{force:true});
    rmdirSync(folder);
  }
});

test('a fixed date resumes from a verified checkpoint and extends only the new seconds',async()=>{
  const store=new Store(':memory:');
  const requests:[number,number][]=[];
  const create=()=>new FixedLowHistory(async(_symbol,from,to,interval)=>{
    requests.push([from,to]);
    const step=interval==='1h'?3600_000:interval==='1m'?60_000:1000;
    return Array.from({length:(to-from)/step},(_,index)=>({time:from+index*step,low:from===start?'70':'100'}));
  },store.marketFixedLows('real'));
  try{
    assert.equal(await create().read(symbol,start,end),'70');
    requests.length=0;
    assert.equal(await create().read(symbol,start,end+1000),'70');
    assert.deepEqual(requests,[[end,end+1000]]);
  }finally{store.close();}
});

class MarketSocket extends EventEmitter {
  readyState=WebSocket.OPEN;
  messages:string[]=[];
  send(message:string){this.messages.push(message);}
  close(){this.emit('close');}
  terminate(){this.emit('close');}
}

test('a dropped Spot stream switches to the official backup and ignores the old connection',async()=>{
  const sockets:MarketSocket[]=[],urls:string[]=[],received:string[]=[];
  const connections=new EventEmitter();
  const stream=new ProtectionPrices('real',(_symbol,price)=>received.push(price),url=>{
    urls.push(url);
    const socket=new MarketSocket();
    sockets.push(socket);
    connections.emit('connection');
    return socket as unknown as WebSocket;
  },0);
  const quote=(price:string)=>Buffer.from(JSON.stringify({e:'trade',s:symbol,p:price,T:Date.now()}));
  try{
    stream.watch(new Set([symbol]));
    const switched=once(connections,'connection');
    sockets[0].close();
    await switched;
    sockets[1].emit('open');
    sockets[0].emit('message',quote('95'));
    sockets[1].emit('message',quote('100'));
    assert.deepEqual(received,['100']);
    assert.deepEqual(urls,['wss://stream.binance.com:9443/ws','wss://data-stream.binance.vision/ws']);
    assert.match(sockets[1].messages[0],/btcusdt@trade/);
  }finally{stream.close();}
});
