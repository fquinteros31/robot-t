import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SCALE_KEYS, bounds, buildSeries } from '../shared/market-bars.ts';
import { snapshotCounts, snapshotQuality } from '../shared/snapshot-summary.ts';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

const AS_OF = Date.UTC(2026, 4, 31, 14, 2, 37);

function row(t) {
  return { t, o: '100', h: '102', l: '99', c: '101', baseVolume: '1', quoteVolume: '100', trades: 2, takerBuyBase: '0.4', takerBuyQuote: '40' };
}

function fullSnapshot(id) {
  const series = {};
  const steps = { micro: 1_000, short: 60_000, day: 300_000, week: 3_600_000, macro: 14_400_000 };
  for (const key of SCALE_KEYS) {
    const range = bounds(key, AS_OF);
    const count = key === 'micro' ? range.expected * 15 : range.expected;
    const rows = Array.from({ length: count }, (_, index) => row(range.from + index * steps[key]));
    series[key] = buildSeries(key, AS_OF, rows);
  }
  return {
    version: 2, id, source: 'binance-spot-public', symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT',
    asOf: AS_OF, generatedAt: AS_OF + 1_234, clockSource: 'exchange', catalogAt: AS_OF - 60_000, series, warnings: [],
  };
}

function partialSnapshot(id) {
  const snapshot = fullSnapshot(id);
  const micro = snapshot.series.micro;
  const keptMicro = micro.bars.slice(0, -3);
  snapshot.series.micro = {
    ...micro, status: 'partial', bars: keptMicro,
    gaps: [{ from: keptMicro.at(-1).t + micro.stepMs, toExclusive: micro.toExclusive, reason: 'missing' }],
  };
  const short = snapshot.series.short;
  snapshot.series.short = {
    ...short, status: 'unavailable', bars: [],
    gaps: [{ from: short.from, toExclusive: short.toExclusive, reason: 'unavailable' }],
  };
  return snapshot;
}

const FULL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PARTIAL_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FULL = fullSnapshot(FULL_ID);
const PARTIAL = partialSnapshot(PARTIAL_ID);

const server = await startQaStaticServer();
let browser;
let pageForFailure;
try {
  browser = await launchQaBrowser();
  const context = await browser.newContext({ viewport: { width: 1366, height: 950 }, acceptDownloads: true });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async text => { window.__mrCopied = text; } },
    });
  });
  const page = await context.newPage();
  pageForFailure = page;
  page.setDefaultTimeout(15_000);
  const errors = [], rejected = [], unmocked = [];
  page.on('pageerror', error => errors.push(error.message));
  await installQaExternalGuard(page, server.url, rejected, { allowHosts: ['fonts.googleapis.com', 'fonts.gstatic.com'] });

  let catalogRequests = 0, legacyRequests = 0, privateMarketRequests = 0, orderRequests = 0;
  const jobs = new Map();
  const files = [];
  let savedPartialOnce = false;
  let currentEnvironment = 'demo';

  function progress(job) {
    if (job.status === 'cancelled') {
      return { jobId: job.id, symbol: job.symbol, status: 'cancelled', phase: 'micro', ready: [], pagesRead: 1, pagesPlanned: 19 };
    }
    if (job.status === 'completed') {
      return {
        jobId: job.id, symbol: job.symbol, status: 'completed', phase: 'done',
        ready: [...SCALE_KEYS], pagesRead: 19, pagesPlanned: 19, snapshotId: job.snapshot.id,
      };
    }
    return {
      jobId: job.id, symbol: job.symbol, status: 'running', phase: 'micro', ready: [],
      pagesRead: 2, pagesPlanned: 19,
    };
  }

  function addFile(snapshot) {
    if (files.some(file => file.id === snapshot.id)) return;
    files.unshift({
      id: snapshot.id, symbol: snapshot.symbol, baseAsset: snapshot.baseAsset, quoteAsset: snapshot.quoteAsset,
      asOf: snapshot.asOf, generatedAt: snapshot.generatedAt, quality: snapshotQuality(snapshot),
      counts: snapshotCounts(snapshot), fileName: snapshot.id + '.json',
    });
  }

  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (path === '/api/diagnostics/client') return route.fulfill({ status: 204 });
    if (path === '/api/symbols' || path.startsWith('/api/order') || path.startsWith('/api/price/')) {
      if (path === '/api/symbols') privateMarketRequests++;
      else orderRequests++;
    }
    if (path === '/api/session') return route.fulfill({ json: { csrf: 'fixture', profileId: 'personal', profile: { profileId: 'personal', name: 'Personal' }, contextVersion: 'qa-context', mode: 'local' } });
    if (path === '/api/emergency') return route.fulfill({ json: { paused: false, openEntries: 0, queuedActivations: 0 } });
    if (path === '/api/settings') return route.fulfill({ json: { environment: currentEnvironment, availableModes: { demo: true, testnet: true, real: false }, profiles: [], marketOpeningTime: '10:30', stopProtectionProfiles: [] } });
    if (path === '/api/dashboard') return route.fulfill({ json: baseDashboard({ environment: currentEnvironment, historyVersion: 'qa-1' }) });
    if (path === '/api/presets/state') return route.fulfill({ json: { version: 'qa-1', presets: [] } });
    if (['/api/presets', '/api/activations', '/api/activation-operations', '/api/events', '/api/stop-protection/positions'].includes(path)) return route.fulfill({ json: [] });
    if (path === '/api/stop-protection/unprotected') return route.fulfill({ json: { rows: [], pending: false, paused: false } });
    if (path === '/api/stop-protection/activity') return route.fulfill({ json: { entries: [], stepPercent: 2 } });
    if (path === '/api/stop-protection/history') return route.fulfill({ json: { entries: [], count: 0, coverage: {} } });
    if (path === '/api/daily-pnl/manual') return route.fulfill({ json: null });
    if (path === '/api/daily-pnl/robots') return route.fulfill({ json: { robot: { net: '0', cost: '0', completed: 0, wins: 0, losing: 0, flat: 0, missing: 0, unverifiedFees: 0 }, tramos: { net: '0', cost: '0', completed: 0 }, observed: { net: '0', cost: '0', completed: 0 } } });
    if (path === '/api/public-ip') return route.fulfill({ json: { ip: '203.0.113.10', checkedAt: Date.now() } });
    if (path === '/api/market-strategies/capabilities') return route.fulfill({ json: {
      canReadReports: true, canResearch: true, canSimulateStrategy: true, canObserveLive: false,
      canActivateStrategy: { demo: [], testnet: [], real: [] },
      reason: 'Activación de estrategias deshabilitada mientras se valida.',
    } });
    if (path === '/api/market-cases' && method === 'GET') return route.fulfill({ json: [] });
    if (path === '/api/market-snapshots/catalog') {
      catalogRequests++;
      return route.fulfill({ json: {
        at: AS_OF - 60_000, stale: false,
        items: [
          { symbol: 'FFUSDT', baseAsset: 'FF', quoteAsset: 'USDT', robotCompatible: true },
          { symbol: 'ETHBTC', baseAsset: 'ETH', quoteAsset: 'BTC', robotCompatible: false },
        ],
      } });
    }
    if (path === '/api/market-snapshots/jobs' && method === 'POST') {
      const body = JSON.parse(request.postData() ?? '{}');
      assert.deepEqual(Object.keys(body).sort(), ['requestId', 'save', 'symbol']);
      const id = randomUUID();
      const usePartial = savedPartialOnce;
      const snapshot = usePartial ? PARTIAL : FULL;
      const job = { id, symbol: body.symbol.includes('/') ? body.symbol.replace('/', '') : body.symbol.toUpperCase(), save: body.save, snapshot, status: 'running', polls: 0 };
      if (usePartial) savedPartialOnce = false;
      jobs.set(id, job);
      return route.fulfill({ status: 202, json: { jobId: id, status: 'running' } });
    }
    let match = /^\/api\/market-snapshots\/jobs\/([^/]+)$/.exec(path);
    if (match && method === 'GET') {
      const job = jobs.get(match[1]);
      if (!job) return route.fulfill({ status: 404, json: { code: 'SNAPSHOT_NOT_FOUND', error: 'No existe' } });
      job.polls++;
      if (job.status === 'running' && job.polls >= 2) job.status = 'completed';
      return route.fulfill({ json: progress(job) });
    }
    match = /^\/api\/market-snapshots\/jobs\/([^/]+)\/cancel$/.exec(path);
    if (match && method === 'POST') {
      const job = jobs.get(match[1]);
      if (!job) return route.fulfill({ status: 404, json: { code: 'SNAPSHOT_NOT_FOUND', error: 'No existe' } });
      if (job.status !== 'completed') job.status = 'cancelled';
      return route.fulfill({ json: progress(job) });
    }
    match = /^\/api\/market-snapshots\/jobs\/([^/]+)\/result$/.exec(path);
    if (match && method === 'GET') {
      const job = jobs.get(match[1]);
      if (!job || job.status !== 'completed') return route.fulfill({ status: 409, json: { code: 'RESULT_NOT_READY', error: 'Todavía no está listo' } });
      if (job.save) addFile(job.snapshot);
      const fileName = job.snapshot.symbol + '_2026-05-31T140237Z_' + job.snapshot.id.slice(0, 8) + '.json';
      return route.fulfill({ json: { snapshot: job.snapshot, saved: job.save, ...(job.save ? { fileName } : {}) } });
    }
    match = /^\/api\/market-snapshots\/jobs\/([^/]+)\/save$/.exec(path);
    if (match && method === 'POST') {
      const job = jobs.get(match[1]);
      if (!job) return route.fulfill({ status: 404, json: { code: 'SNAPSHOT_NOT_FOUND', error: 'No existe' } });
      job.save = true; addFile(job.snapshot);
      const fileName = job.snapshot.symbol + '_2026-05-31T140237Z_' + job.snapshot.id.slice(0, 8) + '.json';
      return route.fulfill({ json: { snapshot: job.snapshot, saved: true, fileName } });
    }
    if (path === '/api/market-snapshots/files' && method === 'GET') {
      return route.fulfill({ json: { items: files.slice(0, 100), total: files.length } });
    }
    if (path === '/api/market-snapshots/files' && method === 'DELETE') {
      const body = JSON.parse(request.postData() ?? '{}');
      const deleted = [], missing = [];
      for (const id of body.ids) {
        const index = files.findIndex(file => file.id === id);
        if (index >= 0) { files.splice(index, 1); deleted.push(id); } else missing.push(id);
      }
      return route.fulfill({ json: { deleted, missing, failed: [] } });
    }
    match = /^\/api\/market-snapshots\/files\/([^/]+)$/.exec(path);
    if (match && method === 'GET') {
      const file = files.find(item => item.id === match[1]);
      const snapshot = match[1] === PARTIAL_ID ? PARTIAL : match[1] === FULL_ID ? FULL : undefined;
      if (!file || !snapshot) return route.fulfill({ status: 404, json: { code: 'SNAPSHOT_FILE_NOT_FOUND', error: 'No existe' } });
      return route.fulfill({ json: { snapshot, saved: true, fileName: snapshot.symbol + '_2026-05-31T140237Z_' + snapshot.id.slice(0, 8) + '.json' } });
    }
    if (path === '/api/market-reports' && method === 'GET') {
      legacyRequests++;
      return route.fulfill({ json: [] });
    }
    if (path.startsWith('/api/market-reports/')) {
      legacyRequests++;
      return route.fulfill({ status: 404, json: { code: 'REPORT_NOT_FOUND', error: 'No disponible' } });
    }
    if (path === '/api/environment' && method === 'POST') {
      const body = JSON.parse(request.postData() ?? '{}');
      if (body.environment === 'demo' || body.environment === 'testnet' || body.environment === 'real') currentEnvironment = body.environment;
      return route.fulfill({ json: {} });
    }
    unmocked.push(`${method} ${path}`);
    return route.fulfill({ status: 404, json: { code: 'QA_UNMOCKED_API', error: `Unmocked API route ${path}` } });
  });

  await page.goto(server.url, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Asegurar tramos', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Informes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Informes', exact: true })).toBeVisible();
  await expect(page.getByLabel('Buscar moneda o par', { exact: true })).toBeVisible();
  await expect(page.getByText(/Binance Spot · Mercado público/)).toBeVisible();
  assert.ok(catalogRequests >= 1);
  assert.equal(legacyRequests, 0, 'v2 main screen must not call v1 generator routes');

  // Accessible combobox: suggestions, keyboard Arrows, Enter, Escape and analysis-only badge.
  const search = page.getByLabel('Buscar moneda o par', { exact: true });
  await search.fill('ETH/BTC');
  const ethOption = page.getByRole('option', { name: /ETH\/BTC/ });
  await expect(ethOption).toContainText('Solo análisis');
  await search.press('Escape');
  await expect(ethOption).toHaveCount(0);
  await search.fill('ff');
  await expect(page.getByRole('option', { name: /FF\/USDT/ })).toBeVisible();
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(search).toHaveValue('FF/USDT');
  assert.equal(privateMarketRequests, 0, 'catalog search never reads private symbol endpoints');
  assert.equal(orderRequests, 0, 'catalog search never calls order endpoints');

  // Cancel a queued/running job: polling stops, notice appears, previous report is preserved (none yet).
  await page.getByRole('button', { name: 'Generar informe', exact: true }).click();
  const cancelButton = page.getByRole('button', { name: 'Cancelar', exact: true });
  await expect(cancelButton).toBeVisible();
  await expect(page.getByText(/ · \d+ de 5 ventanas · /)).toBeVisible();
  await cancelButton.click();
  await expect(page.getByText(/Generación cancelada/)).toBeVisible();
  assert.ok([...jobs.values()].some(job => job.status === 'cancelled'));

  // Complete a useful report, including five scales, chart, summary, table and exports.
  await page.getByRole('button', { name: 'Generar informe', exact: true }).click();
  const report = page.getByRole('region', { name: 'Informe de FF/USDT' });
  await expect(report).toBeVisible({ timeout: 15_000 });
  await expect(report.getByRole('heading', { name: 'FF/USDT', exact: true })).toBeVisible();
  await expect(report.getByText(/5 de 5 ventanas completas/)).toBeVisible();
  await expect(report.getByRole('group', { name: 'Escala del gráfico' }).getByRole('button')).toHaveCount(5);
  await expect(report.locator('canvas')).toBeVisible();
  const desktopChartHeight = await report.locator('.mr-chart-canvas-wrap').evaluate(node => node.getBoundingClientRect().height);
  assert.ok(desktopChartHeight >= 220, `desktop chart height ${desktopChartHeight}`);
  await report.getByRole('button', { name: /12 horas · 1 minuto/ }).click();
  await expect(report.getByRole('button', { name: /12 horas · 1 minuto/ })).toHaveAttribute('aria-pressed', 'true');
  await report.getByRole('button', { name: /4 horas · 15 segundos/ }).click();
  await report.getByRole('button', { name: 'Ver tabla de 960 velas', exact: true }).click();
  await expect(report.locator('.mr-candles-table tbody tr')).toHaveCount(100);
  await expect(report.getByText('Página 1 de 10 · 100 filas por página')).toBeVisible();
  await report.getByRole('button', { name: 'Siguientes', exact: true }).click();
  await expect(report.getByText('Página 2 de 10 · 100 filas por página')).toBeVisible();

  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    report.getByRole('button', { name: 'Descargar JSON completo', exact: true }).click(),
  ]);
  assert.match(jsonDownload.suggestedFilename(), /^FFUSDT_2026-05-31T140237Z_[0-9a-f]{8}\.json$/);
  const [mdDownload] = await Promise.all([
    page.waitForEvent('download'),
    report.getByRole('button', { name: 'Descargar Markdown', exact: true }).click(),
  ]);
  assert.match(mdDownload.suggestedFilename(), /^FFUSDT_2026-05-31T140237Z_[0-9a-f]{8}\.md$/);
  await report.getByRole('button', { name: 'Copiar resumen', exact: true }).click();
  await expect(report.getByText('Resumen copiado.')).toBeVisible();
  const copied = await page.evaluate(() => window.__mrCopied ?? '');
  assert.match(copied, /^# FF\/USDT · Movimiento de mercado/);
  assert.equal(copied.includes('openTimeUTC'), false, 'copy summary omits long CSV rows');
  assert.equal(legacyRequests, 0, 'generating v2 never invokes the old v1 generator');

  // Changing the selected trading account must not remount or discard the public v2 view.
  await page.getByLabel('Cuenta mostrada').selectOption('testnet');
  await expect(page.getByLabel('Cuenta mostrada')).toHaveValue('testnet');
  await expect(report).toBeVisible();
  await expect(report.locator('.mr-candles-table tbody tr')).toHaveCount(100);
  await expect(report.getByText('Página 2 de 10 · 100 filas por página')).toBeVisible();

  // Responsive desktop and mobile without global overflow, with chart >= 220 px high.
  for (const width of [1920, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(report).toBeVisible();
    const overflow = await page.evaluate(() => {
      const width = window.innerWidth;
      return [...document.querySelectorAll('*')]
        .map(element => ({
          tag: element.tagName,
          className: typeof element.className === 'string' ? element.className : '',
          left: Math.round(element.getBoundingClientRect().left),
          right: Math.round(element.getBoundingClientRect().right),
          width: Math.round(element.getBoundingClientRect().width),
        }))
        .filter(item => item.right > width + 1 || item.left < -1)
        .slice(0, 12);
    });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no overflow at ${width}px: ${JSON.stringify(overflow)}`);
    const height = await report.locator('.mr-chart-canvas-wrap').evaluate(node => node.getBoundingClientRect().height);
    assert.ok(height >= 220, `chart height ${height} at ${width}px`);
  }
  await page.setViewportSize({ width: 1366, height: 950 });

  // Partial/empty capture: amber labels, missing note, tab switching without extra network.
  savedPartialOnce = true;
  const jobsBeforePartial = jobs.size;
  await report.getByRole('button', { name: 'Generar actualizado', exact: true }).click();
  await expect(page.getByText(/Captura parcial/)).toBeVisible({ timeout: 15_000 });
  await expect(report.getByText(/Faltan 3 de 960 velas de 15 s/)).toBeVisible();
  await expect(report.getByRole('button', { name: /12 h · 1 min · Sin datos/ })).toBeVisible();
  assert.equal(jobs.size, jobsBeforePartial + 1);

  // Library: open, filter/confirm delete, total refreshes.
  await page.getByRole('button', { name: /^Biblioteca \d+$/ }).click();
  const library = page.getByRole('region', { name: 'Biblioteca de informes' });
  await expect(library).toBeVisible();
  await expect(library.getByRole('button', { name: /^Abrir / })).toHaveCount(2);
  await library.getByRole('button', { name: /^Eliminar / }).first().click();
  await library.getByRole('button', { name: 'Sí, eliminar', exact: true }).click();
  await expect(library.getByText(/Eliminadas 1/)).toBeVisible();
  await expect(library.getByRole('button', { name: /^Abrir / })).toHaveCount(1);
  await library.getByRole('button', { name: 'Cerrar', exact: true }).click();

  // Anteriores: separated v1 library/viewer, no old generator, no private account call from v2.
  await page.getByRole('button', { name: 'Anteriores', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Informes anteriores (v1)', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /Entorno de los informes v1/ })).toBeVisible();
  assert.ok(legacyRequests >= 1);
  await expect(page.getByText('Nuevo informe', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a Informes', exact: true }).click();
  await expect(page.getByLabel('Buscar moneda o par', { exact: true })).toBeVisible();

  assert.equal(privateMarketRequests, 0, 'market reports module never queries private symbol endpoints');
  assert.equal(orderRequests, 0, 'market reports module never calls order endpoints');
  assert.deepEqual(unmocked, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(rejected, []);
  console.log('PASS market-snapshots-qa: B05 search/keyboard, progress/cancel, five scales, chart/table/zoom, JSON/Markdown/copy exports, partial/empty states, library delete, legacy v1 separation, 1920/360 responsive; all APIs synthetic, zero orders and zero private calls from the module.');
} catch (error) {
  await captureQaFailure(pageForFailure, { script: 'market-snapshots-qa.mjs', error }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
