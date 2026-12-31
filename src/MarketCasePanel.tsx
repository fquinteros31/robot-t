import { useEffect, useState, type FormEvent } from 'react';
import { CASE_FAMILIES, CASE_LABELS, groupMarketCases, marketCaseListSchema, marketCaseSchema, newMarketCaseSchema, type MarketCase } from '../shared/market-case';
import type { Scale, SnapshotV2 } from '../shared/market-snapshot';
import { chileLocal } from '../shared/schedule';
import { api } from './api';
import { displayNumber } from './format-number';
import { Alert } from './ui-common';

export interface CaseSelection {
  captureId: string;
  scale: Scale;
  startAt: number;
  decisionAt: number;
}

interface Props {
  snapshot?: SnapshotV2;
  saved?: boolean;
  selection?: CaseSelection;
  onSaveCapture?: () => void;
  savingCapture?: boolean;
  onClearSelection?: () => void;
}

const labels: Record<Scale, string> = {micro: '15 s', short: '1 min', day: '5 min', week: '1 h', macro: '4 h'};
const time = (at: number) => chileLocal(new Date(at), true).replace('T', ' ');
const percent = (value: number | null) => value === null ? '—' : displayNumber(value, 2) + ' %';
const level = {target: 'Objetivo', stop: 'Stop', ambiguous: 'Toque ambiguo', neither: 'Ninguno'};

function exportCase(item: MarketCase, episode: ReturnType<typeof groupMarketCases>[number]) {
  const data = {
    ...item,
    episode: {id: episode.id, from: episode.from, to: episode.to, observationIds: episode.cases.map(row => row.id)},
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'caso-' + item.id + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Measurements({item}: {item: MarketCase}) {
  const {featuresAtDecision: features} = item;
  return <details>
    <summary>Datos al decidir y seguimiento</summary>
    <p className="hint">Cierre de referencia {item.decisionPrice}. Mínimos descendentes {features.lowerLows ?? '—'} de 5 · máximos ascendentes {features.higherHighs ?? '—'} de 5.</p>
    <p className="hint">Recorrido bruto para cubrir los costos indicados {percent(features.costFloorPct)}.</p>
    <div className="mr-scroll" role="region" tabIndex={0} aria-label="Datos disponibles al decidir">
      <table>
        <thead><tr>{['Escala', 'Velas', 'Último cambio', 'Amplitud', 'Posición en rango', 'Caída', 'Recuperación', 'Volumen relativo'].map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
        <tbody>{features.windows.map(row => <tr key={row.scale}>
          <th scope="row">{labels[row.scale]}</th>
          <td>{row.observed}/{row.expected}{row.status !== 'complete' && ' · Historia insuficiente'}</td>
          <td>{percent(row.returnPct)}</td><td>{percent(row.amplitudePct)}</td>
          <td>{percent(row.position === null ? null : row.position * 100)}</td>
          <td title={`Caída en ${row.dropBars} ${row.dropBars === 1 ? 'vela' : 'velas'}`}>{percent(row.dropPct)}</td>
          <td>{percent(row.bounce?.pct ?? null)}</td><td>{row.volumeRatio === null ? '—' : displayNumber(row.volumeRatio, 2) + '×'}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <h4>Seguimiento desde la decisión</h4>
    <p className="hint">Objetivo +{percent(item.targetPct)} · Stop −{percent(item.stopPct)}. Los horarios indican la apertura de la vela observada.</p>
    <div className="mr-scroll" role="region" tabIndex={0} aria-label="Recorrido posterior">
      <table>
        <thead><tr>{['Horizonte', 'Máximo', 'Mínimo', 'Cierre', 'Primer toque', 'Escala'].map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
        <tbody>{item.outcome.map(row => <tr key={row.minutes}>
          <th scope="row">{row.minutes} min</th>
          {row.status === 'observed' ? <>
            <td>{percent(row.bestPct)} <small>{time(row.bestAt)}</small></td>
            <td>{percent(row.worstPct)} <small>{time(row.worstAt)}</small></td>
            <td>{percent(row.closePct)}</td>
            <td>{level[row.first]}{row.firstAt !== null && <small>{time(row.firstAt)}</small>}</td>
            <td>{labels[row.scale]}</td>
          </> : <td colSpan={5}>{row.status === 'pending' ? 'Seguimiento pendiente' : 'Sin cobertura continua'}</td>}
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

export function MarketCasePanel({snapshot, saved, selection, onSaveCapture, savingCapture, onClearSelection}: Props) {
  const [open, setOpen] = useState(!snapshot);
  const [cases, setCases] = useState<MarketCase[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<string>();
  const [revision, setRevision] = useState(0);
  const visible = !snapshot || open || !!selection;

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    api<unknown>('/market-cases', undefined, 'GET', undefined, controller.signal).then(raw => {
      if (!controller.signal.aborted) setCases(marketCaseListSchema.parse(raw));
    }).catch(reason => {
      if (!controller.signal.aborted) setError((reason as Error).message);
    });
    return () => controller.abort();
  }, [visible, revision]);

  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try { await work(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || !saved) return;
    const fields = new FormData(event.currentTarget);
    const text = (name: string) => String(fields.get(name) ?? '');
    const input = newMarketCaseSchema.safeParse({
      family: text('family'), label: text('label'), hypothesis: text('hypothesis'), note: text('note'),
      ...selection, targetPct: Number(text('targetPct')), stopPct: Number(text('stopPct')),
      entryCostPct: Number(text('entryCostPct')), exitCostPct: Number(text('exitCostPct')),
    });
    if (!input.success) { setError('Revisa la etiqueta, los textos y los niveles de referencia.'); return; }
    void act(async () => {
      const item = marketCaseSchema.parse(await api<unknown>('/market-cases', input.data, 'POST'));
      setCases(current => [item, ...(current ?? [])]);
      setOpen(true);
      onClearSelection?.();
      setNotice('Caso guardado.');
    });
  }

  function followUp(item: MarketCase) {
    if (!snapshot || !saved) return;
    void act(async () => {
      const fresh = marketCaseSchema.parse(await api<unknown>('/market-cases/' + item.id + '/follow-up', {captureId: snapshot.id}, 'POST'));
      setCases(current => current?.map(row => row.id === fresh.id ? fresh : row));
      setNotice('Captura incorporada al seguimiento.');
    });
  }

  const groups = groupMarketCases((cases ?? []).filter(item => !snapshot || item.symbol === snapshot.symbol));
  const related = snapshot ? groups.filter(group => group.cases.some(item => item.captureIds.includes(snapshot.id))) : groups;
  const earlier = (cases ?? []).filter(item => snapshot && item.symbol === snapshot.symbol &&
    !item.captureIds.includes(snapshot.id) && item.outcome.some(row => row.status !== 'observed' || row.first === 'ambiguous') &&
    Object.values(snapshot.series).some(series => series.bars.some(bar => bar.t >= item.decisionAt && bar.t < item.decisionAt + 3_600_000)));

  return <section className="mr-case-panel" aria-label="Casos de mercado">
    <div className="mr-heading">
      <h3>{snapshot ? 'Casos de esta captura' : 'Casos guardados'}</h3>
      {snapshot && <button type="button" className="mr-link" aria-expanded={visible} disabled={!!selection}
        onClick={() => setOpen(value => !value)}>{visible ? 'Ocultar casos' : 'Ver casos'}</button>}
    </div>
    {visible && <>
      {selection && <div className="mr-case-section">
        <h4>Nuevo caso</h4>
        <p>Desde {time(selection.startAt)} hasta la decisión al cierre de {time(selection.decisionAt)} Chile · {labels[selection.scale]}.</p>
        {!saved ? <div className="mr-actions">
          <p className="hint">Guarda la captura para que el caso pueda conservar su referencia.</p>
          {onSaveCapture && <button type="button" className="button secondary" disabled={savingCapture} onClick={onSaveCapture}>Guardar captura</button>}
          <button type="button" className="button secondary" onClick={onClearSelection}>Cerrar selección</button>
        </div> : <form key={selection.captureId + ':' + selection.startAt + ':' + selection.decisionAt + ':' + selection.scale} onSubmit={create}>
          <fieldset disabled={busy}>
            <div className="mr-fields">
              <label className="field">Familia<select name="family" defaultValue="other">
                {Object.entries(CASE_FAMILIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select></label>
              <label className="field">Etiqueta<select name="label" defaultValue="por revisar">
                {CASE_LABELS.map(label => <option key={label} value={label}>{label}</option>)}
              </select></label>
            </div>
            <label className="field">Hipótesis<textarea name="hypothesis" maxLength={1000} rows={2}/></label>
            <label className="field">Nota<textarea name="note" maxLength={1000} rows={2}/></label>
            <details>
              <summary>Niveles de referencia y costos</summary>
              <div className="mr-fields">
                <label className="field">Objetivo (%)<input type="number" name="targetPct" min=".01" max="100" step="any" defaultValue="1" required/></label>
                <label className="field">Stop (%)<input type="number" name="stopPct" min=".01" max="99.99" step="any" defaultValue="1" required/></label>
                <label className="field">Costo entrada (%)<input type="number" name="entryCostPct" min="0" max="5" step="any" defaultValue="0" required/></label>
                <label className="field">Costo salida (%)<input type="number" name="exitCostPct" min="0" max="5" step="any" defaultValue="0" required/></label>
              </div>
            </details>
            <div className="mr-actions">
              <button type="submit" className="button primary" disabled={!cases}>Guardar caso</button>
              <button type="button" className="button secondary" onClick={onClearSelection}>Cancelar</button>
            </div>
          </fieldset>
        </form>}
      </div>}
      {error && <Alert>{error} <button type="button" className="mr-link" disabled={busy} onClick={() => {setError(''); setRevision(value => value + 1);}}>Actualizar casos</button></Alert>}
      {notice && <p role="status">{notice}</p>}
      {!cases && !error && <p role="status">Consultando casos…</p>}
      {cases && !related.length && <p className="hint">Todavía no hay casos guardados{snapshot ? ' para esta captura' : ''}.</p>}
      {!!related.length && <p className="hint">{related.length} {related.length === 1 ? 'episodio' : 'episodios'}. Las observaciones solapadas de una familia cuentan como un solo episodio.</p>}
      {related.map(group => <article className="mr-case-section" key={group.id}>
        <h4>{group.symbol} · {CASE_FAMILIES[group.family]} · {group.cases.length} {group.cases.length === 1 ? 'observación' : 'observaciones'}</h4>
        {group.cases.map(item => <div className="mr-case-item" key={item.id}>
          <strong>{item.label} · {time(item.decisionAt)} Chile</strong>
          <small>Captura de origen <code>{item.captureId}</code></small>
          {item.hypothesis && <p>Hipótesis · {item.hypothesis}</p>}
          {item.note && <p>{item.note}</p>}
          <Measurements item={item}/>
          <div className="mr-actions">
            <button type="button" className="mr-link" onClick={() => exportCase(item, group)}>Exportar caso</button>
            {confirm === item.id ? <>
              <button type="button" className="button danger" disabled={busy} onClick={() => void act(async () => {
                await api('/market-cases/' + item.id, undefined, 'DELETE');
                setCases(current => current?.filter(row => row.id !== item.id));
                setConfirm(undefined);
              })}>Confirmar eliminación del caso</button>
              <button type="button" className="mr-link" disabled={busy} onClick={() => setConfirm(undefined)}>Volver</button>
            </> : <button type="button" className="mr-link mr-remove" disabled={busy} onClick={() => setConfirm(item.id)}>Eliminar caso</button>}
          </div>
        </div>)}
      </article>)}
      {!!earlier.length && <div className="mr-case-section">
        <h4>Completar seguimiento de casos anteriores</h4>
        {!saved && <p className="hint">Guarda la captura primero.</p>}
        {earlier.map(item => <div className="mr-actions" key={item.id}>
          <span>{item.label} · {time(item.decisionAt)} Chile</span>
          <button type="button" className="button secondary" disabled={!saved || busy} onClick={() => followUp(item)}>Usar esta captura</button>
        </div>)}
      </div>}
    </>}
  </section>;
}
