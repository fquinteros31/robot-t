import { effectiveEntryConfig } from '../shared/config-migration';
import { configMarketErrors } from '../shared/market-limits';
import type { BotConfig, Environment, SymbolInfo } from '../shared/types';
import { D, entryParams } from './rules';
import { isNetworkFailure } from '../shared/request-errors';
import { BackgroundPausedError } from './trading-priority';
import { isTransientError } from './transient-error';

interface MarketInputs {ticker:(environment:Environment,symbol:string)=>Promise<string>;usdtTotal:(environment:Environment)=>Promise<string>;}
export async function validatePresetMarkets(rows:{environment:Environment;config:BotConfig;afterSalePositionId?:string|null;afterSaleExternal?:unknown;manualSaleDraft?:boolean}[],symbols:(environment:Environment)=>Promise<SymbolInfo[]>,inputs?:MarketInputs,allowDeferred=false){
  const markets=new Map<Environment,Promise<SymbolInfo[]>>();
  const prices=new Map<string,Promise<string>>(),balances=new Map<Environment,Promise<string>>();
  const failures:string[]=[];
  const deferred:string[]=[];
  for(const [index,row] of rows.entries()){
    try{
    let market=markets.get(row.environment);if(!market){market=Promise.resolve().then(()=>symbols(row.environment));markets.set(row.environment,market);}const infos=await market;
    const info=infos.find(info=>info.symbol===row.config.symbol);
    if(!info||info.status!=='TRADING'||!info.isSpotTradingAllowed||!info.orderTypes.includes('STOP_LOSS'))throw new Error(`${row.config.symbol}: símbolo no compatible con Binance Spot y STOP_LOSS`);
    const errors=configMarketErrors(row.config,info);if(errors.length)throw new Error(`${row.config.symbol}: ${errors.join('; ')}`);
    // The manual sale may supply all of the future USDT balance. Validate its percentage
    // quantity when the sale has completed, rather than against today's invested balance.
    if((row.afterSalePositionId||row.afterSaleExternal||row.manualSaleDraft&&row.config.loop)&&row.config.capitalMode==='percent'){deferred.push(row.config.symbol);continue;}
    if(inputs){
      const key=`${row.environment}:${row.config.symbol}`;
      let quote=prices.get(key);if(!quote){quote=Promise.resolve().then(()=>inputs.ticker(row.environment,row.config.symbol));prices.set(key,quote);}const current=await quote;
      let capital=D(row.config.capital);
      if(row.config.capitalMode==='percent'){
        let balance=balances.get(row.environment);if(!balance){balance=Promise.resolve().then(()=>inputs.usdtTotal(row.environment));balances.set(row.environment,balance);}
        capital=D(await balance).mul(row.config.capital).div(100);
      }
      // A preset does not submit an order. Estimate quantities at today's quote,
      // but defer activation relative to the live quote until actual execution.
      const estimate={...effectiveEntryConfig(row.config),activationMode:'none' as const,activationValue:0};
      entryParams(estimate,info,current,capital.toFixed());
      for(const next of [row.config.pursuit,row.config.pullback])if(next)entryParams({...estimate,...next,activationMode:'none',activationValue:0},info,current,capital.toFixed());
    }
    }catch(error){
      // Saving a configuration never submits an order. Execution still performs
      // all live access, symbol, price, quantity and balance checks before sending.
      if(allowDeferred&&(error instanceof BackgroundPausedError||isNetworkFailure(error)||isTransientError(error))){deferred.push(row.config.symbol);continue;}
      const detail=error instanceof Error?error.message:'No se pudo validar la configuración';failures.push(`${rows.length>1?`Fila ${index+1} · `:''}${row.config.symbol}: ${detail.replace(`${row.config.symbol}: `,'')}`);
    }
  }
  if(failures.length)throw new Error(`No se guardaron las configuraciones. ${failures.join('\n')}`);
  return deferred;
}
