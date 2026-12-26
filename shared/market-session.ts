export const DEFAULT_MARKET_OPENING_TIME='10:29';
export const MARKET_SESSION_CLOSE='18:00';

export function isMarketOpeningTime(value:unknown):value is string {
  return typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)&&value<MARKET_SESSION_CLOSE;
}
