import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { configSchema } from '../server/rules.ts';
import { demoSymbols } from '../server/demo.ts';
import { baseDashboard, captureQaFailure, installQaExternalGuard, launchQaBrowser, startQaStaticServer } from './qa-server.mjs';

// M20 isolated QA: Real save -> session-only POST /activations/prepare ->
// ExecutionReviewDialog. Minimal passkey model mirroring server route-policy:
// POST /presets, PUT /presets/:id and POST /activations are timed approval-real
// actions, so the first Real mutation answers 428 and a fake WebAuthn assertion
// unlocks the session; later Real mutations are not challenged again.
// Cancelling in the dialog (Escape and separately "Volver") must leave the robot
// saved without ever sending POST /activations.
const server = await startQaStaticServer();
let browser, pageForFailure;
try {
  browser = await launchQaBrowser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  pageForFailure = page;
  page.setDefaultTimeout(10_000);

  const errors = [], rejected = [], unexpected = [];
  await installQaExternalGuard(page, server.url, rejected, { allowHosts: ['fonts.googleapis.com', 'fonts.gstatic.com'] });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__qaConfirms = [];
    window.__qaAuthCalls = 0;
    window.confirm = message => { window.__qaConfirms.push(String(message)); return true; };
    class FakePublicKeyCredential { }
    window.PublicKeyCredential = FakePublicKeyCredential;
    const encoder = new TextEncoder();
    const buffer = value => value instanceof ArrayBuffer ? value : new Uint8Array(value).buffer;
    const jsonBuffer = value => encoder.encode(JSON.stringify(value)).buffer;
    const base64url = value => {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      let text = '';
      for (const byte of bytes) text += String.fromCharCode(byte);
      return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        async get(options) {
          window.__qaAuthCalls++;
          const id = 'cred-1';
          return {
            id, rawId: buffer(encoder.encode(id)), type: 'public-key',
            response: {
              clientDataJSON: jsonBuffer({ type: 'webauthn.get', challenge: base64url(buffer(options?.publicKey?.challenge)), origin: location.origin }),
              authenticatorData: new Uint8Array(37).buffer,
              signature: new Uint8Array(64).buffer,
              userHandle: null,
            },
            authenticatorAttachment: 'platform',
            getClientExtensionResults: () => ({}),
          };
        },
      },
    });
  });

  let presets = [], mutationSeq = 0, stampSeq = 0, activationSeq = 0, approvalSeq = 0;
  let escapeCancelled = false, escapeError = '';
  let robotUnlocked = false, marketJson = '', marketVersion = 'qa-market-0', marketVersionSeq = 0;
  const epoch = Date.now();
  const stamp = () => new Date(epoch + (++stampSeq) * 1000).toISOString();
  const receipts = new Map(), proposals = new Map(), pendingApprovals = new Map();
  const presetSaves = [], prepareCalls = [], activationAttempts = [], approvalRequests = [], queuedJobs = [];
  const findPreset = id => presets.find(p => p.id === id);
  const resourceOf = preset => ({
    id: preset.id, symbol: preset.config.symbol, environment: preset.environment,
    capital: preset.config.capital, capitalMode: preset.config.capitalMode, loop: !!preset.config.loop,
  });
  // Returns true when the 428 challenge was already fulfilled and handling stops.
  const challengeRealMutation = async (route, body, action, resources) => {
    const { approvalId, approvalResponse, ...cleanBody } = body ?? {};
    if (approvalId) {
      if (!pendingApprovals.has(approvalId) || approvalResponse?.id !== 'cred-1') {
        await route.fulfill({ status: 409, json: { code: 'APPROVAL_ALREADY_USED', error: 'La confirmación ya fue utilizada.' } });
        return { handled: true, cleanBody };
      }
      pendingApprovals.delete(approvalId);
      robotUnlocked = true;
      return { handled: false, cleanBody };
    }
    if (robotUnlocked) return { handled: false, cleanBody };
    approvalSeq++;
    const id = randomUUID();
    pendingApprovals.set(id, action);
    approvalRequests.push(action);
    await route.fulfill({
      status: 428,
      json: {
        code: 'APPROVAL_REQUIRED', error: 'Confirma esta acción con una llave de acceso.',
        approval: {
          approvalId: id, action, expiresAt: new Date(Date.now() + 120_000).toISOString(),
          summary: { action, environment: 'real', resources },
          options: {
            challenge: `qa-challenge-${approvalSeq}`, rpId: '127.0.0.1',
            allowCredentials: [{ id: 'cred-1', type: 'public-key', transports: ['internal'] }],
            timeout: 120_000, userVerification: 'required',
          },
        },
      },
    });
    return { handled: true, cleanBody };
  };

  await page.route('**/api/**', async route => {
    const request = route.request();
    const { pathname: path, searchParams: q } = new URL(request.url());
    const method = request.method();
    if (path === '/api/diagnostics/client') return route.fulfill({ status: 204 });
    if (path === '/api/session') return route.fulfill({ json: { csrf: 'qa-csrf', profileId: 'personal', contextVersion: 'qa-context-v1', mode: 'local' } });

    if (method !== 'GET') {
      let body = {};
      try { body = request.postDataJSON() ?? {}; } catch { body = {}; }
      if (path === '/api/presets' && method === 'POST') {
        const real = body.preset?.environment === 'real';
        const { handled, cleanBody } = real
          ? await challengeRealMutation(route, body, 'Crear borrador de configuración de robot', [resourceOf(body.preset)])
          : { handled: false, cleanBody: body };
        if (handled) return;
        const { id, preset } = cleanBody;
        configSchema.parse(preset.config);
        assert.equal(Object.prototype.hasOwnProperty.call(preset, 'revision'), false);
        assert.equal(findPreset(id), undefined, 'a preset id must be created only once');
        const now = stamp();
        const saved = { ...preset, id, revision: 0, changes: {}, createdAt: now, updatedAt: now };
        presets.push(saved); mutationSeq++;
        presetSaves.push({ method, path, id, body: structuredClone(cleanBody) });
        return route.fulfill({ json: saved });
      }
      if (path.startsWith('/api/presets/') && method === 'PUT') {
        const id = decodeURIComponent(path.split('/').at(-1));
        const real = body.environment === 'real';
        const { handled, cleanBody } = real
          ? await challengeRealMutation(route, body, 'Guardar configuración de robot', [{ ...resourceOf(body), id }])
          : { handled: false, cleanBody: body };
        if (handled) return;
        const existing = findPreset(id);
        if (!existing) return route.fulfill({ status: 404, json: { code: 'PRESET_NOT_FOUND', error: 'Robot no encontrado.' } });
        if (cleanBody.revision !== (existing.revision ?? 0)) {
          return route.fulfill({ status: 409, json: { code: 'PRESET_CONFLICT', error: 'La configuración del robot cambió mientras se editaba.' } });
        }
        configSchema.parse(cleanBody.config);
        const saved = { ...existing, ...cleanBody, revision: (existing.revision ?? 0) + 1, updatedAt: stamp() };
        presets = presets.map(p => p.id === id ? saved : p); mutationSeq++;
        presetSaves.push({ method, path, id, revision: cleanBody.revision, body: structuredClone(cleanBody) });
        return route.fulfill({ json: saved });
      }
      if (path === '/api/activations/prepare' && method === 'POST') {
        // Session-only (server/route-policy.ts): this issues the proposal the dialog reviews.
        const saved = findPreset(body.ids?.[0]);
        if (body.ids?.length !== 1 || !saved || saved.environment !== 'real'
          || body.confirmedReal?.[saved.id] !== saved.updatedAt) {
          prepareCalls.push({ body: structuredClone(body), proposalId: null });
          return route.fulfill({ status: 409, json: { code: 'EXECUTION_CONFIRMATION_REQUIRED', error: 'No se pudo comprobar la propuesta de activación.' } });
        }
        const proposalId = randomUUID();
        proposals.set(proposalId, { presetId: saved.id, consumed: false });
        prepareCalls.push({ body: structuredClone(body), proposalId });
        return route.fulfill({
          json: {
            id: proposalId, account: '••••QA42',
            rows: [{
              id: saved.id, environment: saved.environment, config: structuredClone(saved.config),
              updatedAt: saved.updatedAt, effectiveStart: saved.config.scheduledLocal ? 'scheduled' : 'now',
            }],
          },
        });
      }
      if (path === '/api/activations' && method === 'POST') {
        const targets = (body.ids ?? []).map(id => findPreset(id)).filter(Boolean);
        const real = targets.some(p => p.environment === 'real');
        const { handled, cleanBody } = real
          ? await challengeRealMutation(route, body, 'Activar robots', targets.map(resourceOf))
          : { handled: false, cleanBody: body };
        if (handled) return;
        activationAttempts.push(structuredClone(cleanBody));
        const proposal = proposals.get(cleanBody.proposalId);
        const target = targets[0];
        if (!target || cleanBody.ids?.length !== 1 || !proposal || proposal.consumed || proposal.presetId !== target.id
          || cleanBody.confirmedReal?.[target.id] !== target.updatedAt
          || typeof cleanBody.operationId !== 'string' || !cleanBody.operationId) {
          return route.fulfill({ status: 409, json: { code: 'EXECUTION_CONFIRMATION_REQUIRED', error: 'La propuesta de activación no es válida.' } });
        }
        proposal.consumed = true;
        const at = stamp();
        const activationId = `qa-activation-${++activationSeq}`;
        const job = { id: activationId, presetId: target.id, symbol: target.config.symbol, environment: target.environment, status: 'queued', createdAt: at };
        queuedJobs.push(job);
        const receipt = {
          version: 1, operationId: cleanBody.operationId, createdAt: at,
          rows: [{ presetId: target.id, symbol: target.config.symbol, environment: target.environment, activationId, state: 'queued' }],
          jobs: [job],
        };
        receipts.set(receipt.operationId, receipt);
        return route.fulfill({ status: 202, json: receipt });
      }
      unexpected.push(`${method} ${path}`);
      return route.fulfill({ status: 404, json: { code: 'QA_UNMOCKED_API', error: `Unexpected mutation ${method} ${path}` } });
    }

    let data;
    if (path === '/api/emergency') data = { paused: false, openEntries: 0, queuedActivations: 0 };
    else if (path === '/api/settings') data = { environment: 'demo', availableModes: { demo: true, testnet: true, real: true }, profiles: [], stopProtectionProfiles: [] };
    else if (path === '/api/dashboard') data = baseDashboard({ environment: q.get('environment') ?? 'demo' });
    else if (path === '/api/presets/state') data = { version: `qa-state-${mutationSeq}-${presets.length}-${presets.reduce((sum, p) => sum + (p.revision ?? 0), 0)}`, presets };
    else if (path === '/api/presets' && q.get('view') === 'market') {
      const rows = presets.map(preset => ({
        id: preset.id, environment: preset.environment, revision: preset.revision, updatedAt: preset.updatedAt,
        config: { symbol: preset.config.symbol, loop: preset.config.loop }, changes: preset.changes ?? {},
        marketOpeningTime: preset.marketOpeningTime, probability: preset.probability,
        probabilityError: preset.probabilityError, marketError: preset.marketError,
      }));
      const json = JSON.stringify(rows);
      if (json !== marketJson) { marketJson = json; marketVersion = `qa-market-${++marketVersionSeq}`; }
      data = q.get('since') === marketVersion ? { version: marketVersion } : { version: marketVersion, presets: rows };
    }
    else if (path === '/api/presets') data = presets;
    else if (path === '/api/activations') data = queuedJobs;
    else if (path === '/api/activation-operations') data = [];
    else if (path.startsWith('/api/activation-operations/')) {
      const id = decodeURIComponent(path.split('/')[3] ?? '');
      if (!receipts.has(id)) return route.fulfill({ status: 404, json: { code: 'ACTIVATION_OPERATION_NOT_FOUND', error: 'Not found' } });
      return route.fulfill({ json: receipts.get(id) });
    }
    else if (path === '/api/stop-protection/positions' && q.get('view') === 'versioned') {
      data = q.get('since') === 'qa-positions-v1' ? { version: 'qa-positions-v1' } : { version: 'qa-positions-v1', positions: [] };
    }
    else if (path === '/api/stop-protection/positions') data = [];
    else if (path === '/api/stop-protection/unprotected') data = { environment: 'demo', at: new Date().toISOString(), pending: false, rows: [] };
    else if (path === '/api/stop-protection/activity') data = { stepPercent: 1, items: [], entries: [] };
    else if (path === '/api/stop-protection/history') data = { entries: [], count: 0, coverage: {} };
    else if (path === '/api/symbols') data = demoSymbols;
    else if (path.startsWith('/api/price/')) data = { price: '64250' };
    else if (path === '/api/public-ip') data = { ip: '127.0.0.1', checkedAt: Date.now() };
    else if (path === '/api/system') data = { storage: { running: false, deferred: false, count: 0, databaseBytes: 1024, walBytes: 0, freeBytes: 1024 ** 3 }, mode: 'stable', uptimeSeconds: 10, environment: 'demo', stream: 'Prueba local', denied: [], priority: { paused: false }, eventLoop: { maxMs: 1, p99Ms: 1, utilization: 0 } };
    else if (path === '/api/events') data = [];
    else if (path === '/api/daily-pnl/robots') data = { robot: { net: '0', cost: '0', completed: 0, wins: 0, losing: 0, flat: 0, missing: 0, unverifiedFees: 0 }, tramos: { net: '0', cost: '0', completed: 0 }, observed: { net: '0', cost: '0', completed: 0 } };
    else if (path === '/api/daily-pnl/manual') data = null;
    else if (path === '/api/settings/telegram') data = { stepPercent: 3, configured: false, chatId: '' };
    else {
      unexpected.push(`${method} ${path}`);
      return route.fulfill({ status: 404, json: { code: 'QA_UNMOCKED_API', error: `Unmocked API route ${path}` } });
    }
    return route.fulfill({ json: data });
  });

  const formDialog = page.locator('.compact-robot-modal');
  const reviewDialog = page.locator('[data-execution-review="true"]');
  const assertReview = async (symbol, amount) => {
    await expect(reviewDialog).toBeVisible();
    await expect(reviewDialog.getByRole('heading', { name: /1 de 1 robots usarán dinero real/ })).toBeVisible();
    await expect(reviewDialog.getByText(/Cuenta .*QA42/)).toBeVisible();
    const row = await reviewDialog.locator('.execution-review-rows li').textContent();
    assert.match(row, new RegExp(symbol));
    assert.match(row, /Binance Real/);
    assert.match(row, new RegExp(`${amount} USDT`));
    assert.match(row, /Ahora/);
    assert.match(row, /Trailing SELL 1 % · Venta 100 %/);
    await expect(reviewDialog.getByText(`${amount} USDT fijos por ronda`, { exact: true })).toBeVisible();
    await expect(reviewDialog.getByText('Los porcentajes se calculan al ejecutar y no se suman como USDT.')).toBeVisible();
    await expect(reviewDialog.getByRole('button', { name: 'Confirmar activación', exact: true })).toBeVisible();
    // M20: the safe choice receives initial focus inside the review dialog.
    await expect(reviewDialog.getByRole('button', { name: 'Volver', exact: true })).toBeFocused();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-review-cancel')), 'true');
  };
  const createRealRobot = async (symbol, capital) => {
    await page.getByRole('button', { name: 'Nuevo robot normal', exact: true }).click();
    await formDialog.getByLabel('Par Spot USDT').fill(symbol);
    await formDialog.getByLabel('Prueba o compra real').selectOption('real');
    await formDialog.getByLabel('Monto de referencia').fill(String(capital));
    await formDialog.getByRole('button', { name: 'Guardar y ejecutar en REAL', exact: true }).click();
  };

  await page.goto(server.url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Robots', exact: true }).click();

  // A: Escape cancels after the Real preset was already saved.
  await createRealRobot('BTCUSDT', 105);
  await assertReview('BTCUSDT', 105);
  const btcSaved = presets.find(p => p.config.symbol === 'BTCUSDT');
  assert.ok(btcSaved, 'BTC Real preset must be saved before the review dialog');
  assert.equal(btcSaved.environment, 'real');
  assert.equal(prepareCalls.length, 1);
  assert.deepEqual(prepareCalls[0].body.ids, [btcSaved.id]);
  assert.deepEqual(prepareCalls[0].body.confirmedReal, { [btcSaved.id]: btcSaved.updatedAt });
  await page.keyboard.press('Escape');
  try {
    await expect(reviewDialog).toHaveCount(0, { timeout: 2000 });
    escapeCancelled = true;
  } catch (error) {
    // Keep validating Volver/confirmation below in this same run; the final
    // verdict still fails on Escape (see the assert at the end).
    escapeError = String(error?.message ?? error).slice(0, 300);
    await reviewDialog.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(reviewDialog).toHaveCount(0);
  }
  await expect(formDialog).toHaveCount(0);
  await page.getByText('Configuración de robot guardada. Pulsa Play cuando quieras activarla.', { exact: false }).waitFor();
  assert.equal(activationAttempts.length, 0, 'Escape must not send POST /api/activations');
  assert.equal(receipts.size, 0);
  assert.equal(presets.length, 1, 'the cancelled robot stays saved');

  // B: "Volver" cancels a second Real save, also without activation.
  await createRealRobot('ETHUSDT', 25);
  await assertReview('ETHUSDT', 25);
  assert.equal(prepareCalls.length, 2);
  await reviewDialog.getByRole('button', { name: 'Volver', exact: true }).click();
  await expect(reviewDialog).toHaveCount(0);
  await expect(formDialog).toHaveCount(0);
  assert.equal(activationAttempts.length, 0, 'Volver must not send POST /api/activations');
  assert.equal(presets.length, 2, 'the Volver-cancelled robot also stays saved');

  // C: confirming the saved BTC robot (edited 105 -> 115) sends exactly one activation.
  await page.locator('.preset-group-selector').getByRole('button', { name: /^Ahora/ }).click();
  const btcRow = page.locator('.presets-table tbody tr').filter({ hasText: 'BTCUSDT' });
  await btcRow.waitFor();
  await btcRow.getByRole('button', { name: 'Configurar', exact: true }).click();
  await formDialog.getByLabel('Monto de referencia').fill('115');
  await formDialog.getByRole('button', { name: 'Guardar y ejecutar en REAL', exact: true }).click();
  await assertReview('BTCUSDT', 115);
  assert.equal(prepareCalls.length, 3);
  assert.equal(presetSaves.at(-1).method, 'PUT');
  assert.equal(presetSaves.at(-1).revision, 0);
  assert.equal(findPreset(btcSaved.id).revision, 1);
  assert.equal(activationAttempts.length, 0);
  await reviewDialog.getByRole('button', { name: 'Confirmar activación', exact: true }).click();
  await expect(reviewDialog).toHaveCount(0);
  await expect(formDialog).toHaveCount(0);
  await page.waitForTimeout(500);
  assert.equal(activationAttempts.length, 1, 'confirmation must send exactly one POST /api/activations');
  assert.deepEqual(activationAttempts[0].ids, [btcSaved.id]);
  assert.equal(activationAttempts[0].proposalId, prepareCalls.at(-1).proposalId);
  assert.deepEqual(activationAttempts[0].confirmedReal, { [btcSaved.id]: findPreset(btcSaved.id).updatedAt });
  assert.equal(typeof activationAttempts[0].operationId, 'string');
  assert.equal(receipts.size, 1);
  assert.equal(receipts.get(activationAttempts[0].operationId).rows[0].state, 'queued');
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('spot.activation.'))), []);

  // Fake timed passkey unlock: one WebAuthn assertion guards the first Real save only.
  assert.deepEqual(approvalRequests, ['Crear borrador de configuración de robot']);
  assert.equal(await page.evaluate(() => window.__qaAuthCalls), 1);
  assert.equal(await page.evaluate(() => window.__qaConfirms.length), 1);
  assert.match((await page.evaluate(() => window.__qaConfirms[0])) ?? '', /Crear borrador de configuración de robot/);
  assert.deepEqual(presetSaves.map(s => s.method), ['POST', 'POST', 'PUT']);
  assert.deepEqual(rejected, []);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  assert.equal(escapeCancelled, true,
    `M20 bug: Escape does not cancel ExecutionReviewDialog. src/useDialogFocus.ts:22-27 yieldToReview() also yields for the review dialog itself because data-execution-review is on the backdrop div (src/ExecutionReviewDialog.tsx:9), not on the section ref, so its keydown handler returns early. Playwright: ${escapeError}`);
  console.log('PASS real-review-qa (M20): Real save -> prepare -> review summary/account, initial focus on Volver, Escape and Volver cancel with the robot saved and zero activations, confirmation sends exactly one activation request.');
} catch (error) {
  await captureQaFailure(pageForFailure, { script: 'real-review-qa.mjs', error }).catch(() => { });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
