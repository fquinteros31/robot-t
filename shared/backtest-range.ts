export const MAX_BACKTEST_MONTHS=95;

export function maxBacktestEnd(from:string):string {
  const date=new Date(`${from}T12:00:00Z`);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==from)throw new Error('Fecha inicial inválida');
  const day=date.getUTCDate();date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()+MAX_BACKTEST_MONTHS);
  const lastDay=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
  date.setUTCDate(Math.min(day,lastDay));return date.toISOString().slice(0,10);
}
