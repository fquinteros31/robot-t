import { useEffect, useRef, useState } from 'react';
import type { MarketReport, ReportFile, ReportScope } from '../shared/market-report';
import { marketReportMarkdown, reportTime } from '../shared/market-report-export';
import { api } from './api';
import { MarketReportView } from './MarketReportView';
import { ErrorBoundary } from './ErrorBoundary';
import { Alert, environmentName, StatusMessage } from './ui-common';
import './market-reports.css';

const labels: Record<ReportScope, string> = {market: 'Solo mercado público', ...environmentName};
const path = '/market-reports';

function download(report: MarketReport, format: 'md' | 'json') {
  const content = format === 'md' ? marketReportMarkdown(report) : JSON.stringify(report, null, 2);
  const type = format === 'md' ? 'text/markdown' : 'application/json';
  const url = URL.createObjectURL(new Blob([content], {type: type + ';charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = [report.symbol, reportTime(report.end).replace(/[: ]/g, '-'), report.days + 'd', report.environment].join('_') + '.' + format;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LegacyMarketReports({onBack}: {onBack?: () => void}) {
  const [scope, setScope] = useState<ReportScope>('market');
  const [result, setResult] = useState<{report: MarketReport; file?: ReportFile}>();
  const [busy, setBusy] = useState<'read' | 'delete'>();
  const [error, setError] = useState('');
  const [libraryError, setLibraryError] = useState('');
  const [files, setFiles] = useState<ReportFile[]>();
  const [revision, setRevision] = useState(0);
  const [confirm, setConfirm] = useState<ReportFile[]>([]);
  const request = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    setConfirm([]);
    setFiles(undefined);
    setResult(undefined);
    setError('');
    setBusy(undefined);
    return () => { request.current?.abort(); request.current = undefined; };
  }, [scope]);

  useEffect(() => {
    const controller = new AbortController();
    setLibraryError('');
    api<ReportFile[]>(path + '?environment=' + scope, undefined, 'GET', undefined, controller.signal)
      .then(items => {
        if (!Array.isArray(items)) throw new Error('Respuesta de informes incompleta.');
        if (!controller.signal.aborted) setFiles(items);
      })
      .catch(reason => { if (!controller.signal.aborted) setLibraryError((reason as Error).message); });
    return () => controller.abort();
  }, [scope, revision]);

  async function run(action: NonNullable<typeof busy>, work: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(action);
    setError('');
    setConfirm([]);
    try {
      await work(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setBusy(undefined);
        setRevision(n => n + 1);
      }
    }
  }

  function open(file: ReportFile) {
    void run('read', async signal => {
      const report = await api<MarketReport>(path + '/' + file.id + '?environment=' + scope, undefined, 'GET', undefined, signal);
      if (signal.aborted) return;
      setResult({report, file});
    });
  }

  function remove() {
    const ids = confirm.map(file => file.id);
    void run('delete', async signal => {
      for (let i = 0; i < ids.length; i += 1000) {
        const batch = ids.slice(i, i + 1000);
        await api(path, {environment: scope, ids: batch}, 'DELETE', undefined, signal);
        if (signal.aborted) return;
        if (result?.file && batch.includes(result.file.id)) setResult(undefined);
        setFiles(items => items?.filter(item => !batch.includes(item.id)));
      }
    });
  }

  const report = result?.report;
  return <section className="mr-legacy" aria-label="Informes anteriores">
    <div className="mr-panel mr-legacy-toolbar">
      <div>
        <h2>Informes anteriores (v1)</h2>
        <p className="hint">Biblioteca histórica separada. Conserva la lectura, descarga y eliminación confirmada de los informes v1. El generador anterior ya no forma parte del recorrido principal.</p>
      </div>
      <div className="mr-actions">
        <label className="field">Entorno de los informes v1
          <select value={scope} onChange={event => setScope(event.target.value as ReportScope)}>
            {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {onBack && <button type="button" className="button secondary" onClick={onBack}>Volver a Informes</button>}
      </div>
    </div>
    <section className="mr-panel mr-library" aria-label="Biblioteca de informes anteriores">
      <div className="mr-heading"><h2>Informes guardados</h2>
        <button type="button" className="mr-link" disabled={!!busy} onClick={() => setRevision(n => n + 1)}>Actualizar</button>
      </div>
      <p className="hint">{labels[scope]} · Carpeta informes-mercado</p>
      {libraryError && <Alert>{libraryError}</Alert>}
      {!files && !libraryError && <span role="status">Consultando informes…</span>}
      {files?.length === 0 && <p className="hint">Aún no hay informes para esta selección.</p>}
      {!!files?.length && <>
        <ul>{files.map(file => <li key={file.id} className={file.id === result?.file?.id ? 'mr-selected' : ''}>
          <button type="button" disabled={!!busy} className="mr-open" onClick={() => open(file)}>
            <strong>{file.symbol} · {file.days === 1 ? '24 h' : file.days + ' días'}</strong>
            <small>Corte {reportTime(file.end).slice(0, 16)}</small>
            <small>Guardado {reportTime(file.created)}</small>
          </button>
          <button type="button" disabled={!!busy} className="mr-link mr-remove" aria-label={'Eliminar ' + file.symbol + ' del ' + reportTime(file.end)} onClick={() => setConfirm([file])}>Eliminar</button>
        </li>)}</ul>
        <button type="button" className="mr-link mr-remove" disabled={!!busy} onClick={() => setConfirm(files)}>Limpiar biblioteca ({files.length})</button>
      </>}
      {!!confirm.length && <div className="mr-confirm" role="group" aria-label="Confirmar eliminación">
        <p>¿Eliminar {confirm.length === 1 ? confirm[0].symbol + ' del ' + reportTime(confirm[0].end) : 'los ' + confirm.length + ' informes de ' + labels[scope]} de la carpeta?</p>
        <div className="mr-actions"><button type="button" className="button secondary" onClick={() => setConfirm([])}>Volver</button>
          <button type="button" className="button danger" onClick={remove}>Sí, eliminar</button></div>
      </div>}
      {busy && <span role="status">{busy === 'read' ? 'Abriendo informe…' : 'Eliminando…'}</span>}
    </section>
    {error && <Alert onClose={() => setError('')}>{error}</Alert>}
    {report && <article className="mr-results" aria-label={'Informe v1 de ' + report.symbol}>
      <div className="mr-heading">
        <div><h2>{report.symbol} · {report.days === 1 ? '24 horas' : report.days + ' días'}</h2>
          <span>{reportTime(report.start).slice(0, 16)} — {reportTime(report.end).slice(0, 16)} Chile · {labels[report.environment]} · Informe v1</span>
        </div>
        <div className="mr-actions">
          <button type="button" className="button primary" onClick={() => download(report, 'md')}>Descargar informe .md</button>
          <button type="button" className="button secondary" onClick={() => download(report, 'json')}>Datos completos .json</button>
        </div>
      </div>
      <p role="status" className="hint">{result?.file ? <>Guardado como <code className="mr-filename">{result.file.id}</code></> : 'Informe temporal. Descárgalo antes de cambiar de sección.'}</p>
      <p className="hint">Los informes v1 pueden incluir precios, montos y resultados de operaciones. Se conservan separados de las capturas públicas v2.</p>
      <ErrorBoundary key={report.created} fallbackTitle="No se pudo mostrar el informe de mercado v1">
        <MarketReportView report={report}/>
      </ErrorBoundary>
    </article>}
    {!report && !busy && !error && <StatusMessage variant="empty" title="Abre uno de los informes anteriores de la biblioteca."/>}
  </section>;
}
