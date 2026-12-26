import Decimal from 'decimal.js';
import type { BotConfig, SymbolInfo } from './types';
import type { StopProtectionProfile } from './stop-protection';

export interface MarketRange {min:number;max:number;step:number;}
export function trailingRange(info:SymbolInfo|undefined,side:'BUY'|'SELL'):MarketRange|undefined {
  const filter=info?.filters.find(f=>f.filterType==='TRAILING_DELTA');
  if(!info?.allowTrailingStop||!filter)return;
  const min=Number(filter[side==='BUY'?'minTrailingAboveDelta':'minTrailingBelowDelta'])/100;
  const max=Number(filter[side==='BUY'?'maxTrailingAboveDelta':'maxTrailingBelowDelta'])/100;
  return Number.isFinite(min)&&Number.isFinite(max)&&min>0&&max>=min?{min,max,step:0.01}:undefined;
}
export function priceRange(info:SymbolInfo|undefined):MarketRange|undefined {
  const filter=info?.filters.find(f=>f.filterType==='PRICE_FILTER');if(!filter)return;
  const min=Number(filter.minPrice),max=Number(filter.maxPrice),step=Number(filter.tickSize);
  return [min,max,step].every(Number.isFinite)?{min,max,step}:undefined;
}
export const marketNumber=(value:number)=>value.toLocaleString('es-CL',{maximumFractionDigits:12});
export function rangeHint(range:MarketRange,suffix='%'){return `Permitido: ${marketNumber(range.min)}${suffix} a ${marketNumber(range.max)}${suffix} · pasos de ${marketNumber(range.step)}${suffix}.`;}
export function protectionMarketErrors(profile:StopProtectionProfile,info:SymbolInfo):string[]{
  const errors:string[]=[];
  const range=trailingRange(info,'SELL');
  for(const [index,tier] of profile.tiers.entries()){
    if(!tier)continue;
    const trailing=tier.mode==='trailing'?tier.percent:tier.fallback?.mode==='trailing'?tier.fallback.percent:undefined;
    const name='Asegurar tramos, tramo '+(index+1);
    if(trailing!==undefined&&(!range||trailing<range.min||trailing>range.max))errors.push(name+(range?': '+rangeHint(range):': trailing no admitido en '+info.symbol));
    if(tier.mode==='stop'&&tier.fallback?.mode==='market'&&!info.orderTypes.includes('MARKET'))errors.push(name+': venta a mercado no admitida en '+info.symbol);
  }
  return errors;
}
export function configMarketErrors(config:BotConfig,info:SymbolInfo):string[]{
  const errors=config.stopProtection?protectionMarketErrors(config.stopProtection,info):[];
  const trailing=(value:number,side:'BUY'|'SELL',label:string)=>{
    const range=trailingRange(info,side);if(!range){errors.push(`${label}: trailing no admitido en ${info.symbol}`);return;}
    const delta=new Decimal(value).mul(100);
    if(!delta.isFinite()||!delta.isInteger()||value<range.min||value>range.max)errors.push(`${label} debe estar entre ${marketNumber(range.min)}% y ${marketNumber(range.max)}% en pasos de 0,01%`);
  };
  if(!config.pursuitOnly){
  trailing(config.entryTrailingPercent,'BUY','Trailing BUY');
  if(config.exitMode==='trailing')trailing(config.exitPercent,'SELL','Trailing SELL');
  if(config.activationMode==='percent'&&(!Number.isFinite(config.activationValue)||config.activationValue<=0))errors.push('Activation Price por porcentaje debe ser mayor que 0%');
  if(config.activationMode==='price'){
    const range=priceRange(info),value=new Decimal(config.activationValue);
    if(!range)errors.push('No se pudieron consultar los límites del precio de activación');
    else if(!value.isFinite()||value.lte(0)||(range.min>0&&value.lt(range.min))||(range.max>0&&value.gt(range.max))||(range.step>0&&!value.mod(range.step).isZero()))errors.push(`Activation Price debe respetar los límites de Binance${range.min>0?` · mínimo ${marketNumber(range.min)} USDT`:''}${range.max>0?` · máximo ${marketNumber(range.max)} USDT`:''}${range.step>0?` · pasos de ${marketNumber(range.step)} USDT`:''}`);
  }
  }
  for(const [label,next] of [['Persecución (segunda entrada)',config.pursuit],['Pullback desde máximo',config.pullback]] as const){
    if(next)errors.push(...configMarketErrors({...config,...next,stopProtection:undefined,activationMode:next.activationMode??'none',activationValue:next.activationValue??0,pursuitOnly:undefined,pursuit:undefined,pullback:undefined,secondOpportunity:undefined},info).map(error=>`${label}: ${error}`));
  }
  return errors;
}
