import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  decodeSnapshotDeleteResult,
  decodeSnapshotFile,
  decodeSnapshotFileList,
  MAX_SNAPSHOT_FILE_IDS,
  type SnapshotDeleteResult,
  type SnapshotLibraryEntry,
} from '../shared/snapshot-api';
import type { SnapshotV2 } from '../shared/market-snapshot';
import { marketCaseListSchema } from '../shared/market-case';
import { CHILE_ZONE } from '../shared/schedule';
import { api } from './api';
import { Alert } from './ui-common';

const dateFormatter = new Intl.DateTimeFormat('es-CL', {
  timeZone: CHILE_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function qualityLabel(quality: SnapshotLibraryEntry['quality']): string {
  return quality === 'complete' ? 'Completa' : quality === 'corrupt' ? 'No se pudo abrir' : quality === 'unavailable' ? 'Sin datos' : 'Parcial';
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  return 'No se pudo consultar la biblioteca.';
}

function pairOf(file: SnapshotLibraryEntry): string {
  return file.symbol ? `${file.baseAsset}/${file.quoteAsset}` : `Archivo ${file.fileName}`;
}

function fileDate(value: number | null): string {
  return value === null ? 'fecha desconocida' : dateFormatter.format(new Date(value)).replace(/\./g, '');
}

interface DeleteMessage {
  deleted: number;
  missing: number;
  failed: number;
  failedIds: string[];
  caseIds: string[];
  caseWarning?: string;
  label: string;
}

type ConfirmState =
  | {mode: 'one'; file: SnapshotLibraryEntry}
  | {mode: 'clear'; ids: string[]; filter: string; label: string};

export interface SnapshotLibraryProps {
  variant: 'recent' | 'full';
  revision: number;
  currentId?: string;
  onOpen: (snapshot: SnapshotV2, file: {id: string; fileName: string}) => void;
  onDeleted?: (ids: string[]) => void;
  onTotal: (total: number) => void;
  onOpenLibrary?: () => void;
  onClose?: () => void;
}

export function SnapshotLibrary({
  variant,
  revision,
  currentId,
  onOpen,
  onDeleted,
  onTotal,
  onOpenLibrary,
  onClose,
}: SnapshotLibraryProps) {
  const limit = variant === 'recent' ? 3 : 100;
  const [items, setItems] = useState<SnapshotLibraryEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [total, setTotal] = useState<number>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [localRevision, setLocalRevision] = useState(0);
  const [draftFilter, setDraftFilter] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');
  const [confirm, setConfirm] = useState<ConfirmState>();
  const [caseLookup, setCaseLookup] = useState<{selection: ConfirmState; ids: string[]; failed?: boolean}>();
  const [deleteCases, setDeleteCases] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [deleteMessage, setDeleteMessage] = useState<DeleteMessage>();
  const [openingId, setOpeningId] = useState<string>();
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});

  const onTotalRef = useRef(onTotal);
  onTotalRef.current = onTotal;
  const filterRef = useRef('');
  const mountedRef = useRef(true);
  const loadMoreControllerRef = useRef<AbortController | undefined>(undefined);
  const openControllerRef = useRef<AbortController | undefined>(undefined);
  const deleteControllerRef = useRef<AbortController | undefined>(undefined);
  const collectControllerRef = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadMoreControllerRef.current?.abort();
      openControllerRef.current?.abort();
      deleteControllerRef.current?.abort();
      collectControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setDeleteCases(false);
    if (!confirm) return;
    const selection = confirm;
    const controller = new AbortController();
    const ids = new Set(selection.mode === 'one' ? [selection.file.id] : selection.ids);
    const query = selection.mode === 'one' ? '?captureId=' + encodeURIComponent(selection.file.id) : '';
    api<unknown>('/market-cases' + query, undefined, 'GET', undefined, controller.signal).then(raw => {
      const linked = marketCaseListSchema.parse(raw).filter(item => item.captureIds.some(id => ids.has(id)));
      if (!controller.signal.aborted) setCaseLookup({selection, ids: linked.map(item => item.id)});
    }).catch(() => {
      if (!controller.signal.aborted) setCaseLookup({selection, ids: [], failed: true});
    });
    return () => controller.abort();
  }, [confirm]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    if (filterRef.current !== appliedFilter) {
      setItems([]);
      setNextCursor(undefined);
      setDeleteMessage(undefined);
    }
    filterRef.current = appliedFilter;
    const query = new URLSearchParams({limit: String(limit)});
    if (variant === 'full' && appliedFilter) query.set('symbol', appliedFilter);
    api<unknown>('/market-snapshots/files?' + query.toString(), undefined, 'GET', undefined, controller.signal)
      .then(raw => {
        const list = decodeSnapshotFileList(raw);
        if (!list) throw new Error('La biblioteca devolvió una respuesta inválida.');
        if (controller.signal.aborted || !mountedRef.current) return;
        setItems(list.items);
        setNextCursor(list.nextCursor);
        setTotal(list.total);
        onTotalRef.current(list.total);
      })
      .catch(reason => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted && mountedRef.current) setLoading(false);
      });
    return () => controller.abort();
  }, [variant, limit, revision, localRevision, appliedFilter]);

  const refresh = useCallback(() => {
    setDeleteMessage(undefined);
    setLocalRevision(value => value + 1);
  }, []);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore || loading) return;
    loadMoreControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    setLoadingMore(true);
    setError('');
    try {
      const query = new URLSearchParams({limit: String(limit), cursor: nextCursor});
      if (variant === 'full' && appliedFilter) query.set('symbol', appliedFilter);
      const raw = await api<unknown>('/market-snapshots/files?' + query.toString(), undefined, 'GET', undefined, controller.signal);
      const list = decodeSnapshotFileList(raw);
      if (!list) throw new Error('La biblioteca devolvió una respuesta inválida.');
      if (controller.signal.aborted || !mountedRef.current) return;
      setItems(current => {
        const seen = new Set(current.map(item => item.id));
        return [...current, ...list.items.filter(item => !seen.has(item.id))];
      });
      setNextCursor(list.nextCursor);
      setTotal(list.total);
      onTotalRef.current(list.total);
    } catch (reason) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setError(errorMessage(reason));
    } finally {
      if (loadMoreControllerRef.current === controller) loadMoreControllerRef.current = undefined;
      if (mountedRef.current) setLoadingMore(false);
    }
  }, [appliedFilter, limit, loading, loadingMore, nextCursor, variant]);

  const openFile = useCallback(async (file: SnapshotLibraryEntry) => {
    if (openingId) return;
    if (file.quality === 'corrupt') {
      setItemErrors(current => ({...current, [file.id]: 'No se pudo abrir'}));
      return;
    }
    setOpeningId(file.id);
    setError('');
    setItemErrors(current => {
      if (!(file.id in current)) return current;
      const next = {...current};
      delete next[file.id];
      return next;
    });
    const controller = new AbortController();
    openControllerRef.current = controller;
    try {
      const raw = await api<unknown>(
        '/market-snapshots/files/' + encodeURIComponent(file.id),
        undefined,
        'GET',
        undefined,
        controller.signal,
      );
      const decoded = decodeSnapshotFile(raw);
      if (!decoded) throw new Error('El archivo está dañado o no cumple el contrato v2.');
      if (controller.signal.aborted || !mountedRef.current) return;
      onOpen(decoded.snapshot, {id: file.id, fileName: decoded.fileName});
    } catch {
      if (controller.signal.aborted || !mountedRef.current) return;
      setItemErrors(current => ({...current, [file.id]: 'No se pudo abrir'}));
    } finally {
      if (openControllerRef.current === controller) openControllerRef.current = undefined;
      if (mountedRef.current) setOpeningId(undefined);
    }
  }, [onOpen, openingId]);

  async function collectAllIds(): Promise<string[]> {
    collectControllerRef.current?.abort();
    const controller = new AbortController();
    collectControllerRef.current = controller;
    const ids: string[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10_000; page++) {
      const query = new URLSearchParams({limit: '100'});
      if (appliedFilter) query.set('symbol', appliedFilter);
      if (cursor) query.set('cursor', cursor);
      const raw = await api<unknown>(
        '/market-snapshots/files?' + query.toString(),
        undefined,
        'GET',
        undefined,
        controller.signal,
      );
      const list = decodeSnapshotFileList(raw);
      if (!list) throw new Error('La biblioteca devolvió una respuesta inválida.');
      for (const item of list.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          ids.push(item.id);
        }
      }
      cursor = list.nextCursor;
      if (!cursor) break;
    }
    if (collectControllerRef.current === controller) collectControllerRef.current = undefined;
    return ids;
  }

  async function beginClear() {
    if (collecting || deleting) return;
    setCollecting(true);
    setError('');
    setDeleteMessage(undefined);
    try {
      const ids = await collectAllIds();
      if (!mountedRef.current) return;
      if (!ids.length) {
        setError('No hay capturas para limpiar con la selección actual.');
        return;
      }
      setConfirm({
        mode: 'clear',
        ids,
        filter: appliedFilter,
        label: appliedFilter ? `el filtro «${appliedFilter}»` : 'toda la biblioteca',
      });
    } catch (reason) {
      if (!mountedRef.current) return;
      setError(errorMessage(reason));
    } finally {
      if (mountedRef.current) setCollecting(false);
    }
  }

  async function deleteIds(ids: string[], label: string, caseIds: string[] = []) {
    if (!ids.length || deleting) return;
    setDeleting(true);
    setError('');
    const controller = new AbortController();
    deleteControllerRef.current = controller;
    const deleted: string[] = [];
    const missing: string[] = [];
    const failed: string[] = [];
    let caseWarning = '';
    try {
      for (let index = 0; index < ids.length; index += MAX_SNAPSHOT_FILE_IDS) {
        const batch = ids.slice(index, index + MAX_SNAPSHOT_FILE_IDS);
        try {
          const raw = await api<unknown>('/market-snapshots/files', {ids: batch, ...(caseIds.length ? {caseIds} : {})}, 'DELETE', undefined, controller.signal);
          const result = decodeSnapshotDeleteResult(raw);
          if (!result) throw new Error('La eliminación devolvió una respuesta inválida.');
          deleted.push(...result.deleted);
          missing.push(...result.missing);
          failed.push(...result.failed);
          caseWarning = result.caseWarning ?? caseWarning;
        } catch (reason) {
          if (controller.signal.aborted) break;
          failed.push(...batch);
        }
      }
    } finally {
      if (deleteControllerRef.current === controller) deleteControllerRef.current = undefined;
    }
    if (!mountedRef.current) return;
    const removed = [...deleted, ...missing];
    if (removed.length) onDeleted?.(removed);
    setConfirm(undefined);
    setDeleteMessage({
      deleted: deleted.length,
      missing: missing.length,
      failed: failed.length,
      failedIds: failed,
      caseIds,
      caseWarning: caseWarning || undefined,
      label,
    });
    setDeleting(false);
    setLocalRevision(value => value + 1);
  }

  function submitFilter(event: FormEvent) {
    event.preventDefault();
    setConfirm(undefined);
    setDeleteMessage(undefined);
    setAppliedFilter(draftFilter.trim());
  }

  const hasFilter = variant === 'full' && !!appliedFilter;
  const clearLabel = hasFilter ? `Limpiar filtro (${total ?? items.length})` : `Limpiar biblioteca (${total ?? items.length})`;
  const linked = caseLookup?.selection === confirm ? caseLookup : undefined;

  const confirmPanel = confirm && <div className="mr-confirm" role="group" aria-label="Confirmar eliminación">
    {confirm.mode === 'one'
      ? <p>
          ¿Eliminar <strong>{pairOf(confirm.file)}</strong> del <strong>{fileDate(confirm.file.asOf)}</strong> Chile?
        </p>
      : <p>
          ¿Limpiar <strong>{confirm.ids.length}</strong> capturas de <strong>{confirm.label}</strong>?
          Se eliminarán solo las {confirm.ids.length} capturas seleccionadas ahora; las nuevas creadas después se conservarán.
        </p>}
    {!linked ? <p role="status">Consultando casos vinculados…</p> :
      linked.failed ? <p className="hint">No se pudieron contar los casos. Se conservarán en Casos guardados.</p> :
      linked.ids.length > 0 && <label className="field">
        <span>{linked.ids.length} {linked.ids.length === 1 ? 'caso vinculado' : 'casos vinculados'}. Se conservan por defecto.</span>
        {linked.ids.length <= 5000 && <span><input type="checkbox" checked={deleteCases} disabled={deleting}
          onChange={event => setDeleteCases(event.target.checked)}/> Eliminar también los casos completos vinculados</span>}
      </label>}
    <div className="mr-actions">
      <button type="button" className="button secondary" disabled={deleting} onClick={() => setConfirm(undefined)}>Volver</button>
      <button
        type="button"
        className="button danger"
        disabled={deleting || !linked}
        onClick={() => {
          const caseIds = deleteCases ? linked?.ids : undefined;
          if (confirm.mode === 'one') void deleteIds([confirm.file.id], pairOf(confirm.file), caseIds);
          else void deleteIds(confirm.ids, confirm.label, caseIds);
        }}
      >
        {deleting ? 'Eliminando…' : confirm.mode === 'one' ? 'Sí, eliminar' : `Sí, eliminar ${confirm.ids.length}`}
      </button>
    </div>
  </div>;

  const deleteStatus = deleteMessage && <div className="mr-delete-result" role="status">
    <p>
      {deleteMessage.deleted > 0 ? `Eliminadas ${deleteMessage.deleted}` : 'Sin eliminaciones'}
      {deleteMessage.missing > 0 ? ` · ${deleteMessage.missing} ya no estaban` : ''}
      {deleteMessage.failed > 0 ? ` · Fallaron ${deleteMessage.failed}` : ''}
      {` (${deleteMessage.label}).`}
    </p>
    {deleteMessage.caseWarning && <p className="mr-amber">{deleteMessage.caseWarning}</p>}
    {deleteMessage.failed > 0 && <button
      type="button"
      className="mr-link"
      disabled={deleting}
      onClick={() => void deleteIds(deleteMessage.failedIds, deleteMessage.label, deleteMessage.caseIds)}
    >
      Reintentar solo las {deleteMessage.failedIds.length} fallidas
    </button>}
  </div>;

  if (variant === 'recent') {
    return <section className="mr-panel mr-library-recent" aria-label="Biblioteca reciente">
      <div className="mr-heading">
        <h2>Biblioteca reciente</h2>
        <button type="button" className="mr-link" disabled={loading || deleting} onClick={refresh}>Actualizar</button>
      </div>
      {error && <Alert>{error}</Alert>}
      {loading && !items.length && <p role="status" className="hint">Consultando biblioteca…</p>}
      {!loading && !error && !items.length && <p className="hint">Aún no hay capturas guardadas.</p>}
      {!!items.length && <ul className="mr-file-list">
        {items.map(file => <li key={file.id} className={file.id === currentId ? 'mr-selected' : ''}>
          <button
            type="button"
            className="mr-open"
            disabled={!!openingId}
            onClick={() => void openFile(file)}
            aria-label={`Abrir ${pairOf(file)} del ${fileDate(file.asOf)}`}
          >
            <strong>{pairOf(file)}</strong>
            <small>Corte {fileDate(file.asOf)} Chile · {qualityLabel(file.quality)}</small>
            <small className="mr-filename">{file.fileName}</small>
          </button>
          <button
            type="button"
            className="mr-link mr-remove"
            disabled={deleting}
            aria-label={`Eliminar ${pairOf(file)} del ${fileDate(file.asOf)}`}
            onClick={() => {
              setDeleteMessage(undefined);
              setConfirm({mode: 'one', file});
            }}
          >
            Eliminar
          </button>
          {itemErrors[file.id] && <p className="mr-open-error" role="alert">
            <strong>No se pudo abrir</strong>
          </p>}
        </li>)}
      </ul>}
      {openingId && <p role="status" className="hint">Abriendo captura…</p>}
      {confirmPanel}
      {deleteStatus}
      {onOpenLibrary && <button type="button" className="mr-link" onClick={onOpenLibrary}>
        Ver toda la biblioteca ({total ?? items.length})
      </button>}
    </section>;
  }

  return <section className="mr-panel mr-library" aria-label="Biblioteca de informes">
    <div className="mr-heading">
      <h2>Biblioteca de capturas</h2>
      <div className="mr-actions">
        <button type="button" className="mr-link" disabled={loading || deleting || collecting} onClick={refresh}>Actualizar</button>
        {onClose && <button type="button" className="mr-link" onClick={onClose}>Cerrar</button>}
      </div>
    </div>
    <form className="mr-library-filter" onSubmit={submitFilter}>
      <label className="field">Filtrar por símbolo
        <input
          type="search"
          placeholder="FF, FFUSDT o FF/USDT"
          maxLength={32}
          value={draftFilter}
          onChange={event => setDraftFilter(event.target.value)}
        />
      </label>
      <div className="mr-actions">
        <button type="submit" className="button secondary mr-small-button" disabled={loading || deleting}>Filtrar</button>
        {appliedFilter && <button
          type="button"
          className="button secondary mr-small-button"
          disabled={loading || deleting}
          onClick={() => {
            setDraftFilter('');
            setAppliedFilter('');
            setConfirm(undefined);
            setDeleteMessage(undefined);
          }}
        >
          Quitar filtro
        </button>}
      </div>
    </form>
    <p className="hint">
      {total === undefined ? 'Consultando biblioteca…' : `${total} captura${total === 1 ? '' : 's'} guardada${total === 1 ? '' : 's'}`}
      {hasFilter ? ` con el filtro «${appliedFilter}»` : ''} · Ordenadas por creación más reciente.
    </p>
    {error && <Alert>{error}</Alert>}
    {loading && !items.length && <p role="status" className="hint">Consultando biblioteca…</p>}
    {!loading && !error && !items.length && !hasFilter && <p className="hint">Aún no hay capturas guardadas. Genera un informe con «Guardar en la biblioteca» marcado.</p>}
    {!loading && !error && !items.length && hasFilter && <p className="hint">No hay capturas para ese símbolo.</p>}
    {!!items.length && <ul className="mr-file-list">
      {items.map(file => <li key={file.id} className={file.id === currentId ? 'mr-selected' : ''}>
        <button
          type="button"
          className="mr-open"
          disabled={!!openingId || deleting}
          onClick={() => void openFile(file)}
          aria-label={`Abrir ${pairOf(file)} del ${fileDate(file.asOf)}`}
        >
          <strong>{pairOf(file)}</strong>
          <small>Corte {fileDate(file.asOf)} Chile · {qualityLabel(file.quality)}</small>
          <small className="mr-filename">{file.fileName}</small>
        </button>
        <button
          type="button"
          className="mr-link mr-remove"
          disabled={deleting}
          aria-label={`Eliminar ${pairOf(file)} del ${fileDate(file.asOf)}`}
          onClick={() => {
            setDeleteMessage(undefined);
            setConfirm({mode: 'one', file});
          }}
        >
          Eliminar
        </button>
        {itemErrors[file.id] && <p className="mr-open-error" role="alert">
          <strong>No se pudo abrir</strong>
        </p>}
      </li>)}
    </ul>}
    {nextCursor && <button
      type="button"
      className="button secondary"
      disabled={loadingMore || loading || deleting}
      onClick={() => void loadMore()}
    >
      {loadingMore ? 'Cargando más…' : 'Cargar más capturas'}
    </button>}
    {openingId && <p role="status" className="hint">Abriendo captura…</p>}
    {collecting && <p role="status" className="hint">Reuniendo capturas para limpiar…</p>}
    {deleting && <p role="status" className="hint">Eliminando capturas…</p>}
    {confirmPanel}
    {deleteStatus}
    <div className="mr-library-footer">
      <button
        type="button"
        className="mr-link mr-remove"
        disabled={loading || deleting || collecting || (total !== undefined && total === 0)}
        onClick={() => void beginClear()}
      >
        {clearLabel}
      </button>
    </div>
  </section>;
}
