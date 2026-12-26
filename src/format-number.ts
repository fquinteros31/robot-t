export function displayNumber(value:string|number|undefined,minimumFractionDigits=0,maximumFractionDigits=4){
  if(value===undefined||!Number.isFinite(Number(value)))return '—';
  const max=Math.min(4,maximumFractionDigits);
  return Number(value).toLocaleString('es-CL',{minimumFractionDigits:Math.min(minimumFractionDigits,max),maximumFractionDigits:max});
}
