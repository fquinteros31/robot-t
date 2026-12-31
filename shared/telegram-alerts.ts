export const DEFAULT_TELEGRAM_STEP = 3;
export const MIN_TELEGRAM_STEP = 0.1;
export const MAX_TELEGRAM_STEP = 100;
export const MIN_TELEGRAM_POSITION_USDT = 10;
export const MAX_TELEGRAM_SUMMARY_WINDOWS = 3;

export interface TelegramSummaryWindow {
  id: string;
  /** Hora de inicio HH:MM en hora de Chile (America/Santiago). */
  start: string;
  /** Hora de fin inclusive HH:MM en hora de Chile (America/Santiago). */
  end: string;
  enabled: boolean;
}

export interface TelegramAlertSettings {
  stepPercent: number;
  summaryWindows?: TelegramSummaryWindow[];
  configured: boolean;
  /** Masked chat label; the full Chat ID never returns to the browser. */
  chatId: string;
  chatLabel?: string;
  destinationVersion?: string;
  error?: string;
  delivery?: TelegramAlertDeliveryReport;
}

// B12: verifiable outcome of alert deliveries, kept apart from the retry decision.
// 'confirmed' = Telegram accepted it; 'uncertain' = sent but not confirmed (never resent,
// never presented as confirmed); 'skipped' = deliberately not sent; 'temporary-error' =
// rejected for now and eligible for a later retry once the wait elapses.
export type TelegramAlertOutcomeStatus = 'confirmed' | 'uncertain' | 'skipped' | 'temporary-error';
export type TelegramAlertOutcomeKind = 'trade' | 'level' | 'test' | 'health' | 'summary';

export interface TelegramAlertDeliveryReport {
  counts: Record<TelegramAlertOutcomeStatus, number>;
  total: number;
  pending?: number;
  last?: { kind: TelegramAlertOutcomeKind; status: TelegramAlertOutcomeStatus; at: number; reason: string };
  oldestAt?: number;
}
