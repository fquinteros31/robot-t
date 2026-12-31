import type { Bar } from '../market-snapshot';
import { changePct, clamp01, decision, marketVetoes, priceEpsilon, priceText, reason, requiredContext } from './guards';
import { supportReclaimDefaults, type SupportReclaimParameters } from './parameters';
import type { ReadContext, Strategy, SupportReclaimRule } from './types';

const ID='support-reclaim' as const;
const MINUTE=60_000;
const FORMATION=240;
const WINDOW_MINUTES=10;
const RECOVERY_CLOSES=3;
export const SUPPORT_REQUIRED_BARS=FORMATION+WINDOW_MINUTES+1;

function supportVisits(formation:readonly Bar[],nearFloor:number,midpoint:number){
  let visits=0,armed=true;
  for(const bar of formation){
    if(armed&&Number(bar.l)<=nearFloor*(1+priceEpsilon)){visits++;armed=false;}
    if(Number(bar.c)>=midpoint-priceEpsilon)armed=true;
  }
  return visits;
}

export function evaluateSupportReclaim(input:ReadContext,params:SupportReclaimParameters){
  const at=Math.floor(input.at/MINUTE)*MINUTE;
  const {windows,reasons:missing}=requiredContext(input,at,{short:SUPPORT_REQUIRED_BARS});
  if(missing.length)return decision(ID,at,'insufficient',missing);
  const vetoes=marketVetoes(input,params,at);
  if(vetoes.length)return decision(ID,at,'reject',vetoes);
  const bars=windows.short!;

  let index=FORMATION;
  let formation:readonly Bar[]=[];
  let floor=0;
  for(;index<bars.length;index++){
    formation=bars.slice(index-FORMATION,index);
    floor=Math.min(...formation.map(row=>Number(row.l)));
    if(Number(bars[index].l)<floor)break;
  }
  if(index===bars.length)return decision(ID,at,'watch',[
    reason('SUPPORT_WAIT_SWEEP','Espera un barrido bajo el piso de cuatro horas.',at,Number(bars.at(-1)!.l),floor,'price')]);

  const ceiling=Math.max(...formation.map(row=>Number(row.h)));
  const nearFloor=floor*(1+params.retestTolerancePct/100);
  const visits=supportVisits(formation,nearFloor,(floor+ceiling)/2);
  const eventAt=bars[index].t+MINUTE;
  const confirmBy=eventAt+WINDOW_MINUTES*MINUTE;
  if(visits<2)return decision(ID,at,'reject',[
    reason('SUPPORT_UNVERIFIED','El piso necesita dos visitas separadas por una vuelta a la mitad superior.',eventAt,visits,2,'bars')]);
  if(at>=confirmBy)return decision(ID,at,'reject',[
    reason('SUPPORT_TIMEOUT','Venció la ventana de diez minutos para recuperar y comprobar el piso.',at)]);

  const episode=bars.slice(index);
  const hardFloor=floor*(1-params.maxSweepPct/100);
  const tooDeep=episode.find(row=>Number(row.l)<hardFloor*(1-priceEpsilon));
  if(tooDeep)return decision(ID,at,'reject',[
    reason('SUPPORT_SWEEP_TOO_DEEP','El barrido superó la pérdida máxima del piso.',tooDeep.t+MINUTE,-changePct(Number(tooDeep.l),floor),params.maxSweepPct,'%')]);

  let consecutive=0,confirmed=-1;
  for(let i=1;i<episode.length;i++){
    if(Number(episode[i].c)>floor)consecutive++;
    else consecutive=0;
    if(consecutive===RECOVERY_CLOSES){confirmed=i;break;}
  }
  if(confirmed<0)return decision(ID,at,'watch',[
    reason('SUPPORT_RECOVERY_WAIT','Espera tres cierres consecutivos de un minuto por encima del piso.',at,consecutive,RECOVERY_CLOSES,'bars')]);

  const low=Math.min(...episode.slice(0,confirmed+1).map(row=>Number(row.l)));
  const later=episode.slice(confirmed+1);
  const newLow=later.find(row=>Number(row.l)<low);
  if(newLow)return decision(ID,at,'reject',[
    reason('SUPPORT_NEW_LOW','El precio marcó un mínimo más bajo después de recuperar el piso.',newLow.t+MINUTE,Number(newLow.l),low,'price')]);
  const broken=later.find(row=>Number(row.l)<floor||Number(row.c)<=floor);
  if(broken)return decision(ID,at,'reject',[
    reason('SUPPORT_RETEST_FAILED','La comprobación perdió el piso recuperado.',broken.t+MINUTE,Number(broken.l),floor,'price')]);
  const retest=later.find(row=>Number(row.l)<=nearFloor*(1+priceEpsilon));
  if(!retest)return decision(ID,at,'watch',[
    reason('SUPPORT_RETEST_WAIT','Espera una vela posterior que vuelva al piso y cierre sobre él.',at)]);

  const latest=episode.at(-1)!;
  const maxEntryPrice=ceiling/(1+(input.costFloorPct+.30)/100);
  const trigger=Number(latest.c)*(1+params.entryTrailingPercent/100);
  const rule:SupportReclaimRule={kind:ID,eventAt,low:priceText(low),reference:priceText(floor),ceiling:priceText(ceiling),
    maxEntryPrice:priceText(maxEntryPrice),confirmationPrice:latest.c,retestAt:retest.t+MINUTE,confirmBy,visits};
  if(trigger>maxEntryPrice*(1+priceEpsilon))return decision(ID,at,'reject',[
    reason('COST_EXCEEDS_ROOM','El recorrido hasta el techo no cubre el trailing, los costos y la holgura.',at,trigger,maxEntryPrice,'price')],[],rule);

  return decision(ID,at,'ready',[
    reason('SUPPORT_RECLAIMED','Tres cierres y una comprobación posterior respetan el piso original.',at),
    reason('SUPPORT_ORIGINAL_VISITS','Visitas independientes al piso antes del barrido.',eventAt,visits,2,'bars'),
  ],[
    reason('FIT_VISITS','Encaje por visitas al soporte.',at,clamp01(visits/4),1,'ratio'),
    reason('FIT_ROOM','Encaje por recorrido disponible.',at,clamp01(changePct(maxEntryPrice,trigger)/2),1,'ratio'),
  ],rule,Math.min(at+MINUTE,confirmBy));
}

export const supportReclaimStrategy:Strategy<SupportReclaimParameters>={
  id:ID,revision:1,requiredBars:{short:SUPPORT_REQUIRED_BARS},evaluate:evaluateSupportReclaim,
  parameters:()=>[.3,.5].flatMap(entryTrailingPercent=>[.8,1.2].map(exitPercent=>({...supportReclaimDefaults,entryTrailingPercent,exitPercent}))),
};
