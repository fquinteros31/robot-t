import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ROUTE_POLICIES } from '../server/route-policy';
import { engineCommandSchema } from '../server/worker-access';
import {
  PRIVATE_ENGINE_OPERATIONS, VPS_APPROVAL_BY_ACCESS, VPS_ACTOR_BY_ACCESS, VPS_PERIODIC_TASKS,
  VPS_ROUTE_OPERATIONS, VpsOperationBlockedError, assertVpsOperationAllowed, isVpsOperationAllowed,
  vpsRouteKey, vpsRouteOperation, vpsRouteOperationForRequest,
} from '../shared/vps-operations';

const key = (route: { method: string; path: string }) => vpsRouteKey(route.method, route.path);

function extractDeclaredRoutes(source: string): string[] {
  const declared: string[] = [];
  for (const match of source.matchAll(/app\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g)) {
    declared.push(`${match[1].toUpperCase()} ${match[3]}`);
  }
  for (const match of source.matchAll(/app\.get\(\[([^\]]+)\]/g)) {
    for (const path of match[1].matchAll(/['"]([^'"]+)['"]/g)) declared.push(`GET ${path[1]}`);
  }
  return declared;
}

async function serverFiles(): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  };
  await walk('server');
  return files.sort();
}

test('M44 route inventory covers ROUTE_POLICIES bidirectionally with owner, data, effects, approval and recovery', async () => {
  const policies = new Map(ROUTE_POLICIES.map(policy => [key(policy), policy]));
  const inventory = new Map(VPS_ROUTE_OPERATIONS.map(entry => [key(entry), entry]));
  assert.equal(inventory.size, VPS_ROUTE_OPERATIONS.length, 'duplicate route in VPS_ROUTE_OPERATIONS');
  assert.equal(policies.size, ROUTE_POLICIES.length, 'duplicate route in ROUTE_POLICIES');
  assert.deepEqual([...inventory.keys()].filter(route => !policies.has(route)), [], 'inventory routes without policy');
  assert.deepEqual([...policies.keys()].filter(route => !inventory.has(route)), [], 'policies without inventory owner/procedure');

  for (const entry of VPS_ROUTE_OPERATIONS) {
    const policy = policies.get(key(entry))!;
    assert.equal(entry.access, policy.access, `${key(entry)} access`);
    assert.equal(entry.approval, VPS_APPROVAL_BY_ACCESS[entry.access], `${key(entry)} approval`);
    assert.equal(entry.actor, VPS_ACTOR_BY_ACCESS[entry.access], `${key(entry)} actor`);
    assert.ok(entry.dataNeeds.length > 0, `${key(entry)} needs data inventory`);
    assert.ok(entry.effects.length > 0, `${key(entry)} needs effect inventory`);
    assert.ok(entry.recovery, `${key(entry)} needs recovery procedure`);
    if (entry.owner === 'private-engine' || entry.owner === 'credential-service') {
      assert.ok(entry.engineOperation, `${key(entry)} private owner needs enumerated operation`);
    }
    if (entry.migrated && entry.owner === 'private-engine') {
      const operation = PRIVATE_ENGINE_OPERATIONS.find(item => item.operation === entry.engineOperation);
      assert.ok(operation?.implemented, `${key(entry)} migrated only with an implemented command`);
    }
  }

  // Declared app/routes stay chained to the same inventory via ROUTE_POLICIES.
  const declared: string[] = [];
  const routeFiles = ['server/app.ts', ...(await readdir('server/routes')).filter(name => name.endsWith('.ts')).sort().map(name => join('server', 'routes', name))];
  for (const file of routeFiles) declared.push(...extractDeclaredRoutes(await readFile(file, 'utf8')));
  assert.deepEqual(new Set(declared), new Set(policies.keys()), 'declared routes differ from ROUTE_POLICIES');
  assert.equal(declared.length, ROUTE_POLICIES.length, 'declared route count differs from ROUTE_POLICIES');

  assert.equal(vpsRouteOperation('GET', '/api/dashboard?since=x')?.owner, 'private-engine');
  assert.equal(vpsRouteOperation('POST', '/api/nope'), undefined);
  // Request matching resuelve :param y desempata literales antes que patrones.
  assert.equal(vpsRouteOperationForRequest('PUT', '/api/presets/capital')?.path, '/api/presets/capital');
  assert.equal(vpsRouteOperationForRequest('PUT', `/api/presets/${'0'.repeat(36)}`)?.path, '/api/presets/:id');
  assert.equal(vpsRouteOperationForRequest('GET', '/api/activation-operations/abc')?.path, '/api/activation-operations/:id');
  assert.equal(vpsRouteOperationForRequest('DELETE', '/api/bots/history/cancelled')?.path, '/api/bots/history/cancelled');
  assert.equal(vpsRouteOperationForRequest('GET', '/api/nope'), undefined);
});

test('M44 private-engine operation catalog matches the implemented worker commands and has no orphans', () => {
  const schemaTypes = (engineCommandSchema as unknown as { options: Array<{ shape: { type: { value: string } } }> })
    .options.map(option => option.shape.type.value).sort();
  const implemented = PRIVATE_ENGINE_OPERATIONS.filter(operation => operation.implemented).map(operation => operation.commandType).sort();
  assert.deepEqual(implemented, schemaTypes, 'only the implemented worker commands may be marked implemented');
  // M45: posiciones Demo, panel, cola y configuración; el resto de lecturas sigue sin soporte.
  assert.deepEqual(
    PRIVATE_ENGINE_OPERATIONS.filter(operation => operation.operation.startsWith('engine.read.') && operation.implemented).map(operation => operation.operation).sort(),
    ['engine.read.configuration', 'engine.read.dashboard', 'engine.read.positions', 'engine.read.queue'],
  );

  const names = PRIVATE_ENGINE_OPERATIONS.map(operation => operation.operation);
  assert.equal(new Set(names).size, names.length, 'duplicate operation in catalog');
  for (const name of names) {
    assert.match(name, /^(engine|credentials)\./, `generic operation forbidden: ${name}`);
    assert.doesNotMatch(name, /decrypt|http|url|shell|file\.open|sql/i, `generic capability forbidden: ${name}`);
  }
  const referenced = new Set<string>([
    ...VPS_ROUTE_OPERATIONS.flatMap(entry => entry.engineOperation ? [entry.engineOperation] : []),
    ...VPS_PERIODIC_TASKS.flatMap(task => task.engineOperation ? [task.engineOperation] : []),
  ]);
  assert.deepEqual(names.filter(name => !referenced.has(name)), [], 'catalog operations without route/task owner');

  // Reference operations from the M44 card.
  const dashboard = vpsRouteOperation('GET', '/api/dashboard')!;
  assert.equal(dashboard.owner, 'private-engine');
  assert.equal(dashboard.recovery, 'repeat-read');
  const enqueue = vpsRouteOperation('POST', '/api/activations')!;
  assert.equal(enqueue.owner, 'private-engine');
  assert.equal(enqueue.recovery, 'query-by-id');
  for (const route of ['PUT /api/settings', 'POST /api/settings/binance/confirm']) {
    const [method, path] = route.split(' ') as [string, string];
    const entry = vpsRouteOperation(method, path)!;
    assert.equal(entry.owner, 'credential-service', route);
    assert.equal(entry.engineOperation?.startsWith('credentials.'), true, route);
  }
  const pause = vpsRouteOperation('POST', '/api/emergency/pause')!;
  assert.equal(pause.owner, 'private-engine');
  assert.equal(pause.recovery, 'query-state');
});

test('M44 migrated private routes today are exactly the routes wired in separated mode', () => {
  const migratedPrivate = VPS_ROUTE_OPERATIONS
    .filter(entry => entry.migrated && entry.owner === 'private-engine')
    .map(key).sort();
  assert.deepEqual(migratedPrivate, [
    'GET /api/activation-operations/:id',
    'GET /api/activations',
    'GET /api/emergency',
    'GET /api/settings',
    'GET /api/stop-protection/positions',
    'POST /api/activation-operations/:id/close-missing',
    'POST /api/activations',
    'POST /api/activations/:id/cancel',
    'POST /api/bots',
    'POST /api/bots/:id/cancel',
    'POST /api/bots/:id/reprotect',
    'POST /api/emergency/pause',
    'POST /api/emergency/resume',
    'POST /api/presets',
    'POST /api/presets/:id/after-sale',
    'POST /api/presets/:id/after-sale/cancel',
    'POST /api/stop-protection/positions',
    'POST /api/stop-protection/positions/:id/pause',
    'POST /api/stop-protection/positions/:id/resume',
    'PUT /api/presets/:id',
    'PUT /api/trading-policy',
  ]);
  // Sin cablear aún: el panel completo, el estado de presets, las propuestas,
  // los lotes de presets, las credenciales HTTP y la lectura de política.
  for (const route of ['GET /api/dashboard', 'GET /api/presets/state', 'POST /api/activations/prepare', 'PUT /api/settings', 'GET /api/trading-policy']) {
    const [method, path] = route.split(' ') as [string, string];
    assert.equal(vpsRouteOperation(method, path)?.migrated, false, route);
  }
  const maintenance = VPS_ROUTE_OPERATIONS.filter(entry => entry.maintenance).map(key).sort();
  assert.deepEqual(maintenance, ['POST /api/service/drain', 'POST /api/service/resume', 'POST /api/service/shutdown']);
});

test('M46 families 1-2 are implemented in the private channel; resume/rotation remain pending', () => {
  const implemented = PRIVATE_ENGINE_OPERATIONS.filter(operation => operation.implemented).map(operation => operation.operation).sort();
  for (const expected of [
    'engine.entry.pause', 'engine.entry.state', 'engine.operation.result', 'engine.entry.resume',
    'engine.activation.enqueue', 'engine.activation.cancel', 'engine.operation.close-missing',
    'engine.after-sale.arm', 'engine.after-sale.cancel',
    'engine.protection.pause', 'engine.bot.reprotect', 'engine.protection.create', 'engine.protection.resume',
    'engine.preset.write', 'credentials.write',
  ]) assert.ok((implemented as string[]).includes(expected), `${expected} must be implemented`);
  // Still pending: protection tranche/manual-stop editing (protection.update)
  // and the remaining credential-service operations beyond rotation.
  assert.equal(PRIVATE_ENGINE_OPERATIONS.find(operation => operation.operation === 'engine.protection.update')?.implemented, false);
  assert.equal(PRIVATE_ENGINE_OPERATIONS.find(operation => operation.operation === 'credentials.delete')?.implemented, false);
  assert.equal(PRIVATE_ENGINE_OPERATIONS.find(operation => operation.operation === 'credentials.write')?.commandType, 'credentials.rotate');
  // Estas rutas HTTP ya están cableadas en modo separado hacia el comando
  // implementado; PUT /api/settings no: el flujo de credenciales HTTP
  // (inicial frente a rotación con propuesta) no encaja en credentials.rotate.
  for (const route of ['POST /api/emergency/pause', 'POST /api/emergency/resume', 'POST /api/activations', 'POST /api/activations/:id/cancel', 'POST /api/stop-protection/positions', 'PUT /api/presets/:id']) {
    const [method, path] = route.split(' ') as [string, string];
    const entry = vpsRouteOperation(method, path)!;
    assert.equal(entry.migrated, true, route);
    const operation = PRIVATE_ENGINE_OPERATIONS.find(item => item.operation === entry.engineOperation);
    assert.ok(operation?.implemented, `${route} operation must be implemented`);
  }
  assert.equal(vpsRouteOperation('PUT', '/api/settings')?.migrated, false);
  const afterSale = VPS_PERIODIC_TASKS.find(task => task.id === 'after-sale-tick')!;
  assert.equal(afterSale.separatedReady, true, 'separated engine ticks after-sale waits');
  const heartbeat = VPS_PERIODIC_TASKS.find(task => task.id === 'engine-instance-lock-heartbeat')!;
  assert.ok(heartbeat.onFailure.length >= 20);
});

test('M44 periodic inventory covers timers in server code and systemd units, with failure procedure', async () => {
  assert.equal(new Set(VPS_PERIODIC_TASKS.map(task => task.id)).size, VPS_PERIODIC_TASKS.length, 'duplicate periodic task');
  for (const task of VPS_PERIODIC_TASKS) {
    const source = await readFile(task.sourceFile, 'utf8');
    for (const marker of task.sourceMarkers) {
      assert.ok(source.includes(marker), `${task.id}: marker missing in ${task.sourceFile}: ${marker}`);
    }
    assert.ok(task.onFailure.length >= 20, `${task.id} needs a concrete failure procedure`);
    assert.ok(task.effects.length > 0 && task.interval.length > 0, `${task.id} needs effects/interval`);
  }

  // New setInterval call sites must be registered: exact call count per server file.
  const expectedIntervalCalls = new Map([
    ['server\\binance.ts', 1],
    ['server\\backups.ts', 2],
    ['server\\engine-instance-lock.ts', 1],
    ['server\\engine-worker.ts', 1],
    ['server\\engine.ts', 5],
    ['server\\profile-context.ts', 2],
    ['server\\runtime-health.ts', 1],
    ['server\\strategy-live-market.ts', 1],
  ]);
  const actualIntervalCalls = new Map<string, number>();
  for (const file of await serverFiles()) {
    const source = await readFile(file, 'utf8');
    const count = [...source.matchAll(/setInterval\s*\(/g)].length;
    if (count > 0) actualIntervalCalls.set(file, count);
  }
  assert.deepEqual([...actualIntervalCalls].sort(), [...expectedIntervalCalls].sort(),
    'setInterval inventory drift: register the new timer in VPS_PERIODIC_TASKS');

  // Every every(...) registration in profile-context has exactly one task and vice versa.
  const profileContext = await readFile('server/profile-context.ts', 'utf8');
  const registrations = [...profileContext.matchAll(/every\(\s*[\d_]+\s*,\s*'([A-Z_]+)'/g)].map(match => match[1]);
  assert.deepEqual([...registrations].sort(),
    VPS_PERIODIC_TASKS.flatMap(task => task.registrationName ? [task.registrationName] : []).sort(),
    'every() registration without periodic owner/procedure');

  const timers = (await readdir('deploy/vps')).filter(name => name.endsWith('.timer')).sort();
  assert.deepEqual(timers, ['robot-t-backup.timer', 'robot-t-watch.timer']);
  assert.deepEqual(
    VPS_PERIODIC_TASKS.filter(task => task.owner === 'host').map(task => task.sourceFile).sort(),
    ['deploy/vps/robot-t-backup.timer', 'deploy/vps/robot-t-watch.timer'],
  );
});

test('M44 separated mode blocks unmigrated routes and never falls back to the embedded engine', () => {
  const unmigrated = vpsRouteOperation('GET', '/api/dashboard')!;
  assert.doesNotThrow(() => assertVpsOperationAllowed(unmigrated, { mode: 'local' }));
  assert.throws(
    () => assertVpsOperationAllowed(unmigrated, { mode: 'separated', privateEngineReady: true }),
    (error: unknown) => error instanceof VpsOperationBlockedError && error.code === 'VPS_OPERATION_NOT_MIGRATED',
  );
  assert.equal(isVpsOperationAllowed(unmigrated, { mode: 'separated', privateEngineReady: true }), false);

  const webRoute = vpsRouteOperation('GET', '/api/session')!;
  assert.doesNotThrow(() => assertVpsOperationAllowed(webRoute, { mode: 'separated', privateEngineReady: false }));

  const migrated = vpsRouteOperation('PUT', '/api/trading-policy')!;
  assert.doesNotThrow(() => assertVpsOperationAllowed(migrated, { mode: 'separated', privateEngineReady: true }));
  assert.throws(
    () => assertVpsOperationAllowed(migrated, { mode: 'separated', privateEngineReady: false }),
    (error: unknown) => error instanceof VpsOperationBlockedError
      && error.code === 'SEPARATED_ENGINE_UNAVAILABLE'
      && /prohibido usar el motor incrustado/.test(error.message),
  );

  const credential = { ...vpsRouteOperation('PUT', '/api/settings')!, migrated: true };
  assert.throws(
    () => assertVpsOperationAllowed(credential, { mode: 'separated', credentialServiceReady: false }),
    (error: unknown) => error instanceof VpsOperationBlockedError && error.code === 'SEPARATED_CREDENTIAL_SERVICE_UNAVAILABLE',
  );

  const maintenance = vpsRouteOperation('POST', '/api/service/drain')!;
  assert.equal(maintenance.owner, 'host');
  assert.throws(
    () => assertVpsOperationAllowed(maintenance, { mode: 'separated' }),
    (error: unknown) => error instanceof VpsOperationBlockedError && error.code === 'VPS_OPERATION_NOT_MIGRATED',
  );
});
