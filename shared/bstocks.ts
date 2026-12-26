export interface BStock {symbol:string;name:string;status:string;}
export const classification=(value:number)=>value>=80?'MUY FAVORABLE':value>=72?'FAVORABLE':value>=60?'NORMAL':'DÉBIL';
export interface BStockStats {
  version?:number;retorno_1d?:number;retorno_3d?:number;movimiento_fuerte_5d?:boolean;probabilityReason?:string;
  at:string;price:number;low?:number;distance?:number;warning?:string;
  returnPercent?:number;fromPrice?:number;toPrice?:number;fromAt?:string;toAt?:string;
  redStreak:number;greenStreak:number;streakComplete:boolean;probability?:number;volume:number;
}
export interface BStockComparison {at:string;version?:number;returnPercent:number;fromPrice:number;toPrice:number;fromAt:string;toAt:string;lowDistance?:number;peakRise?:number;retracement?:number;}
export function visibleRetracement(peakRise:number|undefined,retracement:number|undefined,threshold:number){
  return peakRise!==undefined&&peakRise-threshold>1e-9?retracement:undefined;
}
export interface BStockMetric {
  stats?:BStockStats;error?:string;pending:boolean;
  session?:BStockComparison;price?:number;priceAt?:string;
  lowPending?:boolean;lowError?:string;
  comparison?:BStockComparison;comparisonError?:string;comparisonPending:boolean;
  historical?:BStockHistory;historyPending?:boolean;historyError?:string;
}
export interface BStockHistory {high:number;low:number;firstOpen:number;lastOpen:number;at:string;}
export function historyDistances(history?:BStockHistory,price?:number){
  if(!history)return;
  const current=price!==undefined&&Number.isFinite(price)&&price>0?price:undefined;
  const high=Math.max(history.high,current??history.high),low=Math.min(history.low,current??history.low);
  return {high,low,highDistance:current===undefined?undefined:(current/high-1)*100,lowDistance:current===undefined?undefined:(current/low-1)*100};
}
export interface BStocksSnapshot {at?:number;rows:BStock[];warning?:string;}
