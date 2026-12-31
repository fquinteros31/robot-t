import { useMemo, useState, type ReactNode } from 'react';
import { HOUR, MINUTE, type MarketBar, type MarketWindow } from '../shared/market-analysis';
import type { MarketReport } from '../shared/market-report';
import { REPORT_METHOD, reportTime, studyName } from '../shared/market-report-export';
import { displayExactPrice as price, displayNumber } from './format-number';
import { Alert, environmentName } from './ui-common';

const pct = (n?: number | null) => n == null ? '—' : displayNumber(n, 2, 3) + ' %';
const net = (n: number) => displayNumber(n, 2, 4) + ' USDT';
const tone = (n: number) => n > 0 ? 'positive' : n < 0 ? 'negative' : undefined;
const short = (time: number) => reportTime(time).slice(5, 16);

function Table({label, columns, children}: { label: string; columns: string[]; children: ReactNode }) {
  return <div className="mr-scroll" role="region" aria-label={label} tabIndex={0}>
    <table aria-label={label}>
      <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

function Measurements({windows, blocks = false}: {windows: MarketWindow[]; blocks?: boolean}) {
  return <Table label={blocks ? 'Bloques de cuatro horas' : 'Ventanas de mercado'} columns={[
    blocks ? 'Inicio Chile' : 'Ventana', 'Mínimo', 'Máximo', 'Cierre', 'Retorno', 'Amplitud', 'Caída máx.', 'Volumen USDT', 'Compra agresora', 'BTC',
  ]}>
    {windows.map(w => <tr key={w.start}>
      <th scope="row">{blocks ? short(w.start) : w.hours + ' h'}</th>
      <td>{price(w.low)}</td><td>{price(w.high)}</td><td>{price(w.close)}</td>
      <td className={tone(w.returnPct)}>{pct(w.returnPct)}</td><td>{pct(w.widthPct)}</td><td>{pct(w.drawdownPct)}</td>
      <td>{displayNumber(w.volumeUsdt ?? undefined, 0, 0)}</td><td>{pct(w.takerBuyPct)}</td><td>{pct(w.btcReturnPct)}</td>
    </tr>)}
  </Table>;
}

function PriceChart({rows, step}: {rows: MarketBar[]; step: number}) {
  const [index, setIndex] = useState(rows.length - 1);
  const { low, high, points } = useMemo(() => {
    const closes = rows.map(bar => bar.close);
    const low = Math.min(...closes), high = Math.max(...closes);
    const points = closes.map((value, i) => {
      const x = 1000 * i / (rows.length - 1);
      const y = high === low ? 80 : 154 - 148 * (value - low) / (high - low);
      return x.toFixed(2) + ',' + y.toFixed(2);
    }).join(' ');
    return {low, high, points};
  }, [rows]);
  const active = rows[index];
  const cursor = index * 1000 / (rows.length - 1);
  const description = reportTime(active.time) + ' · Apertura ' + price(active.open) + ' · Máximo ' + price(active.high) +
    ' · Mínimo ' + price(active.low) + ' · Cierre ' + price(active.close);
  return <figure className="mr-chart">
    <figcaption>{description}</figcaption>
    <div className="mr-plot">
      <svg viewBox="0 0 1000 160" preserveAspectRatio="none" role="img" aria-label={'Cierres desde ' + reportTime(rows[0].time) + ' · entre ' + price(low) + ' y ' + price(high)}
        onPointerMove={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
          setIndex(Math.round(fraction * (rows.length - 1)));
        }}>
        <polygon points={'0,160 ' + points + ' 1000,160'} fill="var(--accent)" opacity="0.08"/>
        <polyline points={points} stroke="var(--accent)" strokeWidth="1.75" vectorEffect="non-scaling-stroke" fill="none"/>
        <line x1={cursor} x2={cursor} y1={0} y2={160} stroke="var(--muted)" strokeDasharray="4 4"/>
      </svg>
      <div><span>{price(high)}</span><span>{price(low)}</span></div>
    </div>
    <input type="range" aria-label="Consultar vela del gráfico" aria-valuetext={description}
      min={0} max={rows.length - 1} value={index} onChange={e => setIndex(Number(e.target.value))}/>
    <div className="mr-axis"><span>{short(rows[0].time)}</span><span>{short(rows[rows.length - 1].time + step)}</span></div>
  </figure>;
}

function MarketOverview({report}: {report: MarketReport}) {
  const {market, seconds, minutes} = report;
  const [zoom, setZoom] = useState(0);
  const timeline = useMemo(() => {
    if (zoom === -1 && seconds) return seconds;
    return zoom ? minutes.slice(-zoom * HOUR / MINUTE) : minutes;
  }, [zoom, minutes, seconds]);
  const channel = market.channel;
  return <>
    <section className="mr-panel">
      <div className="mr-heading">
        <h3>{market.state}</h3>
        <label className="mr-chart-range">Cierres
          <select value={zoom} onChange={event => setZoom(Number(event.target.value))}>
            <option value={0}>Período completo</option>
            {report.days > 1 && <option value={24}>Últimas 24 h</option>}
            <option value={12}>Últimas 12 h</option><option value={4}>Últimas 4 h</option>
            {seconds && <option value={-1}>Última hora · 1 s</option>}
          </select>
        </label>
      </div>
      <p>{market.note}</p>
      <PriceChart key={zoom} rows={timeline} step={zoom === -1 ? 1000 : MINUTE}/>
      {channel && <div className="mr-stats">
        <div><small>Piso previo · 4 h</small><strong>{price(channel.low)}</strong><small>{channel.floors} visitas</small></div>
        <div><small>Techo previo · 4 h</small><strong>{price(channel.high)}</strong><small>{channel.ceilings} visitas</small></div>
        <div><small>Cierres fuera · 15 min</small><strong>{channel.below} abajo · {channel.above} arriba</strong></div>
        <div><small>Recorrido para cubrir costos</small><strong>{pct(market.breakEvenPct)}</strong><small>{pct(report.costPerSide)} por lado</small></div>
      </div>}
    </section>
    <section className="mr-panel">
      <h3>Movimiento por período</h3>
      <Measurements windows={market.windows}/>
      <p className="hint">Caída máxima desde el mayor cierre anterior o la apertura inicial. La compra agresora es la proporción del volumen USDT iniciado por compradores. BTC cubre hasta 24 h.</p>
      <details>
        <summary>Bloques de 4 h · {market.lowerLows} mínimos descendentes y {market.higherHighs} máximos ascendentes en {market.blocks.length - 1} comparaciones</summary>
        <Measurements windows={market.blocks} blocks/>
      </details>
    </section>
  </>;
}

function DropCases({report}: {report: MarketReport}) {
  const [rule, setRule] = useState(() => Math.max(0, report.drops.findIndex(d => d.complete > 0)));
  const selected = report.drops[rule];
  return <section className="mr-panel">
    <h3>Caídas y recuperaciones</h3>
    <p>Recorrido desde el cierre que detectó la caída durante los siguientes 30 minutos. Cada regla se analiza por separado.</p>
    <Table label="Caídas por duración" columns={['Caída mínima', 'Período', 'Eventos', 'Completos', 'Alcanzaron +1 %', 'Mediana al máximo', 'Mediana al mínimo']}>
      {report.drops.map((d, i) => <tr key={d.seconds} className={rule === i ? 'mr-selected' : ''}>
        <th scope="row"><button type="button" className="mr-link" aria-pressed={rule === i} onClick={() => setRule(i)}>{studyName(d)}</button></th>
        <td>{d.step === 1000 ? 'Última hora' : report.days * 24 + ' h'}</td>
        <td>{d.events.length}</td><td>{d.complete}</td><td>{d.complete ? d.recoveredOnePct + ' de ' + d.complete : '—'}</td>
        <td>{pct(d.medianBestPct)}</td><td>{pct(d.medianWorstPct)}</td>
      </tr>)}
    </Table>
    <h4>Ensayos de rebote · {studyName(selected)}</h4>
    {!selected.complete ? <p className="hint">Faltan episodios con 30 minutos de seguimiento para comparar entradas con esta regla.</p> : <>
      <p>Se espera hasta 5 min por el rebote desde el menor cierre. Se estima una compra en la apertura siguiente y una venta 15 min después, con {pct(report.costPerSide)} de costo por lado.</p>
      <Table label="Ensayos de recuperación" columns={['Rebote', 'Entradas', 'Positivas', 'Mediana neta', 'Mediana al máximo', 'Mediana al mínimo']}>
        {selected.trials.map(t => <tr key={t.rebound}>
          <th scope="row">{pct(t.rebound)}</th><td>{t.count} de {selected.complete}</td><td>{t.count ? t.positive : '—'}</td>
          <td className={tone(t.medianNetPct ?? 0)}>{pct(t.medianNetPct)}</td><td>{pct(t.medianBestPct)}</td><td>{pct(t.medianWorstPct)}</td>
        </tr>)}
      </Table>
      <h4>Primer nivel alcanzado en esos 15 min</h4>
      <p>Objetivo +{pct(report.targetPct)} y stop −{pct(report.stopPct)} desde la entrada, antes de costos. Si ambos se tocan en la misma vela y se desconoce el orden, el caso queda como ambiguo.</p>
      <Table label="Primer nivel alcanzado" columns={['Rebote', 'Entradas', 'Objetivo primero', 'Stop primero', 'Ambiguos', 'Sin tocar ninguno']}>
        {selected.trials.map(t => <tr key={t.rebound}>
          <th scope="row">{pct(t.rebound)}</th><td>{t.count}</td><td>{t.targetFirst}</td>
          <td>{t.stopFirst}</td><td>{t.ambiguous}</td><td>{t.neither}</td>
        </tr>)}
      </Table>
      <p className="hint">El resultado neto de la tabla anterior se calcula siempre al cierre de los 15 min, incluso si se tocó un nivel antes. Para simular stops y tramos, usa Probar robot.</p>
    </>}
    {!!selected.events.length && <details>
      <summary>Ver los {selected.events.length} eventos de esta regla</summary>
      <Table label="Eventos de caída" columns={['Señal Chile', 'Caída', 'Mínimo', 'Cierre de señal', 'Rebote al cierre', 'A 1 min', 'A 5 min', 'A 15 min', 'A 30 min']}>
        {selected.events.map(event => <tr key={event.time}>
          <th scope="row">{reportTime(event.time)}</th><td>{pct(event.dropPct)}</td><td>{price(event.low)}</td><td>{price(event.close)}</td>
          <td>{pct(event.recoveredAtClosePct)}</td>
          {event.observations.map((o, i) => <td key={i}>{pct(o?.closePct)}</td>)}
        </tr>)}
      </Table>
    </details>}
  </section>;
}

function RobotHistory({report}: {report: MarketReport}) {
  const { history, environment } = report;
  if (!history || environment === 'market') return null;
  const {total, quickReentries, trades} = history;
  return <section className="mr-panel">
    <h3>Cierres de robots · {environmentName[environment]}</h3>
    {!trades.length ? <p>Sin ventas cerradas de robots para esta moneda en el período.</p> : <>
      <div className="mr-stats">
        <div><small>Resultado registrado</small><strong className={tone(total.net)}>{total.completed ? net(total.net) : '—'}</strong><small>{total.completed} cierres con resultado</small></div>
        <div><small>Ganadores / perdedores</small><strong>{total.wins} / {total.losing}</strong><small>{total.flat} neutros</small></div>
        <div><small>Mayor racha de pérdidas</small><strong>{history.longestLossStreak}</strong><small>{history.lossStops} límites de pérdida alcanzados</small></div>
        <div><small>Recompras antes de 5 min</small><strong>{quickReentries.completed ? net(quickReentries.net) : '—'}</strong><small>{quickReentries.completed} cierres del mismo robot tras recomprar</small></div>
      </div>
      <p className="hint">{history.withoutTier} cierres con perfil de protección sin aplicar tramos · {total.missing} sin resultado · {total.unverifiedFees} con comisiones sin verificar.</p>
      <details>
        <summary>Resultados por configuración de entrada y salida</summary>
        <Table label="Resultados por configuración" columns={['Config.', 'BUY base', 'Salida base', 'Con resultado', 'Ganadores', 'Perdedores', 'Neutros', 'Neto USDT']}>
          {history.byConfiguration.map((summary, index) => {
            const config = history.configurations[index];
            return <tr key={index}>
              <th scope="row">{index + 1}</th><td>{pct(config.entryTrailingPercent)}</td>
              <td>{config.exitMode === 'stop' ? 'Stop' : 'Trailing'} {pct(config.exitPercent)}</td>
              <td>{summary.completed}</td><td>{summary.wins}</td><td>{summary.losing}</td><td>{summary.flat}</td>
              <td className={tone(summary.net)}>{summary.completed ? displayNumber(summary.net, 2, 4) : '—'}</td>
            </tr>;
          })}
        </Table>
        <p className="hint">Se agrupan los parámetros de entrada, salida y repetición, independientemente del capital. La estrategia usada en una operación puede cambiar los valores base.</p>
      </details>
      <details>
        <summary>Revisar las últimas operaciones y sus parámetros</summary>
        <Table label="Últimos 50 cierres" columns={['Venta Chile', 'Sesión', 'Config.', 'BUY', 'Salida', 'Compra', 'Venta', 'Recompra', 'Tramo', 'Neto USDT', 'Compra vs. máximo previo', 'Compra vs. mínimo previo', 'Máximo tras venta', 'Mínimo tras venta']}>
          {trades.slice(-50).reverse().map((t, i) => <tr key={i}>
            <th scope="row">{reportTime(t.exitTime)}</th><td>{t.session}</td><td>{t.config}</td><td>{pct(t.trailingBuyPct)}</td>
            <td>{t.exitMode === 'stop' ? 'Stop' : 'Trailing'} {pct(t.exitPct)}</td><td>{price(t.buy)}</td><td>{price(t.sell)}</td>
            <td>{t.gapSeconds == null ? '—' : t.gapSeconds + ' s'}</td><td>{t.appliedTier ?? '—'}</td>
            <td className={tone(Number(t.netUsdt))}>{displayNumber(t.netUsdt, 2, 4)}</td>
            <td>{pct(t.context15m?.buyVsPreviousHighPct)}</td><td>{pct(t.context15m?.buyVsPreviousLowPct)}</td>
            <td>{pct(t.context15m?.afterSaleHighPct)}</td><td>{pct(t.context15m?.afterSaleLowPct)}</td>
          </tr>)}
        </Table>
        <p className="hint">Las últimas cuatro columnas comparan la compra con los 15 minutos completos anteriores y el recorrido de los 15 minutos completos posteriores al cierre con el precio de venta. El informe descargable contiene todas las configuraciones y cierres incluidos.</p>
      </details>
    </>}
  </section>;
}

export function MarketReportView({report}: {report: MarketReport}) {
  return <>
    {report.warnings.map(message => <Alert key={message}>{message}</Alert>)}
    <MarketOverview report={report}/>
    <DropCases report={report}/>
    <RobotHistory report={report}/>
    <details className="mr-panel">
      <summary>Método de cálculo · versión {report.version}</summary>
      {REPORT_METHOD.map(line => <p key={line}>{line}</p>)}
    </details>
  </>;
}
