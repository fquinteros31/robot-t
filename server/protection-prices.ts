import WebSocket from 'ws';
import type { Environment } from '../shared/types';
import { diagnostics } from './diagnostics';

export class ProtectionPrices {
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private rotation?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setTimeout>;
  private desired = new Set<string>();
  private subscribed = new Set<string>();
  private request = 0;
  private backup = false;
  private failures = 0;

  constructor(
    private environment: Environment,
    private onPrice: (symbol:string,price:string,time:number) => void,
    private createSocket: (url:string) => WebSocket = url=>new WebSocket(url,{handshakeTimeout:8000}),
    private retryMs=2000,
    private candles?:{closed:(event:unknown)=>void; connection:(connected:boolean)=>void},
  ) {}

  watch(symbols: Set<string>) {
    this.desired = symbols;
    if (!symbols.size) { this.close(); return; }
    if (this.environment === 'demo') return;
    if (!this.socket && !this.retry) this.connect();
    this.update();
  }

  private update() {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const desired=new Set([...this.desired].flatMap(symbol=>{
      const name=symbol.toLowerCase();
      return this.candles?[`${name}@trade`,...['1s','1m','5m'].map(interval=>`${name}@kline_${interval}`)]:[`${name}@trade`];
    }));
    const added = [...desired].filter(stream => !this.subscribed.has(stream));
    const removed = [...this.subscribed].filter(stream => !desired.has(stream));
    for (const [method, streams] of [['SUBSCRIBE', added], ['UNSUBSCRIBE', removed]] as const) {
      for (let offset = 0; offset < streams.length; offset += 100) {
        this.socket.send(JSON.stringify({id:++this.request, method, params:streams.slice(offset, offset+100)}));
      }
    }
    this.subscribed = desired;
  }

  private connect() {
    const url = this.environment === 'testnet' ? 'wss://stream.testnet.binance.vision/ws' :
      this.backup?'wss://data-stream.binance.vision/ws':'wss://stream.binance.com:9443/ws';
    const socket = this.createSocket(url);
    this.socket = socket;
    let rotation=false;
    let blockedUntil=0;
    const watchdog=()=>{
      if(this.socket!==socket)return;
      clearTimeout(this.heartbeat);
      this.heartbeat=setTimeout(()=>socket.terminate(),55_000);
    };
    this.rotation = setTimeout(() => {rotation=true;socket.close();}, 23 * 60 * 60_000);
    socket.on('open', () => {if(this.socket===socket){watchdog();this.update();this.candles?.connection(true);}});
    socket.on('ping',()=>{if(this.socket===socket){this.failures=0;watchdog();}});
    socket.on('message', raw => {
      if(this.socket!==socket)return;
      try {
        const event = JSON.parse(raw.toString()) as {e?:string;s?:string;p?:string;T?:number;code?:number};
        if (event.code !== undefined || event.e==='serverShutdown') { socket.close(); return; }
        watchdog();
        if (event.e === 'trade' && event.s && this.desired.has(event.s) && typeof event.p === 'string' && typeof event.T === 'number') {
          this.failures=0;
          this.onPrice(event.s, event.p, event.T);
        }
        if(event.e==='kline'&&event.s&&this.desired.has(event.s))this.candles?.closed(event);
      } catch { /* The engine keeps a bounded quote fallback. */ }
    });
    socket.on('error', () => socket.terminate());
    socket.on('unexpected-response',(_request,response)=>{
      if(response.statusCode===429||response.statusCode===418){
        const seconds=Number(response.headers['retry-after']??60);
        blockedUntil=Date.now()+(Number.isFinite(seconds)&&seconds>0?seconds:60)*1000;
      }
      response.resume();
      socket.terminate();
    });
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.subscribed.clear();
      this.candles?.connection(false);
      clearTimeout(this.rotation);
      clearTimeout(this.heartbeat);
      if (this.desired.size) {
        if(!rotation){
          if(this.environment==='real'&&!blockedUntil)this.backup=!this.backup;
          this.failures++;
          diagnostics.log('warn','MARKET_STREAM_RECONNECT',{environment:this.environment,host:new URL(url).hostname,backup:this.backup,consecutiveFailures:this.failures});
        }
        const delay=rotation?0:Math.max(blockedUntil-Date.now(),Math.min(30_000,this.retryMs*2**Math.min(4,this.failures-1)));
        this.retry=setTimeout(()=>{this.retry=undefined;this.connect();},delay);
      }
    });
  }

  close() {
    this.desired = new Set();
    this.subscribed.clear();
    clearTimeout(this.retry);
    clearTimeout(this.rotation);
    clearTimeout(this.heartbeat);
    this.retry = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if(socket)this.candles?.connection(false);
    socket?.terminate();
  }
}
