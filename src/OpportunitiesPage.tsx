import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SnapshotCatalogItem } from '../shared/snapshot-api';
import { OPPORTUNITY_MAX_BYTES, parseOpportunityList } from '../shared/opportunity-list';
import type {
  OpportunityEstimate, OpportunityProgress, OpportunityRequest, OpportunityResult, OpportunityStatus,
} from '../shared/opportunities';
import { STRATEGY_IDS } from '../shared/strategies/research-plan';
import { isResearchOnlyStrategy } from '../shared/strategies/types';
import type { StrategyId } from '../shared/strategies/types';
import { api } from './api';
import { Alert } from './ui-common';
import { OpportunityDetail, type OpportunityDetails } from './OpportunityDetail';
import { OpportunityRanking, OpportunityTable, opportunityLabels, strategyNames } from './OpportunityTable';

const path = '/opportunities/jobs';
const running = (job?: OpportunityProgress) => job && ['queued', 'running', 'paused'].includes(job.state);
const count = (value: number) => value.toLocaleString('es-CL');
const stateLabel: Record<OpportunityProgress['state'], string> = {
  queued: 'En cola', running: 'En curso', paused: 'En pausa', completed: 'Completada',
  cancelled: 'Cancelada', failed: 'Falló', interrupted: 'Interrumpida',
};
interface Results {items: OpportunityResult[]; total: number; nextCursor?: number}
interface Props {snapshot?: {id: string; symbol: string}; catalog?: readonly SnapshotCatalogItem[];
  onReview?:(selection:import('./StrategyReview').StrategySelection,simulate:boolean)=>void}

export function OpportunitiesPage({snapshot, catalog,onReview}: Props) {
  const [mode, setMode] = useState<OpportunityRequest['mode']>(snapshot ? 'snapshot' : 'list');
  const [text, setText] = useState(snapshot?.symbol ?? '');
  const [selected, setSelected] = useState<StrategyId[]>(STRATEGY_IDS.filter(id=>!isResearchOnlyStrategy(id)));
  const [cost, setCost] = useState('0.10');
  const [capital, setCapital] = useState('100');
  const [latency, setLatency] = useState('1');
  const [endDate, setEndDate] = useState('');
  const [estimate, setEstimate] = useState<{quote: OpportunityEstimate; request: OpportunityRequest; key: string; requestId: string}>();
  const [job, setJob] = useState<OpportunityProgress>();
  const [recent, setRecent] = useState<OpportunityProgress[]>([]);
  const [recentRevision, setRecentRevision] = useState(0);
  const [results, setResults] = useState<Results>();
  const [filter, setFilter] = useState<OpportunityStatus | ''>('');
  const [cursor, setCursor] = useState(0);
  const [detail, setDetail] = useState<OpportunityDetails>();
  const [currentTime, setCurrentTime] = useState(Date.now);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showList, setShowList] = useState(false);
  const comparisonOpened = useRef<string | undefined>(undefined);
  const list = useMemo(() => parseOpportunityList(text, catalog), [text, catalog]);

  const shape = () => {
    if (mode === 'snapshot' && snapshot) return {mode, snapshotId: snapshot.id, strategyIds: selected} as const;
    if (mode === 'all') return {mode, strategyIds: selected} as const;
    if (mode === 'research') return {mode, symbols: list.symbols, strategyIds: selected, researchProfileId: 'spot-v1' as const,
      research: {costPerSidePct: Number(cost), capitalUsdt: Number(capital), delaySeconds: Number(latency), endDate: endDate || undefined}} as const;
    return {mode: 'list' as const, symbols: list.symbols, strategyIds: selected};
  };
  const requestKey = JSON.stringify(shape());

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<OpportunityProgress[]>(path, undefined, 'GET', undefined, controller.signal).then(items => {
      if (!controller.signal.aborted) setRecent(items);
    }).catch(reason => { if (!controller.signal.aborted) setError((reason as Error).message); });
    return () => controller.abort();
  }, [recentRevision]);

  const activeId = job?.id;
  const activeState = job?.state;
  useEffect(() => {
    if (!activeId || !activeState || !['queued', 'running', 'paused'].includes(activeState)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await api<OpportunityProgress>(path + '/' + activeId, undefined, 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setJob(current => current?.id === next.id ? next : current);
        if (running(next)) timer = setTimeout(poll, document.hidden ? 10_000 : 1500);
        else setRecentRevision(n => n + 1);
      } catch (reason) {
        if (controller.signal.aborted) return;
        setError((reason as Error).message);
        timer = setTimeout(poll, 5000);
      }
    }
    void poll();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [activeId, activeState]);

  useEffect(() => {
    if (!activeId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({cursor: String(cursor), limit: '30'});
    if (filter) query.set('status', filter);
    api<Results>(path + '/' + activeId + '/results?' + query, undefined, 'GET', undefined, controller.signal).then(page => {
      if (!controller.signal.aborted) setResults(page);
    }).catch(reason => { if (!controller.signal.aborted) setError((reason as Error).message); });
    return () => controller.abort();
  }, [activeId, job?.processed, activeState, job?.current.length, cursor, filter]);

  const firstResultId = results?.items[0]?.id;
  useEffect(() => {
    if (!activeId || job?.mode !== 'snapshot' || activeState !== 'completed' || !firstResultId ||
        comparisonOpened.current === activeId) return;
    const controller = new AbortController();
    api<OpportunityDetails>(path + '/' + activeId + '/results/' + firstResultId, undefined, 'GET', undefined, controller.signal)
      .then(next => {
        if (!controller.signal.aborted) {
          comparisonOpened.current = activeId;
          setDetail(next);
        }
      }).catch(reason => { if (!controller.signal.aborted) setError((reason as Error).message); });
    return () => controller.abort();
  }, [activeId, activeState, firstResultId, job?.mode]);

  async function act(work: () => Promise<void>) {
    if (busy) return;
    setError('');
    setBusy(true);
    try { await work(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  function selectJob(next: OpportunityProgress) {
    setJob(next);
    setDetail(undefined);
    setResults(undefined);
    setCursor(0);
    setFilter('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = shape();
    if (!selected.length) return;
    void act(async () => {
      const quote = await api<OpportunityEstimate>('/opportunities/estimate', request, 'POST');
      setEstimate({quote, request, requestId: crypto.randomUUID(), key: JSON.stringify(request)});
    });
  }

  async function open(resultId: string) {
    const selectedJob = job?.id;
    if (!selectedJob) return;
    void act(async () => setDetail(await api<OpportunityDetails>(path + '/' + selectedJob + '/results/' + resultId)));
  }

  const canEstimate = !busy && !running(job) && selected.length > 0 &&
    (mode !== 'list' && mode !== 'research' || list.symbols.length > 0);
  const quoted = estimate?.key === requestKey ? estimate : undefined;

  return <div className="mr-opportunities">
    <section className="mr-panel">
      <h2>{snapshot ? snapshot.symbol + ' · Comparar robots' : 'Explorar oportunidades'}</h2>
      <form onSubmit={submit}>
        <fieldset disabled={busy || !!running(job)}>
          <div className="mr-options">
            {snapshot && <label><input type="radio" name="opportunity-mode" checked={mode === 'snapshot'} onChange={() => setMode('snapshot')}/> Esta captura</label>}
            <label><input type="radio" name="opportunity-mode" checked={mode === 'list'} onChange={() => setMode('list')}/> Mi lista</label>
            <label><input type="radio" name="opportunity-mode" checked={mode === 'all'} onChange={() => setMode('all')}/> Todos los pares Spot USDT</label>
            <label><input type="radio" name="opportunity-mode" checked={mode === 'research'} onChange={() => setMode('research')}/> Preparar evidencia</label>
          </div>
          {(mode === 'list' || mode === 'research') && <>
            <label className="field">Pares o monedas
              <textarea value={text} rows={3} maxLength={OPPORTUNITY_MAX_BYTES} placeholder="FF, SOL, BTC" onChange={event => setText(event.target.value)}/>
            </label>
            <label className="field">Cargar archivo TXT o CSV
              <input type="file" accept=".txt,.csv,text/plain,text/csv" onChange={event => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > OPPORTUNITY_MAX_BYTES) {setError('El archivo supera los 256 KiB.'); return;}
                void act(async () => setText(await file.text()));
                event.target.value = '';
              }}/>
            </label>
            <p className="hint">{count(list.symbols.length)} válidos · {count(list.duplicates)} repetidos · {count(list.invalid.length)} inválidos · {count(list.excess)} sobre el máximo de 500.
              <button type="button" className="mr-link" onClick={() => setShowList(value => !value)} aria-expanded={showList}> {showList ? 'Ocultar lista' : 'Revisar lista'}</button></p>
            {showList && <div className="mr-scroll">
              <p>{list.symbols.join(', ') || 'Sin pares válidos.'}</p>
              {!!list.invalid.length && <p>Inválidos · {list.invalid.join(', ')}</p>}
            </div>}
          </>}
          {mode === 'research' && <>
            <p className="hint">Estudio explícito de 28 días completos UTC con datos de 1 s. El corte es exclusivo.</p>
            <div className="mr-fields">
              <label className="field">Fecha de corte UTC<input type="date" value={endDate} onChange={event => setEndDate(event.target.value)}/></label>
              <label className="field">Costo supuesto por lado (%)<input type="number" value={cost} min="0" max="5" step="0.01" required onChange={event => setCost(event.target.value)}/></label>
              <label className="field">Monto de referencia (USDT)<input type="number" value={capital} min="1" max="1000000" step="any" required onChange={event => setCapital(event.target.value)}/></label>
              <label className="field">Demora de simulación (s)<input type="number" value={latency} min="0" max="30" step="1" required onChange={event => setLatency(event.target.value)}/></label>
            </div>
          </>}
          <div className="mr-options">{STRATEGY_IDS.map(id => <label key={id}><input type="checkbox" checked={selected.includes(id)}
            onChange={event => setSelected(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))}/>{strategyNames[id]}
            {isResearchOnlyStrategy(id)&&' · Experimental'}</label>)}</div>
          <button type="submit" className="button primary" disabled={!canEstimate}>Estimar trabajo</button>
        </fieldset>
      </form>
      {quoted && <div className="mr-case-section">
        <p>{count(quoted.quote.symbols)} pares · hasta {count(quoted.quote.pages)} páginas estimadas de velas antes de caché.</p>
        {quoted.quote.samples > 0 && <p>{count(quoted.quote.samples)} muestras de trabajo estimadas · {count(Math.ceil(quoted.quote.estimatedBytes / 1024 ** 2))} MiB estimados de datos brutos.</p>}
        {quoted.quote.research && <p className="hint">{quoted.quote.research.blocks.map(block =>
          new Date(block.from).toISOString().slice(0, 10)).join(' · ')} · inicio de ajuste, selección y verificación en UTC.</p>}
        <button type="button" className="button primary" disabled={busy || !!running(job) || quoted.quote.expiresAt <= currentTime}
          onClick={() => void act(async () => {
            const next = await api<OpportunityProgress>(path, {...quoted.request, requestId: quoted.requestId, estimateId: quoted.quote.id}, 'POST');
            selectJob(next);
            setEstimate(undefined);
            setRecentRevision(n => n + 1);
          })}>{quoted.quote.mode === 'research' ? 'Confirmar estudio histórico' : 'Analizar'}</button>
      </div>}
    </section>

    {error && <Alert onClose={() => setError('')}>{error}</Alert>}
    {!!recent.length && <section className="mr-panel">
      <label className="field">Exploraciones recientes
        <select value={job?.id ?? ''} onChange={event => {
          const id = event.target.value;
          if (id) void act(async () => selectJob(await api<OpportunityProgress>(path + '/' + id)));
        }}>
          <option value="" disabled>Seleccionar exploración</option>
          {job && !recent.some(row => row.id === job.id) && <option value={job.id}>Exploración actual</option>}
          {recent.map(row => <option key={row.id} value={row.id}>{new Date(row.createdAt).toLocaleString('es-CL')} · {row.total} pares · {stateLabel[row.state]}</option>)}
        </select>
      </label>
    </section>}

    {job && <>
      <section className="mr-panel">
        <div className="mr-heading">
          <h3>{stateLabel[job.state]}{job.partial && ' · Exploración parcial'}</h3>
          {running(job) && <button type="button" className="button secondary" disabled={busy} onClick={() => void act(async () => {
            setJob(await api<OpportunityProgress>(path + '/' + job.id + '/cancel', {}, 'POST'));
          })}>Cancelar</button>}
          {['interrupted', 'cancelled', 'failed'].includes(job.state) && <button type="button" className="button secondary" disabled={busy}
            onClick={() => void act(async () => setJob(await api<OpportunityProgress>(path + '/' + job.id + '/resume', {}, 'POST')))}>Continuar</button>}
        </div>
        <p role="status">{job.processed}/{job.total} revisados · {job.detailed} detallados · {job.insufficient} sin datos o evidencia · {job.errors} errores.</p>
        <p className="hint">{job.symbol || ''} · {count(job.pagesRead)} páginas leídas de {count(job.pagesEstimated)} estimadas.</p>
        {job.reason && <p>{job.reason}</p>}
        {job.research && <p className="hint">Estudio {job.research.block} · {count(job.research.seconds)} segundos reproducidos · {count(job.research.pages)} páginas descargadas.</p>}
      </section>
      <OpportunityRanking title="Señales vigentes" rows={job.current.filter(row => row.validUntil > currentTime)} now={currentTime} onOpen={id => void open(id)}/>
      <OpportunityRanking title="Mejor encaje observado en la pasada" rows={job.observed} now={currentTime} onOpen={id => void open(id)}/>
      <section className="mr-panel">
        <label className="field">Resultados por estado
          <select value={filter} onChange={event => {setFilter(event.target.value as OpportunityStatus | ''); setCursor(0); setResults(undefined);}}>
            <option value="">Todos</option>{Object.entries(opportunityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {results?.items.length ? <OpportunityTable rows={results.items} onOpen={id => void open(id)}/> :
          <p className="hint">{results ? 'Sin resultados para esta selección.' : 'Consultando resultados…'}</p>}
        {results && <div className="mr-pagination">
          <button type="button" className="button secondary" disabled={cursor === 0} onClick={() => setCursor(Math.max(0, cursor - 30))}>Anteriores</button>
          <span>{results.total} resultados</span>
          <button type="button" className="button secondary" disabled={results.nextCursor === undefined} onClick={() => setCursor(results.nextCursor ?? cursor)}>Siguientes</button>
        </div>}
      </section>
      {detail && <OpportunityDetail detail={detail} now={currentTime} busy={busy || !!running(job)} onClose={() => setDetail(undefined)}
        onReview={onReview?(assessment,simulate)=>onReview({symbol:detail.result.symbol,assessment,
          origin:{jobId:job.id,resultId:detail.result.id,family:assessment.strategyId},
          evidence:detail.evidence.find(row=>row.id===assessment.evidenceId)},simulate):undefined}
        onRefresh={() => void act(async () => {
          selectJob(await api<OpportunityProgress>(path + '/' + job.id + '/results/' + detail.result.id + '/refresh', {}, 'POST'));
          setRecentRevision(n => n + 1);
        })}
        onResearch={symbol => {setMode('research'); setText(symbol); setDetail(undefined);}}/>}
    </>}
  </div>;
}
