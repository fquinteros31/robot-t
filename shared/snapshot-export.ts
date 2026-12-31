import { chileLocal } from './schedule';
import type { Bar, Gap, Scale, Series, SnapshotV2 } from './market-snapshot';
import { SCALE_KEYS } from './market-bars';
import { buildInsights, decodeInsights, emptyInputs } from './snapshot-insights';
import { decodeBar } from './market-snapshot';
import { summarizeSnapshot, type PriceMove, type ScaleSummary, type SnapshotSummary } from './snapshot-summary';

export interface ScaleExportMeta {
  key: Scale;
  title: string;
  step: string;
  short: string;
  heading: string;
}

export const SCALE_EXPORT_META: Record<Scale, ScaleExportMeta> = {
  micro: { key: 'micro', title: '4 horas', step: '15 segundos', short: '4 h / 15 s', heading: '4 horas · 15 segundos' },
  short: { key: 'short', title: '12 horas', step: '1 minuto', short: '12 h / 1 min', heading: '12 horas · 1 minuto' },
  day: { key: 'day', title: '24 horas', step: '5 minutos', short: '24 h / 5 min', heading: '24 horas · 5 minutos' },
  week: { key: 'week', title: '7 días', step: '1 hora', short: '7 d / 1 h', heading: '7 días · 1 hora' },
  macro: { key: 'macro', title: '2 meses', step: '4 horas', short: '2 meses / 4 h', heading: '2 meses · 4 horas' },
};

function utcIso(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  const iso = new Date(ms).toISOString();
  return iso.endsWith('.000Z') ? iso.slice(0, -5) + 'Z' : iso;
}

function chileIso(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  return chileLocal(new Date(ms), true);
}

function timeLabel(ms: number): string {
  return `${chileIso(ms).replace('T', ' ')} Chile (${utcIso(ms)})`;
}

export function formatSnapshotDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms === 0) return '0 s';
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  if (ms % 1000 === 0) return `${ms / 1000} s`;
  return `${ms} ms`;
}

function trimNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Object.is(value, -0)) return '0';
  const fixed = Number(value.toFixed(4));
  return String(fixed).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

export function formatSnapshotPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${trimNumber(value)} %`;
}

function mdText(value: string): string {
  return value
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_{}\[\]<>|#])/g, '\\$1');
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return '"' + value.replaceAll('"', '""') + '"';
  return value;
}

function csvRow(values: readonly string[]): string {
  return values.map(csvCell).join(',');
}

function safeAlias(symbol: string): string {
  const normalized = symbol
    .replace(/<[^>]*>/g, ' ')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();
  return (normalized || 'MONEDA').slice(0, 36);
}

export function snapshotBaseName(snapshot: Pick<SnapshotV2, 'id' | 'symbol' | 'asOf'>): string {
  const time = Number.isFinite(snapshot.asOf)
    ? new Date(snapshot.asOf).toISOString().slice(0, 19).replace(/:/g, '') + 'Z'
    : 'sin-fecha';
  const compactId = snapshot.id.replace(/-/g, '').replace(/[^0-9A-Za-z]/g, '').toLowerCase();
  const shortId = (compactId || 'sin-id').slice(0, 8);
  return `${safeAlias(snapshot.symbol)}_${time}_${shortId}`;
}

export function snapshotFileName(snapshot: Pick<SnapshotV2, 'id' | 'symbol' | 'asOf'>, extension: 'json' | 'md'): string {
  return `${snapshotBaseName(snapshot)}.${extension}`;
}

export function snapshotJsonFileName(snapshot: Pick<SnapshotV2, 'id' | 'symbol' | 'asOf'>): string {
  return snapshotFileName(snapshot, 'json');
}

export function snapshotMarkdownFileName(snapshot: Pick<SnapshotV2, 'id' | 'symbol' | 'asOf'>): string {
  return snapshotFileName(snapshot, 'md');
}

function copyBar(bar: Bar): Bar {
  return {
    t: bar.t,
    o: bar.o,
    h: bar.h,
    l: bar.l,
    c: bar.c,
    baseVolume: bar.baseVolume,
    quoteVolume: bar.quoteVolume,
    trades: bar.trades,
    takerBuyBase: bar.takerBuyBase,
    takerBuyQuote: bar.takerBuyQuote,
  };
}

function copyGap(gap: Gap): Gap {
  return {from: gap.from, toExclusive: gap.toExclusive, reason: gap.reason};
}

function copySeries(series: Series): Series {
  return {
    key: series.key,
    stepMs: series.stepMs,
    source: series.source,
    from: series.from,
    toExclusive: series.toExclusive,
    expected: series.expected,
    status: series.status,
    gaps: series.gaps.map(copyGap),
    bars: series.bars.map(copyBar),
  };
}

/**
 * Copia explícita de campos públicos del contrato v2. No arrastra propiedades
 * adicionales que pudieran haberse adjuntado al objeto en memoria.
 */
export function snapshotExportObject(snapshot: SnapshotV2): SnapshotV2 {
  const series = {} as Record<Scale, Series>;
  for (const key of SCALE_KEYS) series[key] = copySeries(snapshot.series[key]);
  const insights = snapshot.insights && decodeInsights(snapshot.insights, snapshot, decodeBar);
  return {
    version: 2,
    id: snapshot.id,
    source: snapshot.source,
    symbol: snapshot.symbol,
    baseAsset: snapshot.baseAsset,
    quoteAsset: snapshot.quoteAsset,
    asOf: snapshot.asOf,
    generatedAt: snapshot.generatedAt,
    clockSource: snapshot.clockSource,
    ...(snapshot.historical ? {historical: true as const} : {}),
    catalogAt: snapshot.catalogAt,
    series,
    ...(insights ? {insights} : {}),
    warnings: snapshot.warnings.map(warning =>
      warning.scale === undefined
        ? {code: warning.code, message: warning.message}
        : {code: warning.code, scale: warning.scale, message: warning.message},
    ),
  };
}

/** JSON completo del contrato v2, sin filas crudas de 1 s ni campos privados. */
export function snapshotJson(snapshot: SnapshotV2): string {
  return JSON.stringify(snapshotExportObject(snapshot), null, 2) + '\n';
}

function statusLabel(summary: ScaleSummary): string {
  if (summary.status === 'unavailable' || summary.observed === 0) return 'Sin datos';
  return summary.complete ? 'Completa' : 'Parcial';
}

function scaleEnd(summary: ScaleSummary): string {
  return summary.lastAt === null ? '—' : utcIso(summary.lastAt + summary.stepMs);
}

function scaleEndChile(summary: ScaleSummary): string {
  return summary.lastAt === null ? '—' : chileIso(summary.lastAt + summary.stepMs);
}

function moveLine(label: string, move: PriceMove | null): string {
  if (!move) return `- ${label}: —`;
  return `- ${label}: ${formatSnapshotPct(move.pct)} de ${move.fromClose} a ${move.toClose}, ` +
    `${timeLabel(move.fromAt)} → ${timeLabel(move.toAt)} (duración ${formatSnapshotDuration(move.durationMs)})`;
}

function lastClosedQuote(snapshot: SnapshotV2, summary: SnapshotSummary): string {
  for (const key of SCALE_KEYS) {
    const series = snapshot.series[key];
    const last = series.bars[series.bars.length - 1];
    const scale = summary.series[key];
    if (!last || scale.close === null) continue;
    const closeAt = last.t + series.stepMs;
    const age = Math.max(0, snapshot.asOf - closeAt);
    return `Último cierre ${scale.close} ${snapshot.quoteAsset} (${key}, ${timeLabel(closeAt)}) · ` +
      `antigüedad al corte ${formatSnapshotDuration(age)}`;
  }
  return 'Sin cotizaciones cerradas en la captura.';
}

function csvHeader(snapshot: SnapshotV2): string {
  return csvRow([
    'openTimeUTC',
    'open',
    'high',
    'low',
    'close',
    `baseVolume_${snapshot.baseAsset}`,
    `quoteVolume_${snapshot.quoteAsset}`,
    'trades',
    `takerBuyBase_${snapshot.baseAsset}`,
    `takerBuyQuote_${snapshot.quoteAsset}`,
  ]);
}

function csvLines(snapshot: SnapshotV2, series: Series): string[] {
  const lines = [csvHeader(snapshot)];
  for (const bar of series.bars) {
    lines.push(csvRow([
      utcIso(bar.t),
      bar.o,
      bar.h,
      bar.l,
      bar.c,
      bar.baseVolume,
      bar.quoteVolume,
      String(bar.trades),
      bar.takerBuyBase,
      bar.takerBuyQuote,
    ]));
  }
  return lines;
}

function missingBars(summary: ScaleSummary): number {
  return Math.max(0, summary.expected - summary.observed);
}

interface InsightTable {
  title: string;
  note: string;
  columns: string[];
  rows: string[][];
}

/** Shared presentation for the saved report, copy action and Markdown download. */
export function insightTables(snapshot: SnapshotV2): InsightTable[] {
  const data = snapshot.insights ?? buildInsights(snapshot, emptyInputs());
  const {inputs, liquidity, activity, episodes, comparison, spreadHistory} = data;
  const quote = snapshot.quoteAsset;
  const date = (t: number) => chileIso(t).replace('T', ' ');
  const seconds = (s: number | null) => s === null ? '—' : formatSnapshotDuration(s * 1000);
  const percent = (pct: number | null) => pct === null ? '—' : trimNumber(pct) + ' %';
  const latest = activity[activity.length - 1];
  const repeated = episodes.flatMap((event, i) => {
    if (event.retestSeconds === null && event.breakSeconds === null) return [];
    const next = episodes[i + 1];
    const after = next?.cause === 'lower-low' && event.breakSeconds !== null &&
      next.triggerAt === event.lowAt + event.breakSeconds * 1000 ? next : undefined;
    const confirmed = after?.hits[0].seconds;
    const fromPeak = after && confirmed != null
      ? (after.lowAt - event.lowAt) / 1000 + confirmed - event.peakSeconds : null;
    return [[date(event.lowAt), String(event.low), seconds(event.retestSeconds),
      String(event.retestPrice ?? '—'), percent(event.reboundAfterRetestPct),
      seconds(event.breakAfterPeakSeconds), String(after?.low ?? '—'),
      after ? seconds((after.lowAt - after.triggerAt) / 1000) : '—',
      percent(after?.peakPct ?? null), seconds(confirmed ?? null), seconds(fromPeak)]];
  });
  const tables: InsightTable[] = [{
    title: 'Caídas y rebotes · ' + data.rules.durationMinutes / 60 + ' h',
    note: latest.observed + ' de ' + latest.expected + ' velas de 15 s. ' +
      'Se busca una caída de al menos 1 % desde un máximo observado en hasta 15 min. ' +
      'El mínimo se actualiza hasta ver un rebote de 0,5 % en una vela posterior. ' +
      'Tras una ruptura se vuelve a seguir el precio desde el mínimo anterior, sin exigir otra caída del 1 %. ' +
      'Los tiempos se miden desde la vela del mínimo, en hora de Chile. El seguimiento termina al romperlo, al cabo de 30 min o al faltar datos.',
    columns: ['Mínimo (Chile)', 'Origen', 'Referencia', 'Caída inicial', 'Caída adicional', 'Mínimo',
      'Rebote máx.', 'Tiempo al máximo', 'Vuelve a ≤0,2 %', 'Rompe mínimo', 'Seguimiento'],
    rows: [...episodes].reverse().map(e => [
      date(e.lowAt), e.cause === 'drop' ? 'Caída' : 'Ruptura previa', String(e.reference),
      percent(e.dropPct), percent(e.extraDropPct), String(e.low), percent(e.peakPct), seconds(e.peakSeconds),
      seconds(e.retestSeconds), seconds(e.breakSeconds),
      e.end === 'break' ? (e.ambiguousBreakBar ? 'Ruptura · orden incierto' : 'Ruptura') :
        e.end === 'horizon' ? '30 min' : e.end === 'confirmation-timeout' ? 'Sin confirmar en 30 min' :
          'Corte o hueco a ' + seconds(e.observedSeconds),
    ]),
  }, {
    title: 'Tiempo hasta cada objetivo y margen para tramos',
    note: 'Los objetivos parten del mínimo. El margen es la subida bruta restante hasta el máximo observado si el BUY se ejecutara exactamente al porcentaje indicado. ' +
      'Excluye comisiones, deslizamiento y venta. Puede incluir retrocesos intermedios. Se omiten los máximos de la vela del mínimo y de la ruptura porque se desconoce el orden. ' +
      'Un guion indica que no se observó el cruce. El intervalo desde el máximo hasta la ruptura solo aproxima el tiempo para rearmar una entrada.',
    columns: ['Mínimo (Chile)', '+0,5 %', '+1 %', '+2 %', '+3 %', 'Margen BUY 0,3 %',
      'Margen BUY 0,5 %', 'Margen BUY 0,7 %', 'Máximo → ruptura', 'Nuevo mínimo al romper'],
    rows: [...episodes].reverse().map(e => [date(e.lowAt), ...e.hits.map(hit => seconds(hit.seconds)),
      ...e.roomAfterTrailing.map(r => percent(r.remainingPct)), seconds(e.breakAfterPeakSeconds), String(e.breakPrice ?? '—')]),
  }, ...(repeated.length ? [{
    title: 'Siguiente compra · regreso al mínimo o ruptura',
    note: 'Se cuenta el primer regreso a la franja entre el mínimo y un 0,2 % por encima, después de rebotar un 0,5 %. ' +
      'Se mide el rebote desde el primer regreso hasta antes de romper el mínimo. Si lo rompe, se sigue el nuevo mínimo y se mide su recuperación por separado. ' +
      'La última columna permite comparar una pausa fija con el tiempo desde el máximo anterior hasta el rebote del 0,5 % tras la ruptura. La venta real podría ocurrir en otro instante.',
    columns: ['Mínimo (Chile)', 'Precio', 'Hasta regreso', 'Precio al volver', 'Rebote tras regreso',
      'Máximo → ruptura', 'Nuevo mínimo', 'Ruptura → mínimo', 'Nuevo rebote', 'Mínimo → +0,5 %', 'Máximo previo → +0,5 %'],
    rows: repeated.reverse(),
  }] : []), {
    title: 'Actividad de mercado',
    note: 'Solo se cuentan velas observadas. ' + (data.lastActiveBarAt === null ? 'Sin operaciones observadas.' :
      'Última vela de 15 s con operaciones a partir de ' + date(data.lastActiveBarAt) + ' (Chile).'),
    columns: ['Ventana', 'Velas', 'Sin operaciones', '% sin operaciones', 'Operaciones', 'Volumen ' + quote, 'Compra agresora'],
    rows: activity.map(row => [row.minutes + ' min', row.observed + '/' + row.expected, String(row.empty),
      percent(row.emptyPct), String(row.trades), trimNumber(row.quoteVolume), percent(row.takerBuyPct)]),
  }, {
    title: 'Comparación con BTC/USDT',
    note: 'Cambio entre apertura y cierre de las mismas velas completas de 1 min hasta ' +
      date(snapshot.series.short.toExclusive) + ' (Chile). La diferencia se expresa en puntos porcentuales.',
    columns: ['Ventana', snapshot.symbol, 'BTC/USDT', 'Diferencia (pp)'],
    rows: comparison.map(row => [row.minutes + ' min', formatSnapshotPct(row.pairPct),
      formatSnapshotPct(row.btcPct), row.differencePoints === null ? '—' : trimNumber(row.differencePoints)]),
  }];
  const book = inputs.book;
  if (book && liquidity) {
    tables.push({
      title: 'Libro de órdenes · spread ' + percent(liquidity.spreadPct),
      note: 'Lectura independiente del corte de velas, recibida el ' + date(book.observedAt) + ' (Chile). ' +
        'Mejor compra ' + liquidity.bid + ' y venta ' + liquidity.ask + '. Profundidad visible en ' + quote +
        ' para ' + book.bids.length + ' niveles compradores y ' + book.asks.length + ' vendedores, respectivamente ' +
        trimNumber(liquidity.bidDepthQuote) + ' y ' + trimNumber(liquidity.askDepthQuote) + '. ' +
        'El costo de comprar y revender la misma cantidad incluye spread y deslizamiento en este libro estático, sin comisiones. Un guion indica profundidad insuficiente.',
      columns: ['Monto ' + quote, 'Precio medio BUY', 'Deslizamiento BUY', 'Precio medio SELL', 'Deslizamiento SELL', 'Costo ida y vuelta'],
      rows: liquidity.sizes.map(s => [String(s.quoteAmount), String(s.buyAverage ?? '—'), percent(s.buySlippagePct),
        String(s.sellAverage ?? '—'), percent(s.sellSlippagePct), percent(s.roundTripCostPct)]),
    });
  }
  if (spreadHistory.length) tables.push({
    title: 'Spread de capturas anteriores',
    note: 'Hasta 95 observaciones guardadas de este par. Cada fila corresponde a una captura puntual.',
    columns: ['Recepción (Chile)', 'Spread'],
    rows: [...spreadHistory].reverse().map(row => [date(row.observedAt), percent(row.spreadPct)]),
  });
  return tables;
}

function buildMarkdown(snapshot: SnapshotV2, summary: SnapshotSummary, includeRows: boolean): string {
  const { symbol, baseAsset, quoteAsset } = snapshot;
  const lines: string[] = [
    `# ${mdText(baseAsset)}/${mdText(quoteAsset)} · Movimiento de mercado`,
    '',
    `Corte UTC ${utcIso(snapshot.asOf)} · Hora en Chile calculada por la aplicación: ${chileIso(snapshot.asOf)} (${chileIso(snapshot.asOf)} Chile)`,
    `Par ${mdText(baseAsset)}/${mdText(quoteAsset)} · Origen Binance Spot público · Versión 2`,
    `Catálogo ${utcIso(snapshot.catalogAt)} · Generado ${utcIso(snapshot.generatedAt)} · ` +
      `Reloj ${snapshot.clockSource === 'exchange' ? 'Binance' : 'hora local estimada'}`,
    lastClosedQuote(snapshot, summary),
    '',
    `Unidades: precios en ${mdText(quoteAsset)}; baseVolume y takerBuyBase en ${mdText(baseAsset)}; ` +
      `quoteVolume y takerBuyQuote en ${mdText(quoteAsset)}. El número de operaciones corresponde al mercado completo. ` +
      'Las velas de 15 s son agregadas y no contienen filas crudas de 1 s.',
  ];

  if (snapshot.warnings.length) {
    lines.push('', '## Avisos', '');
    for (const warning of snapshot.warnings) {
      const scope = warning.scale ? ` (${warning.scale})` : '';
      lines.push(`- ${mdText(warning.code)}${scope}: ${mdText(warning.message)}`);
    }
  }

  lines.push(
    '',
    '## Cobertura',
    '',
    `| Ventana | Estado | Velas | Cobertura | Inicio UTC | Fin UTC | Fin Chile |`,
    '|---|---|---:|---:|---|---|---|',
  );
  for (const key of SCALE_KEYS) {
    const scale = summary.series[key];
    const meta = SCALE_EXPORT_META[key];
    lines.push(`| ${meta.short} | ${statusLabel(scale)} | ${scale.observed} de ${scale.expected} | ` +
      `${trimNumber(scale.coverage * 100)} % | ${scale.firstAt === null ? '—' : utcIso(scale.firstAt)} | ` +
      `${scaleEnd(scale)} | ${scaleEndChile(scale)} |`);
  }

  lines.push(
    '',
    '## Resumen por ventana',
    '',
    '| Ventana | Cambio | Amplitud | Apertura | Cierre | Mínimo | Máximo | ' +
      `Volumen ${mdText(quoteAsset)} | Volumen ${mdText(baseAsset)} | Trades | Compra agresora | Peor caída |`,
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  );
  for (const key of SCALE_KEYS) {
    const scale = summary.series[key];
    const meta = SCALE_EXPORT_META[key];
    lines.push(`| ${meta.short} | ${formatSnapshotPct(scale.changePct)} | ${formatSnapshotPct(scale.amplitudePct)} | ` +
      `${scale.open ?? '—'} | ${scale.close ?? '—'} | ${scale.low ?? '—'} | ${scale.high ?? '—'} | ` +
      `${scale.quoteVolume ?? '—'} | ${scale.baseVolume ?? '—'} | ${scale.trades ?? '—'} | ` +
      `${formatSnapshotPct(scale.takerBuyPct)} | ${formatSnapshotPct(scale.worstDrawdownPct)} |`);
  }

  for (const table of insightTables(snapshot)) {
    lines.push('', '## ' + table.title, '', table.note, '');
    if (!table.rows.length) {
      lines.push('Sin episodios observados en las velas disponibles.');
      continue;
    }
    const row = (cells: string[]) => '| ' + cells.map(mdText).join(' | ') + ' |';
    const visible = includeRows ? table.rows : table.rows.slice(0, 10);
    lines.push(row(table.columns), row(table.columns.map(() => '---')), ...visible.map(row));
    if (visible.length < table.rows.length) lines.push('', 'Se muestran las 10 filas más recientes de ' + table.rows.length + '.');
  }
  lines.push('', '## Movimientos destacados', '');
  for (const key of SCALE_KEYS) {
    const scale = summary.series[key];
    const meta = SCALE_EXPORT_META[key];
    lines.push(`### ${meta.heading}`, '');
    if (scale.observed === 0 || scale.status === 'unavailable') {
      lines.push(`- ${statusLabel(scale)}: no hay velas observadas; cobertura ${scale.observed} de ${scale.expected}.`, '');
      continue;
    }
    if (!scale.complete) {
      lines.push(`- Ventana parcial: faltan ${missingBars(scale)} de ${scale.expected} velas. ` +
        `Solo se muestran extremos observados (mínimo ${scale.low ?? '—'}, máximo ${scale.high ?? '—'}) y cobertura; ` +
        'se omiten totales, retornos y récords de la ventana completa.',
        `- Cobertura parcial: ${scale.observed} de ${scale.expected} velas; faltan ${missingBars(scale)}.`, '');
      continue;
    }
    lines.push(
      moveLine('Mayor subida de cierre a cierre', scale.maxRise),
      moveLine('Mayor caída de cierre a cierre', scale.maxFall),
      `- Peor caída entre cierres desde el mayor cierre anterior: ${formatSnapshotPct(scale.worstDrawdownPct)}`,
    );
    if (key === 'micro') {
      for (const horizon of scale.microReturns) {
        const label = `${horizon.minutes} min (${horizon.steps} pasos contiguos)`;
        lines.push(
          moveLine(`${label} · mayor subida`, horizon.maxRise),
          moveLine(`${label} · mayor caída`, horizon.maxFall),
        );
      }
    }
    lines.push('');
  }

  if (includeRows) {
    lines.push('## Datos por ventana', '');
    const earlier = snapshot.insights?.inputs.earlierBars;
    if (earlier?.length) {
      lines.push('### Historial adicional de 15 s anterior a las últimas 4 h', '',
        '```csv', ...csvLines(snapshot, {...snapshot.series.micro, bars: earlier}), '```', '');
    }
    for (const key of SCALE_KEYS) {
      const meta = SCALE_EXPORT_META[key];
      const series = snapshot.series[key];
      const scale = summary.series[key];
      lines.push(`### ${meta.heading}`, '');
      if (!series.bars.length) {
        lines.push(`Sin velas observadas (cobertura 0 de ${series.expected}).`, '');
      } else if (!scale.complete) {
        lines.push(`Cobertura parcial: ${scale.observed} de ${scale.expected} velas; faltan ${missingBars(scale)}.`, '');
      }
      lines.push('```csv', ...csvLines(snapshot, series), '```', '');
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** Markdown completo con resumen, movimientos y todas las filas CSV por escala. */
export function snapshotMarkdown(snapshot: SnapshotV2): string {
  return buildMarkdown(snapshot, summarizeSnapshot(snapshot), true);
}

/** Resumen para copiar, sin bloques CSV largos ni filas de velas. */
export function snapshotSummaryText(snapshot: SnapshotV2): string {
  return buildMarkdown(snapshot, summarizeSnapshot(snapshot), false);
}
