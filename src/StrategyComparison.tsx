import type { SnapshotCatalogItem } from '../shared/snapshot-api';
import { OpportunitiesPage } from './OpportunitiesPage';
import type { StrategySelection } from './StrategyReview';

export function StrategyComparison({capture, catalog, onBack,onReview}: {
  capture: {id: string; symbol: string};
  catalog?: readonly SnapshotCatalogItem[];
  onBack: () => void;
  onReview?:(selection:StrategySelection,simulate:boolean)=>void;
}) {
  return <section className="mr-snapshot">
    <div className="mr-actions"><button type="button" className="button secondary" onClick={onBack}>Volver al informe</button></div>
    <OpportunitiesPage key={capture.id} snapshot={capture} catalog={catalog} onReview={onReview}/>
  </section>;
}
