import { BinanceError, type Gateway } from './binance';
import { isNetworkFailure, requestErrorMessage } from '../shared/request-errors';
import type { SymbolInfo } from '../shared/types';

export const transientBinanceFailure=(error:unknown)=>isNetworkFailure(error)||error instanceof BinanceError&&[-1001,-1006,-1007,-1003,-1021].includes(error.code);
export function marketErrorStatus(error:unknown){
  return error instanceof BinanceError&&error.code===-1003?429:transientBinanceFailure(error)?503:422;
}
export interface SymbolSnapshot {at:number;symbols:SymbolInfo[];}
// Public metadata for form selection only. Execution uses gateway.symbols()
// directly, so this fallback cannot authorize an order with stale filters.
export class SymbolReader {
  private cache?:SymbolSnapshot;
  private pending?:Promise<{symbols:SymbolInfo[];warning?:string}>;
  private failedAt=-Infinity;
  private warning?:string;
  constructor(seed?:SymbolSnapshot,private save:(value:SymbolSnapshot)=>void=()=>{},private now=Date.now){this.cache=seed;}
  async read(gateway:Gateway):Promise<{symbols:SymbolInfo[];warning?:string}>{
    if(this.cache&&this.now()-this.cache.at<60_000)return {symbols:this.cache.symbols};
    if(this.pending)return this.pending;
    if(this.warning&&this.cache&&this.now()-this.cache.at<24*60*60_000&&this.now()-this.failedAt<10_000)return {symbols:this.cache.symbols,warning:this.warning};
    this.pending=gateway.symbols().then(symbols=>{
      this.cache={at:this.now(),symbols};this.save(this.cache);this.warning=undefined;return {symbols};
    }).catch(error=>{
      if(!transientBinanceFailure(error)||!this.cache||this.now()-this.cache.at>=24*60*60_000)throw error;
      this.failedAt=this.now();this.warning=`Catálogo anterior: ${requestErrorMessage(error)}. Se reintentará automáticamente; los filtros se comprobarán antes de comprar.`;
      return {symbols:this.cache.symbols,warning:this.warning};
    }).finally(()=>{this.pending=undefined;});
    return this.pending;
  }
}
