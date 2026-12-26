export const portfolioPriceMaxCharacters=700;
export const portfolioPriceMaxSymbols=50;
export interface PortfolioPrice {symbol:string;price:string;}

// Keep every holding, including dust which can later cross the display threshold.
export function portfolioPriceBatches(symbols:string[]):string[][] {
  const batches:string[][]=[];let batch:string[]=[];let length=0;
  for(const symbol of new Set(symbols)){
    if(!symbol)continue;
    if(symbol.length>portfolioPriceMaxCharacters)throw new Error('Par de moneda demasiado largo');
    if(batch.length&&(batch.length>=portfolioPriceMaxSymbols||length+1+symbol.length>portfolioPriceMaxCharacters)){
      batches.push(batch);batch=[];length=0;
    }
    length+=symbol.length+(batch.length?1:0);batch.push(symbol);
  }
  if(batch.length)batches.push(batch);
  return batches;
}

export async function loadPortfolioPrices(symbols:string[],read:(batch:string[])=>Promise<PortfolioPrice[]>):Promise<PortfolioPrice[]> {
  const prices:PortfolioPrice[]=[];
  for(const batch of portfolioPriceBatches(symbols))prices.push(...await read(batch));
  return prices;
}
