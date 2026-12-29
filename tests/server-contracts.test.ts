import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apiErrorCode, classifyApiError, decodeApiErrorEnvelope,
} from '../shared/request-errors';
import { decodeEmergencyPublicState } from '../shared/emergency';
import { decodePresetImportResult, decodeCsvImportPreview } from '../shared/preset-import';
import { decodeActivationJobs, decodeActivationReceipt } from '../shared/activations';
import { decodeOptimizationJobId } from '../shared/backtest-optimization';
import { buildPublicDiagnosticText, decodePublicDiagnostic } from '../shared/public-diagnostic';
import { buildDiagnosticText } from '../shared/status-summary';
import { decodePublicSystemStatus } from '../shared/system-status-contract';

function codedError(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra });
}

test('M42 same code with different text produces the same client decision', () => {
  const optimizationA = classifyApiError(codedError('OPTIMIZATION_NOT_FOUND', 'Búsqueda no encontrada. El servicio pudo reiniciarse.'), { method: 'GET', operationId: 'job-1' });
  const optimizationB = classifyApiError(codedError('OPTIMIZATION_NOT_FOUND', 'otro texto traducido distinto'), { method: 'GET', operationId: 'job-1' });
  assert.deepEqual(optimizationA, optimizationB);
  assert.equal(optimizationA.action, 'discard-saved-id');
  assert.equal(optimizationA.family, 'optimization');
  assert.equal(optimizationA.requiresReconciliation, false);

  const activationA = classifyApiError(codedError('ACTIVATION_OPERATION_NOT_FOUND', 'La solicitud todavía no figura en el servicio.'), { method: 'GET', operationId: 'op-9' });
  const activationB = classifyApiError(codedError('ACTIVATION_OPERATION_NOT_FOUND', 'Not found'), { method: 'GET', operationId: 'op-9' });
  assert.deepEqual(activationA, activationB);
  assert.equal(activationA.action, 'consult-by-id');
  assert.equal(activationA.consultById, 'op-9');
  assert.equal(activationA.requiresReconciliation, true);
  assert.equal(activationA.retryable, true, 'consulting by id is a safe read; resubmitting the activation is not');

  const approvalA = classifyApiError(codedError('APPROVAL_ALREADY_USED', 'texto uno', { approvalId: 'approval-1' }), { method: 'POST' });
  const approvalB = classifyApiError(codedError('APPROVAL_ALREADY_USED', 'texto dos completamente distinto', { approvalId: 'approval-1' }), { method: 'POST' });
  assert.deepEqual(approvalA, approvalB);
  assert.equal(approvalA.action, 'consult-by-id');
  assert.equal(approvalA.consultById, 'approval-1');
  assert.equal(approvalA.retryable, false, 'an already-used approval must never be resubmitted');

  const authA = classifyApiError(codedError('AUTH_REQUIRED', 'Inicia sesión.'), { method: 'GET' });
  const authB = classifyApiError(codedError('AUTH_REQUIRED', 'una frase distinta'), { method: 'GET' });
  assert.deepEqual(authA, authB);
  assert.equal(authA.action, 'renew-session');
});

test('M42 network and timeout decisions depend on the method, not on the message text', () => {
  const readA = classifyApiError(new TypeError('Failed to fetch'), { method: 'GET' });
  const readB = classifyApiError(new TypeError('network changed completely'), { method: 'GET' });
  assert.deepEqual(readA, readB);
  assert.equal(readA.action, 'retry-read');
  assert.equal(readA.retryable, true);

  const writeA = classifyApiError(new TypeError('Failed to fetch'), { method: 'POST', operationId: 'op-1' });
  const writeB = classifyApiError(new TypeError('fetch failure with other words'), { method: 'POST', operationId: 'op-1' });
  assert.deepEqual(writeA, writeB);
  assert.equal(writeA.action, 'reconcile');
  assert.equal(writeA.requiresReconciliation, true);
  assert.equal(writeA.retryable, false);
  assert.equal(writeA.idempotent, false);
});

test('M42 error envelope adapter only copies public fields and rejects invalid bodies', () => {
  assert.deepEqual(
    decodeApiErrorEnvelope({ code: 'PRESET_CONFLICT', error: 'Cambió.', requestId: 'req-1', secret: 'x', path: '/home/user/data', csrf: 'token' }),
    { code: 'PRESET_CONFLICT', error: 'Cambió.', requestId: 'req-1' },
  );
  assert.deepEqual(
    decodeApiErrorEnvelope({ code: 'APPROVAL_ALREADY_USED', error: 'Usada.', receipt: { approvalId: 'approval-7', summary: { secret: 1 } } }),
    { code: 'APPROVAL_ALREADY_USED', error: 'Usada.', approvalId: 'approval-7' },
  );
  assert.equal(decodeApiErrorEnvelope(null), null);
  assert.equal(decodeApiErrorEnvelope('<html>502</html>'), null);
  assert.equal(decodeApiErrorEnvelope({ code: 'minusculas' }), null);
  assert.equal(decodeApiErrorEnvelope({ error: 42 }), null);
  assert.deepEqual(decodeApiErrorEnvelope({ code: 'VALIDATION_ERROR', error: 'Revisa.', requestId: 'con espacios!!' }),
    { code: 'VALIDATION_ERROR', error: 'Revisa.' });
});

test('M42 invalid bodies are never interpreted as success by the portable adapters', () => {
  assert.equal(decodePresetImportResult({}), null);
  assert.equal(decodePresetImportResult(null), null);
  assert.equal(decodePresetImportResult({ created: 1, updated: 1, total: 3 }), null, 'total must equal created + updated');
  assert.deepEqual(decodePresetImportResult({ created: 1, updated: 2, total: 3, deferred: [], validationDeferred: false }),
    { created: 1, updated: 2, total: 3, deferred: [], validationDeferred: false });

  const previewRow = {
    rowNumber: 2, identity: 'BTCUSDT|normal', symbol: 'BTCUSDT', environment: 'demo',
    action: 'create', changes: [], conflicts: [], warnings: [],
  };
  assert.deepEqual(decodeCsvImportPreview({ rows: [previewRow], created: 1, updated: 0, conflicts: 0, jsonBytes: 10, limitsExceeded: [] })?.created, 1);
  assert.equal(decodeCsvImportPreview({ rows: [previewRow], created: 2, updated: 0, conflicts: 0, jsonBytes: 10, limitsExceeded: [] }), null, 'counts must match the rows');
  assert.equal(decodeCsvImportPreview({ rows: [{ ...previewRow, warnings: 'x' }], created: 1, updated: 0, conflicts: 0, jsonBytes: 10, limitsExceeded: [] }), null);
  assert.equal(decodeCsvImportPreview({ rows: 'no-es-lista' }), null);

  assert.equal(decodeEmergencyPublicState({ paused: 'yes' }), null);
  assert.deepEqual(
    decodeEmergencyPublicState({ paused: true, reason: 'prueba', by: 'owner', csrf: 'token', path: '/secreto', openEntries: 2 }),
    { paused: true, reason: 'prueba', openEntries: 2 },
  );

  assert.equal(decodeOptimizationJobId(null), null);
  assert.equal(decodeOptimizationJobId({}), null);
  assert.equal(decodeOptimizationJobId({ id: 'job-1', status: 'inventado' }), null);
  assert.equal(decodeOptimizationJobId({ id: 'job-1', status: 'running' }), 'job-1');

  assert.equal(decodeActivationJobs({ ok: true }), null);
  assert.equal(decodeActivationJobs([{ id: 'j1' }]), null);
});

test('M42 activation receipt adapter requires version, expected id and well-formed rows', () => {
  const job = { id: 'job-1', presetId: 'preset-1', symbol: 'BTCUSDT', environment: 'demo', status: 'queued', createdAt: '2026-01-02T00:00:00.000Z' };
  const receipt = {
    version: 1, operationId: 'op-1', createdAt: '2026-01-02T00:00:00.000Z',
    rows: [{ presetId: 'preset-1', symbol: 'BTCUSDT', environment: 'demo', activationId: 'job-1', state: 'queued' }],
    jobs: [job],
  };
  assert.deepEqual(decodeActivationReceipt(receipt, 'op-1')?.operationId, 'op-1');
  assert.equal(decodeActivationReceipt(receipt, 'otra-operacion'), null);
  assert.equal(decodeActivationReceipt({ ...receipt, version: 2 }, 'op-1'), null);
  assert.equal(decodeActivationReceipt({ ...receipt, rows: [{ ...receipt.rows[0], state: 'inventado' }] }, 'op-1'), null);
  assert.equal(decodeActivationReceipt({ ...receipt, jobs: [{ ...job, status: 'inventado' }] }, 'op-1'), null);
  assert.deepEqual(decodeActivationJobs([job]), [job]);
});

test('M42 public diagnostic only allows closed fields and keeps a single text builder', () => {
  assert.deepEqual(decodePublicDiagnostic({ code: 'https://secret.example/token', requestId: 'req valido!!', mode: 'stable', environment: 'real', secret: 'x' }),
    { mode: 'stable', environment: 'real' });
  assert.deepEqual(decodePublicDiagnostic(null), {});
  const fromError = codedError('ENTRY_PAUSED', 'pausado');
  (fromError as Error & { requestId?: string }).requestId = 'req-123';
  assert.deepEqual(decodePublicDiagnostic(fromError), { code: 'ENTRY_PAUSED', requestId: 'req-123' });
  assert.equal(apiErrorCode(fromError), 'ENTRY_PAUSED');

  const checkedAt = new Date('2026-10-14T13:00:00Z');
  const input = { code: 'ENTRY_PAUSED', requestId: 'req-abc-123', mode: 'stable', environment: 'real', checkedAt };
  assert.equal(buildDiagnosticText(input), buildPublicDiagnosticText(input));
  assert.ok(buildDiagnosticText(input).includes('Código: ENTRY_PAUSED'));
});

test('M42 public system status requires critical fields and strips backup file names', () => {
  const valid = {
    mode: 'development', uptimeSeconds: 120, environment: 'demo', stream: 'Prueba local', denied: [],
    priority: { paused: false }, eventLoop: { maxMs: 2, p99Ms: 1, utilization: 2 },
    storage: {
      running: false, deferred: false, count: 1, databaseBytes: 1024, walBytes: 0, freeBytes: 1024 ** 3,
      verification: { file: 'spot-respaldo-2026.bak', at: '2026-01-02T00:00:00.000Z', integrityOk: true, logicalOk: true, problems: [] },
    },
    environments: [
      { environment: 'demo', configured: true, engineReady: true, stream: 'Eventos', readsPaused: false, pendingJobs: 1, unconfirmedSales: 0 },
      { environment: 'marte', configured: true },
    ],
  };
  const decoded = decodePublicSystemStatus(valid);
  assert.ok(decoded);
  assert.deepEqual(decoded.environments?.map(item => item.environment), ['demo'], 'invalid environment rows are dropped, not rendered blindly');
  assert.ok(decoded.storage.verification);
  assert.equal('file' in decoded.storage.verification, false, 'backup file names are not part of the public contract');
  assert.equal(decodePublicSystemStatus({ ...valid, storage: undefined }), null);
  assert.equal(decodePublicSystemStatus({ ...valid, denied: 'demo' }), null);
  assert.equal(decodePublicSystemStatus('<html>error</html>'), null);
  assert.equal(decodePublicSystemStatus(null), null);
});

test('M49 public system status exposes the four backup marks without routes or free-text labels', () => {
  const base = {
    mode: 'development', uptimeSeconds: 120, environment: 'demo', stream: 'Prueba local', denied: [],
    priority: { paused: false }, eventLoop: { maxMs: 2, p99Ms: 1, utilization: 2 },
    storage: { running: false, deferred: false, count: 1, databaseBytes: 1024, walBytes: 0, freeBytes: 1024 ** 3 },
  };
  const withMarks = (backupMarks: unknown) => decodePublicSystemStatus({ ...base, storage: { ...base.storage, backupMarks } });
  const pending = withMarks({
    localVerifiedAt: '2026-12-29T03:00:00.000Z', localVerifiedOk: true,
    externalUploadAt: '2026-12-29T03:20:00.000Z', externalUploadOk: true,
    rehearsedAt: '2026-12-28T00:00:00.000Z', rehearsalProven: false, rehearsalStatus: 'pending-or-failed',
    rehearsalLabel: 'texto libre /ruta/privada que no debe pasar', lastAlertDeliveredAt: '2026-12-29T04:00:00.000Z',
    source: '/var/lib/robot-t/spot.sqlite', secret: 'no-pasa', chatId: '123',
  });
  assert.ok(pending);
  assert.deepEqual(pending.storage.backupMarks, {
    localVerifiedAt: '2026-12-29T03:00:00.000Z', localVerifiedOk: true,
    externalUploadAt: '2026-12-29T03:20:00.000Z', externalUploadOk: true,
    rehearsedAt: '2026-12-28T00:00:00.000Z', rehearsalProven: false,
    rehearsalStatus: 'pending-or-failed', rehearsalLabel: 'Restauración pendiente o fallida',
    lastAlertDeliveredAt: '2026-12-29T04:00:00.000Z',
  }, 'Caso M49: subida correcta con restauración defectuosa se etiqueta pendiente o fallida, sin rutas ni secretos');

  const proven = withMarks({ localVerifiedOk: true, externalUploadOk: true, rehearsalProven: true, rehearsalStatus: 'proven', lastAlertDeliveredAt: 'no-es-fecha' });
  assert.equal(proven?.storage.backupMarks?.rehearsalLabel, 'Restauración probada');
  assert.equal(proven?.storage.backupMarks?.lastAlertDeliveredAt, undefined, 'unparseable dates are dropped, never rendered');

  const inconsistent = withMarks({ localVerifiedOk: true, externalUploadOk: true, rehearsalProven: false, rehearsalStatus: 'proven' });
  assert.equal(inconsistent?.storage.backupMarks?.rehearsalStatus, 'pending-or-failed', 'proven status without the proven flag is normalized down');
  assert.equal(inconsistent?.storage.backupMarks?.rehearsalLabel, 'Restauración pendiente o fallida');

  const invalid = withMarks({ localVerifiedOk: 'sí', externalUploadOk: true, rehearsalProven: true, rehearsalStatus: 'proven' });
  assert.ok(invalid, 'invalid marks are omitted, the rest of the status still decodes');
  assert.equal(invalid.storage.backupMarks, undefined);
  const legacy = decodePublicSystemStatus(base);
  assert.ok(legacy);
  assert.equal(legacy.storage.backupMarks, undefined, 'older payloads without marks keep decoding');
});
