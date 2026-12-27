import type { CoinStats } from '../shared/coin-stats';

type Field = 'accumulated' | 'net';

// Keep zero visible on both plots. Fractional ticks use the same precision throughout an axis.
export function chartScale(days: CoinStats['days'], field: Field, intervals: number) {
  let min=0, max=0;
  for(const point of days){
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
