import type { Environment } from '../types';
import type { StrategyId, SignalDecision } from './types';
import { advance, type WatchEvent, type WatchPolicy, type WatchState } from './watch';

export interface StrategyAuthorization {
  reviewId: string;
  presetId: string;
  revision: number;
  environment: Environment;
  ledgerScope: string;
  configDigest: string;
  marketDigest: string;
  evidenceId: string;
  quantity?:string;
  decision: SignalDecision;
  approvedAt: number;
  expiresAt: number;
}

export interface StrategyExecution {
  authorization: StrategyAuthorization;
  sessionId: string;
  armedAt: number;
  armedMarketAt?:number;
  watch: WatchState;
  lastPriceAt?: number;
  lastProcessedBarAt?: number;
  cancelRequestedAt?: number;
  lastCancelAttemptAt?: number;
  lastReason?: string;
}

export const STRATEGY_DISABLED = 'La activación de esta familia está deshabilitada hasta validar la ejecución y la recuperación.';

export function transitionStrategy(previous: StrategyExecution, event: WatchEvent, policy: WatchPolicy) {
  const {state: watch, effect} = advance(previous.watch, event, policy);
  const execution: StrategyExecution = {
    ...previous, watch,
    lastReason: watch.blocked ?? previous.lastReason,
    cancelRequestedAt: effect === 'cancel-buy' ? event.at : previous.cancelRequestedAt,
    lastProcessedBarAt: event.kind === 'minute-close' ?
      Math.max(event.barAt??event.at,previous.lastProcessedBarAt??-Infinity) : previous.lastProcessedBarAt,
    lastPriceAt: event.kind === 'price' ? event.at : previous.lastPriceAt,
  };
  return {execution, effect};
}

export interface StrategyCapabilities {
  canReadReports: boolean;
  canResearch: boolean;
  canSimulateStrategy: boolean;
  canObserveLive?:boolean;
  canActivateStrategy: Record<Environment, readonly StrategyId[]>;
  reason: string;
}

export function strategyExecutionLabel(state: StrategyExecution) {
  const labels: Record<WatchState['phase'], string> = {armed: 'Vigilando', pending: 'Compra pendiente',
    'cancel-requested': 'Cancelación por confirmar', holding: 'Compra confirmada', watching: 'Esperando reentrada', stopped: 'Finalizado'};
  return labels[state.watch.phase];
}

const strategyReasons:Record<string,string>={
  RANGE_HARD_BREAK:'Ruptura del límite de seguridad',RANGE_CLOSE_OUTSIDE:'Cierre fuera de la banda',
  OUTSIDE_ENTRY_ZONE:'Precio fuera de la zona de entrada',NEW_LOW:'Nuevo mínimo del episodio',
  DATA_LOST:'Datos de mercado no disponibles',SESSION_EXPIRED:'Sesión vencida',
  BUY_WAIT_EXPIRED:'Tiempo máximo del BUY agotado',PROPOSAL_EXPIRED:'Señal vencida',
  USER_STOP:'Entradas detenidas',SESSION_LOSS_LIMIT:'Límite de pérdida alcanzado',
  PULLBACK_SUPPORT:'Retroceso bajo el soporte previo',PULLBACK_ROOM_GONE:'Recorrido hasta el máximo agotado',
  BREAKOUT_EXTENSION:'Límite de precio de entrada superado',BREAKOUT_LOST_LEVEL:'El precio perdió el techo de la ruptura',
  SUPPORT_NEW_LOW:'Nuevo mínimo después de recuperar el piso',SUPPORT_RETEST_FAILED:'El precio perdió el piso recuperado',
  SUPPORT_ENTRY_TOO_HIGH:'Precio por encima del límite de compra',
};
export const strategyReasonLabel=(code:string)=>strategyReasons[code]??code;
