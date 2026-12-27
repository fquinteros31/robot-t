const number=new Intl.NumberFormat('es-CL',{maximumFractionDigits:12});
export const precise=(v?:string|number)=>v===undefined?'—':number.format(Number(v));
export const amount=(v:number)=> (v>0?'+':'')+precise(v);
// Overview values remain legible. Keep small gains/losses visible and the complete amount in the detail.
export function compactAmount(value:number,signed=false){
  if(value===0)return '0';
  const digits=Math.min(12,Math.max(2,2-Math.floor(Math.log10(Math.abs(value)))));
  const formatted=Math.abs(value)<1e-12?value.toExponential(2).replace('.',','):
    value.toLocaleString('es-CL',{maximumFractionDigits:digits});
  return (signed&&value>0?'+':'')+formatted;
}
export const tone=(v:number)=>v<0?'negative':v>0?'positive':'';
export const shortDay=(day:string)=>day.split('-').reverse().join('/');
