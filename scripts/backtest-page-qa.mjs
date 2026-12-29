import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { demoSymbols } from '../server/demo.ts';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + synthetic mocked API/backtest;
// no QA_URL, real service or fixed ports. Covers M26 points 1-2:
// layout at 1440/1024/768/360 plus zoom 200%, and single-simulation guards
// (double click / Enter), late-response discard and mode-tab changes.
const server = await startQaStaticServer();
let browser, pageForFailure;
try {
  browser = await launchQaBrowser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  pageForFailure = page;
  page.setDefaultTimeout(10_000);
  const errors = [], rejected = [], unexpected = [], backtestRequests = [];
  await installQaExternalGuard(page, server.url, rejected, { allowHosts: ['fonts.googleapis.com', 'fonts.gstatic.com'] });
  page.on('pageerror', error => errors.push(error.message));

  let backtestMode = 'ok'; // ok | error | empty | gate
  let gatePromise = null, releaseGate = null, gateArmed = false;
  const armGate = () => {
    gateArmed = true;
    gatePromise = new Promise(resolve => { releaseGate = resolve; });
  };
  const okResult = (body, over = {}) => ({
    symbol: body.config.symbol, dateFrom: body.dateFrom, dateTo: body.dateTo,
    startTime: body.startTime, endTime: body.endTime, includeWeekends: body.includeWeekends,
    precision: '1s',
    points: [
      { time: Date.parse('2026-12-01T13:30:00Z'), open: 100, high: 101, low: 99, close: 100.5 },
      { time: Date.parse('2026-12-01T13:40:00Z'), open: 100.5, high: 102, low: 100, close: 101 },
    ],
    days: [{ date: body.dateFrom, status: 'no-entry', pnlPercent: 0, trades: [], events: [] }],
    summary: {
      days: 1, daysWithEntry: 0, completedTrades: 0, openTrades: 0, wins: 0, losses: 0, winRate: 0,
      averageDailyPnlPercent: 0, averageTradePnlPercent: 0, totalPnlPercent: 0, compoundedPnlPercent: 0,
      averageMaxGainPercent: 0, averageMaxDrawdownPercent: 0,
    },
    requestedDays: 1, missingDates: [], source: `QA sintética trailing ${body.config.entryTrailingPercent}`,
    assumptions: ['Datos ficticios QA'],
    ...over,
  });

  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname, method = route.request().method();
    if (path === '/api/diagnostics/client') return route.fulfill({ status: 204 });
    if (path === '/api/backtest' && method === 'POST') {
      const body = route.request().postDataJSON();
      backtestRequests.push(body);
      if (backtestMode === 'error') return route.fulfill({ status: 500, json: { code: 'QA_SYNTHETIC_ERROR', error: 'Fallo sintético de simulación QA' } });
      if (backtestMode === 'empty') return route.fulfill({ json: okResult(body, { days: [] }) });
      if (backtestMode === 'gate' && gateArmed) {
        gateArmed = false;
        await gatePromise;
        try { await route.fulfill({ json: okResult(body) }); } catch { /* fetch already aborted by the UI: late answer discarded */ }
        return;
      }
      return route.fulfill({ json: okResult(body) });
    }
    if (method !== 'GET') { unexpected.push(`${method} ${path}`); return route.fulfill({ status: 404, json: { code: 'QA_UNMOCKED_API', error: `Unexpected mutation ${method} ${path}` } }); }
    let data;
    if (path === '/api/session') data = { csrf: 'fixture' };
    else if (path === '/api/emergency') data = { paused: false, openEntries: 0, queuedActivations: 0 };
    else if (path === '/api/settings') data = { environment: 'demo', availableModes: { demo: true, testnet: true, real: false }, profiles: [], stopProtectionProfiles: [] };
    else if (path === '/api/dashboard') data = baseDashboard();
    else if (path === '/api/presets/state') data = url.searchParams.get('since') === 'qa-0' ? { version: 'qa-0' } : { version: 'qa-0', presets: [] };
    else if (path === '/api/presets') data = [];
    else if (path === '/api/activations' || path === '/api/activation-operations') data = [];
    else if (path === '/api/stop-protection/activity') data = { stepPercent: 1, items: [], entries: [] };
    else if (path === '/api/stop-protection/positions') data = url.searchParams.get('view') === 'versioned' ? { version: 'qa-pos-0', positions: [] } : [];
    else if (path === '/api/stop-protection/unprotected') data = { environment: 'demo', at: new Date().toISOString(), pending: false, rows: [] };
    else if (path === '/api/stop-protection/history') data = { entries: [], count: 0, coverage: { truncated: false } };
    else if (path === '/api/daily-pnl/manual') data = null;
    else if (path === '/api/daily-pnl/robots') data = { robot: { net: '0', cost: '0', completed: 0, wins: 0, losing: 0, flat: 0, missing: 0, unverifiedFees: 0 }, tramos: { net: '0', cost: '0', completed: 0 }, observed: { net: '0', cost: '0', completed: 0 } };
    else if (path === '/api/public-ip') data = { ip: '127.0.0.1', checkedAt: Date.now() };
    else if (path === '/api/symbols') data = demoSymbols;
    else if (path === '/api/system') data = { storage: { running: false, deferred: false, count: 0, databaseBytes: 1024, walBytes: 0, freeBytes: 1024 ** 3 }, mode: 'stable', uptimeSeconds: 10, environment: 'demo', stream: 'Prueba local', denied: [], priority: { paused: false }, eventLoop: { maxMs: 1, p99Ms: 1, utilization: 0 } };
    else if (path.startsWith('/api/price/')) data = { price: '60000' };
    else { unexpected.push(`${method} ${path}`); return route.fulfill({ status: 404, json: { code: 'QA_UNMOCKED_API', error: `Unmocked API route ${path}` } }); }
    return route.fulfill({ json: data });
  });

  const waitFor = async (check, message, timeout = 8000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await check()) return; await page.waitForTimeout(40); }
    throw new Error(message);
  };
  const form = page.locator('.backtest-config');
  const results = page.locator('.backtest-results');
  const runButton = page.getByRole('button', { name: 'Ejecutar prueba histórica', exact: true });
  const trailing = page.locator('.backtest-config label').filter({ hasText: 'Trailing BUY (%)' }).locator('input').first();
  const reportSource = async () => await results.textContent();

  await page.goto(server.url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Probar robot', exact: true }).click();
  await form.waitFor();
  await form.getByLabel('Desde', { exact: true }).fill('2026-12-01');
  await form.getByLabel('Hasta', { exact: true }).fill('2026-12-01');
  await form.getByLabel('Hora final · Chile').fill('10:40:00');

  // --- Point 2a: double click produces a single simulation request.
  backtestMode = 'gate'; armGate();
  await trailing.fill('1.11');
  await runButton.evaluate(button => { button.click(); button.click(); });
  await waitFor(() => backtestRequests.length === 1, 'gated first simulation should reach the mocked API');
  await page.waitForTimeout(300);
  assert.equal(backtestRequests.length, 1, 'double click must produce a single simulation request');
  await page.getByRole('button', { name: 'Cancelar prueba', exact: true }).waitFor();
  backtestMode = 'ok'; releaseGate();
  await page.getByText('RESULTADO DE LA PRUEBA', { exact: true }).waitFor();
  assert.match(await reportSource(), /trailing 1\.11/);
  assert.equal(backtestRequests.length, 1);

  // --- Point 2b: Enter (in a field and on the button) produces a single request each time.
  await trailing.fill('2.22');
  await trailing.focus();
  await page.keyboard.press('Enter');
  await page.getByText('RESULTADO DE LA PRUEBA', { exact: true }).waitFor();
  assert.equal(backtestRequests.length, 2, 'Enter in a field must run exactly one simulation');
  assert.match(await reportSource(), /trailing 2\.22/);
  await trailing.fill('3.33');
  await runButton.focus();
  await page.keyboard.press('Enter');
  await page.getByText('RESULTADO DE LA PRUEBA', { exact: true }).waitFor();
  assert.equal(backtestRequests.length, 3, 'Enter on the run button must run exactly one simulation');
  assert.match(await reportSource(), /trailing 3\.33/);

  // --- Point 2c: a late old response is discarded after cancel + config change + new run.
  backtestMode = 'gate'; armGate();
  await trailing.fill('4.44');
  await runButton.click();
  await waitFor(() => backtestRequests.at(-1)?.config?.entryTrailingPercent === 4.44, 'gated old simulation should reach the mocked API');
  // Dispatch the click directly: a coordinate click can re-hit the submit
  // button that replaces "Cancelar prueba" in the same spot after cancel.
  await page.getByRole('button', { name: 'Cancelar prueba', exact: true }).evaluate(button => button.click());
  await page.getByText('Prueba cancelada.', { exact: false }).waitFor();
  assert.equal(backtestRequests.length, 4, 'cancel must not send another simulation request');
  await trailing.fill('5.55');
  backtestMode = 'ok';
  await runButton.click();
  await page.getByText('RESULTADO DE LA PRUEBA', { exact: true }).waitFor();
  assert.match(await reportSource(), /trailing 5\.55/);
  releaseGate(); // the old (4.44) answer arrives late, after its fetch was aborted
  await page.waitForTimeout(800);
  assert.match(await reportSource(), /trailing 5\.55/, 'late old response must not overwrite the new report');
  assert.doesNotMatch(await reportSource(), /trailing 4\.44/);

  // --- Point 2d: a valid (empty-trades) report is preserved across the mode tabs.
  await page.getByRole('button', { name: 'Buscar combinaciones', exact: true }).click();
  await page.locator('.optimizer').waitFor();
  assert.equal(await page.locator('.backtest-report-head').count(), 0, 'report stays hidden (not lost) in search mode');
  await page.getByRole('button', { name: 'Una configuración', exact: true }).click();
  await page.getByText('RESULTADO DE LA PRUEBA', { exact: true }).waitFor();
  assert.match(await reportSource(), /trailing 5\.55/, 'report must survive Una configuración -> Buscar combinaciones -> Una configuración');

  // --- Point 2e: error and incomplete/empty report across the mode tabs.
  // Actual behaviour (src/BacktestPage.tsx:169-173, showMode): switching modes
  // clears error/notice but keeps `run`. So, unlike the report above, an error
  // is NOT preserved when returning; the pane falls back to the idle empty state.
  backtestMode = 'error';
  await trailing.fill('6.66');
  await runButton.click();
  await results.getByRole('alert').filter({ hasText: 'Fallo sintético de simulación QA' }).waitFor();
  await page.getByRole('button', { name: 'Buscar combinaciones', exact: true }).click();
  await page.locator('.optimizer').waitFor();
  await page.getByRole('button', { name: 'Una configuración', exact: true }).click();
  await page.locator('.bt-idle').waitFor();
  assert.equal(await results.getByRole('alert').filter({ hasText: 'Fallo sintético de simulación QA' }).count(), 0,
    'actual behaviour: showMode clears the simulation error when changing mode (BacktestPage.tsx:172)');
  console.log('FINDING M26: simulation error is cleared (not preserved) on mode-tab change; showMode sets error/notice to empty while keeping run (src/BacktestPage.tsx:169-173).');

  backtestMode = 'empty';
  await runButton.click();
  await results.getByRole('alert').filter({ hasText: 'El informe recibido está incompleto' }).waitFor();
  await page.getByRole('button', { name: 'Buscar combinaciones', exact: true }).click();
  await page.locator('.optimizer').waitFor();
  await page.getByRole('button', { name: 'Una configuración', exact: true }).click();
  await page.locator('.bt-idle').waitFor();
  assert.equal(await results.getByRole('alert').filter({ hasText: 'El informe recibido está incompleto' }).count(), 0,
    'actual behaviour: incomplete-report error is cleared on mode-tab change (BacktestPage.tsx:172)');
  console.log('FINDING M26: incomplete/empty-report error follows the same clearing on mode-tab change (no stale report shown).');

  // --- Point 1: layout at 1440/1024/768/360 and zoom 200% (repo convention:
  // physical width at 200% zoom == viewport of width/2 CSS px, see
  // status-accessibility-qa.mjs). Form full width, result below, no page overflow.
  backtestMode = 'ok';
  await trailing.fill('7.77');
  await runButton.click();
  await page.getByText('RESULTADO DE LA PRUEBA', { exact: true }).waitFor();
  await mkdir('.logs/qa', { recursive: true });
  const layouts = [
    { label: '1440', width: 1440 }, { label: '1024', width: 1024 },
    { label: '768', width: 768 }, { label: '360', width: 360 },
    { label: 'zoom200-1440-css720', width: 720 }, { label: 'zoom200-1024-css512', width: 512 },
    { label: 'zoom200-768-css384', width: 384 }, { label: 'zoom200-360-css180', width: 180 },
  ];
  // Collect every layout failure (instead of aborting at the first) so all
  // widths are measured and screenshotted; the collected list fails at the end.
  const layoutFailures = [];
  for (const { label, width } of layouts) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const rect = selector => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height, bottom: b.bottom };
      };
      const workspace = document.querySelector('.bt-workspace');
      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        workspaceScrollWidth: workspace?.scrollWidth ?? null,
        workspaceClientWidth: workspace?.clientWidth ?? null,
        layout: rect('.backtest-layout'), form: rect('.backtest-config'), results: rect('.backtest-results'),
      };
    });
    await page.screenshot({ path: `.logs/qa/backtest-layout-${label}.png`, fullPage: true });
    const checks = [
      [!!(m.layout && m.form && m.results), 'backtest layout/form/results must render'],
      [m.scrollWidth <= m.innerWidth + 1, `page must not overflow horizontally (scrollWidth ${m.scrollWidth} > innerWidth ${m.innerWidth})`],
      [m.workspaceScrollWidth <= m.workspaceClientWidth + 1, `workspace must not overflow (scrollWidth ${m.workspaceScrollWidth} > clientWidth ${m.workspaceClientWidth})`],
      [m.form && m.layout && Math.abs(m.form.width - m.layout.width) <= 2, `form must span the full layout width (form ${m.form?.width}px vs layout ${m.layout?.width}px)`],
      [m.results && m.layout && Math.abs(m.results.width - m.layout.width) <= 2, 'results must span the full layout width'],
      [m.form && m.results && Math.abs(m.results.x - m.form.x) <= 2, `results must align under the form (form x ${m.form?.x}, results x ${m.results?.x})`],
      [m.form && m.results && m.results.y >= m.form.bottom - 1, `results must sit below the form (form bottom ${m.form?.bottom}, results y ${m.results?.y})`],
      [!!(m.form && m.form.x >= -1 && m.form.x + m.form.width <= m.innerWidth + 1), 'form must stay inside the viewport'],
    ];
    for (const [ok, message] of checks) {
      if (!ok) { layoutFailures.push(`${label}: ${message}`); console.log(`FINDING M26 layout ${label}: ${message}`); }
    }
    console.log(`layout ${label}px: form ${Math.round(m.form?.width ?? 0)}px wide, results below at y=${Math.round(m.results?.y ?? 0)} (form bottom ${Math.round(m.form?.bottom ?? 0)}), scrollWidth=${m.scrollWidth}<=${m.innerWidth}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.deepEqual(layoutFailures, [], 'M26 layout failures recorded above');

  assert.deepEqual(errors, []);
  assert.deepEqual(rejected, [], 'external requests must be rejected');
  assert.deepEqual(unexpected, [], 'unmocked or unexpected API requests must fail explicitly');
  console.log('PASS backtest-page-qa (M26-1/2): full-width form with result below at 1440/1024/768/360 and zoom 200% (720/512/384/180 css), no page/workspace overflow; double-click and Enter each produced one simulation; late old response discarded after cancel+config change; valid report preserved across mode tabs (error/incomplete-report clearing reported as FINDING, not preserved).');
} catch (error) {
  await captureQaFailure(pageForFailure, { script: 'backtest-page-qa.mjs', error }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
