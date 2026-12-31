import type { Bar } from '../../shared/market-snapshot';
import type { ReadContext } from '../../shared/strategies/types';

export const cut=Date.UTC(2026,10,3,12);
export const minute=60_000;

export function bar(t:number,close:number,high=close,low=close,open=close,volume=100):Bar{
  return {t,o:String(open),h:String(high),l:String(low),c:String(close),baseVolume:'1',
    quoteVolume:String(volume),trades:1,takerBuyBase:'0.5',takerBuyQuote:String(volume/2)};
}

export function bars(count:number,step:number,end:number,close=100):Bar[]{
  return Array.from({length:count},(_,index)=>bar(end-(count-index)*step,close));
}

export function context(overrides:Partial<ReadContext['closed']>={},at=cut):ReadContext{
  return {symbol:'BTCUSDT',at,costFloorPct:.2,closed:{micro:bars(64,15_000,at),
    short:bars(288,minute,at),day:bars(300,5*minute,Math.floor(at/(5*minute))*5*minute),
    week:[],macro:[],...overrides}};
}
