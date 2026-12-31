import type { Account, AccountTrade, Fill, Order, SymbolInfo } from '../shared/types';
import { BinanceError, type ExitReplacement, type Gateway } from './binance';
import { Store } from './store';
import { D } from './rules';

const prices:Record<string,string>={BTCUSDT:'64250',ETHUSDT:'2650',SOLUSDT:'148.50',BNBUSDT:'590.20'};
const trailingSellHighKey=(orderId:number)=>'demo-trailing-high-'+orderId;
export const demoSymbols:SymbolInfo[]=Object.keys(prices).map((symbol):SymbolInfo=>({symbol,baseAsset:symbol.slice(0,-4),quoteAsset:'USDT',status:'TRADING',isSpotTradingAllowed:true,allowTrailingStop:true,orderTypes:['STOP_LOSS','MARKET'],filters:[{filterType:'LOT_SIZE',minQty:'0.00001',maxQty:'100000',stepSize:'0.00001'},{filterType:'PRICE_FILTER',minPrice:'0.01',maxPrice:'10000000',tickSize:'0.01'},{filterType:'MIN_NOTIONAL',minNotional:'5'},{filterType:'TRAILING_DELTA',minTrailingAboveDelta:10,maxTrailingAboveDelta:2000,minTrailingBelowDelta:10,maxTrailingBelowDelta:2000}]}));
// Deterministic test fixture: events are injected manually. No local trailing logic.
export class Demo implements Gateway {
  readonly environment='demo' as const;streamStatus='Eventos de prueba locales';streamUpdatedAt=Date.now();private onEvent?:()=>void;
  manualPnlScope?:string;
  constructor(private store:Store,manualPnlScope?:string){this.manualPnlScope=manualPnlScope;}
  private orders(){return this.store.db.prepare('SELECT data FROM demo_orders').all().map(r=>JSON.parse(String(r.data)) as Order);}
  private save(o:Order,params?:Record<string,string>){if(params)this.store.db.prepare('INSERT INTO demo_orders VALUES(?,?,?)').run(o.clientOrderId,JSON.stringify(o),JSON.stringify(params));else this.store.db.prepare('UPDATE demo_orders SET data=? WHERE client_id=?').run(JSON.stringify(o),o.clientOrderId);}
  async account():Promise<Account>{
    const balances:Record<string,{free:string;locked:string}>={USDT:{free:'1000',locked:'0'}};
    const rows=this.store.db.prepare('SELECT data FROM demo_fills').all().map(r=>JSON.parse(String(r.data)) as Fill);
    for(const order of this.orders()){
      const base=order.symbol.slice(0,-4);balances[base]??={free:'0',locked:'0'};
      for(const f of rows.filter(f=>f.orderId===order.orderId)){
        if(order.side==='BUY'){balances.USDT.free=D(balances.USDT.free).sub(f.quoteQty).toFixed();balances[base].free=D(balances[base].free).add(f.qty).sub(f.commission).toFixed();}
        else {balances[base].free=D(balances[base].free).sub(f.qty).toFixed();balances.USDT.free=D(balances.USDT.free).add(f.quoteQty).sub(f.commission).toFixed();}
      }
      if(order.side==='SELL'&&['NEW','PARTIALLY_FILLED'].includes(order.status)){const locked=D(order.origQty).sub(order.executedQty);balances[base].free=D(balances[base].free).sub(locked).toFixed();balances[base].locked=D(balances[base].locked).add(locked).toFixed();}
    }
    return {canTrade:true,permissions:['SPOT'],balances:Object.entries(balances).map(([asset,v])=>({asset,...v}))};
  }
  async symbols(){return demoSymbols;}
  async symbolInfo(symbol:string){return demoSymbols.find(info=>info.symbol===symbol);}
  async prices(symbols?:string[]){return Promise.all(demoSymbols.filter(s=>!symbols||symbols.includes(s.symbol)).map(async s=>({symbol:s.symbol,price:await this.ticker(s.symbol)})));}
  async changes(_symbol:string){return {h12:'0.00',h24:'0.00',h48:'0.00',h72:'0.00'};}
  async sessionChange(_symbol:string){return '0.00';}
  async sessionStats(_symbol:string){return {change:'0.00',distanceToLow:'0.00'};}
  async tradeHistory(symbol:string){
    const trades:AccountTrade[]=[];
    for(const order of this.orders().filter(o=>o.symbol===symbol))for(const fill of await this.fills(symbol,order.orderId))trades.push({...fill,isBuyer:order.side==='BUY'});
    return {trades,complete:true};
  }
  async ticker(symbol:string){const p=this.store.get<string>(`demo-price-${symbol}`)??prices[symbol];if(!p)throw new Error('Símbolo de prueba inexistente');return p;}
  async lowPrices(symbol:string,start:number,end:number,interval:'1s'|'1m'|'1h'='1s'){
    const fixture=this.store.get<import('../shared/types').LowPricePoint[]>(`demo-lows-${symbol}`);
    if(fixture)return fixture.filter(point=>point.time>=start&&point.time<end);
    const step=interval==='1h'?3600000:interval==='1m'?60000:1000,low=await this.ticker(symbol);return Array.from({length:(end-start)/step},(_,i)=>({time:start+i*step,low}));
  }
  async order(_symbol:string,id:string,orderId?:number){return this.orders().find(o=>o.clientOrderId===id||orderId!==undefined&&o.orderId===orderId&&o.clientOrderId===id);}
  async openOrders(symbol:string){return this.orders().filter(o=>o.symbol===symbol&&['NEW','PARTIALLY_FILLED'].includes(o.status));}
  async orderById(symbol:string,orderId:number){return this.orders().find(o=>o.symbol===symbol&&o.orderId===orderId);}
  observedBuyLow(order:Order){return this.store.get<string>('demo-trailing-low-'+order.orderId);}
  observedSellHigh(order:Order){return this.store.get<string>(trailingSellHighKey(order.orderId));}
  private observeBuyLow(order:Order,current:string){
    if(order.side!=='BUY'||!order.trailingDelta||!['NEW','PARTIALLY_FILLED'].includes(order.status))return;
    const previous=this.observedBuyLow(order);
    if(previous===undefined&&D(current).lt(order.stopPrice||0))return;
    if(previous===undefined||D(current).lt(previous))this.store.set('demo-trailing-low-'+order.orderId,current);
  }
  async place(params:Record<string,string>){
    // En Demo, la cotización local al aceptar un trailing SELL sin umbral
    // es su primera observación. Las ventas con umbral esperan a que se cumpla.
    const initialSellPrice=params.side==='SELL'&&Number(params.trailingDelta)>0&&!(Number(params.stopPrice)>0)
      ?await this.ticker(params.symbol):undefined;
    if(await this.order(params.symbol,params.newClientOrderId))throw new Error('Orden duplicada');
    const order:Order={symbol:params.symbol,orderId:Number(this.store.db.prepare('SELECT COALESCE(MAX(json_extract(data,\'$.orderId\')),0)+1 AS id FROM demo_orders').get()!.id),clientOrderId:params.newClientOrderId,side:params.side as 'BUY'|'SELL',type:params.type,status:'NEW',origQty:params.quantity,executedQty:'0',cummulativeQuoteQty:'0',stopPrice:params.stopPrice,time:Date.now(),updateTime:Date.now()};
    if(params.trailingDelta)order.trailingDelta=Number(params.trailingDelta);
    this.store.transaction(()=>{
      if(initialSellPrice!==undefined){
        order.trailingTime=order.time;
        this.store.set(trailingSellHighKey(order.orderId),initialSellPrice);
      }
      this.save(order,params);
    });
    if(order.side==='BUY'&&order.trailingDelta)this.observeBuyLow(order,await this.ticker(order.symbol));
    if(order.side==='SELL'&&order.type==='MARKET'){await this.inject(order.clientOrderId,'sell');return (await this.order(order.symbol,order.clientOrderId))!;}
    return order;
  }
  async replaceExit(previous:Order,_cancelId:string,params:Record<string,string>):Promise<ExitReplacement>{
    const current=await this.orderById(previous.symbol,previous.orderId);
    if(current?.status!=='NEW'||current.clientOrderId!==previous.clientOrderId)return {cancelResult:'FAILURE',newOrderResult:'NOT_ATTEMPTED'};
    const cancelResponse=await this.cancel(previous.symbol,previous.clientOrderId);
    try{
      if(params.stopPrice&&D(await this.ticker(previous.symbol)).lte(params.stopPrice))throw new BinanceError(-2010);
      return {cancelResult:'SUCCESS',newOrderResult:'SUCCESS',cancelResponse,newOrderResponse:await this.place(params)};
    }
    catch(error){if(error instanceof BinanceError&&!error.ambiguous)return {cancelResult:'SUCCESS',newOrderResult:'FAILURE',cancelResponse};throw error;}
  }
  async cancel(symbol:string,id:string){const order=await this.order(symbol,id);if(!order||!['NEW','PARTIALLY_FILLED'].includes(order.status))throw new Error('No se puede cancelar: la entrada ya cambió de estado');order.status='CANCELED';this.save(order);return order;}
  async fills(_symbol:string,id:number){return this.store.db.prepare('SELECT data FROM demo_fills').all().map(r=>JSON.parse(String(r.data)) as Fill).filter(f=>f.orderId===id);}
  async inject(id:string,event:'partial'|'filled'|'sell'|'sell-partial'|'price',newPrice?:string){
    const order=await this.order('',id);if(!order)throw new Error('Orden inexistente');
    if(event==='price'){
      if(!newPrice||!D(newPrice).isFinite()||D(newPrice).lte(0))throw new Error('Precio inválido');
      this.store.set(`demo-price-${order.symbol}`,newPrice);
      for(const buy of this.orders())if(buy.symbol===order.symbol)this.observeBuyLow(buy,newPrice);
      await this.advanceManagedExits(order.symbol,newPrice);
      this.onEvent?.();
      return;
    }
    if(!['NEW','PARTIALLY_FILLED'].includes(order.status))throw new Error('La orden ya terminó');
    if(['sell','sell-partial'].includes(event)&&order.side!=='SELL')throw new Error('Selecciona una orden SELL');
    if(!['sell','sell-partial'].includes(event)&&order.side!=='BUY')throw new Error('Selecciona una orden BUY');
    const target=['partial','sell-partial'].includes(event)?D(order.origQty).div(2):D(order.origQty);const qty=target.sub(order.executedQty);if(qty.lte(0))throw new Error('Evento parcial ya aplicado');
    const p=await this.ticker(order.symbol);const quote=qty.mul(p);const commission=order.side==='BUY'?qty.mul('0.001'):quote.mul('0.001');
    this.observeBuyLow(order,p);
    if(order.side==='BUY'){const account=await this.account();const free=account.balances.find(b=>b.asset==='USDT')?.free??'0';if(D(free).lt(quote)){order.status='REJECTED';this.save(order);this.onEvent?.();return;}}
    this.store.transaction(()=>{const id=Number(this.store.db.prepare('SELECT COALESCE(MAX(id),0)+1 AS id FROM demo_fills').get()!.id);const fill:Fill={id,orderId:order.orderId,price:p,qty:qty.toFixed(),quoteQty:quote.toFixed(),commission:commission.toFixed(),commissionAsset:order.side==='BUY'?order.symbol.slice(0,-4):'USDT',time:Date.now()};this.store.db.prepare('INSERT INTO demo_fills VALUES(?,?)').run(id,JSON.stringify(fill));order.executedQty=target.toFixed();order.cummulativeQuoteQty=D(order.cummulativeQuoteQty).add(quote).toFixed();order.status=['partial','sell-partial'].includes(event)?'PARTIALLY_FILLED':'FILLED';this.save(order);});
    this.onEvent?.();
  }
  start(onEvent:()=>void){this.onEvent=onEvent;}
  private async advanceManagedExits(symbol:string,current:string){
    for(const bot of this.store.liveBots()){
      if(bot.environment!=='demo'||bot.config.symbol!==symbol||!bot.config.stopProtection||!bot.exitClientId)continue;
      const order=await this.order(symbol,bot.exitClientId);
      if(!order||!['NEW','PARTIALLY_FILLED'].includes(order.status))continue;
      if(order.trailingDelta){
        if(order.stopPrice&&D(order.stopPrice).gt(0)&&order.trailingTime===undefined&&D(current).gt(order.stopPrice))continue;
        const key=trailingSellHighKey(order.orderId);
        const prior=this.store.get<string>(key);
        const high=prior&&D(prior).gt(current)?prior:current;
        this.store.set(key,high);
        if(order.trailingTime===undefined){order.trailingTime=Date.now();this.save(order);}
        if(D(current).lte(D(high).mul(D(1).sub(D(order.trailingDelta).div(10000)))))await this.inject(order.clientOrderId,'sell');
      }else if(order.stopPrice&&D(current).lte(order.stopPrice))await this.inject(order.clientOrderId,'sell');
    }
  }
  stop(){this.onEvent=undefined;}
}
