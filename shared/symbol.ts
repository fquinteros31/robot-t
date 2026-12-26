export function normalizeSymbol(value:string):string {
  const compact=value.trim().toUpperCase().replaceAll('_','');
  if(!compact||compact==='USDT')return '';
  return compact.endsWith('USDT')?compact:`${compact}USDT`;
}
