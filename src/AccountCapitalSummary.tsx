import Decimal from 'decimal.js';
import type { Dashboard } from '../shared/types';
import { date, fmt, money } from './ui-common';

export interface AccountCapitalView {
  available?: string;
  locked?: string;
  reserved?: string;
  invested?: string;
  assigned?: string;
  difference?: string;
  balanceLabel: string;
  differenceNote: string;
}

/**
 * Única derivación de importes para Mi cuenta y Robots. `difference` es solo
 * saldo libre − capital asignado (comparación informativa): nunca descuenta
 * otra vez la reserva del motor ni lo invertido, que se solapan con el asignado.
 * Indefinido se conserva como desconocido, nunca como cero.
 */
export function accountCapitalView(dashboard: Dashboard | undefined, assigned: string | undefined, switching = false): AccountCapitalView {
  const available = !switching && dashboard?.available !== undefined ? dashboard.available : undefined;
  const difference = available !== undefined && assigned !== undefined
    ? new Decimal(available).sub(assigned).toFixed()
    : undefined;
  const balanceLabel = switching
    ? 'Cambiando cuenta…'
    : dashboard?.balanceError
      ? `Saldo sin actualizar${dashboard.balanceUpdatedAt ? ` · Última lectura: ${date(dashboard.balanceUpdatedAt)}` : ''}. ${dashboard.balanceError}`
      : dashboard?.balanceUpdatedAt
        ? `Última lectura: ${date(dashboard.balanceUpdatedAt)}`
        : 'Consultando saldo USDT…';
  return {
    available,
    locked: !switching ? dashboard?.usdtLocked : undefined,
    reserved: !switching ? dashboard?.reserved : undefined,
    invested: !switching ? dashboard?.invested : undefined,
    assigned: switching ? undefined : assigned,
    difference,
    balanceLabel,
    differenceNote: dashboard?.balanceError && difference !== undefined ? 'Calculada con el saldo anterior' : '',
  };
}

export function AccountCapitalSummary({ dashboard, assigned, variant, switching = false }: {
  dashboard?: Dashboard;
  assigned?: string;
  variant: 'full' | 'compact';
  switching?: boolean;
}) {
  const view = accountCapitalView(dashboard, assigned, switching);
  if (variant === 'compact') {
    return <section className="robots-usdt-balance" aria-label="Saldo USDT disponible">
      <div className="robots-usdt-label"><span>USDT disponibles</span></div>
      <strong>{switching ? '—' : money(view.available)}</strong>
      <div className="robots-capital-summary robots-active-capital"><span>Total en robots activos</span><strong>{money(view.assigned)}</strong><small>Monto asignado a robots de esta cuenta, incluidos los programados</small></div>
      <div className="robots-capital-summary robots-capital-difference"><span>Diferencia</span><strong className={view.difference !== undefined && new Decimal(view.difference).isNegative() ? 'negative' : ''}>{money(view.difference)}</strong><small>{view.difference === undefined ? 'Esperando saldo disponible' : 'Saldo libre menos capital asignado (comparación informativa)'}{view.differenceNote ? ` · ${view.differenceNote}` : ''}</small></div>
      <small className={dashboard?.balanceError ? 'robots-usdt-warning' : ''}>{view.balanceLabel} · Reservado localmente {money(view.reserved)} · Bloqueado {money(view.locked)}</small>
    </section>;
  }
  return <section className="capital-panel">
    <div className="balance-main"><div className="label">USDT disponibles</div>
      <div className="big-balance">{switching ? '—' : fmt(view.available)} <span>USDT</span></div>
      <span className="balance-caption">{dashboard?.environment === 'demo' ? 'Capital ficticio para pruebas' : 'Saldo libre informado por Binance'}</span></div>
    <div className="capital-grid">
      <div><span>Saldo libre</span><strong>{money(view.available)}</strong><small>{dashboard?.environment === 'demo' ? 'Ficticio, en esta cuenta de prueba' : 'Disponible para nuevas compras'}</small></div>
      <div><span>Bloqueado en Binance</span><strong>{money(view.locked)}</strong><small>En órdenes abiertas del exchange</small></div>
      <div><span>Reservado localmente</span><strong>{money(view.reserved)}</strong><small>Estimación restante del motor para completar entradas aún no compradas; puede superar el saldo libre</small></div>
      <div><span>Invertido en posiciones abiertas</span><strong>{money(view.invested)}</strong><small>Costo restante, incluye posiciones sin precio</small></div>
      <div><span>Capital asignado a robots</span><strong>{money(view.assigned)}</strong><small>Suma del capital reservado de los robots activos de esta cuenta, incluidos los programados</small></div>
      <div className="available"><span>Diferencia</span><strong>{money(view.difference)}</strong><small>Comparación informativa: saldo libre − capital asignado. No es una deuda ni descuenta otra vez la reserva ni lo invertido.{view.differenceNote ? ` ${view.differenceNote}.` : ''}</small></div>
    </div>
    <details><summary>Cómo se calcula</summary>
      <p className="hint">El saldo libre (`available`) es el USDT libre de la cuenta mostrada. La reserva local es la estimación restante del motor para completar las entradas aún no compradas. El capital asignado suma el `capitalReserved` de los robots activos de esta cuenta. Esas partidas se solapan: no deben sumarse entre sí. La diferencia solo compara saldo libre contra asignado para orientar; Binance rechazará las compras posteriores sin saldo.</p>
    </details>
    <small>{view.balanceLabel}</small>
    <div className="capital-footnote">Puedes activar configuraciones por un total mayor al saldo. Las primeras compras confirmadas usan el dinero; Binance cancelará las posteriores si ya no queda saldo suficiente.</div>
  </section>;
}
