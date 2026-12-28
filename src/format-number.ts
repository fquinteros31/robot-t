import { roundDisplay } from '../shared/round-display';

type DisplayValue=string|number|undefined;

function decimalPlaces(raw:string):number{
  const text=raw.trim().replace(/^[+-]/,'');
  const [mantissa,exponentText]=text.split(/[eE]/);
  const exponent=exponentText===undefined?0:Number.parseInt(exponentText,10);
  const fraction=mantissa.split('.')[1]??'';
  return Math.max(0,fraction.length-exponent);
}

function significantDecimals(value:DisplayValue):number{
  if(value===undefined)return 0;
  const text=typeof value==='string'?value.trim():String(value);
  if(!text||text==='—')return 0;
  const [mantissa]=text.split(/[eE]/);
  const fraction=(mantissa.split('.')[1]??'').replace(/0+$/,'');
  return Math.min(18,decimalPlaces(fraction?text.replace(/\.?0+([eE]|$)/,(match,exponent)=>exponent??''):text));
}

export function decimalsForStep(step:string|number|undefined):number{
  if(step===undefined||step==='')return 0;
  const numeric=Number(step);
  if(!Number.isFinite(numeric)||numeric<=0)return 0;
  return Math.min(18,decimalPlaces(String(step)));
}

function formatLocalized(value:DisplayValue,minimumFractionDigits:number,maximumFractionDigits:number):string{
  if(value===undefined||value===''||!Number.isFinite(Number(value)))return '—';
  const numeric=Number(value);
  const normalized=numeric===0?0:numeric;
  const max=Math.max(0,maximumFractionDigits);
  return normalized.toLocaleString('es-CL',{
    minimumFractionDigits:Math.min(Math.max(0,minimumFractionDigits),max),
    maximumFractionDigits:max,
  });
}

export function displayNumber(value:DisplayValue,minimumFractionDigits=0,maximumFractionDigits=4){
  return formatLocalized(value,minimumFractionDigits,maximumFractionDigits);
}

export function displayExactPrice(value:DisplayValue,step?:string|number){
  const max=Math.min(18,Math.max(2,decimalsForStep(step),significantDecimals(value)));
  return formatLocalized(value,0,max);
}

export function displayExactQuantity(value:DisplayValue,step?:string|number){
  const max=Math.min(18,Math.max(decimalsForStep(step),significantDecimals(value)));
  return formatLocalized(value,0,max);
}

function compact(value:DisplayValue,digits:number,minimum=0){
  if(value===undefined||String(value).trim()===''||!Number.isFinite(Number(value)))return '—';
  const rounded=roundDisplay(typeof value==='string'?value.trim():value,digits);
  if(!rounded.isZero()&&rounded.abs().lt('1e-12'))return rounded.toExponential().replace('.',',');
  return formatLocalized(rounded.toNumber(),minimum,Math.max(digits,rounded.decimalPlaces()));
}

export function displayPrice(value:DisplayValue,step?:string|number){
  return step===undefined?compact(value,4):displayExactPrice(value,step);
}

export function displayQuantity(value:DisplayValue,step?:string|number){
  return step===undefined?compact(value,4):displayExactQuantity(value,step);
}

export const displayUsdt=(value:DisplayValue)=>compact(value,2,2);
export const displayPercent=(value:DisplayValue,digits=2)=>compact(value,Math.max(2,digits),digits);
