import { volumeRatio } from '../market-features';
import { changePct, clamp01, decision, marketVetoes, priceEpsilon, priceText, reason, requiredContext } from './guards';
import { breakoutDefaults, type BreakoutParameters } from './parameters';
import type { BreakoutRule, ReadContext, Strategy } from './types';

const MINUTE=60_000;
const FORMATION=240;
const CONFIRMATION_MINUTES=10;
export const BREAKOUT_REQUIRED_BARS=FORMATION+CONFIRMATION_MINUTES+1;
const ID='breakout' as const;

export function evaluateBreakout(input:ReadContext,params:BreakoutParameters){
  const at=Math.floor(input.at/MINUTE)*MINUTE;
  const {windows,reasons:missing}=requiredContext(input,at,{short:BREAKOUT_REQUIRED_BARS});
  if(missing.length)return decision(ID,at,'insufficient',missing);
  const vetoes=marketVetoes(input,params,at);
  if(vetoes.length)return decision(ID,at,'reject',vetoes);
  const bars=windows.short!;

  let index=FORMATION;
  let ceiling=0;
  for(;index<bars.length;index++){
    const prior=bars.slice(index-FORMATION,index);
    ceiling=Math.max(...prior.map(row=>Number(row.h)));
    if(Number(bars[index].c)>ceiling)break;
  }
  if(index===bars.length)return decision(ID,at,'watch',[
    reason('BREAKOUT_WAIT_CLOSE','Espera un cierre por encima del techo de cuatro horas.',at,Number(bars.at(-1)!.c),ceiling,'price')]);

  const first=bars[index];
  const eventAt=first.t+MINUTE;
  const confirmBy=eventAt+CONFIRMATION_MINUTES*MINUTE;
  const volume=volumeRatio(bars.slice(index-20,index+1),MINUTE);
  if(volume===null)return decision(ID,at,'insufficient',[reason('BREAKOUT_VOLUME_UNKNOWN','Falta volumen de referencia.',eventAt)]);
  if(volume+priceEpsilon<params.minVolumeRatio)return decision(ID,at,'reject',[
    reason('BREAKOUT_VOLUME','El primer cierre necesita mayor volumen relativo.',eventAt,volume,params.minVolumeRatio,'ratio')]);

  const episode=bars.slice(index);
  const lost=episode.find(row=>Number(row.c)<=ceiling);
  if(lost)return decision(ID,at,'reject',[
    reason('BREAKOUT_LOST_LEVEL','El precio volvió a cerrar en el techo o debajo de él.',lost.t+MINUTE,Number(lost.c),ceiling,'price')]);

  const upper=ceiling*(1+params.maxExtensionPct/100);
  const extended=episode.find(row=>Number(row.h)>upper*(1+priceEpsilon));
  if(extended)return decision(ID,at,'reject',[
    reason('BREAKOUT_EXTENSION','La ruptura superó la extensión máxima.',extended.t+MINUTE,changePct(Number(extended.h),ceiling),params.maxExtensionPct,'%')]);
  if(at>=confirmBy)return decision(ID,at,'reject',[
    reason('BREAKOUT_TIMEOUT','Venció la ventana de diez minutos de la ruptura.',at,CONFIRMATION_MINUTES*60,CONFIRMATION_MINUTES*60,'s')]);

  const later=episode.slice(2);
  const pierced=later.find(row=>Number(row.l)<ceiling);
  if(pierced)return decision(ID,at,'reject',[
    reason('BREAKOUT_RETEST_FAILED','La comprobación perforó el techo convertido en soporte.',pierced.t+MINUTE,Number(pierced.l),ceiling,'price')]);
  const testLimit=ceiling*(1+params.retestTolerancePct/100);
  const retest=later.find(row=>Number(row.l)<=testLimit*(1+priceEpsilon));
  if(!retest)return decision(ID,at,'watch',[
    reason(episode.length<2?'BREAKOUT_SECOND_CLOSE':'BREAKOUT_RETEST_WAIT',episode.length<2?
      'Espera un segundo cierre por encima del techo.':'Espera una comprobación posterior que respete el soporte.',
      at,Math.min(episode.length,2),2,'bars')]);

  const latest=episode.at(-1)!;
  // The cap bounds the hypothetical entry. A stop trailing would otherwise chase the extension.
  const maxEntryPrice=upper/(1+(input.costFloorPct+.30)/100);
  const estimatedTrigger=Number(latest.c)*(1+params.entryTrailingPercent/100);
  const rule:BreakoutRule={kind:ID,eventAt,low:priceText(ceiling),reference:priceText(ceiling),
    confirmationPrice:latest.c,maxEntryPrice:priceText(maxEntryPrice),retestAt:retest.t+MINUTE,confirmBy,volumeRatio:volume};
  if(estimatedTrigger>maxEntryPrice*(1+priceEpsilon))return decision(ID,at,'reject',[
    reason('BREAKOUT_ENTRY_TOO_HIGH','El trailing estimado y los costos dejan la compra por encima del límite.',at,estimatedTrigger,maxEntryPrice,'price')],[],rule);

  return decision(ID,at,'ready',[
    reason('BREAKOUT_CONFIRMED','Dos cierres y una comprobación posterior respetan el techo original.',at),
    reason('BREAKOUT_RELATIVE_VOLUME','Volumen relativo del primer cierre.',eventAt,volume,params.minVolumeRatio,'ratio'),
  ],[
    reason('FIT_VOLUME','Encaje por volumen relativo.',at,clamp01(volume/3),1,'ratio'),
    reason('FIT_EXTENSION','Encaje por margen respecto del límite de entrada.',at,
      clamp01(changePct(maxEntryPrice,estimatedTrigger)/params.maxExtensionPct),1,'ratio'),
  ],rule,Math.min(at+MINUTE,confirmBy));
}

export const breakoutStrategy:Strategy<BreakoutParameters>={
  id:ID,revision:1,requiredBars:{short:BREAKOUT_REQUIRED_BARS},evaluate:evaluateBreakout,
  parameters:()=>[.3,.5].flatMap(entryTrailingPercent=>[.8,1.2].map(exitPercent=>({...breakoutDefaults,entryTrailingPercent,exitPercent}))),
};
