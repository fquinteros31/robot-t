import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// Isolated: ephemeral loopback static build (QA_DIST) + synthetic intercepted API.
// No QA_URL, real service, OptimizationJobs server, fixed ports or trading requests.
// Covers M27 cases 2, 3, 4 and 6 (browser level): double submit, visibility pause,
// OPTIMIZATION_NOT_FOUND discarding only that id, late response after cancel,
// row counts 0/1/50/51/5000 with filter from page 2 and full filtered .md in order,
// and export-only multi-symbol with one failed coin keeping completed downloads.
const server = await startQaStaticServer();
// Anchor download requests bypass page.route entirely (verified with a probe:
// no request event, no handler call) and the QA static server answers 404 to
// /api/, so the browser cancels them. Like optimization-pursuit-qa.mjs, serve
// the synthetic .md files from a second ephemeral loopback origin; the test
// asserts each link's real /api/... href first, then rewires only the transport.
const fileHits = [];
const fileServer = createServer((req, res) => {
  const symbol = new URL(req.url, 'http://127.0.0.1').pathname.match(/\/coins\/([^/]+)\//)?.[1] ?? 'QA';
  fileHits.push(symbol);
  const body = `# Informe QA ${symbol}\n\nArchivo sintetico de la moneda ${symbol}.\n`;
  res.writeHead(200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Disposition': `attachment; filename="combinaciones_${symbol}_qa.md"`,
    'Content-Length': String(Buffer.byteLength(body)),
  });
  res.end(body);
});
await new Promise(resolve => fileServer.listen(0, '127.0.0.1', resolve));
const fileOrigin = `http://127.0.0.1:${fileServer.address().port}`;
let browser, pageForFailure;
const passed = [];
function pass(name) { passed.push(name); console.log(`PASS ${name}`); }
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
async function waitFor(predicate, message, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error(`Timeout waiting for: ${message}`);
    await new Promise(r => setTimeout(r, 25));
  }
}
const clone = value => JSON.parse(JSON.stringify(value));
const nowIso = () => new Date().toISOString();

function metrics(net) {
  return {
    days: 1, daysWithData: 1, completedTrades: 2, openTrades: 0,
    netPnlPercent: net, averageDailyNetPercent: net, closedNetPnlPercent: net,
    winRate: 50, worstDayPercent: net, worstTradeDrawdownPercent: -0.5,
    bestTradeMaxGainPercent: 0, bestTradeNetPercent: net, bestDayPercent: net,
    wins: 1, losses: 1, breakEvenTrades: 0, daysWithEntry: 1,
  };
}
function makeCandidates(body, count) {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    // Distinct, ordered BUY values make filtering/sorting/export order observable.
    config: { ...body.config, entryTrailingPercent: i + 1, exitPercent: 1 },
    eligible: true,
    training: metrics(i + 1),
  }));
}
function makeResult(body, count) {
  return {
    request: clone(body),
    candidates: makeCandidates(body, count),
    combinations: count,
    eligible: count,
    trainingDates: [body.dateFrom ?? '2026-10-05'],
    validationDates: [],
    missingDates: [],
    costPerSidePercent: body.costPerSidePercent ?? 0.1,
    criterion: body.criterion ?? 'profit',
    historySource: 'QA synthetic',
    analysisVersion: 2,
    marketDays: [{
      date: body.dateFrom ?? '2026-10-05', openPrice: 100, lastPrice: 101, highPrice: 102,
      lowPrice: 99, changePercent: 1, maxRiseFromOpenPercent: 2, maxFallFromOpenPercent: -1,
    }],
    effectiveDateFrom: body.dateFrom ?? '2026-10-05',
    effectiveDateTo: body.dateTo ?? body.dateFrom ?? '2026-10-05',
  };
}
function makeMultiCompleted(id, body) {
  const coins = (body.symbols ?? []).map(symbol => {
    const failed = symbol === 'ETHUSDT';
    const coin = {
      symbol, status: failed ? 'failed' : 'completed',
      completedUnits: 2, totalUnits: 2, currentBlock: 1,
      ...(failed
        ? { error: 'QA: ETHUSDT sin historial completo' }
        : {
            exportFiles: [{ kind: 'guide', filename: `combinaciones_${symbol}_2026-10-05_103000-103009.md`, bytes: 2048 }],
            exportSummary: {
              symbol, dateFrom: '2026-10-05', dateTo: '2026-10-05',
              startTime: body.startTime ?? '10:30:00', endTime: body.endTime ?? '10:30:09',
              days: 1, combinations: 2, exportedCombinations: 2, positiveOnly: false,
              requestedDateFrom: body.dateFrom, requestedDateTo: body.dateTo, missingDates: [],
            },
          }),
    };
    return coin;
  });
  return {
    id, status: 'completed', completedUnits: coins.length * 2, totalUnits: coins.length * 2,
    combinations: 2, createdAt: nowIso(), finishedAt: nowIso(), exportOnly: true,
    coins, currentSymbol: coins.at(-1)?.symbol,
  };
}
function createJob(body) {
  const id = `qa-opt-${++state.seq}`;
  const base = {
    id, status: 'running', completedUnits: 0, totalUnits: 100, combinations: 100,
    createdAt: nowIso(), exportOnly: !!body.exportOnly, currentBlock: 0, totalBlocks: 1, blockDays: 10,
  };
  let entry;
  if (state.mode === 'multi') {
    const running = { ...base, coins: (body.symbols ?? []).map(symbol => ({ symbol, status: 'queued', completedUnits: 0, totalUnits: 2 })) };
    entry = { running, terminal: makeMultiCompleted(id, body) };
  } else if (state.mode === 'completed') {
    const count = state.rowCount;
    entry = {
      running: base,
      terminal: {
        ...base, status: 'completed', completedUnits: count || 1, totalUnits: count || 1,
        finishedAt: nowIso(), result: makeResult(body, count),
      },
    };
  } else {
    entry = { running: base, terminal: null };
  }
  state.jobs.set(id, entry);
  return entry;
}

const state = {
  seq: 0, mode: 'running', rowCount: 0,
  posts: [], gets: [], cancels: [], fileGets: [], individualPosts: [], otherMutations: [], unexpectedGets: [],
  jobs: new Map(), notFound: new Set(),
  postGate: null, getGate: null, getGateId: null, getGateEntered: 0, lateGetPayload: null, cancelGate: null,
};
const getsFor = id => state.gets.filter(x => x === id).length;

async function fulfill(route, options) {
  try { await route.fulfill(options); } catch { /* request may have been aborted by the client (late-response cases) */ }
}

try {
  browser = await launchQaBrowser();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, acceptDownloads: true });
  pageForFailure = page;
  const errors = [], rejected = [];
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  await installQaExternalGuard(page, server.url, rejected, { allowHosts: ['fonts.googleapis.com', 'fonts.gstatic.com'] });
  await page.route('**/api/**', async route => {
    const request = route.request(), method = request.method();
    const path = new URL(request.url()).pathname;
    let data = [], status = 200;
    try {
      const opt = path.match(/^\/api\/backtest\/optimizations\/([^/]+)(\/.*)?$/);
      const file = path.match(/^\/api\/backtest\/optimizations\/([^/]+)(?:\/coins\/([^/]+))?\/files\/guide$/);
      if (file) {
        const id = decodeURIComponent(file[1]), symbol = decodeURIComponent(file[2] ?? '');
        state.fileGets.push(`${id}:${symbol}`);
        const entry = state.jobs.get(id);
        const coin = entry?.terminal?.coins?.find(c => c.symbol === symbol);
        if (!entry || (symbol && (!coin || coin.status !== 'completed')) || (!symbol && !entry.terminal?.exportSummary)) {
          await fulfill(route, { status: 404, json: { code: 'OPTIMIZATION_NOT_FOUND', error: 'QA archivo no disponible' } });
          return;
        }
        try { await route.continue({ url: `${fileOrigin}${path}` }); } catch { /* download request already gone */ }
        return;
      }
      if (path === '/api/session') data = { csrf: 'qa' };
      else if (path === '/api/emergency') data = { paused: false, openEntries: 0, queuedActivations: 0 };
      else if (path === '/api/stop-protection/activity') data = { entries: [], stepPercent: 2 };
      else if (path === '/api/stop-protection/positions') data = [];
      else if (path === '/api/stop-protection/unprotected') data = { rows: [], pending: false, paused: false };
      else if (path === '/api/stop-protection/history') data = { entries: [], count: 0, coverage: { truncated: false } };
      else if (path === '/api/activation-operations') data = [];
      else if (path === '/api/daily-pnl/manual') data = null;
      else if (path === '/api/daily-pnl/robots') data = { robot: { net: '0', cost: '0', completed: 0, wins: 0, losing: 0, flat: 0, missing: 0, unverifiedFees: 0 }, tramos: { net: '0', cost: '0', completed: 0 }, observed: { net: '0', cost: '0', completed: 0 } };
      else if (path === '/api/public-ip') data = { ip: '127.0.0.1', checkedAt: Date.now() };
      else if (path === '/api/settings') data = { environment: 'demo', configured: false, profiles: [], availableModes: { demo: true, testnet: false, real: false } };
      else if (path === '/api/dashboard') data = baseDashboard();
      else if (path === '/api/presets/state') data = { presets: [] };
      else if (path === '/api/presets') data = [];
      else if (path === '/api/diagnostics/client') data = { ok: true };
      else if (path === '/api/backtest' && method === 'POST') { state.individualPosts.push(request.postDataJSON()); status = 400; data = { error: 'QA: prueba individual no esperada en este flujo' }; }
      else if (path === '/api/backtest/optimizations' && method === 'POST') {
        const body = request.postDataJSON();
        state.posts.push(body);
        if (state.postGate) await state.postGate.promise;
        const entry = createJob(body);
        data = clone(entry.running);
      } else if (opt && opt[2] === '/cancel' && method === 'POST') {
        const id = decodeURIComponent(opt[1]);
        state.cancels.push(id);
        if (state.cancelGate) await state.cancelGate.promise;
        const entry = state.jobs.get(id);
        data = entry ? { ...clone(entry.running), status: 'cancelled', finishedAt: nowIso() } : { id, status: 'cancelled' };
      } else if (opt && !opt[2] && method === 'GET') {
        const id = decodeURIComponent(opt[1]);
        state.gets.push(id);
        if (state.notFound.has(id)) {
          status = 404;
          // Deliberately different translated text: the client must decide by code only.
          data = { code: 'OPTIMIZATION_NOT_FOUND', error: 'QA_NOT_FOUND_TEXTO_DISTINTO' };
        } else {
          const entry = state.jobs.get(id);
          if (!entry) { status = 404; data = { code: 'OPTIMIZATION_NOT_FOUND', error: 'QA_NOT_FOUND_TEXTO_DISTINTO' }; }
          else if (state.getGate && state.getGateId === id) {
            state.getGateEntered++;
            await state.getGate.promise;
            data = clone(state.lateGetPayload ?? entry.terminal ?? entry.running);
          } else data = clone(entry.terminal ?? entry.running);
        }
      } else if (method === 'GET') { state.unexpectedGets.push(path); data = []; }
      else { state.otherMutations.push(`${method} ${path}`); status = 400; data = { code: 'VALIDATION_ERROR', error: `QA unexpected mutation ${path}` }; }
      await fulfill(route, { status, json: data });
    } catch (error) {
      await fulfill(route, { status: 400, json: { error: String(error?.message ?? error) } });
    }
  });

  async function reset(mode = 'running', rowCount = 0) {
    state.mode = mode; state.rowCount = rowCount;
    state.posts.length = 0; state.gets.length = 0; state.cancels.length = 0;
    state.fileGets.length = 0; fileHits.length = 0; state.individualPosts.length = 0; state.otherMutations.length = 0;
    state.jobs.clear(); state.notFound.clear();
    state.postGate = null; state.getGate = null; state.getGateId = null; state.getGateEntered = 0;
    state.lateGetPayload = null; state.cancelGate = null;
    if (page.url().startsWith('about:')) await page.goto(server.url, { waitUntil: 'domcontentloaded' });
    else {
      await page.evaluate(() => { sessionStorage.clear(); try { localStorage.clear(); } catch { /* ignore */ } window.__qaHidden = false; });
      await page.reload({ waitUntil: 'domcontentloaded' });
    }
    await page.getByRole('button', { name: 'Probar robot', exact: true }).click();
    await page.getByLabel('Desde', { exact: true }).fill('2026-10-05');
    await page.getByLabel('Hasta', { exact: true }).fill('2026-10-05');
    await page.getByLabel('Hora final · Chile').fill('10:30:09');
    await page.getByRole('button', { name: 'Buscar combinaciones', exact: true }).click();
    const optimizer = page.locator('.optimizer');
    await expect(optimizer).toBeVisible();
    return optimizer;
  }
  const setHidden = hidden => page.evaluate(value => {
    window.__qaHidden = value;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__qaHidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__qaHidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

  // --- Case 1 (double submit) + Case 2 (visibility pause/resume) + Case 3 (NOT_FOUND) ---
  {
    const optimizer = await reset('running');
    await page.evaluate(() => {
      sessionStorage.setItem('spot-backtest-optimization:ETHUSDT:false.default', 'qa-other-job');
      sessionStorage.setItem('qa-unrelated-keep', 'keep-me');
    });
    const gate = deferred();
    state.postGate = gate;
    const submit = optimizer.getByRole('button', { name: 'Buscar mejores combinaciones', exact: true });
    // Rapid triple click before the held POST can resolve: the posting guard
    // must admit exactly one create. A second, slower click attempt while
    // submitting is covered by the disabled fieldset.
    await submit.evaluate(el => { el.click(); el.click(); el.click(); });
    await waitFor(() => state.posts.length === 1, 'single POST after triple click');
    await page.waitForTimeout(300);
    assert.equal(state.posts.length, 1, 'double/triple click duplicated the POST');
    gate.resolve(); state.postGate = null;
    await expect(optimizer.getByRole('button', { name: 'Cancelar búsqueda', exact: true })).toBeVisible();
    const jobId = [...state.jobs.keys()][0];
    assert.ok(jobId, 'mock job was created');
    pass('1a navegador doble clic: un solo POST/create');

    await waitFor(() => getsFor(jobId) >= 2, 'polling reaches 2 GETs while visible');
    await setHidden(true);
    await page.waitForTimeout(400);
    const hiddenCount = getsFor(jobId);
    await page.waitForTimeout(2600);
    assert.equal(getsFor(jobId), hiddenCount, 'polling continued while the tab was hidden');
    await setHidden(false);
    await waitFor(() => getsFor(jobId) > hiddenCount, 'polling resumes on visibility return', 3000);
    pass('1b navegador pausa al ocultar la pestaña y reanudación al volver');

    state.notFound.add(jobId);
    const alert = optimizer.locator('.bt-search-feedback .alert').first();
    await expect(alert).toContainText('QA_NOT_FOUND_TEXTO_DISTINTO');
    await waitFor(async () => {
      const stored = await page.evaluate(() => ({
        btcJob: sessionStorage.getItem('spot-backtest-optimization:BTCUSDT:false.default'),
        batch: sessionStorage.getItem('spot-backtest-optimization:batch:false.default'),
        ethJob: sessionStorage.getItem('spot-backtest-optimization:ETHUSDT:false.default'),
        unrelated: sessionStorage.getItem('qa-unrelated-keep'),
      }));
      return stored.btcJob === null && stored.batch === null;
    }, 'saved BTC/batch ids removed after OPTIMIZATION_NOT_FOUND');
    const storedAfter = await page.evaluate(() => ({
      ethJob: sessionStorage.getItem('spot-backtest-optimization:ETHUSDT:false.default'),
      unrelated: sessionStorage.getItem('qa-unrelated-keep'),
    }));
    assert.equal(storedAfter.ethJob, 'qa-other-job', 'NOT_FOUND discard must keep other identifiers');
    assert.equal(storedAfter.unrelated, 'keep-me', 'NOT_FOUND discard must keep unrelated storage');
    await expect(submit).toBeEnabled();
    const getsAtDiscard = getsFor(jobId);
    await page.waitForTimeout(1600);
    assert.equal(getsFor(jobId), getsAtDiscard, 'polling continued for the discarded id');
    assert.equal(state.posts.length, 1, 'NOT_FOUND must not auto-create a new search');
    pass('1c navegador OPTIMIZATION_NOT_FOUND (por código) descarta solo ese id');
  }

  // --- Case 1 (continued): cancel with a late poll response ---
  {
    const optimizer = await reset('running');
    const submit = optimizer.getByRole('button', { name: 'Buscar mejores combinaciones', exact: true });
    await submit.click();
    await expect(optimizer.getByRole('button', { name: 'Cancelar búsqueda', exact: true })).toBeVisible();
    const jobId = [...state.jobs.keys()][0];
    await waitFor(() => getsFor(jobId) >= 1, 'first poll before cancel');
    const getGate = deferred();
    state.getGate = getGate; state.getGateId = jobId;
    state.lateGetPayload = {
      ...clone(state.jobs.get(jobId).running), status: 'completed', finishedAt: nowIso(),
      result: makeResult(state.posts[0], 7),
    };
    await waitFor(() => state.getGateEntered >= 1, 'held late poll entered', 5000);
    const cancelGate = deferred();
    state.cancelGate = cancelGate;
    await optimizer.getByRole('button', { name: 'Cancelar búsqueda', exact: true }).click();
    await waitFor(() => state.cancels.length === 1, 'cancel POST received');
    // Second click attempt while cancelling must not duplicate the cancel action.
    await optimizer.getByRole('button', { name: 'Cancelando…' }).evaluate(el => el.click()).catch(() => {});
    await page.waitForTimeout(200);
    assert.equal(state.cancels.length, 1, 'double cancel duplicated the cancel POST');
    // Late completed poll arrives after cancellation started: it must be ignored.
    getGate.resolve(); state.getGate = null;
    await page.waitForTimeout(600);
    assert.equal(await optimizer.getByRole('heading', { name: 'Mejores combinaciones' }).count(), 0, 'late completed poll reopened/showed the finished result');
    cancelGate.resolve(); state.cancelGate = null;
    await expect(optimizer.getByText('Búsqueda cancelada. Puedes cambiar los valores y comenzar otra.')).toBeVisible();
    const getsAtCancel = getsFor(jobId);
    await page.waitForTimeout(1400);
    await expect(optimizer.getByText('Búsqueda cancelada. Puedes cambiar los valores y comenzar otra.')).toBeVisible();
    assert.equal(await optimizer.getByRole('heading', { name: 'Mejores combinaciones' }).count(), 0, 'job reopened after cancellation');
    assert.equal(getsFor(jobId), getsAtCancel, 'polling resumed after cancellation');
    assert.equal(state.posts.length, 1);
    assert.equal(state.cancels.length, 1);
    pass('1d navegador cancelación: respuesta tardía ignorada, sin reapertura ni duplicados');
  }

  // --- Case 2: row counts 0/1/50/51 and 5000 with filter from page 2 + full filtered .md ---
  for (const count of [0, 1, 50, 51]) {
    const optimizer = await reset('completed', count);
    await optimizer.getByRole('button', { name: 'Buscar mejores combinaciones', exact: true }).click();
    await expect(optimizer.getByRole('heading', { name: 'Mejores combinaciones' })).toBeVisible();
    await expect(optimizer.getByText(`${count} de ${count} combinaciones coinciden`, { exact: false })).toBeVisible();
    const bodyRows = optimizer.locator('.optimizer-results-table tbody tr');
    assert.equal(await bodyRows.count(), count === 0 ? 1 : Math.min(count, 50), `visible rows for ${count}`);
    if (count === 0) await expect(optimizer.getByText('No hay combinaciones que coincidan con los filtros.')).toBeVisible();
    if (count <= 50) assert.equal(await optimizer.locator('.bt-pager').count(), 0, `no pager expected for ${count} rows`);
    if (count === 51) {
      await expect(optimizer.locator('.bt-pager').first()).toContainText('1–50 de 51');
      await optimizer.locator('.bt-pager').first().getByRole('button', { name: 'Siguiente' }).click();
      await expect(optimizer.locator('.bt-pager').first()).toContainText('51–51 de 51');
      assert.equal(await bodyRows.count(), 1);
      await expect(bodyRows.first().locator('td').nth(1)).toHaveText('51');
    }
    pass(`2a navegador filas ${count}: etiquetas/paginación correctas`);
  }
  {
    const optimizer = await reset('completed', 5000);
    await optimizer.getByRole('button', { name: 'Buscar mejores combinaciones', exact: true }).click();
    await expect(optimizer.getByRole('heading', { name: 'Mejores combinaciones' })).toBeVisible({ timeout: 20_000 });
    await expect(optimizer.getByText('5000 de 5000 combinaciones coinciden', { exact: false })).toBeVisible();
    const bodyRows = optimizer.locator('.optimizer-results-table tbody tr');
    assert.equal(await bodyRows.count(), 50);
    await expect(optimizer.locator('.bt-pager').first()).toContainText('1–50 de 5000');
    await optimizer.locator('.bt-pager').first().getByRole('button', { name: 'Siguiente' }).click();
    await expect(optimizer.locator('.bt-pager').first()).toContainText('51–100 de 5000');
    await expect(bodyRows.first().locator('td').nth(1)).toHaveText('51');
    // Filter applied while on page 2: page must reset and labels must show the filtered range.
    await optimizer.getByLabel('Mínimo Trailing BUY (%)', { exact: true }).fill('4950');
    await expect(optimizer.getByText('51 de 5000 combinaciones coinciden', { exact: false })).toBeVisible();
    await expect(optimizer.locator('.bt-pager').first()).toContainText('1–50 de 51');
    assert.equal(await bodyRows.count(), 50);
    await expect(bodyRows.first().locator('td').nth(1)).toHaveText('4950');
    // Sort BUY descending, then the .md must contain every filtered row in that order.
    const buySort = optimizer.getByRole('columnheader', { name: /Trailing BUY/ }).getByRole('button');
    await buySort.click(); // ascending
    await buySort.click(); // descending
    await expect(bodyRows.first().locator('td').nth(3)).toContainText('5.000');
    const downloadPromise = page.waitForEvent('download');
    await optimizer.getByRole('button', { name: 'Descargar informe completo (.md)', exact: true }).click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /\.md$/);
    const report = await readFile(await download.path(), 'utf8');
    assert.match(report, /Exportadas 51 de 5000 combinaciones/);
    const block = report.match(/```csv\n([\s\S]*?)\n```/)?.[1];
    assert.ok(block, 'results csv block missing from .md');
    const lines = block.replace(/\r$/, '').trim().split(/\r?\n/);
    const header = lines[0].split(';');
    const buyIndex = header.indexOf('trailing_buy');
    assert.ok(buyIndex >= 0, 'trailing_buy column missing');
    const buys = lines.slice(1).map(line => Number(line.split(';')[buyIndex]));
    assert.deepEqual(buys, Array.from({ length: 51 }, (_, i) => 5000 - i), '.md must include all 51 filtered rows in descending order (beyond the visible page)');
    pass('2b navegador 5000 filas: filtro desde página 2 resetea a página 1 y .md exporta las 51 filtradas en orden');
  }

  // --- Case 3: export-only multi-symbol, one failed coin keeps completed downloads ---
  {
    const optimizer = await reset('multi');
    await optimizer.getByLabel('Destino del reporte').selectOption('files');
    await optimizer.getByLabel('Monedas para el informe .md').fill('BTC; ETH; SOL');
    await optimizer.getByRole('button', { name: 'Generar informe .md en segundo plano', exact: true }).click();
    await expect(optimizer.getByRole('heading', { name: 'Reportes por moneda' })).toBeVisible();
    assert.equal(state.posts.length, 1);
    assert.equal(state.posts[0].exportOnly, true);
    assert.deepEqual(state.posts[0].symbols, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    const order = await optimizer.evaluate(el => [...el.querySelectorAll('section[aria-label^="Reporte "]')].map(x => x.getAttribute('aria-label')));
    assert.deepEqual(order, ['Reporte BTCUSDT', 'Reporte ETHUSDT', 'Reporte SOLUSDT']);
    const eth = optimizer.locator('section[aria-label="Reporte ETHUSDT"]');
    await expect(eth).toContainText('No se pudo generar');
    await expect(eth).toContainText('QA: ETHUSDT sin historial completo');
    assert.equal(await eth.getByRole('link', { name: /Descargar informe completo/ }).count(), 0, 'failed coin must not offer a download');
    for (const symbol of ['BTCUSDT', 'SOLUSDT']) {
      const section = optimizer.locator(`section[aria-label="Reporte ${symbol}"]`);
      await expect(section).toContainText('Archivos disponibles');
      const link = section.getByRole('link', { name: /Descargar informe completo/ });
      await expect(link).toHaveCount(1);
      const href = await link.getAttribute('href');
      assert.match(href, new RegExp(`/coins/${symbol}/files/guide$`), `download href for ${symbol}`);
      await link.evaluate((el, url) => { el.href = url; }, `${fileOrigin}${href}`);
      const downloadPromise = page.waitForEvent('download');
      await link.click();
      const download = await downloadPromise;
      assert.ok(download.suggestedFilename().includes(symbol), `filename for ${symbol}`);
      const content = await readFile(await download.path(), 'utf8');
      assert.ok(content.includes(`Informe QA ${symbol}`), `completed download preserved for ${symbol}`);
      assert.equal(content.includes('ETHUSDT'), false);
      assert.ok(fileHits.includes(symbol), `file server received the ${symbol} download`);
      assert.equal(fileHits.includes('ETHUSDT'), false, 'failed coin file must never be served');
    }
    pass('2c navegador «Solo informe .md» multi-moneda: ETH fallida no elimina descargas BTC/SOL completadas');
  }

  assert.deepEqual(errors, [], 'page errors must be empty');
  assert.deepEqual(rejected, [], 'external requests must be rejected');
  assert.equal(state.individualPosts.length, 0, 'no individual simulation must be sent in this flow');
  assert.deepEqual(state.otherMutations, [], 'no unexpected mutation requests');
  console.log(`\nAll ${passed.length} optimization-flow QA cases passed:`);
  for (const name of passed) console.log(`  PASS ${name}`);
} catch (error) {
  await captureQaFailure(pageForFailure, { script: 'optimization-flow-qa.mjs', error }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
  await new Promise(resolve => fileServer.close(resolve));
}
