import type { EvidenceRecord } from '../shared/strategies/evidence';
import { chileLocal } from '../shared/schedule';
import type { Assessment, OpportunityResult } from '../shared/opportunities';
import { experimentExit } from '../shared/strategies/parameters';
import { watchPolicy } from '../shared/strategies/watch';
import { displayNumber } from './format-number';
import { opportunityLabels, strategyNames } from './OpportunityTable';

export interface OpportunityDetails {
  result: OpportunityResult;
  evidence: EvidenceRecord[];
}
const date = (at: number) => chileLocal(new Date(at), true).replace('T', ' ');
const pct = (n: number | null | undefined) => n == null ? '—' : displayNumber(n, 2) + ' %';
const points: Record<string, string> = {
  currentFit: 'Encaje actual', netEdge: 'Ventaja neta', stressed: 'Costos y demora', risk: 'Caída patrimonial',
  stability: 'Estabilidad entre días', evidence: 'Tamaño de muestra',
};
const stages = {training: 'Ajuste', selection: 'Selección', verification: 'Verificación'} as const;

function EvidenceTable({evidence}: {evidence: EvidenceRecord}) {
  return <>
    <p>{new Date(evidence.period.from).toISOString().slice(0, 10)} a {new Date(evidence.period.end).toISOString().slice(0, 10)} UTC · fin excluido.</p>
    <p className="hint">{evidence.coverage.observedSeconds.toLocaleString('es-CL')} segundos con datos. Monto de referencia {evidence.profile.capitalUsdt} USDT.
      Costo supuesto {pct(evidence.profile.costPerSidePct)} por lado · demora {evidence.profile.delaySeconds} s.</p>
    {evidence.compared.some(row => row.overlaps) && <p className="hint">Parte del período coincide con estudios anteriores del mismo par.</p>}
    {evidence.notes.map(note => <p className="hint" key={note}>{note}</p>)}
    <div className="mr-scroll" role="region" tabIndex={0} aria-label="Métricas por etapa y escenario"><table>
      <thead><tr>{['Etapa', 'Escenario', 'Cierres', 'Abiertas', 'Episodios', 'Media neta', 'Media favorable', 'Mediana', 'Peor operación', 'Caída máxima', 'Ambigüedad', 'Exposición'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{(Object.keys(stages) as (keyof typeof stages)[]).flatMap(stage => {
        const candidate = evidence[stage];
        if (!candidate) return [];
        return (['base', 'cost', 'delay'] as const).map(scenario => {
          const {conservative: row, favorable} = candidate.scenarios[scenario];
          return <tr key={stage + scenario}>
            <th scope="row">{stages[stage]}</th><td>{scenario === 'base' ? 'Base' : scenario === 'cost' ? 'Costo ×1,5' : 'Demora +1 s'}</td>
            <td>{row.closed}</td><td>{row.open}</td><td>{row.independent}</td><td>{pct(row.netMean)}</td><td>{pct(favorable.netMean)}</td>
            <td>{pct(row.median)}</td><td>{pct(row.worstTrade)}</td><td>{pct(row.maxDrawdown)}</td>
            <td>{pct(100 * row.ambiguousRatio)}</td><td>{pct(row.exposurePct)}</td>
          </tr>;
        });
      })}</tbody>
    </table></div>
    {!!evidence.reference.length && <details><summary>Referencia experimental de repetición</summary>
      {evidence.reference.map((entry, i) => <p key={i}>{Object.values(stages)[i]} · {pct(entry.scenarios.base.conservative.netMean)} media neta · {entry.scenarios.base.conservative.closed} cierres</p>)}
    </details>}
  </>;
}

function Setup({assessment}: {assessment: Assessment}) {
  const config = assessment.configuration;
  if (!config) return null;
  const rule = assessment.decision?.rule;
  const policy = watchPolicy(config.id);
  const protection = experimentExit(config.params).stopProtection;
  return <details><summary>Ver configuración experimental</summary>
    <dl className="mr-candle-detail">
      <div><dt>Trailing de compra</dt><dd>{pct(config.params.entryTrailingPercent)}</dd></div>
      <div><dt>Stop inicial</dt><dd>−{pct(config.params.exitPercent)}</dd></div>
      <div><dt>Plazo de la compra pendiente</dt><dd>{policy.pendingMs / 1000} s</dd></div>
      <div><dt>Vigencia de sesión</dt><dd>{policy.sessionMs / 60_000} min</dd></div>
      {rule?.kind === 'range' && <>
        <div><dt>Piso y techo</dt><dd>{rule.floor}–{rule.ceiling}</dd></div>
        <div><dt>Zona de entrada</dt><dd>{rule.floor}–{rule.zoneTop}</dd></div>
        <div><dt>Margen de ruptura</dt><dd>{pct(rule.breakBufferPct)}</dd></div>
      </>}
      {rule?.kind==='trend-pullback'&&<>
        <div><dt>Máximo confirmado</dt><dd>{rule.reference}</dd></div>
        <div><dt>Soporte previo</dt><dd>{rule.support}</dd></div>
        <div><dt>Corrección admisible</dt><dd>{pct(rule.minDropPct)} a {pct(rule.maxDropPct)}</dd></div>
        <div><dt>Confirmación de 1 min</dt><dd>{rule.confirmationPrice}</dd></div>
      </>}
      {rule?.kind==='breakout'&&<>
        <div><dt>Techo de cuatro horas</dt><dd>{rule.reference}</dd></div>
        <div><dt>Volumen relativo del primer cierre</dt><dd>{displayNumber(rule.volumeRatio,2)}×</dd></div>
        <div><dt>Precio máximo de compra</dt><dd>{rule.maxEntryPrice}</dd></div>
        <div><dt>Comprobación del soporte</dt><dd>{date(rule.retestAt)}</dd></div>
      </>}
      {rule?.kind==='support-reclaim'&&<>
        <div><dt>Piso de cuatro horas</dt><dd>{rule.reference}</dd></div>
        <div><dt>Visitas antes del barrido</dt><dd>{rule.visits}</dd></div>
        <div><dt>Mínimo del barrido</dt><dd>{rule.low}</dd></div>
        <div><dt>Precio máximo de compra</dt><dd>{rule.maxEntryPrice}</dd></div>
        <div><dt>Comprobación del piso</dt><dd>{date(rule.retestAt)}</dd></div>
      </>}
      {rule && 'minReboundPct' in rule && <>
        <div><dt>Mínimo del evento</dt><dd>{rule.low}</dd></div>
        <div><dt>Cierre observado</dt><dd>{rule.confirmationPrice}</dd></div>
        <div><dt>Recuperación requerida</dt><dd>{pct(rule.minReboundPct)}</dd></div>
        <div><dt>Límite de persecución</dt><dd>{pct(rule.maxChasePct)}</dd></div>
      </>}
    </dl>
    {rule?.kind === 'range' && <p className="hint">Un cierre de 1 min fuera de la banda invalida la entrada.</p>}
    {config.id==='trend-pullback'&&<p className="hint">Solo simulación · dos cierres crecientes · ventana de recuperación de 15 min.</p>}
    {config.id==='breakout'&&<p className="hint">Solo simulación · dos cierres sobre el techo · comprobación posterior dentro de diez minutos.</p>}
    {config.id==='support-reclaim'&&<p className="hint">Solo simulación · tres cierres sobre el piso y una comprobación posterior dentro de diez minutos.</p>}
    {rule && rule.kind !== 'range' && rule.kind!=='breakout'&&rule.kind!=='support-reclaim'&&<p className="hint">Un nuevo mínimo invalida la entrada pendiente. Solo se estudia una compra por episodio.</p>}
    {protection.tiers.flatMap((tier, index) => tier ? [<p key={index}>Tramo {index + 1} al subir +{pct(tier.rise)} ·
      {tier.mode === 'stop' ? ' stop de ganancia +' + pct(tier.gain) : ' trailing de venta ' + pct(tier.percent)}</p>] : [])}
  </details>;
}

export function OpportunityDetail({detail, now, busy, onClose, onRefresh, onResearch,onReview}: {
  detail: OpportunityDetails; now: number; busy: boolean; onClose: () => void; onRefresh: () => void; onResearch: (symbol: string) => void;
  onReview?:(assessment:OpportunityDetails['result']['assessments'][number],simulate:boolean)=>void;
}) {
  const {result, evidence} = detail;
  return <section className="mr-panel" aria-label={'Comparar robots para ' + result.symbol}>
    <div className="mr-heading"><div><h3>{result.symbol} · Comparar robots</h3><p className="hint">Corte {date(result.asOf)} Chile · evaluación experimental</p></div>
      <div className="mr-actions">
        {/^[A-Z0-9]{1,36}USDT$/.test(result.symbol) && <button type="button" className="button secondary" disabled={busy} onClick={onRefresh}>Actualizar señal</button>}
        {/^[A-Z0-9]{1,36}USDT$/.test(result.symbol) && <button type="button" className="button secondary" onClick={() => onResearch(result.symbol)}>Preparar evidencia</button>}
        <button type="button" className="mr-link" onClick={onClose}>Cerrar detalle</button>
      </div>
    </div>
    {result.note && <p>{result.note}</p>}
    {!!result.assessments.length && <div className="mr-scroll" role="region" tabIndex={0} aria-label="Comparación de estrategias"><table>
      <thead><tr>{['Estrategia', 'Encaje', 'Puntos', 'Estado', 'Motivo principal'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{result.assessments.map(row => <tr key={row.strategyId}>
        <th scope="row">{strategyNames[row.strategyId]}</th><td>{row.fit == null ? '—' : row.fit + '/100'}</td>
        <td>{row.score ? row.score.score + '/100' : '—'}</td>
        <td>{row.status === 'candidate' && (row.decision?.validUntil ?? 0) <= now ? 'Vencida' : opportunityLabels[row.status]}</td>
        <td>{row.reasons[0] ?? '—'}</td>
      </tr>)}</tbody>
    </table></div>}
    {result.assessments.map(row => {
      const record = evidence.find(item => item.id === row.evidenceId);
      const expired = row.status === 'candidate' && (row.decision?.validUntil ?? 0) <= now;
      return <article key={row.strategyId} className="mr-case-section">
        <h4>{strategyNames[row.strategyId]} · {expired ? 'Señal vencida' : opportunityLabels[row.status]}</h4>
        <p>Encaje {row.fit == null ? '—' : row.fit + '/100'} · {row.score ? row.score.score + '/100 puntos' : 'Sin puntuación'}
          {row.status === 'candidate' && !expired && row.decision && ' · Vigente ' + Math.ceil((row.decision.validUntil - now) / 1000) + ' s'}</p>
        {!!row.reasons.length && <ul>{row.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>}
        {row.decision && <details><summary>Ver cálculo</summary>
          {row.score && <ul>{Object.entries(row.score.parts).map(([key, value]) => <li key={key}>{points[key]} · {displayNumber(value, 2)} puntos</li>)}</ul>}
          <ul>{row.decision.reasons.map((reason, i) => <li key={i}>{reason.label}
            {reason.observed !== undefined && ' · Observado ' + displayNumber(reason.observed, 0, 6) + ' ' + (reason.unit ?? '')}
            {reason.threshold !== undefined && ' · Referencia ' + displayNumber(reason.threshold, 0, 6)}</li>)}</ul>
        </details>}
        <Setup assessment={row}/>
        {onReview&&row.configuration&&(row.strategyId!=='range'||row.decision?.rule?.kind==='range')&&<div className="mr-actions">
          <button type="button" className="button secondary" onClick={()=>onReview(row,false)}>Abrir configuración</button>
          <button type="button" className="button secondary" onClick={()=>onReview(row,true)}>Probar robot</button>
        </div>}
        {record && <details><summary>Ver simulación</summary><EvidenceTable evidence={record}/></details>}
      </article>;
    })}
  </section>;
}
