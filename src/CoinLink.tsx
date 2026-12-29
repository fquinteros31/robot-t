import { createContext, useContext, type ReactNode } from 'react';
import type { Environment } from '../shared/types';
import { Icon } from './ui-common';

export const CoinNavigation=createContext<((symbol:string,environment?:Environment,origin?:{focusId?:string})=>void)|undefined>(undefined);

export function CoinStatsButton({symbol,environment,navFocusId}:{symbol:string;environment?:Environment;navFocusId?:string}){
  const open=useContext(CoinNavigation);
  if(!open)return null;
  const label='Ver estadísticas de '+symbol;
  return <button type="button" className="coin-stats-link" title={label} aria-label={label}
    onClick={event=>{event.stopPropagation();open(symbol,environment,navFocusId?{focusId:navFocusId}:undefined);}}><Icon name="chart" size={16}/></button>;
}

export function CoinLink({symbol, children,environment,stats=true}: {symbol:string; children?:ReactNode;environment?:Environment;stats?:boolean}) {
  const pair = encodeURIComponent(symbol.replace(/USDT$/, '_USDT'));
  return <><a className="coin-link" href={'https://www.binance.com/es/trade/'+pair+'?type=spot'} target="_blank" rel="noopener noreferrer">{children??symbol} ↗</a>
    {stats&&<CoinStatsButton symbol={symbol} environment={environment}/>}</>;
}
