import {realizedSummary} from '../shared/history-stats';
import {displayNumber} from './format-number';

type Stats=ReturnType<typeof realizedSummary>;
const amount=(value?:number)=>value===undefined?'—':displayNumber(value,2,4)+' USDT';

export function HistoryMetrics({stats:s,scopeLabel}:{stats:Stats;scopeLabel?:string}){
  if(!s.completed&&!s.missing)return null;
  return <section className="history-metrics" aria-label="Rendimiento de operaciones finalizadas">
    <div><strong>Operaciones con resultado · {s.completed}</strong>{scopeLabel&&<span> {scopeLabel}</span>}
      <span>{s.wins} con ganancia · {s.losing} con pérdida · {s.flat} en cero</span>
    </div>
    {s.completed>0&&<dl>
      <div><dt>Aciertos</dt><dd>{displayNumber(s.winRate,1,1)} %</dd></div>
      <div><dt>Ganancia media</dt><dd>{amount(s.averageWin)}</dd></div>
      <div><dt>Pérdida media</dt><dd>{amount(s.averageLoss)}</dd></div>
      <div><dt>Neto por operación</dt><dd>{amount(s.averageNet)}</dd></div>
      <div><dt>Factor de beneficio</dt><dd>{s.profitFactor===undefined?'Sin pérdidas':displayNumber(s.profitFactor,2,2)}</dd></div>
    </dl>}
    {s.unverifiedFees>0&&<p>Hay {s.unverifiedFees} operaciones con comisiones pendientes de valorar. Los resultados son provisionales.</p>}
    {s.missing>0&&<p>Se excluyeron {s.missing} operaciones sin resultado válido.</p>}
  </section>;
}
