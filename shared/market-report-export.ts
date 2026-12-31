import { chileLocal } from './schedule';
import type { MarketReport } from './market-report';
import type { DropStudy } from './market-analysis';

export const reportTime = (time: number) => chileLocal(new Date(time), true).replace('T', ' ');
export const studyName = (rule: DropStudy) => '−' + rule.threshold + ' % en ' +
  (rule.seconds < 60 ? rule.seconds + ' s' : rule.seconds / 60 + ' min');

export const REPORT_METHOD = [
  'Los bloques de 4 h son consecutivos y terminan en el corte. Cuatro de cinco mínimos descendentes con retorno negativo en 24 h indican presión bajista. Se usa la regla inversa para máximos ascendentes.',
  'El rango usa las 4 h previas a los últimos 15 min. Se cuentan cierres en los extremos del 15 % de la amplitud, rearmados al cruzar el centro. Un posible rango exige dos visitas por lado y un desplazamiento neto de hasta el 35 % de la amplitud. La tendencia tiene prioridad.',
  'Cada caída compara el mínimo de la vela con el mayor precio entre su apertura y los máximos de las velas anteriores dentro de la ventana. La señal se conoce al cierre. Se exige salir de la condición y dejar 30 min completos entre episodios de la misma regla. Las distintas reglas pueden detectar el mismo movimiento.',
  'Los recorridos se miden desde el cierre de señal hasta los extremos de los siguientes 30 min. Los casos sin 30 min completos quedan fuera de las medianas y ensayos.',
  'Ensayo por cierres. Durante 5 min se busca la primera recuperación desde el menor cierre observado desde la señal. Entrada en la apertura siguiente y salida al cierre tras 15 min. El resultado aplica el costo indicado a ambos lados. Los extremos son brutos. La simulación omite stops, tramos, profundidad y latencia de ejecución.',
  'Se registra por separado el primer nivel alcanzado dentro de los 15 min. Si ambos se tocan en una vela que abrió entre los niveles, el orden es ambiguo. Este recuento no altera la salida fija del ensayo.',
  'Los ensayos comparan escenarios históricos de la misma muestra. Para elegir una configuración hay que contrastarla en otras fechas y con el simulador del robot.',
];

function pct(value?: number | null) {
  return value == null ? '—' : Number(value.toFixed(3)) + ' %';
}

export function marketReportMarkdown(report: MarketReport): string {
  const { market, history } = report;
  const lines: string[] = [
    '# ' + report.symbol + ' · Informe de mercado v' + report.version, '',
    'Binance Spot · ' + reportTime(report.start) + ' a ' + reportTime(report.end) + ' (corte excluido, Chile).',
    'Generado el ' + reportTime(report.created) + ' · ' + report.minutes.length + ' velas de 1 min' +
      (report.seconds ? ' y ' + report.seconds.length + ' velas de 1 s de la última hora.' : '.'),
    'Historial elegido · ' + report.environment + ' · Costo estimado por lado ' + pct(report.costPerSide) +
      ' · Recorrido bruto de equilibrio ' + pct(market.breakEvenPct), '',
    ...report.warnings.map(w => '> ' + w), '',
    '## ' + market.state, '', market.note, '',
    '## Ventanas de mercado', '',
    '| Horas | Apertura | Mínimo | Máximo | Cierre | Retorno | Amplitud | Caída máx. por cierres | Mediana cambio abs. 1 min | Volumen USDT | Compra agresora | BTC |',
    '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  function row(...values: (number | string | null | undefined)[]) {
    lines.push('| ' + values.map(v => v ?? '—').join(' | ') + ' |');
  }
  function jsonRows(title: string, data: unknown[]) {
    if (!data.length) return;
    lines.push('', '### ' + title, '', '```jsonl');
    for (const item of data) lines.push(JSON.stringify(item));
    lines.push('```');
  }
  for (const w of market.windows) {
    row(w.hours, w.open, w.low, w.high, w.close, pct(w.returnPct), pct(w.widthPct), pct(w.drawdownPct),
      pct(w.medianMovePct), w.volumeUsdt, pct(w.takerBuyPct), pct(w.btcReturnPct));
  }
  lines.push('', '## Últimas 24 horas por bloques de 4 h', '',
    '| Desde · Chile | Mínimo | Máximo | Cierre | Retorno |', '|---|---:|---:|---:|---:|');
  for (const w of market.blocks) row(reportTime(w.start), w.low, w.high, w.close, pct(w.returnPct));
  const band = market.channel;
  if (band) lines.push('', 'Piso ' + band.low + ' · Techo ' + band.high + '. Visitas al piso y techo ' + band.floors + ' y ' + band.ceilings +
    '. Cierres por debajo y por encima en los últimos 15 min ' + band.below + ' y ' + band.above + '. Posición final ' + pct(band.positionPct) + '.');
  lines.push('', '## Caídas y recuperaciones', '',
    '| Regla | Casos | Completos | Alcanzaron +1 % | Mediana al máximo | Mediana al mínimo |',
    '|---|---:|---:|---:|---:|---:|');
  for (const d of report.drops) row(studyName(d), d.events.length, d.complete, d.recoveredOnePct, pct(d.medianBestPct), pct(d.medianWorstPct));
  lines.push('', '## Ensayos de rebote a 15 min', '',
    '| Regla | Rebote | Entradas | Positivas | Mediana neta | Mediana al máximo | Mediana al mínimo |',
    '|---|---:|---:|---:|---:|---:|---:|');
  for (const d of report.drops) {
    for (const t of d.trials) row(studyName(d), pct(t.rebound), t.count, t.positive, pct(t.medianNetPct), pct(t.medianBestPct), pct(t.medianWorstPct));
  }
  lines.push('', '## Primer nivel alcanzado en 15 min', '',
    'Objetivo +' + pct(report.targetPct) + ' y stop −' + pct(report.stopPct) + ' desde la entrada, antes de costos.', '',
    '| Regla | Rebote | Entradas | Objetivo primero | Stop primero | Ambiguos | Sin tocar ninguno |',
    '|---|---:|---:|---:|---:|---:|---:|');
  for (const d of report.drops) {
    for (const t of d.trials) row(studyName(d), pct(t.rebound), t.count, t.targetFirst, t.stopFirst, t.ambiguous, t.neither);
  }
  if (history) {
    const { total, quickReentries } = history;
    lines.push('', '## Cierres de robots · ' + report.environment, '',
      'Cierres con resultado ' + total.completed + ' · Ganadores ' + total.wins + ' · Perdedores ' + total.losing +
      ' · Neutros ' + total.flat + ' · Neto ' + total.net.toFixed(5) + ' USDT.',
      'Sin resultado ' + total.missing + ' · Comisiones sin verificar ' + total.unverifiedFees + ' · Mayor racha de pérdidas ' + history.longestLossStreak +
      ' · Cierres con protección sin aplicar un tramo ' + history.withoutTier + ' · Límites de pérdida alcanzados ' + history.lossStops + '.',
      'Recompras del mismo robot antes de 5 min desde su venta anterior dentro de la muestra · ' + quickReentries.completed +
      ' con resultado · ' + quickReentries.net.toFixed(5) + ' USDT netos.',
      'Se incluyen ventas cerradas de robots en el período. Las sesiones y configuraciones se numeran dentro del informe. Los costos del ensayo se aplican solo a las entradas hipotéticas.',
      'En context15m se compara la compra con el máximo y mínimo de los 15 minutos completos anteriores y los extremos de los 15 minutos completos posteriores al cierre con la venta. Se omiten ventanas incompletas.');
    if (history.configurations.length) {
      lines.push('', '### Resultados por configuración de entrada y salida', '',
        '| Config. | Con resultado | Ganadores | Perdedores | Neutros | Sin resultado | Neto USDT |',
        '|---|---:|---:|---:|---:|---:|---:|');
      history.byConfiguration.forEach((summary, index) => row(index + 1, summary.completed, summary.wins,
        summary.losing, summary.flat, summary.missing, summary.completed ? summary.net.toFixed(5) : '—'));
    }
  }
  lines.push('', '## Cómo interpretar los datos', '', ...REPORT_METHOD.map(line => '- ' + line),
    '', '## Datos para revisar el caso', '',
    'Los tiempos numéricos son milisegundos Unix. Las observaciones de cada señal corresponden a 1, 5, 15 y 30 min. Una observación nula indica un horizonte aún incompleto.');
  if (history) {
    jsonRows('Configuraciones registradas', history.configurations.map((c, index) => ({config: index + 1, ...c})));
    jsonRows('Operaciones cerradas', history.trades);
  }
  for (const d of report.drops) jsonRows(studyName(d), d.events);
  return lines.join('\n') + '\n';
}
