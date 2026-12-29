// M33: benchmark aislado del coste de pintar 500 filas de Robots en navegador.
// Build propio en .logs/qa-m33-build (vite, sin typecheck: ese va aparte) servido con
// startQaStaticServer + launchQaBrowser de qa-server.mjs y API sintética mockeada
// (500 robots en el grupo Ahora, el de columnas de mercado más pesado). Sin datos privados.
// Escenario primario: remontar las filas pintadas cambiando de grupo (Repetición -> Ahora),
// medido dentro de la página desde el clic hasta el 2.º requestAnimationFrame. Las filas
// pintadas se detectan en el DOM (500 sin paginación; una página tras paginar en M33).
// Regla M33 fijada antes de medir: solo hay paginación si ese p50 supera los ~450ms
// del servidor (M31 midió presetStateViews 500 en p50 ≈306ms); el resto se documenta.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

const COUNT = Number(process.env.BENCH_PAINT_COUNT ?? 500);
const REPS = Number(process.env.BENCH_PAINT_REPS ?? 15);
const WARMUP = 3;
const COLD_REPS = Number(process.env.BENCH_PAINT_COLD_REPS ?? 5);
const SERVER_M33_REF_MS = 450;
const SERVER_M31_P50_MS = 306;
const OPENING = '10:30';
const STATE_VERSION = 'qa-m33-state-v1';
const MARKET_VERSION = 'qa-m33-market-v1';
const DEFAULT_DIST = resolve('.logs/qa-m33-build');
const DIST = resolve(process.env.QA_DIST ?? DEFAULT_DIST);
const SKIP_BUILD = process.env.BENCH_PAINT_SKIP_BUILD === '1';
const KEEP_BUILD = process.env.BENCH_PAINT_KEEP_BUILD === '1';
assert.ok(Number.isInteger(COUNT) && COUNT > 0, 'BENCH_PAINT_COUNT debe ser un entero positivo');
assert.ok(Number.isInteger(REPS) && REPS > 0, 'BENCH_PAINT_REPS debe ser un entero positivo');

let builtByScript = false;
if (!SKIP_BUILD) {
  console.log(`[m33] build propio -> ${DIST}`);
  execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', DIST, '--emptyOutDir'], { stdio: 'inherit' });
  builtByScript = true;
}
assert.ok(existsSync(resolve(DIST, 'index.html')), `Falta el build en ${DIST}; compila con: node node_modules/vite/bin/vite.js build --outDir .logs/qa-m33-build --emptyOutDir`);

// --- Datos sintéticos deterministas: 500 robots inmediatos (grupo Ahora) ---
const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT', 'DOGEUSDT', 'BNBUSDT', 'LINKUSDT'];
const at = '2026-01-01T00:00:00.000Z';
const probabilityFor = i => ({
  moneda: SYMBOLS[i % SYMBOLS.length], fecha_sesion: '2026-01-01',
  probabilidad: 50 + ((i * 7) % 45), clasificacion: i % 3 === 0 ? 'FAVORABLE' : 'NORMAL',
  retorno_1d: ((i % 13) - 6) / 2, retorno_3d: ((i % 17) - 8) / 2,
  racha_roja: i % 5, movimiento_fuerte_5d: i % 4 === 0, calculatedAt: '2026-01-01T15:00:00.000Z',
});
const changesFor = i => ({ session: `${(i % 21) - 10}.00`, sessionLowDistance: `${(i % 9) - 4}.50` });
const lastRunFor = (i, symbol) => ({
  id: `run-${i}`, presetId: `m33-${i}`, environment: 'demo', config: { symbol },
  status: 'COMPLETED', finishedAt: at, createdAt: at, updatedAt: at,
  buyCost: '100', realizedPnl: '1.50', realizedPercent: '1.50', feesComplete: true,
  capitalReserved: '100', entrySubmitted: true, exitSubmitted: true, tradingDisabled: true,
  entryClientId: `buy-m33-${i}`, exitClientId: `sell-m33-${i}`,
  entryOrder: { symbol, orderId: 1000 + i, clientOrderId: `buy-m33-${i}`, side: 'BUY', type: 'MARKET', status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '100' },
  exitOrder: { symbol, orderId: 2000 + i, clientOrderId: `sell-m33-${i}`, side: 'SELL', type: 'MARKET', status: 'FILLED', origQty: '1', executedQty: '1', cummulativeQuoteQty: '101.50' },
});
const operational = Array.from({ length: COUNT }, (_, i) => ({
  id: `m33-${i}`, sortOrder: i + 1, environment: 'demo', revision: 1, createdAt: at, updatedAt: at,
  changes: {},
  ...(i % 2 === 0 ? { lastRun: lastRunFor(i, SYMBOLS[i % SYMBOLS.length]) } : {}),
  config: {
    symbol: SYMBOLS[i % SYMBOLS.length], capitalMode: 'amount', capital: 100, reservePercent: 1,
    entryTrailingPercent: 0.5, activationMode: 'none', activationValue: 0,
    exitMode: 'trailing', exitPercent: 1, sellPercent: 100, partialConfirmed: false,
  },
}));
const marketRows = operational.map((p, i) => ({
  id: p.id, environment: p.environment, revision: 1, updatedAt: at,
  config: { symbol: p.config.symbol }, changes: changesFor(i),
  marketOpeningTime: OPENING, probability: probabilityFor(i),
}));
const requestCounts = {};

async function installMocks(page, serverUrl, rejected) {
  await installQaExternalGuard(page, serverUrl, rejected, { allowHosts: ['fonts.googleapis.com', 'fonts.gstatic.com'] });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    requestCounts[path] = (requestCounts[path] ?? 0) + 1;
    let data = [];
    if (path === '/api/presets/state') {
      // Como el servidor real: con `since` y sin cambios solo llega la versión (sin filas).
      data = url.searchParams.has('since') ? { version: STATE_VERSION } : { version: STATE_VERSION, presets: operational };
    } else if (path === '/api/presets' && url.searchParams.get('view') === 'market') {
      data = url.searchParams.get('since') === MARKET_VERSION
        ? { version: MARKET_VERSION }
        : { version: MARKET_VERSION, presets: marketRows };
    } else if (path === '/api/presets') data = operational;
    else if (path === '/api/session') data = { csrf: 'fixture' };
    else if (path === '/api/settings') data = { environment: 'demo', profiles: [], availableModes: { demo: true, real: true }, marketOpeningTime: OPENING };
    else if (path === '/api/environment') data = { ok: true };
    else if (path === '/api/system') data = { storage: { running: false, deferred: false, count: 0, databaseBytes: 1024, walBytes: 0, freeBytes: 1073741824 }, mode: 'production', uptimeSeconds: 10, environment: 'demo', stream: 'Prueba local', denied: [], priority: { paused: false }, eventLoop: { maxMs: 1, p99Ms: 1, utilization: 0 }, server: { responding: true, time: new Date().toISOString() }, environments: [] };
    else if (path === '/api/emergency') data = { paused: false, openEntries: 0, queuedActivations: 0 };
    else if (path === '/api/stop-protection/activity') data = { entries: [], stepPercent: 2 };
    else if (path === '/api/stop-protection/positions') data = url.searchParams.get('view') === 'versioned' ? { version: 'qa-m33-pos-v1', positions: [] } : [];
    else if (path === '/api/stop-protection/unprotected') data = { rows: [], pending: false, paused: false };
    else if (path === '/api/stop-protection/history') data = { entries: [], count: 0, coverage: { truncated: false } };
    else if (path === '/api/activations') data = [];
    else if (path === '/api/activation-operations') data = [];
    else if (path === '/api/daily-pnl/manual') data = { day: url.searchParams.get('day') ?? '', since: Date.now() - 86400000, net: '0', cost: '0', sales: 0, pending: 0, estimated: 0, interrupted: 0, capturing: false };
    else if (path === '/api/daily-pnl/robots') data = { robot: { net: '0', cost: '0', completed: 0, wins: 0, losing: 0, flat: 0, missing: 0, unverifiedFees: 0 }, tramos: { net: '0', cost: '0', completed: 0 }, observed: { net: '0', cost: '0', completed: 0 } };
    else if (path === '/api/public-ip') data = { ip: '127.0.0.1', checkedAt: Date.now() };
    else if (path === '/api/settings/telegram') data = { stepPercent: 3, configured: false, chatId: '' };
    else if (path === '/api/security/passkeys') data = { passkeys: [], recoveryCodesRemaining: 0 };
    else if (path === '/api/invitations') data = { invitations: [] };
    else if (path === '/api/dashboard') data = baseDashboard({ environment: 'demo', stream: 'Demo', bots: [], botsVersion: 'qa-m33-v1', historyVersion: 'qa-m33-hv1' });
    else if (path === '/api/coin-symbols') data = SYMBOLS;
    else if (path === '/api/coin-stats') data = { count: 0, page: Number(url.searchParams.get('page') ?? 1), activity: [], movements: [], days: [], sources: { manual: { net: 0, count: 0 }, observed: { net: 0, count: 0 }, tiers: { net: 0, count: 0 }, robot: { net: 0, count: 0 } }, summary: { net: 0, cost: 0, gains: 0, losses: 0, wins: 0, losing: 0, flat: 0, completed: 0, pending: 0, incompleteFees: 0, interrupted: 0, missingCost: 0, cancelled: 0, missed: 0, errors: 0, maxDrop: 0 } };
    else if (path.includes('/portfolio')) data = { environment: 'demo', holdings: [] };
    await route.fulfill({ json: data });
  });
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
function summarize(name, times) {
  const sorted = [...times].sort((a, b) => a - b);
  const sum = times.reduce((a, b) => a + b, 0);
  return {
    name, n: times.length,
    p50: Number(percentile(sorted, 0.5).toFixed(2)), p95: Number(percentile(sorted, 0.95).toFixed(2)),
    max: Number((sorted.at(-1) ?? 0).toFixed(2)), mean: Number((times.length ? sum / times.length : 0).toFixed(2)),
    times: times.map(t => Number(t.toFixed(2))),
  };
}
const settleFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
async function timedGroupClick(page, label) {
  return page.evaluate(async target => {
    const button = [...document.querySelectorAll('.preset-group-selector button')].find(b => b.textContent.includes(target));
    if (!button) throw new Error(`Grupo no encontrado: ${target}`);
    performance.clearMarks(); performance.clearMeasures();
    performance.mark('m33-start');
    button.click();
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      performance.mark('m33-end');
      performance.measure('m33-paint', 'm33-start', 'm33-end');
      resolve(performance.now() - performance.getEntriesByType('mark').find(m => m.name === 'm33-start').startTime);
    })));
  }, label);
}
async function clickGroupSettled(page, label) {
  await page.evaluate(async target => {
    const button = [...document.querySelectorAll('.preset-group-selector button')].find(b => b.textContent.includes(target));
    if (!button) throw new Error(`Grupo no encontrado: ${target}`);
    button.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, label);
}
async function timedSortToggle(page) {
  return page.evaluate(async () => {
    const button = document.querySelector('button[aria-label="Ordenar por Moneda"]');
    if (!button) throw new Error('Botón de orden por moneda no encontrado');
    performance.clearMarks(); performance.clearMeasures();
    performance.mark('m33-start');
    button.click();
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      performance.mark('m33-end');
      performance.measure('m33-paint', 'm33-start', 'm33-end');
      resolve(performance.now() - performance.getEntriesByType('mark').find(m => m.name === 'm33-start').startTime);
    })));
  });
}
const rowCount = page => page.locator('.presets-table tbody tr').count();
// Filas realmente pintadas en el DOM: 500 sin paginación, una página tras paginar (M33).
let EXPECTED_PAINTED = COUNT;
async function waitPaintedRows(page) {
  await page.waitForFunction(() => document.querySelectorAll('.presets-table tbody tr').length > 0, undefined, { timeout: 30000 });
  await page.evaluate(settleFrames);
  return rowCount(page);
}
async function remountReps(page, reps, warmup) {
  const times = [];
  for (let i = 0; i < warmup + reps; i++) {
    await clickGroupSettled(page, 'Repetición');
    assert.equal(await rowCount(page), 0, 'Repetición sintética debe quedar vacía antes de remontar');
    const ms = await timedGroupClick(page, 'Ahora');
    assert.equal(await rowCount(page), EXPECTED_PAINTED, 'Ahora debe pintar la ventana esperada');
    if (i >= warmup) times.push(ms);
  }
  return times;
}
async function gotoRobots500(page, serverUrl) {
  await page.goto(serverUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Robots', exact: true }).click();
  const selector = page.getByRole('group', { name: 'Tabla de robots', exact: true });
  await selector.getByRole('button', { name: /Ahora/ }).click();
  return waitPaintedRows(page);
}

const server = await startQaStaticServer(DIST);
let browser, pageForFailure;
const contexts = [];
try {
  browser = await launchQaBrowser();
  const errors = [], rejected = [];
  const scenarios = {};

  // Carga fría (arranque + primer pintado): contexto nuevo por repetición, 1 de calentamiento.
  const coldTimes = [];
  for (let i = 0; i < 1 + COLD_REPS; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    contexts.push(context);
    const coldPage = await context.newPage();
    pageForFailure = coldPage;
    coldPage.on('pageerror', error => { errors.push(error.message); console.log(`[m33] pageerror: ${error.message}`); });
    await installMocks(coldPage, server.url, rejected);
    const t0 = performance.now();
    await gotoRobots500(coldPage, server.url);
    await coldPage.evaluate(settleFrames);
    const ms = performance.now() - t0;
    await context.close();
    if (i >= 1) coldTimes.push(ms);
  }
  scenarios.coldLoad = summarize('cold load to painted rows (boot included)', coldTimes);
  console.log(`${scenarios.coldLoad.name}: p50=${scenarios.coldLoad.p50}ms p95=${scenarios.coldLoad.p95}ms max=${scenarios.coldLoad.max}ms n=${scenarios.coldLoad.n}`);

  // Página principal: remontajes y reordenaciones dentro de la página (sin arranque).
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  contexts.push(context);
  const page = await context.newPage();
  pageForFailure = page;
  page.on('pageerror', error => { errors.push(error.message); console.log(`[m33] pageerror: ${error.message}`); });
  await installMocks(page, server.url, rejected);
  EXPECTED_PAINTED = await gotoRobots500(page, server.url);
  const domNodes = await page.evaluate(() => ({
    table: document.querySelector('.presets-table')?.querySelectorAll('*').length ?? 0,
    document: document.querySelectorAll('*').length,
  }));
  console.log(`[m33] ${COUNT} filas filtradas, ${EXPECTED_PAINTED} pintadas; nodos en tabla=${domNodes.table} documento=${domNodes.document}`);

  // Etiqueta página vs. total filtrado y selección/lotes sobre el total completo (M33).
  if (COUNT > 50) {
    const nav = page.getByRole('navigation', { name: 'Paginación de robots' });
    await nav.waitFor();
    const navText = (await nav.textContent())?.trim() ?? '';
    assert.match(navText, new RegExp(`Página 1 de \\d+ · mostrando ${EXPECTED_PAINTED} de ${COUNT} robots filtrados`));
    console.log(`[m33] paginación: ${navText}`);
  }
  const selectButton = page.getByRole('button', { name: new RegExp(`Seleccionar disponibles \\(${COUNT}\\)`) });
  assert.ok(((await selectButton.textContent()) ?? '').includes(`(${COUNT})`), 'la selección debe cubrir todo el filtro, no solo la página');
  console.log(`[m33] selección sobre el total filtrado: (${COUNT}) disponibles`);

  scenarios.remount = summarize(`remount ${EXPECTED_PAINTED} painted rows of ${COUNT} filtered switching group (Repetición -> Ahora)`, await remountReps(page, REPS, WARMUP));
  console.log(`${scenarios.remount.name}: p50=${scenarios.remount.p50}ms p95=${scenarios.remount.p95}ms max=${scenarios.remount.max}ms n=${scenarios.remount.n}`);

  const sortTimes = [];
  for (let i = 0; i < WARMUP + REPS; i++) {
    const ms = await timedSortToggle(page);
    assert.equal(await rowCount(page), EXPECTED_PAINTED);
    if (i >= WARMUP) sortTimes.push(ms);
  }
  scenarios.sortToggle = summarize('re-render + reorder painted rows (sort toggle)', sortTimes);
  console.log(`${scenarios.sortToggle.name}: p50=${scenarios.sortToggle.p50}ms p95=${scenarios.sortToggle.p95}ms max=${scenarios.sortToggle.max}ms n=${scenarios.sortToggle.n}`);

  // Diagnóstico informativo: cuánto del remontaje es trabajo del hilo principal
  // (longtasks), cuánto cuesta un DOM crudo equivalente y cuánto un microbench Intl.
  const diagnostics = {};
  diagnostics.remountLongtasks = [];
  for (let i = 0; i < 3; i++) {
    await clickGroupSettled(page, 'Repetición');
    diagnostics.remountLongtasks.push(await page.evaluate(async () => {
      window.__m33Tasks ??= [];
      window.__m33Observer ??= new PerformanceObserver(list => { for (const e of list.getEntries()) window.__m33Tasks.push({ startTime: e.startTime, duration: e.duration }); });
      window.__m33Observer.observe({ entryTypes: ['longtask'] });
      window.__m33Tasks.length = 0;
      const t0 = performance.now();
      [...document.querySelectorAll('.preset-group-selector button')].find(b => b.textContent.includes('Ahora'))?.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise(resolve => setTimeout(resolve, 300));
      const tasks = window.__m33Tasks.filter(t => t.startTime >= t0 - 1);
      return { wallMs: Number((performance.now() - t0).toFixed(2)), taskSumMs: Number(tasks.reduce((s, t) => s + t.duration, 0).toFixed(2)), taskCount: tasks.length, maxTaskMs: Number(Math.max(0, ...tasks.map(t => t.duration)).toFixed(2)) };
    }));
    assert.equal(await rowCount(page), EXPECTED_PAINTED);
  }
  // DOM crudo de COUNT filas como contraste (sin React ni formato Intl por fila).
  diagnostics.rawDom = [];
  for (let i = 0; i < 3; i++) {
    diagnostics.rawDom.push(await page.evaluate(async count => {
      const cell = '<td>BTCUSDT 100,00 USDT Trailing 0,50% Finalizado Sí —</td>';
      const html = `<table class="presets-table readable-presets">${`<tr>${cell.repeat(16)}</tr>`.repeat(count)}</table>`;
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-100000px;top:0;width:1440px;pointer-events:none';
      document.body.append(host);
      const t0 = performance.now();
      host.innerHTML = html;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ms = performance.now() - t0;
      const nodes = host.querySelectorAll('*').length;
      host.remove();
      return { ms: Number(ms.toFixed(2)), nodes };
    }, COUNT));
  }
  diagnostics.intl = await page.evaluate(() => {
    const t0 = performance.now();
    let s = 0;
    for (let i = 0; i < 2000; i++) s += new Date('2026-01-01T00:00:00.000Z').toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Santiago' }).length;
    const t1 = performance.now();
    for (let i = 0; i < 5000; i++) s += (1234.56).toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).length;
    return { dateLocaleString2000Ms: Number((t1 - t0).toFixed(2)), numberLocaleString5000Ms: Number((performance.now() - t1).toFixed(2)), checksum: s };
  });
  console.log(`[m33] diagnóstico: longtasks=${JSON.stringify(diagnostics.remountLongtasks)} rawDom=${JSON.stringify(diagnostics.rawDom)} intl=${JSON.stringify(diagnostics.intl)}`);

  // Mini escenario móvil (solo informativo): mismo remontaje a 390px con tarjetas M16.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(settleFrames);
  scenarios.remountMobile390 = summarize('remount painted rows at 390px (informative)', await remountReps(page, Math.min(7, REPS), 1));
  console.log(`${scenarios.remountMobile390.name}: p50=${scenarios.remountMobile390.p50}ms p95=${scenarios.remountMobile390.p95}ms max=${scenarios.remountMobile390.max}ms n=${scenarios.remountMobile390.n}`);

  assert.deepEqual(errors, [], 'sin errores de página');
  assert.deepEqual(rejected, [], 'sin peticiones externas rechazadas');

  const dominates = scenarios.remount.p50 > SERVER_M33_REF_MS;
  const verdict = {
    primaryScenario: scenarios.remount.name,
    paintedRows: EXPECTED_PAINTED,
    primaryP50Ms: scenarios.remount.p50,
    serverReferenceMs: SERVER_M33_REF_MS,
    serverM31P50Ms: SERVER_M31_P50_MS,
    ratioPrimaryToM33Ref: Number((scenarios.remount.p50 / SERVER_M33_REF_MS).toFixed(3)),
    ratioPrimaryToM31P50: Number((scenarios.remount.p50 / SERVER_M31_P50_MS).toFixed(3)),
    dominatesServer: dominates,
    decision: dominates
      ? 'El DOM domina: paginar localmente la tabla etiquetando página vs. total filtrado, sin limitar lotes ni exportaciones.'
      : 'La ventana pintada no supera la referencia del servidor: sin paginación bastaría la tabla completa; con ella, esta cifra es el coste tras paginar.',
  };
  console.log(`[m33] veredicto: ${verdict.decision} (primario p50=${verdict.primaryP50Ms}ms vs ${SERVER_M33_REF_MS}ms, ratio=${verdict.ratioPrimaryToM33Ref})`);
  console.log(JSON.stringify({
    benchmark: 'scripts/benchmark-paint.mjs (M33)', node: process.version, platform: process.platform, arch: process.arch,
    browser: browser.version(), at: new Date().toISOString(), count: COUNT, domNodes,
    serverReference: { m33RefMs: SERVER_M33_REF_MS, m31P50Ms: SERVER_M31_P50_MS },
    scenarios, verdict, diagnostics, requestCounts,
  }, null, 2));
} catch (error) {
  await captureQaFailure(pageForFailure, { script: 'benchmark-paint.mjs', error }).catch(() => {});
  throw error;
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close();
  await server.close();
  if (builtByScript && !KEEP_BUILD && DIST === DEFAULT_DIST) {
    rmSync(DIST, { recursive: true, force: true });
    console.log(`[m33] build temporal eliminado: ${DIST}`);
  }
}
