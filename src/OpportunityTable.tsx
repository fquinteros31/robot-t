import type { OpportunityResult, OpportunityStatus, RankedOpportunity } from '../shared/opportunities';
import type { StrategyId } from '../shared/strategies/types';
import { displayNumber } from './format-number';

export const strategyNames: Record<StrategyId, string> = {
  range: 'Rango lateral', 'flash-rebound': 'Caída rápida', 'downtrend-rebound': 'Rebote bajista',
  'trend-pullback':'Retroceso alcista',
  breakout:'Ruptura',
  'support-reclaim':'Recuperación de soporte',
};
export const opportunityLabels: Record<OpportunityStatus, string> = {
  candidate: 'Candidata', watch: 'En espera', reject: 'Descartada', insufficient: 'Datos insuficientes', error: 'Error',
};

interface RankingProps {
  title: string;
  rows: RankedOpportunity[];
  now: number;
  onOpen: (id: string) => void;
}

export function OpportunityRanking({title, rows, now, onOpen}: RankingProps) {
  return <section className="mr-panel">
    <h3>{title} · {rows.length}</h3>
    {rows.length ? <div className="mr-scroll" role="region" tabIndex={0} aria-label={title}><table>
      <thead><tr>{['Par', 'Estrategia', 'Puntos', 'Episodios', 'Caída máxima', 'Antigüedad', ''].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.symbol}>
        <th scope="row">{row.symbol}</th><td>{strategyNames[row.strategyId]}</td><td>{row.score}/100</td>
        <td>{row.independent}</td><td>{displayNumber(row.maxDrawdown, 2)} %</td>
        <td>{Math.max(0, Math.floor((now - row.asOf) / 1000))} s{now >= row.validUntil && ' · Vencida'}</td>
        <td><button type="button" className="mr-link" onClick={() => onOpen(row.resultId)}>Ver evaluación</button></td>
      </tr>)}</tbody>
    </table></div> : <p className="hint">No hay candidatas para esta vista.</p>}
  </section>;
}

export function OpportunityTable({rows, onOpen}: {rows: OpportunityResult[]; onOpen: (id: string) => void}) {
  return <div className="mr-scroll" role="region" tabIndex={0} aria-label="Resultados por moneda"><table>
    <thead><tr><th scope="col">Par</th><th scope="col">Estado</th><th scope="col">Detalle</th><th scope="col">Motivo</th><th scope="col"> </th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>
      <th scope="row">{row.symbol}</th><td>{opportunityLabels[row.status]}</td><td>{row.detailed ? 'Evaluación detallada' : 'Preselección'}</td>
      <td>{row.note ?? row.assessments.find(item => item.status === row.status)?.reasons[0] ?? 'Consulta las estrategias.'}</td>
      <td><button type="button" className="mr-link" onClick={() => onOpen(row.id)}>Abrir</button></td>
    </tr>)}</tbody>
  </table></div>;
}
