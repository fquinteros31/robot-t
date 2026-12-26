import { BinanceError } from './binance';
import { ReadBudgetError } from './read-budget';
export const isTransientError=(error:unknown)=>error instanceof ReadBudgetError||error instanceof BinanceError&&(error.ambiguous||[-1000,-1001,-1003,-1006,-1007,-1008,-1015,-1021].includes(error.code));
export const retryDelay=(attempt:number)=>Math.min(60_000,5_000*2**Math.min(4,Math.max(0,attempt-1)));
