import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { describeMarket, DROP_RULES, HOUR, MINUTE, studyDrops, type MarketBar } from '../shared/market-analysis';
import { reportHistory, type MarketReport, type ReportFile, type ReportRequest, type ReportScope } from '../shared/market-report';
import { chileToUtc } from '../shared/schedule';
import { fetchCandles, type Candle } from './backtest';
import { completeHistory, type BacktestHistoryCache } from './backtest-history-cache';
import type { Store } from './store';
import type { BackgroundGate } from './trading-priority';
import type { Bot } from '../shared/types';

export interface ReportDependencies {
  request: typeof fetch;
  historyCache: BacktestHistoryCache;
  backgroundGate: BackgroundGate;
  store: Store;
}

function prices(rows: Candle[]): MarketBar[] {
  return rows.map(({time, open, high, low, close, quoteVolume, takerBuyQuote, trades}) =>
    ({time, open, high, low, close, quoteVolume, takerBuyQuote, trades}));
}

export async function buildMarketReport(
  input: ReportRequest, profile: string | undefined, deps: ReportDependencies, signal: AbortSignal,
): Promise<MarketReport> {
  const { symbol, days, environment, costPerSide, targetPct, stopPct } = input;
  const now = Math.floor(Date.now() / MINUTE) * MINUTE;
  const end = input.cutoff ? Date.parse(chileToUtc(input.cutoff)) : now;
  if (end > now || end < Date.UTC(2017, 0, 1)) throw new Error('Selecciona un corte desde 2017 hasta el último minuto cerrado.');
  const start = end - days * 24 * HOUR;
  const warnings: string[] = [];
  const session = await deps.historyCache.session('00:00:00', '00:00:00');
  const load = async (pair: string, interval: '1s' | '1m', from: number) => {
    const rows = await fetchCandles(pair, interval, from, end, deps.request, signal, session, deps.backgroundGate.wait);
    if (!completeHistory({symbol: pair, interval, start: from, end}, rows)) {
      throw new Error('Historial incompleto para ' + pair + '. Prueba otro corte o un período más corto.');
    }
    return rows;
  };
  const minutes = prices(await load(symbol, '1m', start));
  if (minutes.some(bar => bar.quoteVolume === undefined)) warnings.push('Falta volumen en algunas velas. Se omiten los totales afectados.');
  let btc: MarketBar[] | undefined;
  if (symbol !== 'BTCUSDT') {
    try {
      btc = await load('BTCUSDT', '1m', end - 24 * HOUR);
    } catch {
      signal.throwIfAborted();
      warnings.push('Comparación con BTC pendiente por falta de historial completo.');
    }
  }
  let seconds: MarketBar[] | undefined;
  if (input.seconds) {
    try {
      seconds = prices(await load(symbol, '1s', end - HOUR));
    } catch {
      signal.throwIfAborted();
      warnings.push('Detalle de la última hora en segundos sin cobertura completa. Se conserva el análisis por minuto.');
    }
  }
  await deps.backgroundGate.wait(signal);
  const market = describeMarket(minutes, btc, costPerSide);
  const drops = DROP_RULES.map(rule => studyDrops(minutes, rule, costPerSide, MINUTE, input));
  if (seconds) drops.push(studyDrops(seconds, {seconds: 30, threshold: 2}, costPerSide, 1000, input));
  let history: MarketReport['history'];
  if (environment !== 'market') {
    const bots: Bot[] = [];
    const records = deps.store.coinHistory(environment, symbol, new Date(start).toISOString(), new Date(end).toISOString(), profile);
    for (const bot of records) {
      if (bot.status !== 'COMPLETED' || bot.manualPosition) continue;
      bots.push(bot);
      if (bots.length > 2000) break;
    }
    if (bots.length > 2000) {
      warnings.push('Más de 2.000 cierres de robots. Reduce el período para incluir el historial sin recortarlo.');
    } else {
      history = reportHistory(bots, minutes);
      if (bots.length && environment !== 'real') {
        warnings.push('Los precios de prueba pueden diferir del mercado público. Interpreta por separado los cierres y las velas de Binance Spot.');
      }
      if (history.total.missing || history.total.unverifiedFees) {
        warnings.push('Hay cierres sin resultado o con comisiones sin verificar. Revisa los recuentos antes de comparar.');
      }
    }
  }
  return {
    version: 1, symbol, days, environment, start, end, created: Date.now(), costPerSide, targetPct, stopPct, market, warnings, drops,
    minutes, seconds, btcCloses: btc?.map(row => row.close), history,
  };
}

const filePattern = /^([A-Z0-9]{1,36}USDT)-(\d{13})-([137])d-(\d{13})-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.json$/;
export const reportId = z.string().regex(filePattern, 'Identificador de informe inválido');

function metadata(id: string): ReportFile {
  const [, symbol, end, days, created] = filePattern.exec(reportId.parse(id))!;
  return { id, symbol, end: Number(end), days: Number(days), created: Number(created) };
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export class MarketReportLibrary {
  private readonly folder: string;
  constructor(private root: string, private environment: ReportScope, profile?: string) {
    const scope = createHash('sha256').update(profile ?? '').digest('hex').slice(0, 24);
    this.folder = join(root, environment + '-' + scope);
  }

  private async ready(create: boolean) {
    for (const directory of [this.root, this.folder]) {
      if (create) await mkdir(directory, {recursive: true});
      const info = await lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Carpeta de informes inválida.');
    }
  }

  async list(): Promise<ReportFile[]> {
    try {
      await this.ready(false);
      const entries = await readdir(this.folder, {withFileTypes: true});
      return entries.filter(item => item.isFile() && filePattern.test(item.name))
        .map(item => metadata(item.name)).sort((a, b) => b.created - a.created);
    } catch (error) {
      if (missing(error)) return [];
      throw new Error('No se pudo leer la carpeta de informes.');
    }
  }

  async save(report: MarketReport, signal: AbortSignal) {
    const { symbol, end, days, created } = report;
    const file = metadata([symbol, end, days + 'd', created, randomUUID()].join('-') + '.json');
    await this.ready(true);
    const temporary = join(this.folder, file.id + '.tmp');
    try {
      await writeFile(temporary, JSON.stringify(report), {flag: 'wx', signal});
      signal.throwIfAborted();
      await rename(temporary, join(this.folder, file.id));
      return file;
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  async read(id: string): Promise<MarketReport | undefined> {
    const file = metadata(id);
    try {
      await this.ready(false);
      const path = join(this.folder, file.id);
      const info = await lstat(path);
      if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error();
      const report = JSON.parse(await readFile(path, 'utf8')) as MarketReport;
      if (report.version !== 1 || report.environment !== this.environment || report.symbol !== file.symbol ||
          report.end !== file.end || report.created !== file.created || report.days !== file.days ||
          !Number.isFinite(report.targetPct) || !Number.isFinite(report.stopPct) || !Array.isArray(report.warnings) ||
          !Array.isArray(report.minutes) || report.minutes.length !== file.days * 1440 ||
          (report.seconds !== undefined && (!Array.isArray(report.seconds) || report.seconds.length !== 3600)) ||
          !Array.isArray(report.drops) || !report.drops.length ||
          report.drops.some(rule => !Array.isArray(rule.events) || !Array.isArray(rule.trials)) ||
          (report.history && (!Array.isArray(report.history.trades) || !Array.isArray(report.history.byConfiguration) ||
            report.history.configurations?.length !== report.history.byConfiguration.length)) ||
          !Array.isArray(report.market?.windows) || !report.market.windows.length || !Array.isArray(report.market.blocks)) throw new Error();
      return report;
    } catch (error) {
      if (missing(error)) return undefined;
      throw new Error('El informe está dañado o tiene una versión incompatible.');
    }
  }

  // Only delete listed UUID files selected by the user. A concurrent new report survives a clear.
  async remove(ids: string[]) {
    const selected = new Set(ids.map(id => reportId.parse(id)));
    const files = await this.list();
    for (const file of files) {
      if (!selected.has(file.id)) continue;
      try { await unlink(join(this.folder, file.id)); }
      catch (error) { if (!missing(error)) throw new Error('No se pudieron eliminar todos los informes seleccionados.'); }
    }
  }
}
