import type {Bot} from '../shared/types';
import {openPositionPnl} from '../shared/open-pnl';
import {money,date} from './ui-common';
import {displayPercent} from './format-number';

export function LivePnl({bot}:{bot?:Bot}){
  if(!bot?.buyCost||bot.status==='COMPLETED')return null;
  const result=openPositionPnl(bot);
  return <div className="live-pnl" aria-label={`P/L abierto de ${bot.config.symbol}`}>
    <span>P/L abierto estimado</span>
    {result?<><strong className={Number(result.pnl)<0?'negative':'positive'}>{Number(result.pnl)>0?'+':''}{money(result.pnl)}</strong><b className={Number(result.percent)<0?'negative':'positive'}>{Number(result.percent)>0?'+':''}{displayPercent(result.percent)}%</b></>:<strong>—</strong>}
    <small>{bot.priceUpdatedAt?`Precio: ${date(bot.priceUpdatedAt)}`:result?'Precio sin fecha de actualización':'Esperando precio de la posición'}</small>
    {bot.priceError&&<small className="live-pnl-warning">Precio sin actualizar: {bot.priceError}</small>}
    <small>Excluye comisión de venta pendiente</small>
  </div>;
}
