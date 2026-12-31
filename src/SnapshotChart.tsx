import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Bar, Scale, Series, SnapshotV2 } from '../shared/market-snapshot';
import { chileLocal } from '../shared/schedule';
import { displayExactPrice, displayNumber } from './format-number';

interface Props {
  snapshot: SnapshotV2;
  scale: Scale;
  series: Series;
  onMarkCase?: (startAt: number, decisionAt: number) => void;
}

interface ViewRange {
  from: number;
  toExclusive: number;
}

interface PlotMetrics {
  left: number;
  right: number;
  top: number;
  bottom: number;
  plotWidth: number;
  priceTop: number;
  priceHeight: number;
  volumeTop: number;
  volumeHeight: number;
  viewFrom: number;
  viewTo: number;
}

const SCALE_LABELS: Record<Scale, string> = {
  micro: '4 horas',
  short: '12 horas',
  day: '24 horas',
  week: '7 días',
  macro: '2 meses',
};

function chileTime(ms: number): string {
  return chileLocal(new Date(ms), true).replace('T', ' ');
}

function utcTime(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function axisLabel(ms: number, scale: Scale): string {
  const local = chileLocal(new Date(ms), true);
  if (scale === 'micro') return local.slice(11, 19);
  if (scale === 'short' || scale === 'day') return local.slice(11, 16);
  if (scale === 'week') return local.slice(5, 10) + ' ' + local.slice(11, 16);
  return local.slice(5, 10);
}

function barDescription(snapshot: SnapshotV2, series: Series, bar: Bar): string {
  return `${chileTime(bar.t)} Chile · Apertura ${displayExactPrice(bar.o)} · Máximo ${displayExactPrice(bar.h)} · ` +
    `Mínimo ${displayExactPrice(bar.l)} · Cierre ${displayExactPrice(bar.c)} ${snapshot.quoteAsset} · ` +
    `Volumen ${displayNumber(bar.baseVolume, 0, 8)} ${snapshot.baseAsset} / ${displayNumber(bar.quoteVolume, 0, 4)} ${snapshot.quoteAsset} · ` +
    `${displayNumber(bar.trades, 0, 0)} operaciones`;
}

function nearestBarIndex(bars: readonly Bar[], time: number): number {
  if (!bars.length) return -1;
  let low = 0;
  let high = bars.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (bars[mid].t < time) low = mid + 1;
    else high = mid;
  }
  const after = low;
  const before = Math.max(0, low - 1);
  const distanceAfter = Math.abs(bars[after].t - time);
  const distanceBefore = Math.abs(bars[before].t - time);
  return distanceBefore <= distanceAfter ? before : after;
}

function cssColor(canvas: HTMLCanvasElement, name: string, fallback: string): string {
  try {
    const value = getComputedStyle(canvas).getPropertyValue(name).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

export function SnapshotChart({snapshot, scale, series, onMarkCase}: Props) {
  const [caseStart, setCaseStart] = useState<number>();
  const fullRange = useMemo<ViewRange>(() => ({from: series.from, toExclusive: series.toExclusive}), [series.from, series.toExclusive]);
  const [view, setView] = useState<ViewRange>(fullRange);
  const [showData, setShowData] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLDListElement>(null);
  const plotRef = useRef<PlotMetrics | undefined>(undefined);
  const visibleBarsRef = useRef<Bar[]>([]);
  const selectedIndexRef = useRef(-1);
  const selectedTimeRef = useRef<number | undefined>(undefined);
  const frameRef = useRef<number | undefined>(undefined);
  const pendingPointerXRef = useRef<number | undefined>(undefined);
  const snapshotRef = useRef(snapshot);
  const seriesRef = useRef(series);
  const scaleRef = useRef(scale);
  const viewRef = useRef(view);
  const showDataRef = useRef(showData);
  snapshotRef.current = snapshot;
  seriesRef.current = series;
  scaleRef.current = scale;
  viewRef.current = view;
  showDataRef.current = showData;

  const visibleBars = useMemo(() => {
    const from = view.from;
    const to = view.toExclusive;
    return series.bars.filter(bar => bar.t >= from && bar.t < to);
  }, [series.bars, view]);
  visibleBarsRef.current = visibleBars;

  const updateSelection = useCallback((index: number) => {
    const bars = visibleBarsRef.current;
    const metrics = plotRef.current;
    const currentSeries = seriesRef.current;
    const currentSnapshot = snapshotRef.current;
    const cursor = cursorRef.current;
    const caption = captionRef.current;
    const range = rangeRef.current;
    if (!bars.length || !metrics) {
      selectedIndexRef.current = -1;
      if (cursor) cursor.style.display = 'none';
      if (caption) caption.textContent = 'Sin velas observadas en esta ventana.';
      if (range) {
        range.disabled = true;
        range.min = '0';
        range.max = '0';
        range.value = '0';
        range.setAttribute('aria-valuetext', 'Sin velas observadas');
      }
      const detail = detailRef.current;
      if (detail) {
        for (const field of Array.from(detail.querySelectorAll<HTMLElement>('[data-field]'))) field.textContent = '—';
      }
      return;
    }
    const clamped = Math.min(bars.length - 1, Math.max(0, index));
    const bar = bars[clamped];
    selectedIndexRef.current = clamped;
    selectedTimeRef.current = bar.t;
    const span = Math.max(1, metrics.viewTo - metrics.viewFrom);
    const x = metrics.left + ((bar.t + currentSeries.stepMs / 2 - metrics.viewFrom) / span) * metrics.plotWidth;
    if (cursor) {
      cursor.style.display = 'block';
      cursor.style.left = `${Math.max(metrics.left, Math.min(metrics.right, x))}px`;
    }
    const text = barDescription(currentSnapshot, currentSeries, bar);
    if (caption) caption.textContent = text;
    if (range) {
      range.disabled = false;
      range.min = '0';
      range.max = String(bars.length - 1);
      range.value = String(clamped);
      range.setAttribute('aria-valuetext', text);
    }
    const detail = detailRef.current;
    if (detail) {
      const set = (name: string, value: string) => {
        const field = detail.querySelector<HTMLElement>(`[data-field="${name}"]`);
        if (field) field.textContent = value;
      };
      set('time', chileTime(bar.t) + ' Chile');
      set('utc', utcTime(bar.t));
      set('open', displayExactPrice(bar.o) + ' ' + currentSnapshot.quoteAsset);
      set('high', displayExactPrice(bar.h) + ' ' + currentSnapshot.quoteAsset);
      set('low', displayExactPrice(bar.l) + ' ' + currentSnapshot.quoteAsset);
      set('close', displayExactPrice(bar.c) + ' ' + currentSnapshot.quoteAsset);
      set('baseVolume', displayNumber(bar.baseVolume, 0, 8) + ' ' + currentSnapshot.baseAsset);
      set('quoteVolume', displayNumber(bar.quoteVolume, 0, 4) + ' ' + currentSnapshot.quoteAsset);
      set('takerBuyBase', displayNumber(bar.takerBuyBase, 0, 8) + ' ' + currentSnapshot.baseAsset);
      set('takerBuyQuote', displayNumber(bar.takerBuyQuote, 0, 4) + ' ' + currentSnapshot.quoteAsset);
      set('trades', displayNumber(bar.trades, 0, 0));
    }
  }, []);

  const syncSelectionFromTime = useCallback(() => {
    const bars = visibleBarsRef.current;
    if (!bars.length) {
      updateSelection(-1);
      return;
    }
    const target = selectedTimeRef.current;
    if (target === undefined) {
      updateSelection(bars.length - 1);
      return;
    }
    const exact = bars.findIndex(bar => bar.t === target);
    if (exact >= 0) {
      updateSelection(exact);
      return;
    }
    const nearest = nearestBarIndex(bars, target);
    updateSelection(nearest);
  }, [updateSelection]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const accent = cssColor(canvas, '--accent', '#83edc0');
    const danger = cssColor(canvas, '--danger-text', '#ff9c95');
    const muted = cssColor(canvas, '--muted', '#aabfb6');
    const line = cssColor(canvas, '--line', '#294039');
    const ink = cssColor(canvas, '--ink', '#f1faf5');
    const amber = '#ffc15e';

    const currentSeries = seriesRef.current;
    const currentView = viewRef.current;
    const bars = visibleBarsRef.current;
    const left = 8;
    const right = width - 74;
    const top = 10;
    const bottom = height - 24;
    const plotWidth = Math.max(10, right - left);
    const totalHeight = Math.max(10, bottom - top);
    const volumeHeight = Math.max(34, totalHeight * 0.22);
    const priceTop = top;
    const priceHeight = Math.max(10, totalHeight - volumeHeight - 8);
    const volumeTop = priceTop + priceHeight + 8;
    const metrics: PlotMetrics = {
      left, right, top, bottom, plotWidth,
      priceTop, priceHeight, volumeTop, volumeHeight,
      viewFrom: currentView.from, viewTo: currentView.toExclusive,
    };
    plotRef.current = metrics;

    // Fondo y rejilla
    context.fillStyle = 'rgba(10, 24, 20, 0.35)';
    context.fillRect(left, top, plotWidth, totalHeight);
    context.strokeStyle = line;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(left, bottom + 0.5);
    context.lineTo(right, bottom + 0.5);
    context.stroke();

    // Huecos recortados: banda ámbar y sin trazado que los cruce
    const span = Math.max(1, currentView.toExclusive - currentView.from);
    const xFor = (time: number) => left + ((time - currentView.from) / span) * plotWidth;
    for (const gap of currentSeries.gaps) {
      if (gap.toExclusive <= currentView.from || gap.from >= currentView.toExclusive) continue;
      const gapLeft = Math.max(left, xFor(gap.from));
      const gapRight = Math.min(right, xFor(gap.toExclusive));
      if (gapRight <= gapLeft) continue;
      context.fillStyle = 'rgba(255, 193, 94, 0.12)';
      context.fillRect(gapLeft, top, Math.max(1, gapRight - gapLeft), totalHeight);
      context.strokeStyle = 'rgba(255, 193, 94, 0.35)';
      context.setLineDash([3, 4]);
      context.beginPath();
      context.moveTo(gapLeft + 0.5, top);
      context.lineTo(gapLeft + 0.5, bottom);
      context.moveTo(gapRight - 0.5, top);
      context.lineTo(gapRight - 0.5, bottom);
      context.stroke();
      context.setLineDash([]);
      if (gapRight - gapLeft > 52) {
        context.fillStyle = amber;
        context.font = '11px system-ui, -apple-system, sans-serif';
        context.textAlign = 'center';
        context.fillText('Sin datos', (gapLeft + gapRight) / 2, top + 14);
      }
    }

    if (!bars.length) {
      context.fillStyle = muted;
      context.font = '13px system-ui, -apple-system, sans-serif';
      context.textAlign = 'center';
      context.fillText('Sin velas observadas en esta ventana', left + plotWidth / 2, top + (priceTop + priceHeight) / 2 - top);
      if (cursorRef.current) cursorRef.current.style.display = 'none';
      return;
    }

    let high = -Infinity;
    let low = Infinity;
    let maxVolume = 0;
    for (const bar of bars) {
      const hi = Number(bar.h);
      const lo = Number(bar.l);
      if (Number.isFinite(hi) && hi > high) high = hi;
      if (Number.isFinite(lo) && lo < low) low = lo;
      const volume = Number(bar.quoteVolume);
      if (Number.isFinite(volume) && volume > maxVolume) maxVolume = volume;
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || high === low) {
      const value = Number.isFinite(high) ? high : 0;
      high = value * 1.001 + 0.000001;
      low = value * 0.999 - 0.000001;
    }
    const priceRange = high - low;
    const yFor = (value: number) => priceTop + ((high - value) / priceRange) * priceHeight;

    // Etiquetas de precio y líneas guía
    context.font = '11px system-ui, -apple-system, sans-serif';
    context.textAlign = 'left';
    context.fillStyle = muted;
    context.strokeStyle = line;
    for (let i = 0; i <= 4; i++) {
      const value = high - (priceRange * i) / 4;
      const y = yFor(value);
      context.beginPath();
      context.moveTo(left, Math.round(y) + 0.5);
      context.lineTo(right, Math.round(y) + 0.5);
      context.stroke();
      context.fillText(displayExactPrice(value), right + 6, y + 4);
    }

    // Etiquetas de tiempo en Chile
    context.textAlign = 'center';
    context.fillStyle = muted;
    const tickCount = Math.max(2, Math.min(5, Math.floor(plotWidth / 130) + 1));
    for (let i = 0; i < tickCount; i++) {
      const fraction = tickCount === 1 ? 0 : i / (tickCount - 1);
      const time = currentView.from + span * fraction;
      const x = left + plotWidth * fraction;
      context.beginPath();
      context.moveTo(Math.round(x) + 0.5, bottom);
      context.lineTo(Math.round(x) + 0.5, bottom + 4);
      context.stroke();
      const label = axisLabel(time, scaleRef.current);
      const alignedX = i === 0 ? Math.max(left + 20, x) : i === tickCount - 1 ? Math.min(right - 20, x) : x;
      context.fillText(label, alignedX, bottom + 16);
    }

    // Volumen
    const slotWidth = (currentSeries.stepMs / span) * plotWidth;
    const candleWidth = Math.max(1, Math.min(11, slotWidth * 0.64));
    if (maxVolume > 0) {
      for (const bar of bars) {
        const volume = Number(bar.quoteVolume);
        if (!Number.isFinite(volume) || volume <= 0) continue;
        const x = left + ((bar.t + currentSeries.stepMs / 2 - currentView.from) / span) * plotWidth;
        const h = Math.max(1, (volume / maxVolume) * (volumeHeight - 2));
        const up = Number(bar.c) >= Number(bar.o);
        context.fillStyle = up ? 'rgba(131, 237, 192, 0.45)' : 'rgba(255, 156, 149, 0.45)';
        context.fillRect(x - candleWidth / 2, volumeTop + volumeHeight - h, Math.max(1, candleWidth), h);
      }
    }

    // Velas
    for (const bar of bars) {
      const open = Number(bar.o);
      const close = Number(bar.c);
      const barHigh = Number(bar.h);
      const barLow = Number(bar.l);
      if (![open, close, barHigh, barLow].every(Number.isFinite)) continue;
      const x = left + ((bar.t + currentSeries.stepMs / 2 - currentView.from) / span) * plotWidth;
      const up = close >= open;
      const color = up ? accent : danger;
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(Math.round(x) + 0.5, yFor(barHigh));
      context.lineTo(Math.round(x) + 0.5, yFor(barLow));
      context.stroke();
      const openY = yFor(open);
      const closeY = yFor(close);
      const bodyTop = Math.min(openY, closeY);
      const bodyHeight = Math.max(1, Math.abs(openY - closeY));
      context.fillRect(x - candleWidth / 2, bodyTop, Math.max(1, candleWidth), bodyHeight);
    }

    // Trazado de cierres en tramos contiguos: un hueco corta el trazado.
    let run: {x: number; y: number}[] = [];
    const flushRun = () => {
      if (run.length >= 2) {
        context.strokeStyle = accent;
        context.globalAlpha = 0.55;
        context.lineWidth = 1.25;
        context.beginPath();
        context.moveTo(run[0].x, run[0].y);
        for (let i = 1; i < run.length; i++) context.lineTo(run[i].x, run[i].y);
        context.stroke();
        context.globalAlpha = 1;
      }
      run = [];
    };
    let previousT: number | undefined;
    for (const bar of bars) {
      if (previousT !== undefined && bar.t - previousT !== currentSeries.stepMs) flushRun();
      const x = left + ((bar.t + currentSeries.stepMs / 2 - currentView.from) / span) * plotWidth;
      run.push({x, y: yFor(Number(bar.c))});
      previousT = bar.t;
    }
    flushRun();

    // Etiqueta de precio máximo/mínimo observados
    context.textAlign = 'left';
    context.fillStyle = ink;
    context.font = '11px system-ui, -apple-system, sans-serif';
    context.fillText(SCALE_LABELS[scaleRef.current], left + 6, top + 14);
  }, []);

  useEffect(() => {
    draw();
    syncSelectionFromTime();
  }, [draw, syncSelectionFromTime, visibleBars, view, showData, snapshot.id]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      draw();
      syncSelectionFromTime();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [draw, syncSelectionFromTime]);

  useEffect(() => () => {
    if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
  }, []);

  const pointerSelection = useCallback((clientX: number) => {
    pendingPointerXRef.current = clientX;
    if (frameRef.current !== undefined) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = undefined;
      const canvas = canvasRef.current;
      const metrics = plotRef.current;
      const bars = visibleBarsRef.current;
      const x = pendingPointerXRef.current;
      if (!canvas || !metrics || !bars.length || x === undefined) return;
      const rect = canvas.getBoundingClientRect();
      const localX = Math.min(metrics.right, Math.max(metrics.left, x - rect.left));
      const fraction = (localX - metrics.left) / metrics.plotWidth;
      const time = metrics.viewFrom + fraction * (metrics.viewTo - metrics.viewFrom);
      const index = nearestBarIndex(bars, time);
      if (index >= 0 && index !== selectedIndexRef.current) updateSelection(index);
    });
  }, [updateSelection]);

  function zoomBy(factor: number) {
    const current = viewRef.current;
    const span = current.toExclusive - current.from;
    const fullSpan = fullRange.toExclusive - fullRange.from;
    const minimumSpan = Math.min(fullSpan, series.stepMs * 12);
    const nextSpan = Math.max(minimumSpan, Math.min(fullSpan, span * factor));
    if (nextSpan === span) return;
    const selected = selectedTimeRef.current;
    const center = selected === undefined ? current.from + span / 2 : selected + series.stepMs / 2;
    let from = center - nextSpan / 2;
    let toExclusive = from + nextSpan;
    if (from < fullRange.from) {
      from = fullRange.from;
      toExclusive = from + nextSpan;
    }
    if (toExclusive > fullRange.toExclusive) {
      toExclusive = fullRange.toExclusive;
      from = toExclusive - nextSpan;
    }
    setView({from, toExclusive});
  }

  function resetZoom() {
    setView(fullRange);
  }

  const zoomed = view.from !== fullRange.from || view.toExclusive !== fullRange.toExclusive;
  const canZoomIn = view.toExclusive - view.from > Math.min(fullRange.toExclusive - fullRange.from, series.stepMs * 12);
  const canZoomOut = zoomed;

  const ariaLabel = `${SCALE_LABELS[scale]} de ${snapshot.baseAsset}/${snapshot.quoteAsset} · ` +
    `${series.bars.length} velas observadas de ${series.expected} esperadas · ` +
    `entre ${chileTime(view.from)} y ${chileTime(view.toExclusive)} Chile. ` +
    'Usa el control deslizante o las flechas para consultar una vela.';

  return <figure className="mr-chart">
    <figcaption className="mr-chart-caption" ref={captionRef} aria-live="off">Selecciona una vela para ver sus datos.</figcaption>
    <div className="mr-chart-canvas-wrap">
      <canvas
        ref={canvasRef}
        className="mr-chart-canvas"
        role="img"
        aria-label={ariaLabel}
        onPointerDown={event => {
          if (event.pointerType !== 'mouse') return;
          pointerSelection(event.clientX);
        }}
        onPointerMove={event => {
          if (event.pointerType === 'touch' && event.buttons === 0 && event.pressure === 0) return;
          pointerSelection(event.clientX);
        }}
      />
      <div ref={cursorRef} className="mr-chart-cursor" aria-hidden="true" style={{display: 'none'}}/>
    </div>
    <input
      ref={rangeRef}
      className="mr-chart-range-input"
      type="range"
      aria-label="Consultar vela del gráfico"
      aria-valuetext="Sin velas observadas"
      min={0}
      max={Math.max(0, visibleBars.length - 1)}
      step={1}
      defaultValue={Math.max(0, visibleBars.length - 1)}
      onChange={event => updateSelection(Number(event.target.value))}
    />
    <div className="mr-chart-axis">
      <span>{chileTime(view.from)}</span>
      <span>Hora de Chile</span>
      <span>{chileTime(view.toExclusive)}</span>
    </div>
    <div className="mr-chart-controls">
      <button type="button" className="button secondary mr-small-button" onClick={() => setShowData(value => !value)} aria-expanded={showData}>
        {showData ? 'Ocultar datos de la vela' : 'Ver datos de la vela'}
      </button>
      <button type="button" className="button secondary mr-small-button" onClick={() => zoomBy(0.5)} disabled={!canZoomIn} aria-label="Acercar gráfico">
        Acercar
      </button>
      <button type="button" className="button secondary mr-small-button" onClick={() => zoomBy(2)} disabled={!canZoomOut} aria-label="Alejar gráfico">
        Alejar
      </button>
      <button type="button" className="button secondary mr-small-button" onClick={resetZoom} disabled={!zoomed}>
        Restablecer zoom
      </button>
      {onMarkCase && <button type="button" className="button secondary mr-small-button" disabled={!visibleBars.length}
        onClick={() => {
          const end = selectedTimeRef.current;
          if (end !== undefined) onMarkCase(Math.min(caseStart ?? end, end), Math.max(caseStart ?? end, end) + series.stepMs);
        }}>Marcar caso</button>}
      {onMarkCase && <button type="button" className="button secondary mr-small-button" disabled={!visibleBars.length}
        onClick={() => setCaseStart(caseStart === undefined ? selectedTimeRef.current : undefined)}>
        {caseStart === undefined ? 'Fijar inicio de tramo' : 'Quitar inicio de tramo'}
      </button>}
    </div>
    {caseStart !== undefined && <p className="hint" role="status">Inicio del tramo {chileTime(caseStart)} Chile. Elige la otra vela y pulsa «Marcar caso».</p>}
    {showData && <dl className="mr-candle-detail" ref={detailRef} aria-label="Datos de la vela seleccionada">
      <div><dt>Hora Chile</dt><dd data-field="time">—</dd></div>
      <div><dt>Hora UTC</dt><dd data-field="utc">—</dd></div>
      <div><dt>Apertura</dt><dd data-field="open">—</dd></div>
      <div><dt>Máximo</dt><dd data-field="high">—</dd></div>
      <div><dt>Mínimo</dt><dd data-field="low">—</dd></div>
      <div><dt>Cierre</dt><dd data-field="close">—</dd></div>
      <div><dt>Volumen base</dt><dd data-field="baseVolume">—</dd></div>
      <div><dt>Volumen cotizado</dt><dd data-field="quoteVolume">—</dd></div>
      <div><dt>Compra agresora base</dt><dd data-field="takerBuyBase">—</dd></div>
      <div><dt>Compra agresora cotizada</dt><dd data-field="takerBuyQuote">—</dd></div>
      <div><dt>Operaciones</dt><dd data-field="trades">—</dd></div>
    </dl>}
  </figure>;
}
