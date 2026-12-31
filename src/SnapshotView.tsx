import { useEffect, useMemo, useState } from 'react';
import { SCALE_KEYS, type Scale, type SnapshotV2 } from '../shared/market-snapshot';
import {
  SCALE_EXPORT_META,
  formatSnapshotDuration,
  formatSnapshotPct,
  insightTables,
  snapshotFileName,
  snapshotJson,
  snapshotJsonFileName,
  snapshotMarkdown,
  snapshotMarkdownFileName,
  snapshotSummaryText,
} from '../shared/snapshot-export';
import { buildInsights, emptyInputs } from '../shared/snapshot-insights';
import {
  summarizeSnapshot,
  type PriceMove,
  type ScaleSummary,
  type SnapshotSummary,
} from '../shared/snapshot-summary';
import { chileLocal } from '../shared/schedule';
import { displayExactPrice, displayExactQuantity, displayNumber } from './format-number';
import { Alert } from './ui-common';
import { SnapshotChart } from './SnapshotChart';
import { MarketCasePanel, type CaseSelection } from './MarketCasePanel';

export interface SnapshotViewProps {
  snapshot: SnapshotV2;
  saved: boolean;
  fileName?: string;
  saveError?: string;
  source: 'live' | 'library';
  generating?: boolean;
  saving?: boolean;
  onGenerateUpdated?: () => void;
  onSaveNow?: () => void;
  onCompare?: () => void;
}

const SCALE_LABELS: Record<Scale, string> = {
  micro: '4 h · 15 s',
  short: '12 h · 1 min',
  day: '24 h · 5 min',
  week: '7 días · 1 h',
  macro: '2 meses · 4 h',
};

const SCALE_UNITS: Record<Scale, string> = {
  micro: '15 s',
  short: '1 min',
  day: '5 min',
  week: '1 h',
  macro: '4 h',
};

const GAP_REASONS: Record<string, string> = {
  missing: 'faltan velas en la ventana',
  invalid: 'la fuente devolvió velas inválidas',
  conflict: 'la fuente devolvió datos contradictorios',
  unavailable: 'el proveedor no estuvo disponible',
  beforeListing: 'sin cobertura al inicio (antes del listado del par)',
};

function chileDateTime(ms: number): string {
  return chileLocal(new Date(ms), true).replace('T', ' ');
}

function chileTimeShort(ms: number): string {
  return chileLocal(new Date(ms), true).slice(11);
}

function utcIso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function formatAge(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  if (safe < 60) return `${safe} s`;
  const minutes = Math.floor(safe / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 día' : `${days} días`;
}

function statusLabel(summary: ScaleSummary): string {
  if (summary.status === 'unavailable' || summary.observed === 0) return 'Sin datos';
  return summary.complete ? 'Completa' : 'Parcial';
}

function statusClass(summary: ScaleSummary): string {
  if (summary.status === 'unavailable' || summary.observed === 0) return 'mr-status mr-status-unavailable';
  return summary.complete ? 'mr-status mr-status-complete' : 'mr-status mr-status-partial';
}

function initialScale(snapshot: SnapshotV2): Scale {
  if (snapshot.series.micro.status !== 'unavailable' && snapshot.series.micro.bars.length > 0) return 'micro';
  const available = SCALE_KEYS.find(key => snapshot.series[key].bars.length > 0);
  return available ?? 'micro';
}

function toneClass(value: number | null | undefined): string | undefined {
  if (value === null || value === undefined || !Number.isFinite(value)) return undefined;
  return value > 0 ? 'positive' : value < 0 ? 'negative' : undefined;
}

function moveDescription(move: PriceMove | null): string {
  if (!move) return '—';
  return `${formatSnapshotPct(move.pct)} · ${formatSnapshotDuration(move.durationMs)} · ` +
    `${chileTimeShort(move.fromAt)} → ${chileTimeShort(move.toAt)} Chile`;
}

function downloadText(content: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], {type: `${type};charset=utf-8`}));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Se intenta el método alternativo. */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function lastClosedBar(snapshot: SnapshotV2): {close: string; closeAt: number; scale: Scale} | undefined {
  for (const key of SCALE_KEYS) {
    const series = snapshot.series[key];
    const last = series.bars[series.bars.length - 1];
    if (!last) continue;
    return {close: last.c, closeAt: last.t + series.stepMs, scale: key};
  }
  return undefined;
}

function ScaleButtons({snapshot, active, select}: {
  snapshot: SnapshotV2;
  active: Scale;
  select: (key: Scale) => void;
}) {
  return <div className="mr-scale-tabs" role="group" aria-label="Escala del gráfico">
    {(Object.keys(SCALE_LABELS) as Scale[]).map(key => {
      const series = snapshot.series[key];
      const suffix = series.status === 'unavailable' || series.bars.length === 0
        ? ' · Sin datos'
        : series.status !== 'complete' ? ' · Incompleta' : '';
      return <button
        type="button"
        key={key}
        className={`mr-scale-tab${active === key ? ' mr-scale-tab-active' : ''}${series.status !== 'complete' ? ' mr-scale-tab-incomplete' : ''}`}
        aria-pressed={active === key}
        onClick={() => select(key)}
      >
        {SCALE_LABELS[key]}{suffix}
      </button>;
    })}
  </div>;
}

function SummaryTable({summary, active, select}: {
  summary: SnapshotSummary;
  active: Scale;
  select: (key: Scale) => void;
}) {
  return <div className="mr-scroll mr-summary-scroll" role="region" aria-label="Resumen por ventana" tabIndex={0}>
    <table className="mr-summary-table" aria-label="Cómo se movió">
      <thead>
        <tr>
          <th scope="col">Cómo se movió</th>
          <th scope="col">Cambio</th>
          <th scope="col">Mínimo</th>
          <th scope="col">Máximo</th>
          <th scope="col">Volumen {summary.quoteAsset}</th>
          <th scope="col">Cobertura</th>
          <th scope="col">Fin real Chile</th>
        </tr>
      </thead>
      <tbody>
        {(Object.keys(SCALE_EXPORT_META) as Scale[]).map(key => {
          const scale = summary.series[key];
          const meta = SCALE_EXPORT_META[key];
          const realEnd = scale.lastAt === null ? '—' : chileDateTime(scale.lastAt + scale.stepMs);
          return <tr
            key={key}
            className={`mr-summary-row${active === key ? ' mr-selected' : ''}`}
            onClick={() => select(key)}
          >
            <th scope="row">
              <button
                type="button"
                className="mr-link"
                aria-pressed={active === key}
                onClick={event => {
                  event.stopPropagation();
                  select(key);
                }}
              >
                {meta.heading}
              </button>
              <span className={statusClass(scale)}>{statusLabel(scale)}</span>
            </th>
            <td className={scale.complete ? toneClass(scale.changePct) : undefined}>
              {scale.complete ? formatSnapshotPct(scale.changePct) : '—'}
            </td>
            <td>{scale.low === null ? '—' : displayExactPrice(scale.low)}</td>
            <td>{scale.high === null ? '—' : displayExactPrice(scale.high)}</td>
            <td>
              {scale.complete && scale.quoteVolume !== null
                ? `${displayExactQuantity(scale.quoteVolume)} ${summary.quoteAsset}`
                : '—'}
            </td>
            <td>{scale.observed} de {scale.expected}</td>
            <td>{realEnd}</td>
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}

export function SnapshotView({
  snapshot,
  saved,
  fileName,
  saveError,
  source,
  generating,
  saving,
  onGenerateUpdated,
  onSaveNow,
  onCompare,
}: SnapshotViewProps) {
  const summary = useMemo(() => summarizeSnapshot(snapshot), [snapshot]);
  const report = useMemo(() => snapshot.insights ? snapshot :
    {...snapshot, insights: buildInsights(snapshot, emptyInputs())}, [snapshot]);
  const detail = useMemo(() => insightTables(report), [report]);
  const [scale, setScale] = useState<Scale>(() => initialScale(snapshot));
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState('');
  const [copyError, setCopyError] = useState('');
  const [showTable, setShowTable] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [unit, setUnit] = useState<'base' | 'quote'>('base');
  const [page, setPage] = useState(1);
  const [caseSelection, setCaseSelection] = useState<CaseSelection>();

  useEffect(() => {
    setScale(initialScale(snapshot));
    setCaseSelection(undefined);
  }, [snapshot.id]);

  useEffect(() => {
    setPage(1);
    setFromDate('');
    setToDate('');
  }, [scale, snapshot.id]);

  useEffect(() => {
    let cancelled = false;
    const timer = setInterval(() => {
      if (!cancelled) setNow(Date.now());
    }, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const activeSummary = summary.series[scale];
  const activeSeries = snapshot.series[scale];
  const activeMeta = SCALE_EXPORT_META[scale];
  const lastClose = lastClosedBar(snapshot);
  const pair = `${snapshot.baseAsset}/${snapshot.quoteAsset}`;
  const totalWindows = 5;
  const completeWindows = summary.completeCount;
  const qualityPartial = summary.partialCount > 0 || summary.unavailableCount > 0;
  const isPartial = activeSummary.status === 'partial' && activeSummary.observed > 0;
  const isEmpty = activeSummary.status === 'unavailable' || activeSummary.observed === 0;
  const missing = Math.max(0, activeSummary.expected - activeSummary.observed);
  const gapReasons = [...new Set(activeSeries.gaps.map(gap => GAP_REASONS[gap.reason] ?? gap.reason))];
  const savedName = fileName ?? snapshotFileName(snapshot, 'json');

  const selectScale = (key: Scale) => {
    setScale(key);
    setShowTable(false);
    setPage(1);
  };

  useEffect(() => {
    setCopied('');
    setCopyError('');
  }, [snapshot.id]);

  const firstBar = activeSeries.bars[0];
  const lastBar = activeSeries.bars[activeSeries.bars.length - 1];
  const minDate = firstBar ? chileLocal(new Date(firstBar.t), false).slice(0, 10) : undefined;
  const maxDate = lastBar ? chileLocal(new Date(lastBar.t), false).slice(0, 10) : undefined;

  const tableRows = useMemo(() => {
    const filtered = activeSeries.bars.filter(bar => {
      if (!fromDate && !toDate) return true;
      const day = chileLocal(new Date(bar.t), false).slice(0, 10);
      if (fromDate && day < fromDate) return false;
      if (toDate && day > toDate) return false;
      return true;
    });
    const sorted = [...filtered].sort((a, b) => order === 'asc' ? a.t - b.t : b.t - a.t);
    return sorted;
  }, [activeSeries.bars, fromDate, toDate, order]);

  const pageCount = Math.max(1, Math.ceil(tableRows.length / 100));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * 100;
  const pageRows = tableRows.slice(pageStart, pageStart + 100);

  async function copySummary() {
    setCopyError('');
    const ok = await copyPlainText(snapshotSummaryText(snapshot));
    if (ok) setCopied('Resumen copiado.');
    else setCopyError('No se pudo copiar el resumen. Revisa los permisos del portapapeles.');
  }

  async function copyName() {
    setCopyError('');
    const ok = await copyPlainText(savedName);
    if (ok) setCopied('Nombre copiado.');
    else setCopyError('No se pudo copiar el nombre del archivo.');
  }

  const age = lastClose ? formatAge(now - lastClose.closeAt) : undefined;

  return <section className="mr-snapshot" aria-label={`Informe de ${pair}`}>
    <header className="mr-snapshot-head">
      <div>
        <h2>{pair}</h2>
        <p className="mr-cut">
          {snapshot.historical ? 'Corte histórico' : 'Corte'} {chileDateTime(snapshot.asOf)} Chile · {utcIso(snapshot.asOf)} UTC · {completeWindows} de {totalWindows} ventanas completas
          {qualityPartial && <> · <span className="mr-amber">Captura parcial</span></>}
        </p>
        <p className="mr-last-close">
          {lastClose
            ? <>Último cierre {displayExactPrice(lastClose.close)} {snapshot.quoteAsset} · hace {age} · fin {chileDateTime(lastClose.closeAt)} Chile</>
            : 'Sin cotizaciones cerradas en la captura.'}
        </p>
        <p className="mr-source">
          {saved || source === 'library'
            ? <>Captura del {chileDateTime(snapshot.asOf)} Chile · hace {formatAge(now - snapshot.asOf)} · archivo guardado, no es un dato vivo.</>
            : <>Informe temporal generado el {chileDateTime(snapshot.generatedAt)} Chile · hace {formatAge(now - snapshot.generatedAt)} · datos de esta captura, no hay sondeo en vivo.</>}
        </p>
      </div>
      {onGenerateUpdated && <div className="mr-actions">
        <button type="button" className="button primary" disabled={generating} onClick={onGenerateUpdated}>
          {generating ? 'Generando actualizado…' : 'Generar actualizado'}
        </button>
      </div>}
    </header>

    {snapshot.clockSource === 'local-estimate' && <Alert>{snapshot.historical
      ? 'El corte elegido se validó con el reloj local porque no respondió el reloj de Binance.'
      : 'La hora se estimó localmente porque falló el reloj público. Úsalo solo como lectura.'}</Alert>}
    {snapshot.warnings.length > 0 && <details className="mr-warnings">
      <summary>Avisos de la captura ({snapshot.warnings.length})</summary>
      <ul>
        {snapshot.warnings.map((warning, index) => <li key={`${warning.code}-${index}`}>
          <strong>{warning.scale ? `${SCALE_LABELS[warning.scale]} · ` : ''}{warning.code}</strong>: {warning.message}
        </li>)}
      </ul>
    </details>}

    <ScaleButtons snapshot={snapshot} active={scale} select={selectScale}/>

    <section className={`mr-panel mr-scale-panel${isEmpty ? ' mr-scale-empty' : ''}`} aria-label={`Ventana ${activeMeta.heading}`}>
      <div className="mr-scale-head">
        <h3>{activeMeta.heading}</h3>
        <span className={statusClass(activeSummary)}>{statusLabel(activeSummary)}</span>
      </div>

      {isPartial && <div className="mr-partial-note" role="note">
        <strong>Faltan {missing} de {activeSummary.expected} velas de {SCALE_UNITS[scale]}.</strong>{' '}
        Solo se muestran los extremos observados y la cobertura; se ocultan totales, retornos y récords de la ventana completa.
        {gapReasons.length > 0 && <> Motivo: {gapReasons.join(', ')}.</>}
        {' '}Fin real: {activeSummary.lastAt === null ? '—' : chileDateTime(activeSummary.lastAt + activeSummary.stepMs)} Chile.
      </div>}

      {isEmpty && <div className="mr-empty-note" role="note">
        <strong>Sin velas para esta ventana.</strong>{' '}
        {gapReasons.length > 0 ? `Motivo: ${gapReasons.join(', ')}.` : 'No hay datos observados para este período.'}
        {' '}Puedes descargar la captura igualmente; las demás escalas conservan sus datos.
      </div>}

      {!isEmpty && activeSummary.complete && <div className="mr-metrics">
        <div><small>Cambio</small><strong className={toneClass(activeSummary.changePct)}>{formatSnapshotPct(activeSummary.changePct)}</strong></div>
        <div><small>Mínimo</small><strong>{activeSummary.low === null ? '—' : displayExactPrice(activeSummary.low)}</strong></div>
        <div><small>Máximo</small><strong>{activeSummary.high === null ? '—' : displayExactPrice(activeSummary.high)}</strong></div>
        <div><small>Volumen {snapshot.quoteAsset}</small><strong>{activeSummary.quoteVolume === null ? '—' : displayExactQuantity(activeSummary.quoteVolume)}</strong></div>
        <div><small>Operaciones</small><strong>{activeSummary.trades === null ? '—' : displayNumber(activeSummary.trades, 0, 0)}</strong></div>
        <div><small>Compra agresora</small><strong>{formatSnapshotPct(activeSummary.takerBuyPct)}</strong></div>
        <div><small>Amplitud</small><strong>{formatSnapshotPct(activeSummary.amplitudePct)}</strong></div>
        <div><small>Peor caída</small><strong>{formatSnapshotPct(activeSummary.worstDrawdownPct)}</strong></div>
        <div><small>Cobertura</small><strong>{activeSummary.observed} / {activeSummary.expected}</strong></div>
        <div><small>Última vela</small><strong>{activeSummary.lastAt === null ? '—' : chileDateTime(activeSummary.lastAt + activeSummary.stepMs)}</strong></div>
      </div>}
      {!isEmpty && !activeSummary.complete && <div className="mr-metrics">
        <div><small>Mínimo observado</small><strong>{activeSummary.low === null ? '—' : displayExactPrice(activeSummary.low)}</strong></div>
        <div><small>Máximo observado</small><strong>{activeSummary.high === null ? '—' : displayExactPrice(activeSummary.high)}</strong></div>
        <div><small>Cobertura</small><strong>{activeSummary.observed} / {activeSummary.expected}</strong></div>
        <div><small>Última vela</small><strong>{activeSummary.lastAt === null ? '—' : chileDateTime(activeSummary.lastAt + activeSummary.stepMs)}</strong></div>
      </div>}

      <SnapshotChart key={`${snapshot.id}:${scale}`} snapshot={snapshot} scale={scale} series={activeSeries}
        onMarkCase={(startAt, decisionAt) => setCaseSelection({captureId: snapshot.id, scale, startAt, decisionAt})}/>
      <MarketCasePanel key={snapshot.id} snapshot={snapshot} saved={saved}
        selection={caseSelection?.captureId === snapshot.id ? caseSelection : undefined}
        onSaveCapture={onSaveNow} savingCapture={saving} onClearSelection={() => setCaseSelection(undefined)}/>

      {!isEmpty && activeSummary.complete && <details className="mr-moves" open>
        <summary>Movimientos destacados</summary>
        <ul>
          <li><span>Mayor subida de cierre a cierre</span><strong>{moveDescription(activeSummary.maxRise)}</strong></li>
          <li><span>Mayor caída de cierre a cierre</span><strong>{moveDescription(activeSummary.maxFall)}</strong></li>
          <li><span>Peor caída desde el mayor cierre anterior</span><strong>{formatSnapshotPct(activeSummary.worstDrawdownPct)}</strong></li>
          {activeSummary.microReturns.map(horizon => <li key={horizon.minutes}>
            <span>15 s · {horizon.minutes} min ({horizon.steps} pasos contiguos)</span>
            <strong>
              Subida {moveDescription(horizon.maxRise)} · Caída {moveDescription(horizon.maxFall)}
            </strong>
          </li>)}
        </ul>
      </details>}

      <div className="mr-table-toggle">
        <button
          type="button"
          className="button secondary"
          aria-expanded={showTable}
          onClick={() => setShowTable(value => !value)}
        >
          {showTable ? 'Ocultar tabla de velas' : `Ver tabla de ${activeSeries.bars.length} velas`}
        </button>
      </div>

      {showTable && <section className="mr-candles" aria-label="Tabla de velas">
        <div className="mr-table-filters">
          <label className="field">Desde (Chile)
            <input
              type="date"
              value={fromDate}
              min={minDate}
              max={toDate || maxDate}
              onChange={event => {
                setFromDate(event.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="field">Hasta (Chile)
            <input
              type="date"
              value={toDate}
              min={fromDate || minDate}
              max={maxDate}
              onChange={event => {
                setToDate(event.target.value);
                setPage(1);
              }}
            />
          </label>
          <label className="field">Orden
            <select
              value={order}
              onChange={event => {
                setOrder(event.target.value as 'asc' | 'desc');
                setPage(1);
              }}
            >
              <option value="asc">Más antiguas primero</option>
              <option value="desc">Más recientes primero</option>
            </select>
          </label>
          <label className="field">Unidades de volumen
            <select
              value={unit}
              onChange={event => {
                setUnit(event.target.value as 'base' | 'quote');
                setPage(1);
              }}
            >
              <option value="base">Moneda base ({snapshot.baseAsset})</option>
              <option value="quote">Moneda cotizada ({snapshot.quoteAsset})</option>
            </select>
          </label>
          {(fromDate || toDate) && <button
            type="button"
            className="button secondary mr-small-button"
            onClick={() => {
              setFromDate('');
              setToDate('');
              setPage(1);
            }}
          >
            Quitar filtros de fecha
          </button>}
        </div>
        <p className="hint">
          Precios en {snapshot.quoteAsset}. Volumen y compra agresora en {unit === 'base' ? snapshot.baseAsset : snapshot.quoteAsset}.
          Las operaciones corresponden al mercado completo. Filas {tableRows.length ? pageStart + 1 : 0}–{Math.min(pageStart + 100, tableRows.length)} de {tableRows.length};
          la descarga conserva todas las velas de la ventana.
        </p>
        {!activeSeries.bars.length && <p className="hint">Sin velas observadas para esta ventana.</p>}
        {!!activeSeries.bars.length && !tableRows.length && <p className="hint">No hay velas en el rango de fechas elegido.</p>}
        {!!tableRows.length && <>
          <div className="mr-scroll mr-candles-scroll" role="region" aria-label="Velas de la ventana" tabIndex={0}>
            <table className="mr-candles-table" aria-label={`Velas de ${activeMeta.heading}`}>
              <thead>
                <tr>
                  <th scope="col">Hora Chile</th>
                  <th scope="col">Hora UTC</th>
                  <th scope="col">Apertura ({snapshot.quoteAsset})</th>
                  <th scope="col">Máximo ({snapshot.quoteAsset})</th>
                  <th scope="col">Mínimo ({snapshot.quoteAsset})</th>
                  <th scope="col">Cierre ({snapshot.quoteAsset})</th>
                  <th scope="col">Volumen ({unit === 'base' ? snapshot.baseAsset : snapshot.quoteAsset})</th>
                  <th scope="col">Compra agresora ({unit === 'base' ? snapshot.baseAsset : snapshot.quoteAsset})</th>
                  <th scope="col">Operaciones</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map(bar => <tr key={bar.t}>
                  <th scope="row">{chileDateTime(bar.t)}</th>
                  <td>{utcIso(bar.t)}</td>
                  <td>{displayExactPrice(bar.o)}</td>
                  <td>{displayExactPrice(bar.h)}</td>
                  <td>{displayExactPrice(bar.l)}</td>
                  <td>{displayExactPrice(bar.c)}</td>
                  <td>{displayExactQuantity(unit === 'base' ? bar.baseVolume : bar.quoteVolume)}</td>
                  <td>{displayExactQuantity(unit === 'base' ? bar.takerBuyBase : bar.takerBuyQuote)}</td>
                  <td>{displayNumber(bar.trades, 0, 0)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          <div className="mr-pagination">
            <button type="button" className="button secondary mr-small-button" disabled={currentPage <= 1} onClick={() => setPage(value => Math.max(1, value - 1))}>
              Anteriores
            </button>
            <span role="status">Página {currentPage} de {pageCount} · 100 filas por página</span>
            <button type="button" className="button secondary mr-small-button" disabled={currentPage >= pageCount} onClick={() => setPage(value => Math.min(pageCount, value + 1))}>
              Siguientes
            </button>
          </div>
        </>}
      </section>}
    </section>

    <section className="mr-panel mr-summary" aria-label="Cómo se movió">
      <h3>Cómo se movió</h3>
      <SummaryTable summary={summary} active={scale} select={selectScale}/>
      <p className="hint">
        Un clic en cualquier fila cambia la escala del gráfico sin volver a consultar el mercado.
        En ventanas parciales se muestran solo los extremos observados y la cobertura.
      </p>
    </section>

    <section className="mr-panel mr-insights" aria-label="Rebotes, actividad y costos">
      <h3>Rebotes, actividad y costos</h3>
      <p>{detail[0].rows.length} episodios · {report.insights?.episodes.filter(e => e.end === 'break').length} rupturas
        {' · '}{report.insights?.liquidity ? 'Libro disponible' : 'Sin libro de órdenes'}</p>
      {!snapshot.insights && <p className="hint">Captura anterior. Los rebotes se calcularon con las velas guardadas.
        Genera una nueva captura para consultar el libro y BTC/USDT.</p>}
      {detail.map((table, index) => <details key={snapshot.id + table.title} open={index === 0}>
        <summary>{table.title}</summary>
        <p className="hint">{table.note}</p>
        {!table.rows.length ? <p>Sin episodios observados en las velas disponibles.</p> :
          <div className="mr-scroll" tabIndex={0} role="region" aria-label={table.title}>
            <table>
              <thead><tr>{table.columns.map(col => <th key={col} scope="col">{col}</th>)}</tr></thead>
              <tbody>{table.rows.map((cells, i) => <tr key={i}>
                <th scope="row">{cells[0]}</th>
                {cells.slice(1).map((value, j) => <td key={j}>{value}</td>)}
              </tr>)}</tbody>
            </table>
          </div>}
      </details>)}
    </section>

    <section className="mr-panel mr-export" aria-label="Descargas y guardado">
      <div className="mr-actions">
        {onCompare && <button type="button" className="button secondary" onClick={onCompare}>Comparar robots</button>}
        <button
          type="button"
          className="button primary"
          onClick={() => downloadText(snapshotJson(report), saved && fileName ? fileName : snapshotJsonFileName(snapshot), 'application/json')}
        >
          Descargar JSON completo
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => downloadText(snapshotMarkdown(snapshot), snapshotMarkdownFileName(snapshot), 'text/markdown')}
        >
          Descargar Markdown
        </button>
        <button type="button" className="button secondary" onClick={() => void copySummary()}>
          Copiar resumen
        </button>
        {!saved && onSaveNow && <button
          type="button"
          className="button secondary"
          disabled={saving}
          onClick={onSaveNow}
        >
          {saving ? 'Guardando…' : 'Guardar ahora'}
        </button>}
      </div>
      {saved && <p className="mr-saved-line" role="status">
        Guardado como <code className="mr-filename">{savedName}</code>{' '}
        <button type="button" className="mr-link" onClick={() => void copyName()}>Copiar nombre</button>
      </p>}
      {!saved && <p className="hint">Informe temporal. Descárgalo o pulsa «Guardar ahora» antes de que expire; la biblioteca no lo conserva automáticamente.</p>}
      {saveError && <Alert>{saveError}</Alert>}
      {copied && <p className="hint" role="status">{copied}</p>}
      {copyError && <Alert>{copyError}</Alert>}
    </section>
  </section>;
}
