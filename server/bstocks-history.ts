import type {Store} from './store';
import type {BStockHistory} from '../shared/bstocks';

const DAY=86400000;
type Candle=[number,string,string,string,string,string,number,...unknown[]];
type Checkpoint=Omit<BStockHistory,'at'>;
// UTC daily highs/lows preserve intraday extrema while keeping a full listing scan small.
export async function loadBStockHistory(store:Store,symbol:string,json:(url:string)=>Promise<unknown>,now=Date.now()):Promise<BStockHistory>{
  const key='bstocks-history:'+symbol,checkpointKey=key+':checkpoint';
  const saved=store.get<BStockHistory>(key),checkpoint=store.get<Checkpoint>(checkpointKey);
  let aggregate:Checkpoint|undefined=checkpoint??saved;
  let cursor=checkpoint?checkpoint.lastOpen+DAY:saved?saved.lastOpen:0;
  for(;;){
    const params=new URLSearchParams({symbol,interval:'1d',startTime:String(cursor),endTime:String(now),limit:'1000'});
    const data=await json('https://data-api.binance.vision/api/v3/klines?'+params);
    if(!Array.isArray(data))throw new Error('Respuesta histórica de Binance inválida');
    if(!data.length){if(!aggregate)throw new Error('Binance no ofrece historial para este par');break;}
    if(data.length>1000)throw new Error('Página histórica de Binance inválida');
    let previous=cursor-1;
    for(const row of data as Candle[]){
      const open=row[0],high=Number(row[2]),low=Number(row[3]);
      if(!Number.isSafeInteger(open)||open<cursor||open<=previous||open>now||!Number.isFinite(high)||!Number.isFinite(low)||low<=0||high<low)throw new Error('Velas históricas incompletas o inválidas');
      aggregate={high:Math.max(aggregate?.high??high,high),low:Math.min(aggregate?.low??low,low),firstOpen:aggregate?.firstOpen??open,lastOpen:open};
      previous=open;
    }
    const next=aggregate!.lastOpen+DAY;
    if(next<=cursor)throw new Error('La lectura histórica no avanzó');
    if(data.length<1000||next>now)break;
    // Persist unfinished pages separately: readers continue to see the previous complete result.
    store.set(checkpointKey,aggregate);cursor=next;
  }
  const observed=store.get<BStockHistory>(key);
  const result={...aggregate!,high:Math.max(aggregate!.high,observed?.high??aggregate!.high),low:Math.min(aggregate!.low,observed?.low??aggregate!.low),at:new Date(now).toISOString()};
  store.set(key,result);store.remove(checkpointKey);return result;
}
