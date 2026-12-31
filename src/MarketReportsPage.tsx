import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SnapshotV2 } from '../shared/market-snapshot';
import { chileLocal, chileToUtc } from '../shared/schedule';
import {
  decodeSnapshotCatalogResponse,
  snapshotPhaseLabel,
  type SnapshotCatalogItem,
  type SnapshotCatalogResponse,
  type SnapshotResult,
} from '../shared/snapshot-api';
import { getClientSession, api } from './api';
import { Alert, StatusMessage } from './ui-common';
import { SnapshotView } from './SnapshotView';
import { MarketCasePanel } from './MarketCasePanel';
import { OpportunitiesPage } from './OpportunitiesPage';
import { StrategyComparison } from './StrategyComparison';
import { SnapshotLibrary } from './SnapshotLibrary';
import { LegacyMarketReports } from './LegacyMarketReports';
import { useSnapshotJob } from './useSnapshotJob';
import type { StrategySelection } from './StrategyReview';
import type { StrategyCapabilities } from '../shared/strategies/transition';
import './market-reports.css';

type ViewMode = 'main' | 'library' | 'legacy' | 'cases' | 'opportunities' | 'comparison';

interface DisplayReport {
  snapshot: SnapshotV2;
  saved: boolean;
  fileName?: string;
  source: 'live' | 'library';
  jobId?: string;
}

function pairLabel(item: Pick<SnapshotCatalogItem, 'baseAsset' | 'quoteAsset'>): string {
  return `${item.baseAsset}/${item.quoteAsset}`;
}

function matchesCatalog(item: SnapshotCatalogItem, query: string): boolean {
  if (!query) return item.robotCompatible;
  const needle = query.trim().toLowerCase().replace(/\s+/g, '');
  if (!needle) return item.robotCompatible;
  const compact = `${item.baseAsset}${item.quoteAsset}`.toLowerCase();
  const pair = `${item.baseAsset}/${item.quoteAsset}`.toLowerCase();
  return compact.startsWith(needle) || pair.startsWith(needle) ||
    item.symbol.toLowerCase().includes(needle) || item.baseAsset.toLowerCase() === needle;
}

function phaseText(phase: string | undefined): string {
  return phase ? snapshotPhaseLabel(phase as Parameters<typeof snapshotPhaseLabel>[0]) : 'Iniciando';
}

export default function MarketReportsPage({onReview}:{onReview?:(selection:StrategySelection,simulate:boolean)=>void}) {
  const profileKey = getClientSession().profileId ?? 'local';
  const [view, setView] = useState<ViewMode>('main');
  const [capabilities,setCapabilities]=useState<StrategyCapabilities>();
  const [catalog, setCatalog] = useState<SnapshotCatalogResponse>();
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState<string>();
  const [listOpen, setListOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [save, setSave] = useState(true);
  const [extended, setExtended] = useState(false);
  const [until, setUntil] = useState('');
  const [localError, setLocalError] = useState('');
  const [report, setReport] = useState<DisplayReport>();
  const [resultSaveError, setResultSaveError] = useState<string>();
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [libraryTotal, setLibraryTotal] = useState<number>();
  const searchRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const controller=new AbortController();
    api<StrategyCapabilities>('/market-strategies/capabilities',undefined,'GET',undefined,controller.signal)
      .then(setCapabilities).catch(()=>{});
    return ()=>controller.abort();
  },[]);

  useEffect(() => {
    if(capabilities?.canReadReports===false)return;
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError('');
    api<unknown>('/market-snapshots/catalog', undefined, 'GET', undefined, controller.signal)
      .then(raw => {
        const decoded = decodeSnapshotCatalogResponse(raw);
        if (!decoded) throw new Error('El catálogo público no cumple el contrato esperado.');
        if (!controller.signal.aborted) setCatalog(decoded);
      })
      .catch(reason => {
        if (!controller.signal.aborted) setCatalogError(reason instanceof Error ? reason.message : 'No se pudo consultar el catálogo público.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false);
      });
    return () => controller.abort();
  }, [catalogRevision,capabilities?.canReadReports]);

  const handleResult = useCallback((result: SnapshotResult, jobId: string) => {
    setReport({
      snapshot: result.snapshot,
      saved: result.saved,
      fileName: result.fileName,
      source: 'live',
      jobId,
    });
    setResultSaveError(result.saveError);
    setLibraryRevision(value => value + 1);
  }, []);

  const job = useSnapshotJob({ profileKey, onResult: handleResult });

  const suggestions = useMemo(() => {
    if (!catalog) return [];
    return catalog.items
      .filter(item => matchesCatalog(item, query))
      .sort((a, b) => Number(b.robotCompatible) - Number(a.robotCompatible) || a.symbol.localeCompare(b.symbol))
      .slice(0, 12);
  }, [catalog, query]);

  const currentItem = selectedSymbol ? catalog?.items.find(item => item.symbol === selectedSymbol) : undefined;
  const inputSymbol = currentItem?.symbol ?? (query.trim() || undefined);

  function choose(item: SnapshotCatalogItem) {
    setQuery(pairLabel(item));
    setSelectedSymbol(item.symbol);
    setListOpen(false);
    setActiveIndex(-1);
    setLocalError('');
  }

  function startGeneration(symbol = inputSymbol, savePreference = save, cutoff = until) {
    if (!symbol) {
      setLocalError('Escribe una moneda o un par Spot público válido.');
      return;
    }
    let asOf: number | undefined;
    if (cutoff) {
      try {
        asOf = Date.parse(chileToUtc(cutoff));
      } catch (error) {
        setLocalError(error instanceof Error ? error.message : 'Selecciona una fecha y hora válidas.');
        return;
      }
      if (asOf > Date.now()) {
        setLocalError('La fecha «Hasta» no puede estar en el futuro.');
        return;
      }
    }
    setLocalError('');
    job.start(symbol, savePreference, extended, asOf);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (job.active || job.starting) return;
    if (listOpen && activeIndex >= 0 && suggestions[activeIndex]) {
      choose(suggestions[activeIndex]);
      return;
    }
    if (currentItem) {
      startGeneration(currentItem.symbol);
      return;
    }
    startGeneration();
  }

  async function saveNow() {
    if (!report?.jobId) return;
    const saved = await job.saveNow(report.jobId);
    if (!saved) return;
    setReport(current => current ? {
      ...current,
      saved: saved.saved,
      fileName: saved.fileName,
    } : current);
    setResultSaveError(saved.saveError);
    if (saved.saved) setLibraryRevision(value => value + 1);
  }

  function openSaved(snapshot: SnapshotV2, file: {id: string; fileName: string}) {
    setReport({snapshot, saved: true, fileName: file.fileName, source: 'library'});
    setResultSaveError(undefined);
    setQuery(pairLabel(snapshot));
    setSelectedSymbol(snapshot.symbol);
    setView('main');
  }

  function deleted(ids: string[]) {
    setLibraryRevision(value => value + 1);
    setReport(current => current && ids.includes(current.snapshot.id) ? undefined : current);
  }

  const busy = job.active || job.starting;
  const progress = job.progress;
  const progressSymbol = job.pendingSymbol ?? progress?.symbol ?? inputSymbol ?? '';
  const readyCount = progress?.ready.length ?? 0;
  const progressLabel = progress?.status === 'paused'
    ? progress.reason === 'TRADING_PRIORITY'
      ? 'Los robots tienen prioridad. Se reanudará automáticamente.'
      : progress.reason === 'RATE_LIMIT'
        ? 'Se alcanzó el límite compartido de Binance. Se reanudará automáticamente.'
        : 'El informe está en cola. Se iniciará automáticamente.'
    : progress
      ? `${progressSymbol} · ${readyCount} de 5 ventanas · ${phaseText(progress.phase)}`
      : `Iniciando informe de ${progressSymbol}…`;

  if(capabilities?.canReadReports===false)return <section className="mr-panel"><h1>Informes</h1><Alert>{capabilities.reason}</Alert></section>;
  return <div className="market-reports">
    <div className="page-heading mr-page-heading">
      <div>
        <h1>Informes</h1>
        <p>Elige un par para ver su movimiento en cinco escalas de Binance Spot hasta la fecha que selecciones.</p>
      </div>
      <div className="mr-actions">
        <button type="button" className="button secondary" aria-pressed={view === 'opportunities'} disabled={capabilities?.canResearch===false}
          onClick={() => setView(view === 'opportunities' ? 'main' : 'opportunities')}>Explorar oportunidades</button>
        <button type="button" className="button secondary" aria-pressed={view === 'library'} onClick={() => setView(view === 'library' ? 'main' : 'library')}>
          Biblioteca{libraryTotal !== undefined ? ` ${libraryTotal}` : ''}
        </button>
        <button type="button" className="button secondary" aria-pressed={view === 'cases'} onClick={() => setView(view === 'cases' ? 'main' : 'cases')}>
          Casos guardados
        </button>
        <button type="button" className="button secondary" aria-pressed={view === 'legacy'} onClick={() => setView(view === 'legacy' ? 'main' : 'legacy')}>
          Anteriores
        </button>
      </div>
    </div>

    {view === 'legacy' && <LegacyMarketReports onBack={() => setView('main')}/>}
    {view === 'cases' && <div className="mr-panel"><MarketCasePanel key={profileKey}/></div>}
    {view === 'opportunities' && <OpportunitiesPage key={profileKey} catalog={catalog?.items} onReview={onReview}/>}
    {view === 'comparison' && report && <StrategyComparison capture={report.snapshot} catalog={catalog?.items} onBack={() => setView('main')} onReview={onReview}/>}

    {view === 'library' && <SnapshotLibrary
      variant="full"
      revision={libraryRevision}
      currentId={report?.snapshot.id}
      onOpen={openSaved}
      onDeleted={deleted}
      onTotal={setLibraryTotal}
      onClose={() => setView('main')}
    />}

    {view === 'main' && <>
      <div className="mr-workspace">
        <form className="mr-panel mr-search-panel" onSubmit={submit}>
          <label className="field" htmlFor="mr-symbol-search">Buscar moneda o par</label>
          <div
            className="mr-combobox"
            ref={searchRef}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setListOpen(false);
            }}
          >
            <div className="mr-search-row">
              <input
                id="mr-symbol-search"
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={listOpen && suggestions.length > 0}
                aria-controls="mr-symbol-listbox"
                aria-activedescendant={listOpen && activeIndex >= 0 && suggestions[activeIndex] ? `mr-symbol-${suggestions[activeIndex].symbol}` : undefined}
                placeholder="FF, FF/USDT o BTC/USDT"
                maxLength={32}
                value={query}
                onChange={event => {
                  setQuery(event.target.value);
                  setSelectedSymbol(undefined);
                  setActiveIndex(0);
                  setListOpen(true);
                  setLocalError('');
                }}
                onFocus={() => {
                  setListOpen(true);
                  if (activeIndex < 0) setActiveIndex(0);
                }}
                onKeyDown={event => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    setListOpen(true);
                    setActiveIndex(index => Math.min(suggestions.length - 1, Math.max(0, index + 1)));
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    setActiveIndex(index => Math.max(0, index - 1));
                  } else if (event.key === 'Escape' && listOpen) {
                    event.preventDefault();
                    setListOpen(false);
                  } else if (event.key === 'Enter' && listOpen && activeIndex >= 0 && suggestions[activeIndex]) {
                    event.preventDefault();
                    choose(suggestions[activeIndex]);
                  }
                }}
              />
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? 'Generando…' : 'Generar informe'}
              </button>
            </div>
            {listOpen && suggestions.length > 0 && <ul id="mr-symbol-listbox" role="listbox" className="mr-suggestions" aria-label="Sugerencias del catálogo Spot">
              {suggestions.map((item, index) => <li
                key={item.symbol}
                id={`mr-symbol-${item.symbol}`}
                role="option"
                aria-selected={index === activeIndex || item.symbol === selectedSymbol}
                className={index === activeIndex ? 'mr-suggestion-active' : undefined}
                onMouseDown={event => {
                  event.preventDefault();
                  choose(item);
                }}
              >
                <strong>{pairLabel(item)}</strong>
                <span>{item.symbol}</span>
                {!item.robotCompatible && <small>Solo análisis</small>}
              </li>)}
            </ul>}
            {listOpen && catalog && suggestions.length === 0 && <p className="mr-suggestions-empty" role="status">
              {query.trim() ? 'Sin coincidencias en el catálogo público. Puedes intentar generar la abreviatura exacta.' : 'Sin pares disponibles.'}
            </p>}
          </div>
          <div className="mr-actions mr-cutoff">
            <label className="field" htmlFor="mr-until">Hasta (hora de Chile)
              <input id="mr-until" type="datetime-local" value={until} max={chileLocal(new Date())} disabled={busy}
                aria-describedby="mr-until-hint"
                onChange={event => { setUntil(event.currentTarget.value); setLocalError(''); }}/>
            </label>
            <button type="button" className="button secondary" disabled={busy || !until}
              onClick={() => { setUntil(''); setLocalError(''); }}>Usar ahora</button>
          </div>
          <p className="hint" id="mr-until-hint">
            {until ? 'El detalle de 15 segundos cubre las 4 horas anteriores al corte.' : 'Sin fecha seleccionada, el informe termina en la hora actual.'}
          </p>
          <div className="mr-options">
            <label><input type="checkbox" checked={save} onChange={event => setSave(event.target.checked)}/> Guardar en la biblioteca</label>
            <label><input type="checkbox" checked={extended} onChange={event => setExtended(event.target.checked)}/> Analizar rebotes de 12 h en velas de 15 s (más descargas)</label>
            <span className="mr-catalog-source">Binance Spot · Mercado público</span>
          </div>
          {catalogLoading && <p className="hint" role="status">Consultando catálogo público de Binance Spot…</p>}
          {catalog?.stale && <Alert>Catálogo anterior de Binance Spot: la actualización falló y se usa el último catálogo disponible.</Alert>}
          {catalog?.warning && <p className="hint" role="status">{catalog.warning}</p>}
          {catalogError && <Alert>{catalogError} <button type="button" className="mr-link" onClick={() => setCatalogRevision(value => value + 1)}>Reintentar catálogo</button></Alert>}
          {catalog && <p className="hint">Catálogo público actualizado {catalog.stale ? 'anteriormente' : 'hoy'} · escribe texto libre o elige un par de la lista.</p>}
        </form>

        <SnapshotLibrary
          variant="recent"
          revision={libraryRevision}
          currentId={report?.snapshot.id}
          onOpen={openSaved}
          onDeleted={deleted}
          onTotal={setLibraryTotal}
          onOpenLibrary={() => setView('library')}
        />
      </div>

      {busy && <section className="mr-panel mr-progress" aria-label="Progreso del informe">
        <div className="mr-progress-head">
          <span role="status" aria-live="polite">{progressLabel}</span>
          <button type="button" className="button secondary" disabled={job.cancelling} onClick={job.cancel}>
            {job.cancelling ? 'Cancelando…' : 'Cancelar'}
          </button>
        </div>
        {progress && progress.pagesPlanned > 0 && <p className="hint">
          {progressSymbol} · {progress.pagesRead} de {progress.pagesPlanned} páginas planificadas · {readyCount} de 5 ventanas listas.
        </p>}
        {report && <p className="hint">Se conserva visible el informe anterior ({report.snapshot.symbol}) hasta que finalice el nuevo.</p>}
      </section>}

      {localError && <Alert onClose={() => setLocalError('')}>{localError}</Alert>}
      {job.error && <Alert onClose={job.clearError}>
        {job.error.message}
        {job.error.retryable && <> <button type="button" className="mr-link" onClick={job.retry}>Reintentar</button></>}
      </Alert>}
      {job.notice && <div className="notice" role="status">{job.notice}<button type="button" className="mr-link" onClick={job.clearNotice}>Cerrar</button></div>}
      {job.saveError && <Alert onClose={job.clearSaveError}>{job.saveError}</Alert>}

      {report && <SnapshotView
        snapshot={report.snapshot}
        saved={report.saved}
        fileName={report.fileName}
        saveError={resultSaveError}
        source={report.source}
        generating={busy}
        saving={job.saving}
        onGenerateUpdated={() => { setUntil(''); startGeneration(report.snapshot.symbol, save, ''); }}
        onSaveNow={report.saved || !report.jobId ? undefined : () => void saveNow()}
        onCompare={() => setView('comparison')}
      />}

      {!report && !busy && !localError && !job.error && <StatusMessage
        variant="empty"
        title="Escribe una moneda o elige un par y genera su informe público."
      />}
    </>}
  </div>;
}
