import {
  addCoinDays, coinDayHasClosings, coinDaySeriesMaxDays, coinDaySpanDays, enumerateCoinDays, isCoinDay,
  type CoinDay, type CoinMissingDayRange, type CoinStats,
} from '../shared/coin-stats';

type Field = 'accumulated' | 'net';

// Keep zero visible on both plots. Fractional ticks use the same precision throughout an axis.
// Days without closings never widen the scale: their net/accumulated are
// compatibility values (0 / carried balance), not observed results.
export function chartScale(days: CoinStats['days'], field: Field, intervals: number) {
  let min=0, max=0;
  for(const point of days){
    if(!coinDayHasClosings(point))continue;
    min=Math.min(min,point[field]);
    max=Math.max(max,point[field]);
  }
  if(min===max)return {min:-1,max:1,ticks:[0]};
  const raw=(max-min)/intervals;
  const unit=10**Math.floor(Math.log10(raw));
  const step=( [1,2,2.5,5,10].find(n=>n*unit>=raw)??10 )*unit;
  const first=Math.floor(min/step), last=Math.ceil(max/step);
  const ticks=Array.from({length:last-first+1},(_,i)=>Number(((first+i)*step).toPrecision(12)));
  return {min:first*step,max:last*step,ticks};
}

// Fill every calendar day in [from,to] (or between the first and last known
// day) so gaps and edges are explicit positions in the series. Older payloads
// only carry days with closings; inserted days get net 0, count 0,
// hasClosings false and the previous accumulated balance. Very long spans
// are returned unenumerated instead of materialising years of empty days.
export function expandCoinDays(days: readonly CoinDay[], from?:string, to?:string): CoinDay[] {
  const byDay=new Map<string,CoinDay>();
  for(const day of [...days].sort((a,b)=>a.day<b.day?-1:a.day>b.day?1:0)){
    if(!isCoinDay(day.day)||byDay.has(day.day))continue;
    byDay.set(day.day,{...day,hasClosings:coinDayHasClosings(day)});
  }
  const entries=[...byDay.values()];
  const start=from&&isCoinDay(from)?from:entries[0]?.day;
  const end=to&&isCoinDay(to)?to:entries.at(-1)?.day;
  if(!start||!end||start>end)return entries;
  if(coinDaySpanDays(start,end)>coinDaySeriesMaxDays)return entries;
  let carried=0;
  for(const entry of entries){
    if(entry.day>=start)break;
    carried=entry.accumulated;
  }
  const inside=enumerateCoinDays(start,end).map(day=>{
    const entry=byDay.get(day);
    if(entry){carried=entry.accumulated;return entry;}
    return {day,net:0,accumulated:carried,count:0,hasClosings:false};
  });
  return [...entries.filter(day=>day.day<start),...inside,...entries.filter(day=>day.day>end)];
}

// Contiguous runs of days with closings. The accumulated line must break at
// every run boundary instead of interpolating across days without closings.
export function accumulatedSegments(days: readonly CoinDay[]) {
  const segments:{start:number;end:number}[]=[];
  days.forEach((day,i)=>{
    if(!coinDayHasClosings(day))return;
    const last=segments.at(-1);
    if(last&&last.end===i-1)last.end=i;
    else segments.push({start:i,end:i});
  });
  return segments;
}

// Compact consecutive stretches without closings, including stretches that
// are only implied by gaps between known days or by the range edges.
export function missingCoinDayRanges(days: readonly CoinDay[], from?:string, to?:string): CoinMissingDayRange[] {
  const byDay=new Map<string,CoinDay>();
  for(const day of [...days].sort((a,b)=>a.day<b.day?-1:a.day>b.day?1:0)){
    if(isCoinDay(day.day)&&!byDay.has(day.day))byDay.set(day.day,day);
  }
  const entries=[...byDay.values()];
  const start=from&&isCoinDay(from)?from:entries[0]?.day;
  const end=to&&isCoinDay(to)?to:entries.at(-1)?.day;
  if(!start||!end||start>end)return [];
  const ranges:CoinMissingDayRange[]=[];
  const push=(rangeFrom:string,rangeTo:string)=>{
    const last=ranges.at(-1);
    if(last&&addCoinDays(last.to,1)===rangeFrom){
      last.to=rangeTo;
      last.days=coinDaySpanDays(last.from,last.to);
    }else ranges.push({from:rangeFrom,to:rangeTo,days:coinDaySpanDays(rangeFrom,rangeTo)});
  };
  let cursor=start;
  for(const entry of entries){
    if(entry.day<start)continue;
    if(entry.day>end)break;
    if(cursor<entry.day)push(cursor,addCoinDays(entry.day,-1));
    if(!coinDayHasClosings(entry))push(entry.day,entry.day);
    cursor=addCoinDays(entry.day,1);
  }
  if(cursor<=end)push(cursor,end);
  return ranges;
}

const regular = new Intl.NumberFormat('es-CL',{maximumSignificantDigits:7});
const scientific = new Intl.NumberFormat('es-CL',{notation:'scientific',maximumSignificantDigits:3});
export function axisLabel(value:number) {
  if(value===0)return '0';
  const magnitude=Math.abs(value);
  if(magnitude<0.0001||magnitude>=1e9)return scientific.format(value);
  if(magnitude>=1e6)return regular.format(value/1e6)+' M';
  if(magnitude>=1e4)return regular.format(value/1000)+' mil';
  return regular.format(value);
}

export function dayIndexAt(x:number,width:number,count:number) {
  return Math.max(0,Math.min(count-1,Math.floor(x/width*count)));
}
