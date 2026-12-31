import type { RobotPreset } from '../shared/types';
import Decimal from 'decimal.js';
import type { ActivationProposal, ActivationSelection } from '../shared/activations';
import { chileScheduleLabel } from '../shared/schedule';
import { api } from './api';
import { currentProfileScope } from './profile-scope';
import { strategyLabels } from '../shared/strategies/config';
import { environmentName } from './ui-common';

export type ConfirmationRow = Pick<RobotPreset, 'config' | 'environment' | 'afterSalePositionId' | 'afterSaleExternal'> & { id?: string };

export interface ExecutionReviewRow {
  key: string;
  symbol: string;
  environmentLabel: string;
  amountLabel: string;
  startLabel: string;
  repeatLabel?: string;
  fallbackLabel?: string;
  exitLabel: string;
}

export interface ExecutionReview {
  realCount: number;
  total: number;
  fixedTotal: string;
  percentCount: number;
  header: string;
  summary: string;
  deadlineLabel?: string;
  accountLabel?: string;
  rows: ExecutionReviewRow[];
}

function formatInstantChile(iso: string): string {
  const instant = new Date(iso);
  if (!Number.isFinite(instant.getTime())) return iso;
  const day = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'short', year: 'numeric' }).format(instant).replace(/\./g, '');
  const time = new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(instant);
  return `${day} · ${time} Chile`;
}

function scheduleLabel(value: string): string {
  try { return chileScheduleLabel(value); } catch { return `${value} Chile`; }
}

export function buildExecutionReview(
  rows: readonly ConfirmationRow[],
  options: { retry?: boolean; afterSale?: boolean; proposal?: ActivationProposal } = {},
): ExecutionReview {
  const { retry = false, afterSale = false, proposal } = options;
  const real = rows.filter(row => row.environment === 'real');
  const strategies=proposal?.rows.filter(row=>row.strategy)??[];
  if(strategies.length){
    return {realCount:real.length,total:rows.length,fixedTotal:String(strategies[0].config.capital),percentCount:0,
      header:'Revisar activación de estrategia',summary:'La solicitud se registra en cola y queda sujeta a la vigencia de la señal.',
      accountLabel:proposal?.account? `Cuenta ${proposal.account}`:undefined,
      deadlineLabel:`Señal vigente hasta ${formatInstantChile(new Date(strategies[0].strategy!.expiresAt).toISOString())}`,
      rows:strategies.map(row=>{
        const {rule,family}=row.strategy!;
        return {key:row.id,symbol:row.config.symbol,environmentLabel:environmentName[row.environment],
          amountLabel:`${row.config.capital} USDT${row.strategy!.quantity?' · Cantidad estimada '+row.strategy!.quantity:''}`,startLabel:`${strategyLabels[family]} · ${rule.kind==='range'?
            `Piso ${rule.floor}, techo ${rule.ceiling}, zona hasta ${rule.zoneTop}`:`Mínimo ${rule.low}, referencia ${rule.reference}`}`,
          exitLabel:`Trailing BUY ${row.config.entryTrailingPercent} % · Stop inicial ${row.config.exitPercent} % · Venta 100 % · ${row.config.stopProtection?.name??'Tramos'}`};
      })};
  }
  const fixed = real.filter(row => row.config.capitalMode === 'amount');
  const total = fixed.reduce((sum, row) => sum.plus(row.config.capital), new Decimal(0));
  const proposalReal = proposal?.rows.filter(row => row.environment === 'real') ?? [];
  const reviewRows: ExecutionReviewRow[] = real.map((row, index) => {
    const c = row.config;
    const actual = (row.id ? proposalReal.find(candidate => candidate.id === row.id) : undefined) ?? proposalReal[index];
    const startLabel = actual?.linkedSaleAlreadyCompleted
      ? 'La compra vinculada ya se vendió. El robot iniciará ahora.'
      : retry
        ? 'Reintentar ahora'
        : afterSale || actual?.effectiveStart === 'afterSale' || row.afterSalePositionId || row.afterSaleExternal
          ? 'Al confirmar la venta completa'
          : c.scheduledLocal
            ? scheduleLabel(c.scheduledLocal)
            : 'Ahora';
    return {
      key: row.id ?? `${c.symbol}-${index}`,
      symbol: c.symbol,
      environmentLabel: 'Binance Real',
      amountLabel: c.capital + (c.capitalMode === 'amount' ? ' USDT' : ' %'),
      startLabel,
      repeatLabel: c.loop ? (c.loopMaxBuys ? `${c.loopMaxBuys} compras como máximo` : 'Repetición sin límite de compras') : undefined,
      fallbackLabel: c.capitalFallbackPercent ? `Respaldo ${c.capitalFallbackPercent} %` : undefined,
      exitLabel: `${c.exitMode === 'stop' ? 'Stop Loss' : 'Trailing SELL'} ${c.exitPercent} % · Venta ${c.sellPercent} %`,
    };
  });
  const percentCount = real.length - fixed.length;
  const summaryParts = [
    fixed.length ? `${total.toFixed()} USDT fijos por ronda` : null,
    percentCount === 1 ? '1 entrada porcentual calculada al ejecutar' : percentCount > 1 ? `${percentCount} entradas porcentuales calculadas al ejecutar` : null,
  ].filter(Boolean);
  return {
    realCount: real.length,
    total: rows.length,
    fixedTotal: total.toFixed(),
    percentCount,
    header: `${real.length} de ${rows.length} robots usarán dinero real`,
    summary: summaryParts.join(' + '),
    deadlineLabel: proposal?.startDeadlineAt
      ? `Hora máxima de inicio · ${formatInstantChile(proposal.startDeadlineAt)}`
      : proposal?.maxStartTime
        ? `Hora máxima de inicio · ${proposal.maxStartTime} Chile`
        : undefined,
    accountLabel: proposal?.account ? `Cuenta ${proposal.account}` : undefined,
    rows: reviewRows,
  };
}

// --- Diálogo de revisión: una sola resolución, sin host = falso (fail-closed). ---
let pendingReview: Promise<boolean> | undefined;
let pendingResolve: ((value: boolean) => void) | undefined;
let reviewHostMounted = false;
let reviewScopeAtOpen = '';
let reviewingStrategy = false;

export function registerExecutionReviewHost(mounted: boolean) {
  reviewHostMounted = mounted;
  if (!mounted) settleExecutionReview(false);
}

export function settleExecutionReview(value: boolean) {
  const resolve = pendingResolve;
  pendingResolve = undefined;
  pendingReview = undefined;
  reviewingStrategy = false;
  resolve?.(value);
}

export async function confirmExecution(rows: ConfirmationRow[], retry = false, afterSale = false, proposal?: ActivationProposal): Promise<boolean> {
  const real = rows.filter(row => row.environment === 'real');
  const strategy=!!proposal?.rows.some(row=>row.strategy);
  if (!real.length&&!strategy) return true;
  if (pendingReview) return strategy||reviewingStrategy?false:pendingReview;
  if (!reviewHostMounted || typeof window === 'undefined') return false;
  const review = buildExecutionReview(rows, { retry, afterSale, proposal });
  reviewScopeAtOpen = currentProfileScope();
  reviewingStrategy = strategy;
  pendingReview = new Promise<boolean>(resolve => {
    pendingResolve = (value) => {
      pendingResolve = undefined;
      pendingReview = undefined;
      reviewingStrategy = false;
      resolve(value && currentProfileScope() === reviewScopeAtOpen);
    };
  });
  window.dispatchEvent(new CustomEvent('spot-execution-review', { detail: review }));
  return pendingReview;
}

export async function prepareAndConfirmActivation(selection: ActivationSelection): Promise<string | null | undefined> {
  if (!Object.keys(selection.confirmedReal ?? {}).length&&!selection.strategyReviewId) return undefined;
  const proposal = await api<ActivationProposal>('/activations/prepare', selection);
  const rows = proposal?.rows;
  if (!proposal?.id || !Array.isArray(rows) || rows.length !== selection.ids.length ||
    selection.ids.some(id => !rows.some(row => row.id === id)) ||
    (selection.strategyReviewId && rows.some(row=>!row.strategy||row.strategy.expiresAt<=Date.now())) ||
    Object.entries(selection.confirmedReal ?? {}).some(([id, version]) =>
      !rows.some(row => row.id === id && row.environment === 'real' && row.updatedAt === version && !!row.config))) {
    throw new Error('No se pudo comprobar la propuesta de activación.');
  }
  const approved = await confirmExecution(rows, selection.retryNow, false, proposal);
  return approved ? proposal.id : null;
}
