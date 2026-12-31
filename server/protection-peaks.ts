import type { Bot, HighPricePoint } from '../shared/types';
import { D } from './rules';

export function purchaseTime(bot:Bot){
  const stamp=bot.entryOrder?.updateTime;
  if(stamp&&Number.isFinite(stamp))return stamp;
  return Date.parse(bot.entryConfirmedAt??bot.exitConfirmedAt??bot.updatedAt);
}

export function recordTrailingPeak(bot:Bot, high:string, at:number, through?:number){
  const order=bot.exitOrder,state=bot.stopProtection;
  const startedAt=order?.trailingTime;
  if(!state||!order||!startedAt||!Number.isFinite(startedAt)||startedAt<0||
    !(Number(order.trailingDelta??bot.exitParams?.trailingDelta)>0)||
    !['NEW','PARTIALLY_FILLED'].includes(order.status)||at<startedAt||!Number.isFinite(at))return;
  const previous=state.trailingPeak;
  const scoped=previous?.orderId===order.orderId&&previous.startedAt===startedAt?previous:undefined;
  state.trailingPeak={
    orderId:order.orderId,startedAt,high:scoped&&D(scoped.high).gt(high)?scoped.high:high,
    historyThrough:through??scoped?.historyThrough,
  };
}

/** Exact coverage after purchase, with complete aggregate candles and exact second edges. */
export async function readProtectionPeak(start:number,end:number,
  load:(start:number,end:number,interval:'1s'|'1m'|'1h')=>Promise<HighPricePoint[]>){
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%1000||end%1000||end<start)throw new Error('Ventana del máximo inválida');
  let peak:HighPricePoint|undefined;
  for(let from=start;from<end;){
    const step=from%3600_000===0&&end-from>=3600_000?3600_000:from%60_000===0&&end-from>=60_000?60_000:1000;
    const edge=step===3600_000?end:step===60_000?Math.min(end,(Math.floor(from/3600_000)+1)*3600_000):Math.min(end,(Math.floor(from/60_000)+1)*60_000);
    const to=from+Math.min(1000,Math.floor((edge-from)/step))*step;
    const points=await load(from,to,step===3600_000?'1h':step===60_000?'1m':'1s');
    const byTime=new Map(points.map(point=>[point.time,point]));
    for(let time=from;time<to;time+=step){
      const point=byTime.get(time);
      if(!point||!Number.isFinite(Number(point.high))||Number(point.high)<=0)throw new Error('Historial incompleto del máximo desde la compra');
      if(!peak||D(point.high).gt(peak.high))peak=point;
    }
    from=to;
  }
  return peak;
}
