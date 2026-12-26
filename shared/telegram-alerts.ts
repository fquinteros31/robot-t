export const DEFAULT_TELEGRAM_STEP = 3;
export const MIN_TELEGRAM_STEP = 0.1;
export const MAX_TELEGRAM_STEP = 100;
export const MIN_TELEGRAM_POSITION_USDT = 10;

export interface TelegramAlertSettings {
  stepPercent: number;
  configured: boolean;
  chatId: string;
  error?: string;
}
