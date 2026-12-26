import type { ReactNode } from 'react';

export function CoinLink({symbol, children}: {symbol:string; children?:ReactNode}) {
  const pair = encodeURIComponent(symbol.replace(/USDT$/, '_USDT'));
  return <a className="coin-link" href={'https://www.binance.com/es/trade/'+pair+'?type=spot'} target="_blank" rel="noopener noreferrer">{children??symbol} ↗</a>;
}
