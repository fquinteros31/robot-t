import { trend24h } from '../market-features';
import { reboundRoom } from './drop-event';
import { changePct, clamp01, decision, marketVetoes, priceEpsilon, priceText, reason, requiredContext } from './guards';
import type { TrendPullbackParameters } from './parameters';
import type { ReadContext, Strategy, TrendPullbackRule } from './types';

const MINUTE=60_000;
const RECOVERY_MS=15*MINUTE;
const REQUIRED={day:288,short:65} as const;
const ID='trend-pullback' as const;

export function evaluateTrendPullback(input:ReadContext,params:TrendPullbackParameters){
  const at=Math.floor(input.at/MINUTE)*MINUTE;
  const {windows,reasons:missing}=requiredContext(input,at,REQUIRED);
  if(missing.length)return decision(ID,at,'insufficient',missing);

  const daily=windows.day!;
  const returnPct=trend24h(daily)!.returnPct;
  // Compare the five most recent completed four-hour blocks of the 24-hour context.
  const blockHighs=Array.from({length:5},(_,index)=>
    Math.max(...daily.slice((index+1)*48,(index+2)*48).map(bar=>Number(bar.h))));
  const ascents=blockHighs.slice(1).filter((high,index)=>high>blockHighs[index]).length;
  const vetoes=marketVetoes(input,params,at);
  if(ascents<4||returnPct<=0)vetoes.push(reason('PULLBACK_TREND','Faltan cuatro máximos ascendentes en cinco bloques y retorno positivo en 24 h.',at,ascents,4,'bars'));
  if(vetoes.length)return decision(ID,at,'reject',vetoes);

  const bars=windows.short!;
  const peakIndex=bars.reduce((best,bar,index)=>index>=5&&Number(bar.h)>=Number(bars[best].h)?index:best,5);
  if(peakIndex===bars.length-1)return decision(ID,at,'watch',[reason('PULLBACK_PEAK','Espera un cierre posterior que confirme el máximo de 60 min.',at)]);
  const peak=Number(bars[peakIndex].h);
  const support=Math.min(...bars.slice(peakIndex-5,peakIndex).map(bar=>Number(bar.l)));
  const later=bars.slice(peakIndex+1);
  const breached=later.find(bar=>Number(bar.l)<support);
  if(breached)return decision(ID,at,'reject',[reason('PULLBACK_SUPPORT','El retroceso perforó el soporte previo.',breached.t+MINUTE,Number(breached.l),support,'price')]);
  const minIndex=later.reduce((best,bar,index)=>Number(bar.l)<=Number(later[best].l)?index:best,0);
  const low=Number(later[minIndex].l);
  const drop=-changePct(low,peak);
  if(drop>params.maxDropPct+priceEpsilon)return decision(ID,at,'reject',[
    reason('PULLBACK_TOO_DEEP','La corrección superó el límite previsto.',at,drop,params.maxDropPct,'%')]);
  const first=later.find(bar=>-changePct(Number(bar.l),peak)>=params.minDropPct-priceEpsilon);
  if(!first)return decision(ID,at,'watch',[reason('PULLBACK_TOO_SHALLOW','Espera que el precio corrija desde el máximo confirmado.',at,drop,params.minDropPct,'%')]);

  const eventAt=first.t+MINUTE;
  const recoverBy=eventAt+RECOVERY_MS;
  if(at>=recoverBy)return decision(ID,at,'reject',[reason('PULLBACK_TIMEOUT','Pasaron 15 minutos desde el inicio de la corrección.',at,(at-eventAt)/1000,RECOVERY_MS/1000,'s')]);
  const [previous,second,latest]=later.slice(-3);
  if(!previous||minIndex>later.length-3||!(Number(previous.c)<Number(second.c)&&Number(second.c)<Number(latest.c)))
    return decision(ID,at,'watch',[reason('PULLBACK_CONFIRMATION','Espera dos cierres crecientes de un minuto después del mínimo.',at)]);
  const close=Number(latest.c);
  const room=reboundRoom(close,params.entryTrailingPercent,peak);
  const requiredRoom=input.costFloorPct+.30;
  const rule:TrendPullbackRule={kind:ID,eventAt,low:priceText(low),reference:priceText(peak),support:priceText(support),
    confirmationPrice:latest.c,minDropPct:params.minDropPct,maxDropPct:params.maxDropPct,recoverBy};
  if(room<=requiredRoom+priceEpsilon)return decision(ID,at,'reject',[
    reason('COST_EXCEEDS_ROOM','El recorrido hasta el máximo no cubre el trailing, los costos y la holgura.',at,room,requiredRoom,'%')],[],rule);
  const parts=[
    reason('FIT_TREND','Encaje por retorno positivo en 24 h',at,clamp01(returnPct/4),1,'ratio'),
    reason('FIT_ROOM','Encaje por recorrido disponible',at,clamp01((room-requiredRoom)/2),1,'ratio'),
  ];
  return decision(ID,at,'ready',[
    reason('PULLBACK_READY','Dos cierres crecientes confirman el retroceso alcista.',at,2,2,'bars'),
    reason('PULLBACK_DEPTH','Corrección desde el máximo confirmado.',at,drop,params.maxDropPct,'%'),
  ],parts,rule,Math.min(recoverBy,at+MINUTE));
}

export const trendPullbackStrategy:Strategy<TrendPullbackParameters>={
  id:ID,revision:1,requiredBars:REQUIRED,evaluate:evaluateTrendPullback,
  parameters:()=>[.3,.5].flatMap(entryTrailingPercent=>[.8,1.2].map(exitPercent=>
    ({minDropPct:1,maxDropPct:3,entryTrailingPercent,exitPercent}))),
};
